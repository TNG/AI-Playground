import { createHash } from 'node:crypto'
import path from 'node:path'
import * as filesystem from 'fs-extra'

/** The llama-server slot Hermes pins its conversation to. */
export const LLAMA_CONVERSATION_SLOT = 0

/**
 * Carries the conversation slot over a llama-server restart (a media swap) through
 * `--slot-save-path`. A diagnostics-run experiment: llama-server's slot file holds no context
 * checkpoints and no draft-model state, so whether the next request can extend it is what the
 * logged lines are meant to show.
 */
export type SlotCarryOver = {
  /** The `--slot-save-path` directory. */
  dir: string
  /** Names the file after the model and launch flags, so a different server never restores it. */
  key: string
  baseUrl: string
  log: (line: string) => void
  fetch?: typeof fetch
}

const ACTION_TIMEOUT_MS = 60_000

export function slotCarryOverKey(server: {
  modelPath: string
  contextSize: number
  modelArgs: string
}): string {
  return createHash('sha256')
    .update(`${server.modelPath}\n${server.contextSize}\n${server.modelArgs}`)
    .digest('hex')
    .slice(0, 16)
}

export async function saveConversationSlot(carry: SlotCarryOver): Promise<void> {
  const pending = path.join(carry.dir, `${carry.key}.next.bin`)
  const started = Date.now()
  try {
    const result = await slotAction(carry, 'save', path.basename(pending))
    const tokens = numberField(result, 'n_saved')
    if (tokens > 0) {
      await filesystem.move(pending, savedFile(carry), { overwrite: true })
    }
    carry.log(
      `save slot ${LLAMA_CONVERSATION_SLOT}: ${tokens} tokens, ${mib(numberField(result, 'n_written'))} in ${since(started)}` +
        (tokens > 0 ? '' : ' (empty, kept any earlier file)'),
    )
  } catch (error) {
    carry.log(`save slot ${LLAMA_CONVERSATION_SLOT} failed after ${since(started)}: ${error}`)
  } finally {
    await filesystem.remove(pending).catch(() => undefined)
  }
}

/** Restores and then deletes the saved file, so a later launch never revives a stale conversation. */
export async function restoreConversationSlot(carry: SlotCarryOver): Promise<void> {
  const file = savedFile(carry)
  if (!(await filesystem.pathExists(file))) {
    carry.log(`restore slot ${LLAMA_CONVERSATION_SLOT}: nothing saved for this server`)
    return
  }
  const started = Date.now()
  try {
    const result = await slotAction(carry, 'restore', path.basename(file))
    carry.log(
      `restore slot ${LLAMA_CONVERSATION_SLOT}: ${numberField(result, 'n_restored')} tokens, ${mib(numberField(result, 'n_read'))} in ${since(started)}`,
    )
  } catch (error) {
    carry.log(`restore slot ${LLAMA_CONVERSATION_SLOT} failed after ${since(started)}: ${error}`)
  } finally {
    await filesystem.remove(file).catch(() => undefined)
  }
}

function savedFile(carry: SlotCarryOver): string {
  return path.join(carry.dir, `${carry.key}.bin`)
}

async function slotAction(
  carry: SlotCarryOver,
  action: 'save' | 'restore',
  filename: string,
): Promise<Record<string, unknown>> {
  const response = await (carry.fetch ?? fetch)(
    `${carry.baseUrl}/slots/${LLAMA_CONVERSATION_SLOT}?action=${action}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename }),
      signal: AbortSignal.timeout(ACTION_TIMEOUT_MS),
    },
  )
  const body: unknown = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(`HTTP ${response.status} ${JSON.stringify(body)}`)
  return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
}

function numberField(result: Record<string, unknown>, key: string): number {
  const value = result[key]
  return typeof value === 'number' ? value : 0
}

function mib(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(0)} MiB`
}

function since(started: number): string {
  return `${((Date.now() - started) / 1000).toFixed(1)}s`
}
