export type TurnWindow = { startMs: number; endMs: number }

export const TURN_WINDOW_PADDING_MS = 5_000

const LOCAL_TIME = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}),(\d{3})$/

export function localTimeToEpochMs(localTime: string, utcOffsetMinutes: number): number {
  const match = LOCAL_TIME.exec(localTime)
  if (!match) return Number.NaN
  const [year, month, day, hour, minute, second, ms] = match.slice(1).map(Number)
  return Date.UTC(year, month - 1, day, hour, minute, second, ms) - utcOffsetMinutes * 60 * 1000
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
