import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'
import type { AppLogFile } from '../observability/appLogFiles'
import { cappedLogBudget, tailOf, type LogBudget } from './bugReportLogBudget'
import type { TextMapper } from './bugReportText'

export const LLAMA_SERVER_REPORT_NAME = 'llama-server.log'
export const LLAMA_SERVER_LOG_CAP_BYTES = 8 * 1024 * 1024

export type LlamaServerLogInput = {
  files: AppLogFile[]
  startMs: number
  endMs: number
  budget: LogBudget
  scrubHome: TextMapper
}

export type LlamaServerReportLog = { data: Buffer | null; manifest: string[] }

function lineTimeMs(line: string): number {
  const bar = line.indexOf('|')
  return bar > 0 ? Date.parse(line.slice(0, bar)) : Number.NaN
}

async function linesWithin(file: AppLogFile, startMs: number, endMs: number): Promise<string[]> {
  const kept: string[] = []
  const stream = createReadStream(file.path, { encoding: 'utf8' })
  try {
    for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
      const timeMs = lineTimeMs(line)
      if (timeMs >= startMs && timeMs <= endMs) kept.push(line)
    }
  } catch {
    // A file locked or rotated partway through still gives the lines read before.
  } finally {
    stream.destroy()
  }
  return kept
}

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** The llama-server lines written during the Session's lifetime, as one file. */
export async function collectLlamaServerLog(
  input: LlamaServerLogInput,
): Promise<LlamaServerReportLog> {
  const { startMs, endMs } = input
  const header = ['', 'llama-server', '------------']
  const files = input.files
    .filter((file) => file.day >= utcDay(startMs) && file.day <= utcDay(endMs))
    .sort((a, b) => a.name.localeCompare(b.name))
  if (files.length === 0) {
    return { data: null, manifest: [...header, 'No llama-server log overlaps the Session.'] }
  }

  const lines: string[] = []
  for (const file of files) lines.push(...(await linesWithin(file, startMs, endMs)))
  const read = `Read: ${files.map((file) => file.name).join(', ')}`
  if (lines.length === 0) {
    return {
      data: null,
      manifest: [
        ...header,
        read,
        `No line falls inside the Session; ${LLAMA_SERVER_REPORT_NAME} not written.`,
      ],
    }
  }

  const data = Buffer.from(input.scrubHome(`${lines.join('\n')}\n`), 'utf8')
  const allotment = cappedLogBudget(input.budget, LLAMA_SERVER_LOG_CAP_BYTES).take(data.length)
  const status =
    allotment.kind === 'included'
      ? `${lines.length} lines kept (${data.length} bytes)`
      : allotment.kind === 'truncated'
        ? `${lines.length} lines, truncated to ${allotment.kept} of ${data.length} bytes (tail kept)`
        : 'dropped (does not fit the budget)'
  return {
    data: tailOf(data, allotment),
    manifest: [...header, read, `${LLAMA_SERVER_REPORT_NAME}  ${status}`],
  }
}

export { LLM_REQUEST_DUMP_DIR } from '../observability/llmDiagnostics'
export const LLM_REQUEST_DUMP_CAP_BYTES = 10 * 1024 * 1024
const DUMP_NAME = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-\d+\.json$/

export type LlmRequestDumps = { entries: { name: string; data: Buffer }[]; manifest: string[] }

function dumpTimeMs(name: string): number {
  const match = DUMP_NAME.exec(name)
  return match ? Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z`) : NaN
}

/** The diagnostics run's request dumps written during the Session, newest kept first. */
export async function collectLlmRequestDumps(input: {
  directory: string
  startMs: number
  endMs: number
  budget: LogBudget
  scrubHome: TextMapper
}): Promise<LlmRequestDumps> {
  const header = ['', 'LLM request dumps', '-----------------']
  let names: string[]
  try {
    names = await fs.readdir(input.directory)
  } catch {
    return { entries: [], manifest: [] }
  }
  const inSession = names
    .filter((name) => {
      const timeMs = dumpTimeMs(name)
      return timeMs >= input.startMs && timeMs <= input.endMs
    })
    .sort()
  if (inSession.length === 0) return { entries: [], manifest: [] }

  const budget = cappedLogBudget(input.budget, LLM_REQUEST_DUMP_CAP_BYTES)
  const kept: { name: string; data: Buffer }[] = []
  for (const name of [...inSession].reverse()) {
    const text = await fs.readFile(path.join(input.directory, name), 'utf8').catch(() => null)
    if (text === null) continue
    const data = Buffer.from(input.scrubHome(text), 'utf8')
    if (budget.take(data.length, { truncate: false }).kind !== 'included') break
    kept.push({ name, data })
  }
  kept.reverse()
  return {
    entries: kept,
    manifest: [
      ...header,
      `${kept.length} of ${inSession.length} dumps kept${
        kept.length < inSession.length ? ' (newest first, the rest did not fit the budget)' : ''
      }`,
    ],
  }
}
