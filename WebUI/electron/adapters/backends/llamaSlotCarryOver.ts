import { createHash } from 'node:crypto'
import path from 'node:path'
import * as filesystem from 'fs-extra'

/**
 * Carries llama-server's slots over a media swap through `--slot-save-path`: each filled idle slot
 * is saved before the server stops and restored into the same slot after it starts again. A slot
 * file holds no context checkpoints and no draft-model state, so a next request that diverges
 * inside the restored tokens still re-reads everything.
 */
export type SlotCarryOver = {
  /** The `--slot-save-path` directory. */
  dir: string
  /** Names the files after the model and launch flags, so a different server never restores them. */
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

/** Saves every idle slot that holds tokens, replacing what this server saved before. */
export async function saveIdleSlots(carry: SlotCarryOver): Promise<void> {
  await removeSavedSlots(carry.dir, (name) => name.startsWith(`${carry.key}-`))
  let slots: { id: number; busy: boolean }[]
  try {
    slots = await listSlots(carry)
  } catch (error) {
    carry.log(`save slots skipped: cannot list them: ${error}`)
    return
  }
  for (const slot of slots) {
    if (slot.busy) {
      carry.log(`save slot ${slot.id} skipped: still processing`)
      continue
    }
    await saveSlot(carry, slot.id)
  }
}

/** Restores each slot this server saved, then deletes its file, so no later launch revives it. */
export async function restoreSavedSlots(carry: SlotCarryOver): Promise<void> {
  for (const { id, name } of await savedSlotFiles(carry)) {
    const started = Date.now()
    try {
      const result = await slotAction(carry, id, 'restore', name)
      carry.log(
        `restore slot ${id}: ${numberField(result, 'n_restored')} tokens, ${mib(numberField(result, 'n_read'))} in ${since(started)}`,
      )
    } catch (error) {
      carry.log(`restore slot ${id} failed after ${since(started)}: ${error}`)
    } finally {
      await filesystem.remove(path.join(carry.dir, name)).catch(() => undefined)
    }
  }
}

/** Deletes every saved slot but this server's: a model switch or a failed relaunch left them. */
export async function removeOtherSavedSlots(dir: string, key: string): Promise<void> {
  await removeSavedSlots(dir, (name) => !name.startsWith(`${key}-`))
}

async function saveSlot(carry: SlotCarryOver, id: number): Promise<void> {
  const saved = path.join(carry.dir, slotFileName(carry.key, id))
  const pending = `${saved}.next`
  const started = Date.now()
  try {
    const result = await slotAction(carry, id, 'save', path.basename(pending))
    const tokens = numberField(result, 'n_saved')
    if (tokens === 0) return
    await filesystem.move(pending, saved, { overwrite: true })
    carry.log(
      `save slot ${id}: ${tokens} tokens, ${mib(numberField(result, 'n_written'))} in ${since(started)}`,
    )
  } catch (error) {
    carry.log(`save slot ${id} failed after ${since(started)}: ${error}`)
  } finally {
    await filesystem.remove(pending).catch(() => undefined)
  }
}

function slotFileName(key: string, id: number): string {
  return `${key}-slot${id}.bin`
}

async function savedSlotFiles(carry: SlotCarryOver): Promise<{ id: number; name: string }[]> {
  const pattern = new RegExp(`^${carry.key}-slot(\\d+)\\.bin$`)
  const names = await filesystem.readdir(carry.dir).catch(() => [] as string[])
  return names.flatMap((name) => {
    const match = pattern.exec(name)
    return match ? [{ id: Number(match[1]), name }] : []
  })
}

async function removeSavedSlots(dir: string, remove: (name: string) => boolean): Promise<void> {
  const names = await filesystem.readdir(dir).catch(() => [] as string[])
  await Promise.all(
    names
      .filter(remove)
      .map((name) => filesystem.remove(path.join(dir, name)).catch(() => undefined)),
  )
}

async function listSlots(carry: SlotCarryOver): Promise<{ id: number; busy: boolean }[]> {
  const response = await (carry.fetch ?? fetch)(`${carry.baseUrl}/slots`, {
    signal: AbortSignal.timeout(ACTION_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const body: unknown = await response.json()
  if (!Array.isArray(body)) throw new Error('not a slot list')
  return body.flatMap((slot: unknown) => {
    const { id, is_processing } = (slot ?? {}) as Record<string, unknown>
    return typeof id === 'number' ? [{ id, busy: is_processing === true }] : []
  })
}

async function slotAction(
  carry: SlotCarryOver,
  id: number,
  action: 'save' | 'restore',
  filename: string,
): Promise<Record<string, unknown>> {
  const response = await (carry.fetch ?? fetch)(`${carry.baseUrl}/slots/${id}?action=${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename }),
    signal: AbortSignal.timeout(ACTION_TIMEOUT_MS),
  })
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
