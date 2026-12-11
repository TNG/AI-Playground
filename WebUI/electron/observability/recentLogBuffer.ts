export type RecentLogLevel = 'debug' | 'info' | 'warn' | 'error'

export type RecentLogEntry = {
  /** UTC ISO time. */
  time: string
  level: RecentLogLevel
  source: string
  message: string
}

export type RecentLogSnapshot = {
  entries: RecentLogEntry[]
  /** True once the buffer has dropped its oldest entries to stay under the cap. */
  dropped: boolean
}

export type RecentLogBuffer = {
  append: (entry: RecentLogEntry) => void
  snapshot: () => RecentLogSnapshot
}

export const RECENT_LOG_CAP_BYTES = 2 * 1024 * 1024

function entryBytes(entry: RecentLogEntry): number {
  return (
    entry.time.length +
    entry.level.length +
    Buffer.byteLength(entry.source) +
    Buffer.byteLength(entry.message)
  )
}

export function createRecentLogBuffer(capBytes = RECENT_LOG_CAP_BYTES): RecentLogBuffer {
  let entries: { entry: RecentLogEntry; bytes: number }[] = []
  let head = 0
  let bytes = 0
  let dropped = false

  return {
    append(entry) {
      const size = entryBytes(entry)
      entries.push({ entry, bytes: size })
      bytes += size
      while (bytes > capBytes && entries.length - head > 1) {
        bytes -= entries[head].bytes
        head++
        dropped = true
      }
      if (head > 1024 && head * 2 > entries.length) {
        entries = entries.slice(head)
        head = 0
      }
    },
    snapshot() {
      return { entries: entries.slice(head).map((kept) => kept.entry), dropped }
    },
  }
}
