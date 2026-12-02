import path from 'node:path'
import { chooseSavePath, downloadsDirectory } from '../adapters/osFileActions'
import { isDeveloperMode } from '../kernel/developerMode'
import { appLoggerInstance } from '../observability/logger'
import { readSessionFile } from '../persist/sessionFiles'
import { getUserDataDir } from '../persist/userDataPaths'
import { bugReportFileName, writeSessionBugReport } from './sessionBugReport'
import {
  collectBugReportEnvironment,
  selectedModelIdsFromPreferences,
} from './sessionBugReportEnvironment'

export type SaveBugReportResult = { path: string | null }
export type SaveBugReportOptions = {
  comfyuiLogPath?: string | null
  hardwareMode?: string
  services?: ApiServiceInformation[]
  selectedModelIds?: string[]
}

/** Developer-gated; `path` is null when the user cancels the OS save dialog. */
export async function saveSessionBugReport(
  sessionId: string,
  options: SaveBugReportOptions = {},
): Promise<SaveBugReportResult> {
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

  const environment = collectBugReportEnvironment({
    hardwareMode: options.hardwareMode ?? '',
    services: options.services ?? [],
    selectedModelIds: options.selectedModelIds ?? (await selectedModelIdsFromPreferences()),
  })
  const archive = await writeSessionBugReport(sessionId, destination, {
    now: () => new Date(),
    logDirectory: appLoggerInstance.pathToLogFiles,
    fallbackLogDirectory: getUserDataDir(),
    comfyuiLogPath: options.comfyuiLogPath ?? null,
    environment,
  })
  return { path: archive.path }
}
