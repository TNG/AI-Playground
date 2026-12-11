import path from 'node:path'
import { chooseSavePath, downloadsDirectory, revealFileInFolder } from '../adapters/osFileActions'
import { isDeveloperMode } from '../kernel/developerMode'
import { appLoggerInstance } from '../observability/logger'
import type { SessionFile } from '@/types/sessionIpc'
import {
  bugReportFileName,
  readBugReportSession,
  writeSessionBugReport,
  type BugReportDeps,
} from './sessionBugReport'
import { hermesCliRunner, type HermesCli } from './bugReportHermesTranscript'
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
  /** Set only when Hermes is installed. */
  hermesHome?: string | null
  hermesCli?: HermesCli | null
}

function requireDeveloperAccess(): void {
  if (!isDeveloperMode()) throw new Error('Bug Reports require Developer Access.')
}

async function chooseBugReportDestination(file: SessionFile): Promise<string | null> {
  const defaultPath = path.join(downloadsDirectory(), bugReportFileName(file.title, new Date()))
  return chooseSavePath({
    defaultPath,
    filters: [{ name: 'Zip archive', extensions: ['zip'] }],
  })
}

async function bugReportDependencies(options: SaveBugReportOptions): Promise<BugReportDeps> {
  return {
    now: () => new Date(),
    logDirectory: appLoggerInstance.pathToLogFiles,
    comfyuiLogPath: options.comfyuiLogPath ?? null,
    recentLog: appLoggerInstance.recentLog(),
    hermes: options.hermesHome ? { home: options.hermesHome, env: process.env } : null,
    hermesExport: hermesCliRunner(options.hermesCli),
    environment: collectBugReportEnvironment({
      hardwareMode: options.hardwareMode ?? '',
      services: options.services ?? [],
      selectedModelIds: options.selectedModelIds ?? (await selectedModelIdsFromPreferences()),
    }),
  }
}

export async function saveSessionBugReport(
  sessionId: string,
  options: SaveBugReportOptions = {},
): Promise<SaveBugReportResult> {
  requireDeveloperAccess()
  const file = await readBugReportSession(sessionId)
  const destination = await chooseBugReportDestination(file)
  if (!destination) return { path: null }

  const archive = await writeSessionBugReport(
    sessionId,
    destination,
    await bugReportDependencies(options),
    file,
  )
  return { path: archive.path }
}

export function revealSessionBugReport(filePath: string): void {
  requireDeveloperAccess()
  if (path.extname(filePath).toLowerCase() !== '.zip') {
    throw new Error('Not a Bug Report archive.')
  }
  revealFileInFolder(filePath)
}
