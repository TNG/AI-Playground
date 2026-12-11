import fs from 'node:fs/promises'
import path from 'node:path'
import {
  hermesTurnWindows,
  insideTurnWindows,
  localTimeToEpochMs,
  mergeTurnWindows,
  type TurnWindow,
} from './bugReportTurnWindows'

export type HermesLogRecord = {
  localTime: string
  level: string
  sessionTag?: string
  logger: string
  text: string
  raw: string
}

const RECORD_LINE =
  /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3}) ([A-Z]+) (?:\[([^\]\s]+)\] )?([A-Za-z_][\w.-]*): ?(.*)$/

export function parseHermesLog(text: string): HermesLogRecord[] {
  const records: HermesLogRecord[] = []
  const lines = text.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  for (const line of lines) {
    const match = RECORD_LINE.exec(line)
    if (match) {
      const [, localTime, level, sessionTag, logger, message] = match
      records.push({
        localTime,
        level,
        ...(sessionTag ? { sessionTag } : {}),
        logger,
        text: message,
        raw: line,
      })
      continue
    }
    const previous = records.at(-1)
    if (!previous) continue
    previous.text += `\n${line}`
    previous.raw += `\n${line}`
  }
  return records
}

export type HermesSelection = {
  ids: ReadonlySet<string>
  windows: TurnWindow[]
  utcOffsetMinutes: number
}

const RESPONSE_READY_CHAT = /^response ready:.*\bchat=(\S+)/

function sessionOf(record: HermesLogRecord): string | undefined {
  if (record.sessionTag) return record.sessionTag
  if (record.logger !== 'gateway.run') return undefined
  return RESPONSE_READY_CHAT.exec(record.text)?.[1]
}

function isStartupNoise(record: HermesLogRecord): boolean {
  if (record.logger === 'hermes_cli.plugins' || record.logger === 'hermes.security_audit') {
    return true
  }
  return record.logger === 'tools.registry' && record.text.startsWith('check_fn ')
}

export function selectHermesAgentRecords(
  records: HermesLogRecord[],
  selection: HermesSelection,
): HermesLogRecord[] {
  return records.filter((record) => {
    const session = sessionOf(record)
    if (session) return selection.ids.has(session)
    if (isStartupNoise(record)) return false
    return insideTurnWindows(
      selection.windows,
      localTimeToEpochMs(record.localTime, selection.utcOffsetMinutes),
    )
  })
}

export function hermesLogText(records: { raw: string }[]): string {
  return records.length === 0 ? '' : `${records.map((record) => record.raw).join('\n')}\n`
}

export function cutHermesLocalLog(
  text: string,
  windows: TurnWindow[],
  utcOffsetMinutes: number,
): string {
  return hermesLogText(
    parseHermesLog(text).filter((record) =>
      insideTurnWindows(windows, localTimeToEpochMs(record.localTime, utcOffsetMinutes)),
    ),
  )
}

const UTC_STAMP = /^(?:\[[^\]]*\] )?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\b/

export function cutHermesUtcLog(text: string, windows: TurnWindow[]): string {
  const entries: { timeMs: number; raw: string }[] = []
  const lines = text.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  for (const line of lines) {
    const stamp = UTC_STAMP.exec(line)?.[1]
    const previous = entries.at(-1)
    if (stamp) entries.push({ timeMs: Date.parse(stamp), raw: line })
    else if (previous) previous.raw += `\n${line}`
  }
  return hermesLogText(entries.filter((entry) => insideTurnWindows(windows, entry.timeMs)))
}

export type HermesHarnessSession = { id: string; createdAt: number }

export type HermesLogInput = {
  hermesHome: string | null | undefined
  harnessSessions: HermesHarnessSession[]
  utcOffsetMinutes: number
  budgetBytes: number
  /** The Session's Turn Summary windows, unpadded; joined with the Hermes turn spans. */
  turnSummaryWindows?: TurnWindow[]
}

export type HermesLogEntry = { name: string; data: Buffer }

export type HermesLogs = {
  entries: HermesLogEntry[]
  manifest: string[]
  bytes: number
  /** Turn Summary windows joined with the Hermes turn spans, padded and merged. */
  windows: TurnWindow[]
}

const AGENT_LOG = 'agent.log'
const GUI_LOG = 'gui.log'
const CRASH_LOG = 'tui_gateway_crash.log'
const AGENT_LOG_FILE = /^agent\.log(?:\.(\d+))?$/

type CutLog = { name: string; text: string; linesRead: number }

function lineCount(text: string): number {
  if (text.length === 0) return 0
  return text.split(/\r?\n/).length - (/\r?\n$/.test(text) ? 1 : 0)
}

function formatUtcOffset(minutes: number): string {
  const sign = minutes < 0 ? '-' : '+'
  const absolute = Math.abs(minutes)
  const hours = String(Math.floor(absolute / 60)).padStart(2, '0')
  return `UTC${sign}${hours}:${String(absolute % 60).padStart(2, '0')}`
}

async function readOptional(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf8')
  } catch {
    return null
  }
}

async function agentLogNamesNewestFirst(logDirectory: string): Promise<string[] | null> {
  let names: string[]
  try {
    names = await fs.readdir(logDirectory)
  } catch {
    return null
  }
  return names
    .map((name) => ({ name, match: AGENT_LOG_FILE.exec(name) }))
    .filter((file) => file.match)
    .sort((a, b) => Number(a.match![1] ?? 0) - Number(b.match![1] ?? 0))
    .map((file) => file.name)
}

function skipped(reason: string, windows: TurnWindow[]): HermesLogs {
  return { entries: [], manifest: ['', 'Hermes', '------', reason], bytes: 0, windows }
}

function retentionLine(
  records: HermesLogRecord[],
  hasBackups: boolean,
  harnessSessions: HermesHarnessSession[],
  utcOffsetMinutes: number,
): string {
  const firstTurnMs = Math.min(...harnessSessions.map((session) => session.createdAt))
  const oldest = records[0]
  const oldestMs = oldest ? localTimeToEpochMs(oldest.localTime, utcOffsetMinutes) : Infinity
  if (hasBackups && oldestMs > firstTurnMs) {
    return `The Session's first Hermes turn (${new Date(firstTurnMs).toISOString()}) is older than the oldest retained line; earlier turns rotated out.`
  }
  return "The Session's first Hermes turn is within the retained log."
}

function spendBudget(cuts: CutLog[], budgetBytes: number) {
  const entries: HermesLogEntry[] = []
  const lines: string[] = []
  let remaining = budgetBytes
  for (const cut of cuts) {
    const data = Buffer.from(cut.text, 'utf8')
    const kept = `${cut.name}  ${lineCount(cut.text)} of ${cut.linesRead} lines kept`
    if (data.length === 0) {
      lines.push(`${kept} (not written)`)
    } else if (data.length <= remaining) {
      entries.push({ name: cut.name, data })
      remaining -= data.length
      lines.push(`${kept} (${data.length} bytes)`)
    } else if (remaining > 0) {
      entries.push({ name: cut.name, data: data.subarray(data.length - remaining) })
      lines.push(`${kept}, truncated to ${remaining} of ${data.length} bytes (tail kept)`)
      remaining = 0
    } else {
      lines.push(`${kept}, dropped (does not fit the budget)`)
    }
  }
  return { entries, lines, bytes: budgetBytes - remaining }
}

export async function collectHermesLogs(input: HermesLogInput): Promise<HermesLogs> {
  const summaryWindows = input.turnSummaryWindows ?? []
  const onlySummaries = mergeTurnWindows(summaryWindows)
  if (!input.hermesHome) {
    return skipped('Hermes is not installed; no Hermes log included.', onlySummaries)
  }
  if (input.harnessSessions.length === 0) {
    return skipped('This Session has no Hermes turns; no Hermes log included.', onlySummaries)
  }
  const logDirectory = path.join(input.hermesHome, 'logs')
  const agentNames = await agentLogNamesNewestFirst(logDirectory)
  if (agentNames === null) {
    return skipped('Hermes has no log directory; no Hermes log included.', onlySummaries)
  }

  const agentTexts: string[] = []
  for (const name of [...agentNames].reverse()) {
    agentTexts.push((await readOptional(path.join(logDirectory, name))) ?? '')
  }
  const agentText = agentTexts.map((text) => text.replace(/\r?\n$/, '')).join('\n')
  const records = parseHermesLog(agentText)
  const ids = new Set(input.harnessSessions.map((session) => session.id))
  const windows = mergeTurnWindows([
    ...summaryWindows,
    ...hermesTurnWindows(records, ids, input.utcOffsetMinutes),
  ])
  const selected = selectHermesAgentRecords(records, {
    ids,
    windows,
    utcOffsetMinutes: input.utcOffsetMinutes,
  })

  const read = [...agentNames]
  const cuts: CutLog[] = [
    { name: AGENT_LOG, text: hermesLogText(selected), linesRead: lineCount(agentText) },
  ]
  const gui = await readOptional(path.join(logDirectory, GUI_LOG))
  if (gui !== null) {
    read.push(GUI_LOG)
    cuts.push({
      name: GUI_LOG,
      text: cutHermesLocalLog(gui, windows, input.utcOffsetMinutes),
      linesRead: lineCount(gui),
    })
  }
  const crash = await readOptional(path.join(logDirectory, CRASH_LOG))
  if (crash !== null) {
    read.push(CRASH_LOG)
    cuts.push({
      name: CRASH_LOG,
      text: cutHermesUtcLog(crash, windows),
      linesRead: lineCount(crash),
    })
  }

  const spent = spendBudget(cuts, input.budgetBytes)
  return {
    entries: spent.entries,
    bytes: spent.bytes,
    windows,
    manifest: [
      '',
      'Hermes',
      '------',
      `Harness Sessions: ${[...ids].sort().join(', ')}`,
      `Times in ${AGENT_LOG} and ${GUI_LOG} are the reporter's local time with no offset written;`,
      `the reporter's UTC offset is ${formatUtcOffset(input.utcOffsetMinutes)}. ${CRASH_LOG} is UTC.`,
      `Read: ${read.join(', ') || 'nothing'}`,
      ...spent.lines,
      retentionLine(records, agentNames.length > 1, input.harnessSessions, input.utcOffsetMinutes),
    ],
  }
}
