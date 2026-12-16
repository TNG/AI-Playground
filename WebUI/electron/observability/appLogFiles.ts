import fs from 'node:fs'
import path from 'node:path'

export const LOG_DIRECTORY_ENV = 'AIPG_LOG_DIRECTORY'

export const APP_LOG_FILE_PATTERN = /^aip-(\d{4}-\d{2}-\d{2})\.log$/

export type AppLogFile = { name: string; day: string; path: string; size: number }

/** The `aip-YYYY-MM-DD.log` files in a directory; null when the directory cannot be read. */
export function listAppLogFiles(directory: string): AppLogFile[] | null {
  return listDailyLogFiles(directory, APP_LOG_FILE_PATTERN)
}

/** Files whose name matches `pattern`, its first group being the UTC day; null when unreadable. */
export function listDailyLogFiles(directory: string, pattern: RegExp): AppLogFile[] | null {
  let names: string[]
  try {
    names = fs.readdirSync(directory)
  } catch {
    return null
  }
  const files: AppLogFile[] = []
  for (const name of names) {
    const match = pattern.exec(name)
    if (!match) continue
    const filePath = path.join(directory, name)
    try {
      const stat = fs.statSync(filePath)
      if (!stat.isFile()) continue
      files.push({ name, day: match[1], path: filePath, size: stat.size })
    } catch {
      /* unreadable entry: an absent day */
    }
  }
  return files
}
