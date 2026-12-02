import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import AdmZip from 'adm-zip'
import type { SessionFile } from '@/types/sessionIpc'
import { readAgentSessionRecord } from '../persist/agentSessionFiles'
import { readHistoryFile, readSessionFile, readSessionFileText } from '../persist/sessionFiles'

/**
 * The Bug Report archive: one zip with the Session's record and history ledger
 * exactly as stored, the app logs that overlap its lifetime, and a README. It
 * only reads the Session, so collecting a report can never change its state
 * (ADR-0006 keeps media out).
 */

export type BugReportEnvironment = {
  app: { version: string; commit: string }
  platform: string
  arch: string
  osRelease: string
  hardwareMode: string
  device: { id: string; name: string } | null
  backendVersions: Record<string, string>
  selectedModelIds: string[]
}

export type BugReportDeps = {
  now: () => Date
  logDirectory: string
  fallbackLogDirectory?: string
  comfyuiLogPath?: string | null
  environment?: BugReportEnvironment
}

export type BugReportArchive = {
  path: string
  entries: string[]
  title: string
}

const README_ENTRY = 'README.txt'
const ENVIRONMENT_ENTRY = 'environment.json'
const SESSION_ENTRY = 'session/session.json'
const HISTORY_ENTRY = 'session/session-history.jsonl'
const HARNESS_DIR = 'session/harness'
const LOGS_DIR = 'logs'
const MANIFEST_ENTRY = 'logs/manifest.txt'

const MAX_TITLE_LENGTH = 80
const LOG_BUDGET_BYTES = 25 * 1024 * 1024
const LOG_FILE_PATTERN = /^aip-(\d{4}-\d{2}-\d{2})\.log$/
const DAY_MS = 24 * 60 * 60 * 1000

type AppLogFile = { name: string; day: string; path: string; size: number }

type IncludedDay = { day: string; kind: 'included'; name: string; size: number; path: string }
type TruncatedDay = {
  day: string
  kind: 'truncated'
  name: string
  size: number
  kept: number
  path: string
}
type DroppedDay = { day: string; kind: 'dropped'; name: string; size: number }
type AbsentDay = { day: string; kind: 'absent' }
type LogDay = IncludedDay | TruncatedDay | DroppedDay | AbsentDay

type ComfyLog =
  | { kind: 'included'; name: string; size: number }
  | { kind: 'absent'; name: string; reason: string }

type ZipEntry = { entry: string; data: Buffer }

type HarnessRecords = {
  entries: ZipEntry[]
  included: string[]
  missing: string[]
}

const EMPTY_ENVIRONMENT: BugReportEnvironment = {
  app: { version: '', commit: '' },
  platform: '',
  arch: '',
  osRelease: '',
  hardwareMode: '',
  device: null,
  backendVersions: {},
  selectedModelIds: [],
}

function redactHome(value: string): string {
  const home = os.homedir()
  return home ? value.split(home).join('~') : value
}

function environmentFor(
  file: SessionFile,
  snapshot: BugReportEnvironment | undefined,
): BugReportEnvironment & { presets: string[] } {
  const source = snapshot ?? EMPTY_ENVIRONMENT
  const backendVersions: Record<string, string> = {}
  for (const [backend, version] of Object.entries(source.backendVersions)) {
    backendVersions[redactHome(backend)] = redactHome(version)
  }
  return {
    app: {
      version: redactHome(source.app.version),
      commit: redactHome(source.app.commit),
    },
    platform: redactHome(source.platform),
    arch: redactHome(source.arch),
    osRelease: redactHome(source.osRelease),
    hardwareMode: redactHome(source.hardwareMode),
    device: source.device
      ? { id: redactHome(source.device.id), name: redactHome(source.device.name) }
      : null,
    backendVersions,
    selectedModelIds: source.selectedModelIds.map(redactHome),
    presets: file.presetsUsed.map(redactHome),
  }
}

function harnessIds(file: SessionFile): string[] {
  return [
    ...new Set([
      ...Object.values(file.harnessSessions),
      ...file.retiredHarnessSessions,
      ...file.taskRunHarnessSessions,
    ]),
  ]
    .filter((id) => id.length > 0)
    .sort()
}

async function collectHarnessRecords(file: SessionFile): Promise<HarnessRecords> {
  const entries: ZipEntry[] = []
  const included: string[] = []
  const missing: string[] = []
  for (const id of harnessIds(file)) {
    const record = await readAgentSessionRecord(id)
    if (!record) {
      missing.push(id)
      continue
    }
    included.push(id)
    entries.push({
      entry: `${HARNESS_DIR}/${id}.json`,
      data: Buffer.from(`${JSON.stringify(record, null, 2)}\n`, 'utf8'),
    })
  }
  return { entries, included, missing }
}

/** A filename-safe Session title; `session` when nothing usable is left. */
export function sanitizeBugReportTitle(title: string): string {
  const sanitised = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\-]+/, '')
    .slice(0, MAX_TITLE_LENGTH)
    .replace(/[.\-]+$/, '')
  return sanitised || 'session'
}

export function bugReportFileName(title: string, now: Date): string {
  return `bug-report-${sanitizeBugReportTitle(title)}-${now.toISOString().slice(0, 10)}.zip`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function daysBetween(startDay: string, endDay: string): string[] {
  const days: string[] = []
  const end = Date.parse(`${endDay}T00:00:00.000Z`)
  for (let time = Date.parse(`${startDay}T00:00:00.000Z`); time <= end; time += DAY_MS) {
    days.push(new Date(time).toISOString().slice(0, 10))
  }
  return days
}

async function listAppLogs(directory: string): Promise<AppLogFile[] | null> {
  let names: string[]
  try {
    names = await fs.readdir(directory)
  } catch {
    return null
  }
  const files: AppLogFile[] = []
  for (const name of names) {
    const match = LOG_FILE_PATTERN.exec(name)
    if (!match) continue
    const filePath = path.join(directory, name)
    try {
      const stat = await fs.stat(filePath)
      if (!stat.isFile()) continue
      files.push({ name, day: match[1], path: filePath, size: stat.size })
    } catch {
      /* unreadable entry: skip it, as an absent day */
    }
  }
  return files
}

async function chooseAppLogs(deps: BugReportDeps): Promise<AppLogFile[]> {
  const primary = await listAppLogs(deps.logDirectory)
  if (primary && primary.length > 0) return primary
  if (deps.fallbackLogDirectory && deps.fallbackLogDirectory !== deps.logDirectory) {
    const fallback = await listAppLogs(deps.fallbackLogDirectory)
    if (fallback && fallback.length > 0) return fallback
  }
  return primary ?? []
}

function selectLogDays(files: AppLogFile[], createdAtMs: number, now: Date): LogDay[] {
  const startDay = utcDay(new Date(createdAtMs))
  const endDay = utcDay(now)
  const byDay = new Map(
    files
      .filter((file) => file.day >= startDay && file.day <= endDay)
      .map((file) => [file.day, file]),
  )

  const days: LogDay[] = []
  let remaining = LOG_BUDGET_BYTES
  let firstExisting = true
  let dropping = false

  for (const day of daysBetween(startDay, endDay).reverse()) {
    const file = byDay.get(day)
    if (!file) {
      days.push({ day, kind: 'absent' })
      continue
    }
    if (!dropping && file.size <= remaining) {
      days.push({ ...file, kind: 'included' })
      remaining -= file.size
      firstExisting = false
    } else if (!dropping && firstExisting) {
      days.push({ ...file, kind: 'truncated', kept: remaining })
      remaining = 0
      firstExisting = false
      dropping = true
    } else {
      dropping = true
      days.push({ day, kind: 'dropped', name: file.name, size: file.size })
    }
  }
  return days
}

async function readTail(filePath: string, bytes: number): Promise<Buffer> {
  const handle = await fs.open(filePath, 'r')
  try {
    const { size } = await handle.stat()
    const start = Math.max(0, size - bytes)
    const length = size - start
    const data = Buffer.alloc(length)
    await handle.read(data, 0, length, start)
    return data
  } finally {
    await handle.close()
  }
}

async function collectComfyLog(
  logPath: string | null | undefined,
  createdAtMs: number,
): Promise<{ entry?: ZipEntry; status: ComfyLog } | null> {
  if (!logPath) return null
  const name = path.basename(logPath)
  try {
    const stat = await fs.stat(logPath)
    if (!stat.isFile()) return { status: { kind: 'absent', name, reason: 'not a file' } }
    if (stat.mtimeMs < createdAtMs) {
      return { status: { kind: 'absent', name, reason: 'outside the Session lifetime' } }
    }
    const data = await fs.readFile(logPath)
    return {
      entry: { entry: `${LOGS_DIR}/${name}`, data },
      status: { kind: 'included', name, size: data.length },
    }
  } catch {
    return { status: { kind: 'absent', name, reason: 'not found' } }
  }
}

function manifestFor(days: LogDay[], comfy: ComfyLog | null, startDay: string, endDay: string) {
  const lines = [
    'AI Playground Bug Report - logs',
    '===============================',
    `Window: ${startDay} .. ${endDay} (UTC)`,
    `Budget: ${formatBytes(LOG_BUDGET_BYTES)} of source bytes, newest days first.`,
    '',
  ]
  for (const day of days) {
    if (day.kind === 'included') {
      lines.push(`${day.day}  included   ${day.name} (${formatBytes(day.size)})`)
    } else if (day.kind === 'truncated') {
      lines.push(
        `${day.day}  truncated  ${day.name} (${formatBytes(day.kept)} of ${formatBytes(
          day.size,
        )}, tail kept)`,
      )
    } else if (day.kind === 'dropped') {
      lines.push(`${day.day}  dropped    ${day.name} (does not fit the budget)`)
    } else {
      lines.push(`${day.day}  absent`)
    }
  }
  if (comfy) {
    lines.push('', 'ComfyUI', '-------')
    lines.push(
      comfy.kind === 'included'
        ? `${comfy.name}  included (${formatBytes(comfy.size)})`
        : `${comfy.name}  absent (${comfy.reason})`,
    )
  }
  return `${lines.join('\n')}\n`
}

async function collectLogs(
  deps: BugReportDeps,
  createdAtMs: number,
): Promise<{ entries: ZipEntry[]; manifest: string }> {
  const now = deps.now()
  const startDay = utcDay(new Date(createdAtMs))
  const endDay = utcDay(now)
  const days = selectLogDays(await chooseAppLogs(deps), createdAtMs, now)

  const entries: ZipEntry[] = []
  for (const day of days) {
    if (day.kind === 'included') {
      entries.push({ entry: `${LOGS_DIR}/${day.name}`, data: await fs.readFile(day.path) })
    } else if (day.kind === 'truncated') {
      entries.push({ entry: `${LOGS_DIR}/${day.name}`, data: await readTail(day.path, day.kept) })
    }
  }

  const comfy = await collectComfyLog(deps.comfyuiLogPath, createdAtMs)
  if (comfy?.entry) entries.push(comfy.entry)

  return {
    entries,
    manifest: manifestFor(days, comfy?.status ?? null, startDay, endDay),
  }
}

function harnessReadme(harness: HarnessRecords): string[] {
  const lines = ['', 'Harness Sessions', '----------------']
  if (harness.included.length === 0 && harness.missing.length === 0) {
    lines.push('None referenced.')
    return lines
  }
  if (harness.included.length > 0) {
    lines.push('Included:')
    for (const id of harness.included) lines.push(`  ${id}`)
  }
  if (harness.missing.length > 0) {
    lines.push('Missing (record not found):')
    for (const id of harness.missing) lines.push(`  ${id}`)
  }
  return lines
}

function readmeFor(file: SessionFile, now: Date, harness: HarnessRecords): string {
  return (
    [
      'AI Playground Bug Report',
      '========================',
      '',
      `Session: ${file.title || 'Untitled Session'}`,
      `Session id: ${file.id}`,
      `Created: ${new Date(file.createdAt).toISOString()}`,
      `Generated: ${now.toISOString()}`,
      '',
      'Contents',
      '--------',
      `${SESSION_ENTRY} - the Session record, unmodified.`,
      `${HISTORY_ENTRY} - the Session history ledger, unmodified.`,
      `${HARNESS_DIR}/<harness-session-id>.json - each Harness Session record the Session references`,
      '  (current, retired and Task Run), as stored.',
      `${ENVIRONMENT_ENTRY} - app and machine summary: version and commit, platform, Hardware Mode,`,
      "  selected device, backend versions, selected model ids and the Session's used presets.",
      '  It carries no tokens and no user home paths.',
      `${LOGS_DIR}/aip-YYYY-MM-DD.log - the app log days overlapping the Session, newest first.`,
      `${LOGS_DIR}/comfyui_<port>.log - the running ComfyUI backend's current log, when it overlaps.`,
      `${MANIFEST_ENTRY} - which log days were included, truncated, dropped or absent.`,
      `${README_ENTRY} - this file.`,
      ...harnessReadme(harness),
      '',
      'Known gaps',
      '----------',
      'A referenced Harness Session with no record on disk is listed above as missing; the rest of',
      'the archive is still complete.',
      'Only warn and error lines are reliably written to the app log at runtime; info lines are not,',
      'so a sparse log does not mean the app was quiet.',
      "This archive includes the Session's conversation text, so treat it as sensitive.",
      'Attachments, the Session Workspace, generated media and Mounted Folders are never included.',
      `App logs are limited to ${formatBytes(LOG_BUDGET_BYTES)} of source bytes. The newest days are`,
      'kept; an oversized newest day is truncated to its tail and older days are dropped.',
      'Logs come from the primary log directory, or the per-user fallback when the primary one has no',
      'log files or cannot be read. The two directories are not merged.',
    ].join('\n') + '\n'
  )
}

export async function writeSessionBugReport(
  sessionId: string,
  destinationPath: string,
  deps: BugReportDeps,
): Promise<BugReportArchive> {
  const read = await readSessionFile(sessionId)
  if (read.status !== 'ok') throw new Error(`The Session ${sessionId} could not be read.`)

  const [record, history, harness] = await Promise.all([
    readSessionFileText(sessionId),
    readHistoryFile(sessionId),
    collectHarnessRecords(read.file),
  ])
  const logs = await collectLogs(deps, read.file.createdAt)
  const environment = environmentFor(read.file, deps.environment)

  const zip = new AdmZip()
  zip.addFile(SESSION_ENTRY, Buffer.from(record, 'utf8'))
  zip.addFile(HISTORY_ENTRY, Buffer.from(history, 'utf8'))
  for (const entry of harness.entries) zip.addFile(entry.entry, entry.data)
  zip.addFile(ENVIRONMENT_ENTRY, Buffer.from(`${JSON.stringify(environment, null, 2)}\n`, 'utf8'))
  for (const log of logs.entries) zip.addFile(log.entry, log.data)
  zip.addFile(MANIFEST_ENTRY, Buffer.from(logs.manifest, 'utf8'))
  zip.addFile(README_ENTRY, Buffer.from(readmeFor(read.file, deps.now(), harness), 'utf8'))

  const directory = path.dirname(destinationPath)
  const temporary = path.join(
    directory,
    `.${path.basename(destinationPath)}.${process.pid}.${Date.now()}.tmp`,
  )
  try {
    await fs.mkdir(directory, { recursive: true })
    await zip.writeZipPromise(temporary)
    await fs.rename(temporary, destinationPath)
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }

  return {
    path: destinationPath,
    entries: [
      README_ENTRY,
      ENVIRONMENT_ENTRY,
      SESSION_ENTRY,
      HISTORY_ENTRY,
      ...harness.entries.map((entry) => entry.entry),
      MANIFEST_ENTRY,
      ...logs.entries.map((log) => log.entry),
    ],
    title: read.file.title,
  }
}
