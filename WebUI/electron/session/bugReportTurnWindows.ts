import type { HermesLogRecord } from './bugReportHermesLog'

export type TurnWindow = { startMs: number; endMs: number }

export const TURN_WINDOW_PADDING_MS = 5_000

const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}),(\d{3})$/

export function localTimeToEpochMs(localTime: string, utcOffsetMinutes: number): number {
  const match = LOCAL_TIME.exec(localTime)
  if (!match) return Number.NaN
  const [year, month, day, hour, minute, second, ms] = match.slice(1).map(Number)
  return Date.UTC(year, month - 1, day, hour, minute, second, ms) - utcOffsetMinutes * 60 * 1000
}

function isTurnStart(record: HermesLogRecord): boolean {
  return record.logger === 'agent.turn_context' && record.text.startsWith('conversation turn:')
}

function isTurnEnd(record: HermesLogRecord): boolean {
  return record.logger === 'agent.conversation_loop' && record.text.startsWith('Turn ended')
}

export function hermesTurnWindows(
  records: HermesLogRecord[],
  ids: ReadonlySet<string>,
  utcOffsetMinutes: number,
): TurnWindow[] {
  const windows: TurnWindow[] = []
  const open = new Map<string, number>()
  for (const record of records) {
    const tag = record.sessionTag
    if (!tag || !ids.has(tag)) continue
    const timeMs = localTimeToEpochMs(record.localTime, utcOffsetMinutes)
    if (isTurnStart(record)) {
      const started = open.get(tag)
      if (started !== undefined) windows.push({ startMs: started, endMs: timeMs })
      open.set(tag, timeMs)
    } else if (isTurnEnd(record)) {
      const started = open.get(tag)
      if (started === undefined) continue
      windows.push({ startMs: started, endMs: timeMs })
      open.delete(tag)
    }
  }
  const last = records.at(-1)
  if (last) {
    const endOfLog = localTimeToEpochMs(last.localTime, utcOffsetMinutes)
    for (const started of open.values()) windows.push({ startMs: started, endMs: endOfLog })
  }
  return windows.sort((a, b) => a.startMs - b.startMs)
}

export function mergeTurnWindows(
  windows: TurnWindow[],
  paddingMs = TURN_WINDOW_PADDING_MS,
): TurnWindow[] {
  const padded = windows
    .map((window) => ({ startMs: window.startMs - paddingMs, endMs: window.endMs + paddingMs }))
    .sort((a, b) => a.startMs - b.startMs)
  const merged: TurnWindow[] = []
  for (const window of padded) {
    const previous = merged.at(-1)
    if (previous && window.startMs <= previous.endMs) {
      previous.endMs = Math.max(previous.endMs, window.endMs)
    } else {
      merged.push({ ...window })
    }
  }
  return merged
}

export function insideTurnWindows(windows: TurnWindow[], timeMs: number): boolean {
  return windows.some((window) => timeMs >= window.startMs && timeMs <= window.endMs)
}
