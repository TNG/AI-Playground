import fs from 'node:fs'
import path from 'node:path'
import { openAiApiBase } from '@/lib/inferenceApiBase'
import { appLoggerInstance } from '../../observability/logger.ts'
import { LLM_REQUEST_DUMP_DIR, llmDiagnosticsEnabled } from '../../observability/llmDiagnostics.ts'
import { llamaServerLog } from '../../observability/llamaServerLogFile.ts'
import {
  createExchangeRecorder,
  type ExchangeDump,
  type SlotGeneration,
  type Token,
} from './llmExchangeRecorder.ts'

const MAX_DUMP_BYTES = 200 * 1024 * 1024

function pruneDumps(directory: string): void {
  try {
    const files = fs
      .readdirSync(directory)
      .filter((name) => name.endsWith('.json'))
      .sort()
      .map((name) => ({ file: path.join(directory, name) }))
      .map(({ file }) => ({ file, size: fs.statSync(file).size }))
    let total = files.reduce((sum, f) => sum + f.size, 0)
    for (const { file, size } of files) {
      if (total <= MAX_DUMP_BYTES) break
      fs.rmSync(file, { force: true })
      total -= size
    }
  } catch {
    // an unreadable folder only means nothing is pruned
  }
}

const serverRootOf = (serverRoot: string) => openAiApiBase(serverRoot).replace(/\/v1$/, '')

async function renderPrompt(
  serverRoot: string,
  body: Record<string, unknown>,
): Promise<string | undefined> {
  const root = serverRootOf(serverRoot)
  const { stream: _stream, stream_options: _options, ...rest } = body
  const response = await fetch(`${root}/apply-template`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(rest),
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) return undefined
  const json = (await response.json()) as { prompt?: unknown }
  return typeof json.prompt === 'string' ? json.prompt : undefined
}

async function tokenize(serverRoot: string, content: string): Promise<Token[] | undefined> {
  const response = await fetch(`${serverRootOf(serverRoot)}/tokenize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content, add_special: false, parse_special: true, with_pieces: true }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) return undefined
  const json = (await response.json()) as { tokens?: { id?: unknown; piece?: unknown }[] }
  if (!Array.isArray(json.tokens)) return undefined
  return json.tokens.map((token) => ({
    ...(typeof token.id === 'number' ? { id: token.id } : {}),
    // A piece that is not valid UTF-8 on its own comes back as its bytes.
    piece: Array.isArray(token.piece)
      ? Buffer.from(token.piece as number[]).toString('utf8')
      : String(token.piece ?? ''),
  }))
}

async function slotGenerations(serverRoot: string): Promise<SlotGeneration[] | undefined> {
  const response = await fetch(`${serverRootOf(serverRoot)}/slots`, {
    signal: AbortSignal.timeout(5_000),
  })
  if (!response.ok) return undefined
  const slots = (await response.json()) as Record<string, unknown>[]
  if (!Array.isArray(slots)) return undefined
  return slots.map((slot) => {
    const next = (Array.isArray(slot.next_token) ? slot.next_token[0] : slot.next_token) as
      Record<string, unknown> | undefined
    return {
      generated: typeof slot.generated === 'string' ? slot.generated : '',
      ...(typeof next?.n_decoded === 'number' ? { decoded: next.n_decoded } : {}),
    }
  })
}

function requestDump(): ExchangeDump {
  const directory = path.join(appLoggerInstance.pathToLogFiles, LLM_REQUEST_DUMP_DIR)
  pruneDumps(directory)
  return {
    write(name, document) {
      try {
        fs.mkdirSync(directory, { recursive: true })
        fs.writeFileSync(path.join(directory, name), JSON.stringify(document, null, 2))
      } catch {
        // a dump that cannot be written must not affect the request
      }
    },
    renderPrompt,
    tokenize,
    slotGenerations,
  }
}

/** One line per Hermes completion in the llama-server log; full dumps with AIPG_LLM_DIAGNOSTICS=1. */
export function hermesExchangeRecorder() {
  return createExchangeRecorder({
    log: (line) => llamaServerLog.append('[Hermes proxy]', line),
    dump: llmDiagnosticsEnabled() ? requestDump() : undefined,
  })
}
