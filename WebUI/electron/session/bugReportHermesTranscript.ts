import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { AgentSessionRecordWire } from '@/types/agentSessionIpc'
import { readAgentSessionRecord } from '../persist/agentSessionFiles'
import { stripInlineMedia } from './bugReportInlineMedia'

export type HermesCliRunner = (args: string[], signal: AbortSignal) => Promise<void>

export type HermesCli = { bin: string; env: NodeJS.ProcessEnv; cwd: string }

export type HermesTranscriptOptions = { homeDirectory?: string; timeoutMs?: number }

export type HermesTranscripts = {
  hermesIds: string[]
  installed: boolean
  entries: { entry: string; data: Buffer }[]
  included: { id: string; continuations: string[] }[]
  failed: { id: string; reason: string }[]
}

export const HERMES_TRANSCRIPT_DIR = 'session/hermes'
const HOME_PLACEHOLDER = '~'
const NOT_FOUND = /^No session '/m
export const HERMES_EXPORT_TIMEOUT_MS = 30_000
const TIMED_OUT = Symbol('timed out')
const COMPRESSION = 'compression'

function homeFree(text: string, home: string): string {
  return home ? text.split(home).join(HOME_PLACEHOLDER) : text
}

function withoutHome(value: unknown, home: string): unknown {
  if (typeof value === 'string') return homeFree(value, home)
  if (Array.isArray(value)) return value.map((child) => withoutHome(child, home))
  if (value && typeof value === 'object') {
    const scrubbed: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value)) scrubbed[key] = withoutHome(child, home)
    return scrubbed
  }
  return value
}

function failureReason(error: unknown, home: string): string {
  const message = error instanceof Error ? error.message : String(error)
  if (NOT_FOUND.test(message)) return 'not found in Hermes'
  const firstLine = message.split('\n').find((line) => line.trim()) ?? 'unknown error'
  return `export failed: ${homeFree(firstLine.trim(), home)}`
}

async function runWithTimeout(
  run: HermesCliRunner,
  args: string[],
  timeoutMs: number,
): Promise<typeof TIMED_OUT | void> {
  const controller = new AbortController()
  let timer: NodeJS.Timeout | undefined
  const expired = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve(TIMED_OUT)
    }, timeoutMs)
  })
  try {
    return await Promise.race([run(args, controller.signal), expired])
  } finally {
    clearTimeout(timer)
  }
}

type ExportContext = {
  run: HermesCliRunner
  directory: string
  home: string
  timeoutMs: number
}

type Step<T> = { ok: true; value: T } | { ok: false; reason: string }

async function runStep<T>(
  context: ExportContext,
  args: string[],
  read: () => Promise<T>,
): Promise<Step<T>> {
  try {
    if ((await runWithTimeout(context.run, args, context.timeoutMs)) === TIMED_OUT) {
      return { ok: false, reason: `timed out after ${context.timeoutMs / 1000} s` }
    }
    return { ok: true, value: await read() }
  } catch (error) {
    return { ok: false, reason: failureReason(error, context.home) }
  }
}

function jsonLines(text: string): Record<string, unknown>[] {
  return text
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Record<string, unknown>)
}

function exportSession(context: ExportContext, id: string) {
  const file = path.join(context.directory, `${id}.jsonl`)
  const args = ['sessions', 'export', file, '--format', 'jsonl', '--session-id', id, '--redact']
  return runStep(context, args, async () => {
    const text = await fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      throw error.code === 'ENOENT' ? new Error(`No session '${id}'`) : error
    })
    return jsonLines(text)
  })
}

// The jsonl export holds one row only; the md export's manifest names the whole compression lineage.
function lineageOf(context: ExportContext, id: string) {
  const directory = path.join(context.directory, `lineage-${id}`)
  const args = [
    'sessions',
    'export',
    directory,
    '--format',
    'md',
    '--lineage',
    'logical',
    '--session-id',
    id,
    '--redact',
  ]
  return runStep(context, args, async () => {
    const manifest = jsonLines(await fs.readFile(path.join(directory, 'manifest.jsonl'), 'utf8'))
    const ids = manifest.at(-1)?.lineage_session_ids
    return Array.isArray(ids)
      ? ids.filter((value): value is string => typeof value === 'string')
      : []
  })
}

function wasCompressed(sessions: Record<string, unknown>[]): boolean {
  return sessions.some((session) => session.end_reason === COMPRESSION)
}

export async function collectHermesTranscripts(
  ids: string[],
  run: HermesCliRunner,
  options: HermesTranscriptOptions = {},
): Promise<HermesTranscripts> {
  const home = options.homeDirectory ?? os.homedir()
  const result: HermesTranscripts = {
    hermesIds: ids,
    installed: true,
    entries: [],
    included: [],
    failed: [],
  }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'aipg-hermes-export-'))
  const context: ExportContext = {
    run,
    directory,
    home,
    timeoutMs: options.timeoutMs ?? HERMES_EXPORT_TIMEOUT_MS,
  }
  const add = (id: string, sessions: Record<string, unknown>[]) => {
    const lines = sessions.map((session) =>
      JSON.stringify(withoutHome(stripInlineMedia(session), home)),
    )
    result.entries.push({
      entry: `${HERMES_TRANSCRIPT_DIR}/${id}.jsonl`,
      data: Buffer.from(`${lines.join('\n')}\n`, 'utf8'),
    })
  }
  try {
    for (const id of ids) {
      const root = await exportSession(context, id)
      if (!root.ok) {
        result.failed.push({ id, reason: root.reason })
        continue
      }
      add(id, root.value)
      const continuations: string[] = []
      result.included.push({ id, continuations })
      if (!wasCompressed(root.value)) continue

      const lineage = await lineageOf(context, id)
      if (!lineage.ok) {
        result.failed.push({ id, reason: `continuations not listed: ${lineage.reason}` })
        continue
      }
      for (const continuation of lineage.value.filter((other) => other !== id)) {
        const exported = await exportSession(context, continuation)
        if (!exported.ok) {
          result.failed.push({ id: continuation, reason: exported.reason })
          continue
        }
        add(continuation, exported.value)
        continuations.push(continuation)
      }
    }
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
  return result
}

export function hermesCliRunner(cli: HermesCli | null | undefined): HermesCliRunner | null {
  if (!cli || !existsSync(cli.bin)) return null
  return (args, signal) =>
    new Promise((resolve, reject) => {
      execFile(
        cli.bin,
        args,
        { env: cli.env, cwd: cli.cwd, signal, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (!error) return resolve()
          reject(new Error(`${stdout}\n${stderr}`.trim() || error.message))
        },
      )
    })
}

export function isHermesHarnessRecord(record: AgentSessionRecordWire | null): boolean {
  return record?.settings?.harness === 'hermes'
}

export async function hermesHarnessIds(
  ids: string[],
  readRecord: (id: string) => Promise<AgentSessionRecordWire | null> = readAgentSessionRecord,
): Promise<string[]> {
  const records = await Promise.all(ids.map(readRecord))
  return ids.filter((_id, index) => isHermesHarnessRecord(records[index]))
}

export async function collectSessionHermesTranscripts(
  harnessIds: string[],
  run: HermesCliRunner | null | undefined,
  options: HermesTranscriptOptions = {},
): Promise<HermesTranscripts> {
  const hermesIds = await hermesHarnessIds(harnessIds)
  if (hermesIds.length === 0 || !run) {
    return { hermesIds, installed: Boolean(run), entries: [], included: [], failed: [] }
  }
  return collectHermesTranscripts(hermesIds, run, options)
}

export function hermesTranscriptReadme(transcripts: HermesTranscripts): string[] {
  const lines = ['', 'Hermes Transcripts', '------------------']
  if (transcripts.hermesIds.length === 0) {
    lines.push('No Hermes harness sessions.')
    return lines
  }
  if (!transcripts.installed) {
    lines.push('Hermes is not installed; no transcripts were exported.')
    return lines
  }
  if (transcripts.included.length > 0) {
    lines.push('Included:')
    for (const { id, continuations } of transcripts.included) {
      lines.push(`  ${id}`)
      for (const continuation of continuations) lines.push(`    continued as ${continuation}`)
    }
  }
  if (transcripts.failed.length > 0) {
    lines.push('Not exported:')
    for (const { id, reason } of transcripts.failed) lines.push(`  ${id} (${reason})`)
  }
  return lines
}
