import fs from 'node:fs'
import path from 'node:path'
import { listDailyLogFiles, type AppLogFile } from './appLogFiles'

export const LLAMA_SERVER_LOG_FILE_PATTERN = /^llama-server-(\d{4}-\d{2}-\d{2})\.log$/

const MAX_TOTAL_LLAMA_SERVER_LOG_BYTES = 50 * 1024 * 1024

export type LlamaServerLogDeps = {
  directory: () => string
  fallbackDirectory: () => string | null
  now?: () => Date
}

export type LlamaServerLog = { append: (label: string, line: string) => void }

export function listLlamaServerLogFiles(directory: string): AppLogFile[] | null {
  return listDailyLogFiles(directory, LLAMA_SERVER_LOG_FILE_PATTERN)
}

function pruneOldest(directory: string, keep: string): void {
  const files = (listLlamaServerLogFiles(directory) ?? []).sort((a, b) =>
    a.name.localeCompare(b.name),
  )
  let total = files.reduce((sum, file) => sum + file.size, 0)
  for (const file of files) {
    if (total <= MAX_TOTAL_LLAMA_SERVER_LOG_BYTES || file.name === keep) break
    fs.rmSync(file.path, { force: true })
    total -= file.size
  }
}

function tryAppend(directory: string, fileName: string, text: string): boolean {
  try {
    fs.mkdirSync(directory, { recursive: true })
    const filePath = path.join(directory, fileName)
    const isNewFile = !fs.existsSync(filePath)
    fs.appendFileSync(filePath, text)
    if (isNewFile) pruneOldest(directory, fileName)
    return true
  } catch {
    return false
  }
}

/**
 * Every llama-server line, stamped with UTC, in `llama-server-YYYY-MM-DD.log` beside the app log:
 * slot choice and prompt-cache reuse are info lines, which never reach the app log file.
 */
export function createLlamaServerLog(deps: LlamaServerLogDeps): LlamaServerLog {
  const now = deps.now ?? (() => new Date())
  return {
    append(label, line) {
      try {
        const stamp = now().toISOString()
        const fileName = `llama-server-${stamp.slice(0, 10)}.log`
        const text = `${stamp}|${label}|${line}\r\n`
        const primary = deps.directory()
        if (tryAppend(primary, fileName, text)) return
        const fallback = deps.fallbackDirectory()
        if (fallback && fallback !== primary) tryAppend(fallback, fileName, text)
      } catch {
        // Logging must never break a model server's output handling.
      }
    },
  }
}
