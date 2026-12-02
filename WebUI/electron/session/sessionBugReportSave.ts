import path from 'node:path'
import { chooseSavePath, downloadsDirectory } from '../adapters/osFileActions'
import { isDeveloperMode } from '../kernel/developerMode'
import { readSessionFile } from '../persist/sessionFiles'
import { bugReportFileName, writeSessionBugReport } from './sessionBugReport'

export type SaveBugReportResult = { path: string | null }

/** Developer-gated; `path` is null when the user cancels the OS save dialog. */
export async function saveSessionBugReport(sessionId: string): Promise<SaveBugReportResult> {
  if (!isDeveloperMode()) throw new Error('Bug Reports require Developer Access.')
  const read = await readSessionFile(sessionId)
  if (read.status !== 'ok') throw new Error(`The Session ${sessionId} could not be read.`)

  const defaultPath = path.join(
    downloadsDirectory(),
    bugReportFileName(read.file.title, new Date()),
  )
  const destination = await chooseSavePath({
    defaultPath,
    filters: [{ name: 'Zip archive', extensions: ['zip'] }],
  })
  if (!destination) return { path: null }

  const archive = await writeSessionBugReport(sessionId, destination, { now: () => new Date() })
  return { path: archive.path }
}
