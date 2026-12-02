import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import AdmZip from 'adm-zip'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionFile } from '@/types/sessionIpc'

const dirs = vi.hoisted(() => ({ real: '', demo: '', agent: '', agentDemo: '' }))

vi.mock('../../persist/userDataPaths.ts', () => ({
  getSessionsDir: () => dirs.real,
  getLegacySessionsDir: () => dirs.real,
  getAppWorkspacesDir: () => `${dirs.real}-workspaces`,
  getSessionsDemoDir: () => dirs.demo,
  getLegacySessionsDemoDir: () => dirs.demo,
  getAppWorkspacesDemoDir: () => `${dirs.demo}-workspaces`,
  getAgentSessionsDir: () => dirs.agent,
  getAgentSessionsDemoDir: () => dirs.agentDemo,
}))

vi.mock('../../observability/logger', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('../../kernel/kernelBus', () => ({
  emitSessionChanged: vi.fn(),
  emitSessionGroupsChanged: vi.fn(),
  emitStored: vi.fn(),
}))

const {
  createSessionFolder,
  readSessionFile,
  resetSessionFilesForTest,
  setSessionFileDeps,
  writeHistoryLines,
} = await import('../../persist/sessionFiles')
const { resetAgentSessionFilesForTest, saveAgentSession, setAgentSessionFileDeps } =
  await import('../../persist/agentSessionFiles')
const { bugReportFileName, writeSessionBugReport } = await import('../../session/sessionBugReport')
type BugReportEnvironment = import('../../session/sessionBugReport').BugReportEnvironment

let root = ''
let demo = false
let destination = ''
let logsPrimary = ''
let logsFallback = ''
let comfyDir = ''

function sessionFile(id: string, title = 'My Session'): SessionFile {
  return {
    schemaVersion: 1,
    id,
    title,
    renamed: false,
    pinned: false,
    createdAt: Date.UTC(2026, 0, 2, 10, 0, 0),
    updatedAt: Date.UTC(2026, 0, 3, 12, 0, 0),
    presetsUsed: [],
    timeline: [],
    settings: {},
    harnessSessions: {},
    harnessWorkspaces: {},
    retiredHarnessSessions: [],
    taskRunHarnessSessions: [],
    updateCursors: {},
    hiddenMessageIds: [],
    reachable: false,
    includedInOverviews: false,
  }
}

function fixedNow(): Date {
  return new Date(Date.UTC(2026, 0, 4, 8, 30, 0))
}

const FIXED_ENVIRONMENT: BugReportEnvironment = {
  app: { version: '1.2.3', commit: 'abc1234' },
  platform: 'linux',
  arch: 'x64',
  osRelease: '6.8.0-test',
  hardwareMode: 'studio',
  device: { id: 'GPU.0', name: 'Intel Arc B580' },
  backendVersions: { 'llamacpp-backend': 'b1234', 'openvino-backend': '2025.1' },
  selectedModelIds: ['model-a', 'model-b'],
}

type ReportDeps = {
  now: () => Date
  logDirectory: string
  fallbackLogDirectory?: string
  comfyuiLogPath?: string | null
  environment?: BugReportEnvironment
}

function reportDeps(overrides: Partial<ReportDeps> = {}): ReportDeps {
  return {
    now: fixedNow,
    logDirectory: logsPrimary,
    fallbackLogDirectory: logsFallback,
    comfyuiLogPath: null,
    environment: FIXED_ENVIRONMENT,
    ...overrides,
  }
}

function readEntries(zipPath: string): string[] {
  return new AdmZip(zipPath)
    .getEntries()
    .map((entry) => entry.entryName)
    .sort()
}

async function writeLog(directory: string, day: string, content: string): Promise<void> {
  await fs.mkdir(directory, { recursive: true })
  await fs.writeFile(path.join(directory, `aip-${day}.log`), content)
}

async function writeSparseLog(directory: string, day: string, bytes: number): Promise<void> {
  await fs.mkdir(directory, { recursive: true })
  const file = path.join(directory, `aip-${day}.log`)
  await fs.writeFile(file, '')
  await fs.truncate(file, bytes)
}

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'aipg-bug-report-'))
  dirs.real = path.join(root, 'sessions')
  dirs.demo = path.join(root, 'sessions-demo')
  dirs.agent = path.join(root, 'agent-sessions')
  dirs.agentDemo = path.join(root, 'agent-sessions-demo')
  destination = path.join(root, 'out')
  logsPrimary = path.join(root, 'logs')
  logsFallback = path.join(root, 'logs-fallback')
  comfyDir = path.join(root, 'comfy')
})

beforeEach(async () => {
  demo = false
  setSessionFileDeps({ isDemoMode: () => demo })
  setAgentSessionFileDeps({ isDemoMode: () => demo })
  for (const dir of [
    dirs.real,
    dirs.demo,
    dirs.agent,
    dirs.agentDemo,
    destination,
    logsPrimary,
    logsFallback,
    comfyDir,
  ]) {
    await fs.rm(dir, { recursive: true, force: true })
  }
  await fs.mkdir(destination, { recursive: true })
})

afterEach(() => {
  resetSessionFilesForTest()
  resetAgentSessionFilesForTest()
})

describe('Session Bug Report archive', () => {
  it('writes exactly the record, the history ledger and a README', async () => {
    const id = 'minimal'
    await createSessionFolder(sessionFile(id))
    await writeHistoryLines(id, ['{"id":"entry-1"}', '{"id":"entry-2"}'])

    const target = path.join(destination, 'report.zip')
    const result = await writeSessionBugReport(id, target, reportDeps())

    expect(result.path).toBe(target)
    expect(readEntries(target)).toEqual([
      'README.txt',
      'environment.json',
      'logs/manifest.txt',
      'session/session-history.jsonl',
      'session/session.json',
    ])

    const zip = new AdmZip(target)
    expect(zip.readAsText('session/session.json')).toBe(
      await fs.readFile(path.join(dirs.real, id, 'session.json'), 'utf8'),
    )
    expect(zip.readAsText('session/session-history.jsonl')).toBe(
      await fs.readFile(path.join(dirs.real, id, 'session-history.jsonl'), 'utf8'),
    )
    const readme = zip.readAsText('README.txt')
    expect(readme).toContain('My Session')
    expect(readme).toContain('logs/manifest.txt')
    expect(readme).toMatch(/warn and error/i)
  })

  it('fails on a missing Session without leaving a partial archive', async () => {
    const target = path.join(destination, 'report.zip')

    await expect(writeSessionBugReport('missing', target, reportDeps())).rejects.toThrow(
      /could not be read/i,
    )
    await expect(fs.access(target)).rejects.toThrow()
    expect(await fs.readdir(destination)).toEqual([])
  })

  it('fails on an unreadable Session without leaving a partial archive', async () => {
    const id = 'broken'
    const folder = path.join(dirs.real, id)
    await fs.mkdir(folder, { recursive: true })
    await fs.writeFile(path.join(folder, 'session.json'), '{not json')
    await fs.writeFile(path.join(folder, 'session-history.jsonl'), '')

    const target = path.join(destination, 'report.zip')
    await expect(writeSessionBugReport(id, target, reportDeps())).rejects.toThrow(
      /could not be read/i,
    )
    await expect(fs.access(target)).rejects.toThrow()
    expect(await fs.readdir(destination)).toEqual([])
  })

  it('reads demo roots when Demo Mode is on', async () => {
    demo = true
    const id = 'demo-session'
    await createSessionFolder(sessionFile(id, 'Demo Session'))

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps())

    const zip = new AdmZip(target)
    expect(readEntries(target)).toEqual([
      'README.txt',
      'environment.json',
      'logs/manifest.txt',
      'session/session-history.jsonl',
      'session/session.json',
    ])
    expect(JSON.parse(zip.readAsText('session/session.json'))).toMatchObject({
      id,
      title: 'Demo Session',
    })
    await expect(fs.access(path.join(dirs.real, id))).rejects.toThrow()
  })

  it('keeps a saved Session readable, never modifying it', async () => {
    const id = 'unchanged'
    await createSessionFolder(sessionFile(id))
    const before = await fs.readFile(path.join(dirs.real, id, 'session.json'), 'utf8')

    await writeSessionBugReport(id, path.join(destination, 'report.zip'), reportDeps())

    expect(await fs.readFile(path.join(dirs.real, id, 'session.json'), 'utf8')).toBe(before)
    expect((await readSessionFile(id)).status).toBe('ok')
  })
})

describe('Bug Report harness records', () => {
  async function saveHarness(id: string): Promise<void> {
    await saveAgentSession({
      id,
      workspaceDir: '',
      title: `Harness ${id}`,
      createdAt: Date.UTC(2026, 0, 2, 11, 0, 0),
      updatedAt: Date.UTC(2026, 0, 3, 13, 0, 0),
      messages: [],
    })
  }

  it('includes the unique ids from current, retired and Task Run harness sessions', async () => {
    const id = 'harness-union'
    const file = sessionFile(id)
    file.harnessSessions = { Assistant: 'h-current', 'Game Agent': 'h-current' }
    file.retiredHarnessSessions = ['h-retired']
    file.taskRunHarnessSessions = ['h-task']
    await createSessionFolder(file)
    await saveHarness('h-current')
    await saveHarness('h-retired')
    await saveHarness('h-task')

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps())

    const entries = readEntries(target)
    expect(entries.filter((entry) => entry.startsWith('session/harness/'))).toEqual([
      'session/harness/h-current.json',
      'session/harness/h-retired.json',
      'session/harness/h-task.json',
    ])

    const zip = new AdmZip(target)
    expect(JSON.parse(zip.readAsText('session/harness/h-current.json'))).toMatchObject({
      id: 'h-current',
      title: 'Harness h-current',
    })
    const readme = zip.readAsText('README.txt')
    expect(readme).toContain('session/harness/<harness-session-id>.json')
    expect(readme).toContain('Included:')
  })

  it('notes a missing harness record without failing the report', async () => {
    const id = 'harness-missing'
    const file = sessionFile(id)
    file.harnessSessions = { Assistant: 'h-present', 'Game Agent': 'h-gone' }
    await createSessionFolder(file)
    await saveHarness('h-present')

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps())

    const entries = readEntries(target)
    expect(entries).toContain('session/harness/h-present.json')
    expect(entries).not.toContain('session/harness/h-gone.json')
    const readme = new AdmZip(target).readAsText('README.txt')
    expect(readme).toMatch(/Missing \(record not found\)/)
    expect(readme).toContain('h-gone')
  })
})

describe('Bug Report environment', () => {
  it('writes the summary fields and the Session presets', async () => {
    const id = 'environment'
    const file = sessionFile(id)
    file.presetsUsed = ['Assistant', 'Image Gen']
    await createSessionFolder(file)

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps())

    const environment = JSON.parse(new AdmZip(target).readAsText('environment.json'))
    expect(environment).toEqual({
      ...FIXED_ENVIRONMENT,
      presets: ['Assistant', 'Image Gen'],
    })
  })

  it('redacts home paths and never writes token-like extras', async () => {
    const id = 'environment-safe'
    await createSessionFolder(sessionFile(id))
    const home = os.homedir()
    const environment: BugReportEnvironment & { huggingfaceToken: string } = {
      ...FIXED_ENVIRONMENT,
      device: { id: 'GPU.0', name: path.join(home, 'gpu') },
      selectedModelIds: [path.join(home, 'models', 'model.gguf')],
      huggingfaceToken: 'hf_super_secret',
    }

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps({ environment }))

    const text = new AdmZip(target).readAsText('environment.json')
    expect(text).not.toContain(home)
    expect(text).not.toContain('hf_super_secret')
    expect(text).toContain('~')
  })
})

describe('Bug Report logs', () => {
  const BUDGET = 25 * 1024 * 1024

  it('includes only days from the Session creation day through today', async () => {
    const id = 'window'
    await createSessionFolder(sessionFile(id))
    await writeLog(logsPrimary, '2026-01-01', 'before\n')
    await writeLog(logsPrimary, '2026-01-02', 'start-day\n')
    await writeLog(logsPrimary, '2026-01-03', 'middle\n')
    await writeLog(logsPrimary, '2026-01-04', 'today\n')
    await writeLog(logsPrimary, '2026-01-05', 'after\n')

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps())

    expect(readEntries(target)).toEqual([
      'README.txt',
      'environment.json',
      'logs/aip-2026-01-02.log',
      'logs/aip-2026-01-03.log',
      'logs/aip-2026-01-04.log',
      'logs/manifest.txt',
      'session/session-history.jsonl',
      'session/session.json',
    ])

    const manifest = new AdmZip(target).readAsText('logs/manifest.txt')
    expect(manifest).not.toContain('2026-01-01')
    expect(manifest).not.toContain('2026-01-05')
    expect(manifest).toContain('2026-01-02  included')
  })

  it('keeps the newest days first under the source-byte budget', async () => {
    const id = 'budget'
    await createSessionFolder(sessionFile(id))
    await writeSparseLog(logsPrimary, '2026-01-02', 12 * 1024 * 1024)
    await writeSparseLog(logsPrimary, '2026-01-03', 12 * 1024 * 1024)
    await writeSparseLog(logsPrimary, '2026-01-04', 12 * 1024 * 1024)

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps())

    const entries = readEntries(target)
    expect(entries).toContain('logs/aip-2026-01-03.log')
    expect(entries).toContain('logs/aip-2026-01-04.log')
    expect(entries).not.toContain('logs/aip-2026-01-02.log')

    const manifest = new AdmZip(target).readAsText('logs/manifest.txt')
    expect(manifest).toContain('2026-01-04  included')
    expect(manifest).toContain('2026-01-03  included')
    expect(manifest).toContain('2026-01-02  dropped')
  })

  it('truncates an oversized newest log to its tail', async () => {
    const id = 'truncated'
    await createSessionFolder(sessionFile(id))
    await fs.mkdir(logsPrimary, { recursive: true })
    const file = path.join(logsPrimary, 'aip-2026-01-04.log')
    const marker = 'THE-VERY-END-OF-THE-LOG'
    await fs.writeFile(file, '')
    await fs.truncate(file, 30 * 1024 * 1024)
    await fs.appendFile(file, marker)
    await writeLog(logsPrimary, '2026-01-02', 'older\n')

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps())

    const zip = new AdmZip(target)
    const kept = zip.getEntry('logs/aip-2026-01-04.log')
    expect(kept).toBeDefined()
    const data = kept!.getData()
    expect(data.length).toBe(BUDGET)
    expect(data.subarray(data.length - marker.length).toString()).toBe(marker)
    expect(readEntries(target)).not.toContain('logs/aip-2026-01-02.log')

    const manifest = zip.readAsText('logs/manifest.txt')
    expect(manifest).toContain('2026-01-04  truncated')
    expect(manifest).toContain('2026-01-02  dropped')
  })

  it('records included, absent and budget-dropped days in the manifest', async () => {
    const id = 'manifest'
    await createSessionFolder(sessionFile(id))
    await writeLog(logsPrimary, '2026-01-04', 'today\n')
    await writeSparseLog(logsPrimary, '2026-01-02', 30 * 1024 * 1024)

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps())

    const manifest = new AdmZip(target).readAsText('logs/manifest.txt')
    expect(manifest).toContain('2026-01-04  included')
    expect(manifest).toContain('2026-01-03  absent')
    expect(manifest).toContain('2026-01-02  dropped')
  })

  it('uses the per-user fallback directory when the primary has no logs', async () => {
    const id = 'fallback-empty'
    await createSessionFolder(sessionFile(id))
    await fs.mkdir(logsPrimary, { recursive: true })
    await writeLog(logsFallback, '2026-01-03', 'from-the-fallback\n')

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps())

    const zip = new AdmZip(target)
    expect(readEntries(target)).toContain('logs/aip-2026-01-03.log')
    expect(zip.readAsText('logs/aip-2026-01-03.log')).toBe('from-the-fallback\n')
  })

  it('uses the fallback directory when the primary is unreadable', async () => {
    const id = 'fallback-unreadable'
    await createSessionFolder(sessionFile(id))
    await writeLog(logsFallback, '2026-01-03', 'from-the-fallback\n')

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(
      id,
      target,
      reportDeps({ logDirectory: path.join(root, 'no-such-logs') }),
    )

    expect(readEntries(target)).toContain('logs/aip-2026-01-03.log')
  })

  it('does not merge the fallback directory when the primary has logs', async () => {
    const id = 'fallback-not-merged'
    await createSessionFolder(sessionFile(id))
    await writeLog(logsPrimary, '2026-01-04', 'primary\n')
    await writeLog(logsFallback, '2026-01-03', 'fallback\n')

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps())

    const entries = readEntries(target)
    expect(entries).toContain('logs/aip-2026-01-04.log')
    expect(entries).not.toContain('logs/aip-2026-01-03.log')
    expect(new AdmZip(target).readAsText('logs/manifest.txt')).toContain('2026-01-03  absent')
  })

  it('includes the running ComfyUI log when it overlaps the Session', async () => {
    const id = 'comfy-overlap'
    await createSessionFolder(sessionFile(id))
    await fs.mkdir(comfyDir, { recursive: true })
    const comfyLog = path.join(comfyDir, 'comfyui_5010.log')
    await fs.writeFile(comfyLog, 'comfyui output\n')
    const overlapping = new Date(Date.UTC(2026, 0, 3, 9, 0, 0))
    await fs.utimes(comfyLog, overlapping, overlapping)

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps({ comfyuiLogPath: comfyLog }))

    const zip = new AdmZip(target)
    expect(readEntries(target)).toContain('logs/comfyui_5010.log')
    expect(zip.readAsText('logs/comfyui_5010.log')).toBe('comfyui output\n')
    expect(zip.readAsText('logs/manifest.txt')).toContain('comfyui_5010.log')
  })

  it('omits a ComfyUI log that predates the Session', async () => {
    const id = 'comfy-old'
    await createSessionFolder(sessionFile(id))
    await fs.mkdir(comfyDir, { recursive: true })
    const comfyLog = path.join(comfyDir, 'comfyui_5010.log')
    await fs.writeFile(comfyLog, 'old output\n')
    const before = new Date(Date.UTC(2025, 11, 31, 9, 0, 0))
    await fs.utimes(comfyLog, before, before)

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps({ comfyuiLogPath: comfyLog }))

    expect(readEntries(target)).not.toContain('logs/comfyui_5010.log')
  })
})

describe('Bug Report file name', () => {
  it('sanitises the title and stamps the date', () => {
    expect(bugReportFileName('My Session', fixedNow())).toBe('bug-report-My-Session-2026-01-04.zip')
    expect(bugReportFileName('A/B: "C"', fixedNow())).toBe('bug-report-AB-C-2026-01-04.zip')
  })

  it('falls back to session when the title is empty or only unsafe characters', () => {
    expect(bugReportFileName('', fixedNow())).toBe('bug-report-session-2026-01-04.zip')
    expect(bugReportFileName('   ', fixedNow())).toBe('bug-report-session-2026-01-04.zip')
    expect(bugReportFileName('///', fixedNow())).toBe('bug-report-session-2026-01-04.zip')
  })
})
