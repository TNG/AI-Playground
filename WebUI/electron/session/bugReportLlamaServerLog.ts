import { createReadStream } from 'node:fs'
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
