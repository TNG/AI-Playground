import { appLoggerInstance } from '../../observability/logger.ts'

/** The app log source of each "Open Hermes" step; Bug Reports read these lines back. */
export const HERMES_OPEN_LOG_SOURCE = 'hermes-open'

export type HermesOpenStep = (message: string, level?: 'info' | 'warn') => void

/** Hides the launch link's one-use ticket and any token wherever a URL shows up in a log line. */
export function redactHermesSecrets(text: string): string {
  return text.replace(/([#?&](?:ticket|token)=)[^&\s#"')]*/gi, '$1<redacted>')
}

export const HERMES_OPEN_STARTED = 'started'

const OPEN_MESSAGE = /^Open Hermes \[([^\]]+)\]: /

/** Steps of one open, written to the log file even after the window is up. */
export function hermesOpenLog(harnessSessionId: string | undefined): HermesOpenStep {
  const tag = harnessSessionId ?? 'no Session'
  return (message, level = 'info') =>
    appLoggerInstance[level](
      `Open Hermes [${tag}]: ${redactHermesSecrets(message)}`,
      HERMES_OPEN_LOG_SOURCE,
      true,
    )
}

export type HermesOpenLine = { timeMs: number; harnessSessionId: string; step: string }

/** An app log entry's open step, by its source and message. */
export function hermesOpenEntry(entry: {
  time: string
  source: string
  message: string
}): HermesOpenLine | null {
  if (entry.source !== HERMES_OPEN_LOG_SOURCE) return null
  const match = OPEN_MESSAGE.exec(entry.message)
  const timeMs = Date.parse(entry.time)
  if (!match || Number.isNaN(timeMs)) return null
  return {
    timeMs,
    harnessSessionId: match[1],
    step: entry.message.slice(match[0].length).trimEnd(),
  }
}

/** An app log file line (`<utc-iso>|<source>|<message>`) as an open step. */
export function hermesOpenLogLine(line: string): HermesOpenLine | null {
  const [time, source, ...message] = line.split('|')
  return message.length > 0 ? hermesOpenEntry({ time, source, message: message.join('|') }) : null
}
