import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import AdmZip from 'adm-zip'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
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

vi.mock('../../observability/logger', async () => {
  const appLogFiles = await import('../../observability/appLogFiles')
  return {
    appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    listAppLogFiles: appLogFiles.listAppLogFiles,
    fallbackLogDirectory: () => logsFallback,
  }
})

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
const { BUG_REPORT_LOG_BUDGET_BYTES, bugReportFileName, writeSessionBugReport } =
  await import('../../session/sessionBugReport')
type BugReportDeps = import('../../session/sessionBugReport').BugReportDeps
type HermesCliRunner = import('../../session/bugReportHermesTranscript').HermesCliRunner
type BugReportEnvironmentSnapshot =
  import('../../session/sessionBugReport').BugReportEnvironmentSnapshot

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

const FIXED_ENVIRONMENT: BugReportEnvironmentSnapshot = {
  app: { version: '1.2.3', commit: 'abc1234' },
  platform: 'linux',
  arch: 'x64',
  osRelease: '6.8.0-test',
  timeZone: 'Europe/Berlin',
  utcOffsetMinutes: 60,
  hardwareMode: 'studio',
  device: { id: 'GPU.0', name: 'Intel Arc B580' },
  backendVersions: { 'llamacpp-backend': 'b1234', 'openvino-backend': '2025.1' },
  selectedModelIds: ['model-a', 'model-b'],
}

function reportDeps(overrides: Partial<BugReportDeps> = {}): BugReportDeps {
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
    expect(readme).toContain('Session created (UTC): 2026-01-02T10:00:00.000Z')
    expect(readme).toContain('Report generated (UTC): 2026-01-04T08:30:00.000Z')
    expect(zip.readAsText('logs/manifest.txt')).toContain('Window: UTC days ')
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

  it('never includes attachments, Workspace files, generated media or listed-folder files', async () => {
    const id = 'no-media'
    const listedFolder = path.join(root, 'listed-folder')
    const file = sessionFile(id)
    file.folders = [
      {
        id: 'workspace',
        hostPath: path.join(`${dirs.real}-workspaces`, 'My Session'),
        access: 'read-write',
        slug: 'workspace',
        appCreated: true,
      },
      { id: 'listed', hostPath: listedFolder, access: 'read-only', slug: 'listed' },
    ]
    await createSessionFolder(file)

    const markers = {
      attachments: 'ATTACHMENTS-SECRET',
      workspace: 'WORKSPACE-SECRET',
      media: 'GENERATED-MEDIA-SECRET',
      appWorkspace: 'APP-WORKSPACE-SECRET',
      listed: 'LISTED-FOLDER-SECRET',
    }
    await fs.mkdir(path.join(dirs.real, id, 'attachments'), { recursive: true })
    await fs.writeFile(path.join(dirs.real, id, 'attachments', 'secret.png'), markers.attachments)
    await fs.mkdir(path.join(dirs.real, id, 'files'), { recursive: true })
    await fs.writeFile(path.join(dirs.real, id, 'files', 'note.txt'), markers.workspace)
    await fs.writeFile(path.join(dirs.real, id, 'files', 'generated.png'), markers.media)
    const appWorkspace = path.join(`${dirs.real}-workspaces`, 'My Session')
    await fs.mkdir(appWorkspace, { recursive: true })
    await fs.writeFile(path.join(appWorkspace, 'workspace.txt'), markers.appWorkspace)
    await fs.mkdir(listedFolder, { recursive: true })
    await fs.writeFile(path.join(listedFolder, 'listed.txt'), markers.listed)

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps())

    const zip = new AdmZip(target)
    const entries = readEntries(target)
    const text = entries.map((entry) => zip.readAsText(entry)).join('\n')
    for (const marker of Object.values(markers)) expect(text).not.toContain(marker)
    expect(entries.some((entry) => entry.startsWith('session/attachments'))).toBe(false)
    expect(entries.some((entry) => entry.startsWith('session/files'))).toBe(false)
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

  it('strips inline media data URIs from harness records', async () => {
    const id = 'harness-inline-media'
    const file = sessionFile(id)
    file.harnessSessions = { Assistant: 'h-inline-media' }
    await createSessionFolder(file)
    const payload = 'data:image/png;base64,AAAABBBBCCCCDDDD'
    await saveAgentSession({
      id: 'h-inline-media',
      workspaceDir: '',
      title: 'Harness with an image',
      createdAt: Date.UTC(2026, 0, 2, 11, 0, 0),
      updatedAt: Date.UTC(2026, 0, 3, 13, 0, 0),
      messages: [
        {
          id: 'message-1',
          role: 'user',
          parts: [
            { type: 'text', text: 'look at this' },
            { type: 'file', mediaType: 'image/png', url: payload },
          ],
        },
      ],
    })

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps())

    const harness = new AdmZip(target).readAsText('session/harness/h-inline-media.json')
    expect(harness).not.toContain('AAAABBBBCCCCDDDD')
    expect(harness).not.toContain('data:image/png')
    expect(harness).toContain('[inline media removed]')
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

  it('is path-free and never writes token-like extras', async () => {
    const id = 'environment-safe'
    await createSessionFolder(sessionFile(id))
    const home = os.homedir()
    const environment: BugReportEnvironmentSnapshot & { huggingfaceToken: string } = {
      ...FIXED_ENVIRONMENT,
      app: { version: '1.2.3', commit: path.join(home, 'repo') },
      device: { id: 'GPU.0', name: path.join(home, 'gpu') },
      selectedModelIds: [
        path.join(home, 'models', 'model.gguf'),
        '~/models/secret.gguf',
        'org/model',
      ],
      huggingfaceToken: 'hf_super_secret',
    }

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps({ environment }))

    const text = new AdmZip(target).readAsText('environment.json')
    const parsed = JSON.parse(text)
    expect(text).not.toContain(home)
    expect(text).not.toContain('~')
    expect(text).not.toContain('hf_super_secret')
    expect(parsed.device.name).toBe('<path>')
    expect(parsed.app.commit).toBe('<path>')
    expect(parsed.selectedModelIds).toEqual(['<path>', '<path>', 'org/model'])
    expect(Object.keys(parsed).sort()).toEqual([
      'app',
      'arch',
      'backendVersions',
      'device',
      'hardwareMode',
      'osRelease',
      'platform',
      'presets',
      'selectedModelIds',
      'timeZone',
      'utcOffsetMinutes',
    ])
  })
})

describe('Bug Report Hermes config', () => {
  async function writeHermesHome(config: string): Promise<string> {
    const home = path.join(root, 'hermes')
    await fs.rm(home, { recursive: true, force: true })
    await fs.mkdir(home, { recursive: true })
    await fs.writeFile(path.join(home, 'config.yaml'), config)
    await fs.writeFile(path.join(home, '.env'), 'API_SERVER_KEY=env-secret\n')
    return home
  }

  it('includes the redacted config and the set variable names, never .env', async () => {
    const id = 'hermes'
    await createSessionFolder(sessionFile(id))
    const hermesHome = await writeHermesHome(
      JSON.stringify({
        model: { default: 'aipg-local', api_key: 'sk-config-secret' },
        terminal: { cwd: path.join(os.homedir(), 'work') },
      }),
    )

    const target = path.join(destination, 'report.zip')
    const result = await writeSessionBugReport(
      id,
      target,
      reportDeps({
        hermes: {
          home: hermesHome,
          env: { TAVILY_API_KEY: 'tvly-x', HTTP_PROXY: 'p' },
          cli: async () => undefined,
        },
      }),
    )

    const zip = new AdmZip(target)
    expect(result.entries).toContain('hermes/config.yaml')
    expect(readEntries(target).filter((entry) => entry.startsWith('hermes/'))).toEqual([
      'hermes/config.yaml',
    ])
    const config = zip.readAsText('hermes/config.yaml')
    expect(config).toContain('<redacted>')
    expect((parse(config) as { terminal: { cwd: string } }).terminal.cwd).toBe(
      path.join('~', 'work'),
    )
    expect(config).not.toContain('sk-config-secret')
    expect(config).not.toContain(os.homedir())
    expect(zip.getEntries().some((entry) => entry.getData().includes('env-secret'))).toBe(false)
    expect(JSON.parse(zip.readAsText('environment.json')).hermes).toEqual({
      webProviderEnv: ['TAVILY_API_KEY'],
      proxyEnv: ['HTTP_PROXY'],
    })
    const readme = zip.readAsText('README.txt')
    expect(readme.indexOf('hermes/config.yaml')).toBeGreaterThan(readme.indexOf('Contents'))
    expect(readme.indexOf('hermes/config.yaml')).toBeLessThan(readme.indexOf('Harness Sessions'))
  })

  it('omits an unparseable config and says so', async () => {
    const id = 'hermes-broken'
    await createSessionFolder(sessionFile(id))
    const hermesHome = await writeHermesHome('model: [unclosed')

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(
      id,
      target,
      reportDeps({ hermes: { home: hermesHome, env: {}, cli: async () => undefined } }),
    )

    expect(readEntries(target)).not.toContain('hermes/config.yaml')
    expect(new AdmZip(target).readAsText('README.txt')).toMatch(
      /hermes\/config\.yaml was omitted: it could not be parsed/,
    )
  })

  it('leaves Hermes out when it is not installed', async () => {
    const id = 'no-hermes'
    await createSessionFolder(sessionFile(id))

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps())

    expect(readEntries(target)).not.toContain('hermes/config.yaml')
    expect(JSON.parse(new AdmZip(target).readAsText('environment.json'))).not.toHaveProperty(
      'hermes',
    )
  })
})

describe('Bug Report logs', () => {
  const BUDGET = BUG_REPORT_LOG_BUDGET_BYTES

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

  it("includes the llama-server lines written during the Session's lifetime", async () => {
    const id = 'llama-server-lines'
    await createSessionFolder(sessionFile(id))
    await fs.mkdir(logsPrimary, { recursive: true })
    await fs.writeFile(
      path.join(logsPrimary, 'llama-server-2026-01-02.log'),
      '2026-01-02T09:59:59.000Z|[LLM]|I before the Session\r\n' +
        '2026-01-02T10:00:01.000Z|[LLM]|I slot get_availabl: id  1 | selected slot by LRU\r\n',
    )
    await fs.writeFile(
      path.join(logsPrimary, 'llama-server-2026-01-04.log'),
      '2026-01-04T08:00:00.000Z|[LLM]|I slot update_slots: id  1 | n_past = 48559\r\n' +
        '2026-01-04T09:00:00.000Z|[LLM]|I after the report\r\n',
    )

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps())

    const zip = new AdmZip(target)
    expect(zip.readAsText('logs/llama-server.log')).toBe(
      '2026-01-02T10:00:01.000Z|[LLM]|I slot get_availabl: id  1 | selected slot by LRU\n' +
        '2026-01-04T08:00:00.000Z|[LLM]|I slot update_slots: id  1 | n_past = 48559\n',
    )
    expect(zip.readAsText('logs/manifest.txt')).toContain('llama-server.log  2 lines kept')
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

  it('keeps the ComfyUI log within the same budget as the app logs', async () => {
    const id = 'comfy-budget'
    await createSessionFolder(sessionFile(id))
    await writeLog(logsPrimary, '2026-01-04', 'today\n')
    await fs.mkdir(comfyDir, { recursive: true })
    const comfyLog = path.join(comfyDir, 'comfyui_5010.log')
    const marker = 'THE-VERY-END-OF-THE-COMFY-LOG'
    await fs.writeFile(comfyLog, '')
    await fs.truncate(comfyLog, BUDGET + 5 * 1024 * 1024)
    await fs.appendFile(comfyLog, marker)
    const overlapping = new Date(Date.UTC(2026, 0, 3, 9, 0, 0))
    await fs.utimes(comfyLog, overlapping, overlapping)

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps({ comfyuiLogPath: comfyLog }))

    const zip = new AdmZip(target)
    const data = zip.getEntry('logs/comfyui_5010.log')!.getData()
    expect(data.length).toBe(BUDGET)
    expect(data.subarray(data.length - marker.length).toString()).toBe(marker)
    expect(readEntries(target)).not.toContain('logs/aip-2026-01-04.log')

    const manifest = zip.readAsText('logs/manifest.txt')
    expect(manifest).toContain('comfyui_5010.log  truncated')
    expect(manifest).toContain('2026-01-04  dropped')
  })

  it('accounts for an included ComfyUI log before the app days', async () => {
    const id = 'comfy-first'
    await createSessionFolder(sessionFile(id))
    await writeSparseLog(logsPrimary, '2026-01-03', 12 * 1024 * 1024)
    await writeSparseLog(logsPrimary, '2026-01-04', 12 * 1024 * 1024)
    await fs.mkdir(comfyDir, { recursive: true })
    const comfyLog = path.join(comfyDir, 'comfyui_5010.log')
    await fs.writeFile(comfyLog, '')
    await fs.truncate(comfyLog, 20 * 1024 * 1024)
    const overlapping = new Date(Date.UTC(2026, 0, 3, 9, 0, 0))
    await fs.utimes(comfyLog, overlapping, overlapping)

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps({ comfyuiLogPath: comfyLog }))

    const zip = new AdmZip(target)
    expect(zip.getEntry('logs/comfyui_5010.log')!.getData().length).toBe(20 * 1024 * 1024)
    expect(zip.getEntry('logs/aip-2026-01-04.log')!.getData().length).toBe(5 * 1024 * 1024)
    expect(readEntries(target)).not.toContain('logs/aip-2026-01-03.log')

    const manifest = zip.readAsText('logs/manifest.txt')
    expect(manifest).toContain('comfyui_5010.log  included')
    expect(manifest).toContain('2026-01-04  truncated')
    expect(manifest).toContain('2026-01-03  dropped')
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

describe('Bug Report Hermes transcripts', () => {
  async function saveHarnessOn(id: string, harness: 'pi' | 'hermes' | undefined): Promise<void> {
    await saveAgentSession({
      id,
      workspaceDir: '',
      title: `Harness ${id}`,
      createdAt: Date.UTC(2026, 0, 2, 11, 0, 0),
      updatedAt: Date.UTC(2026, 0, 3, 13, 0, 0),
      messages: [],
      ...(harness ? { settings: { harness } } : {}),
    })
  }

  const hermesWith = (cli: HermesCliRunner) => ({
    home: path.join(root, 'hermes-without-logs'),
    env: {},
    cli,
  })

  const exportRunner = () =>
    vi.fn(async (args: string[]) => {
      const id = args[args.indexOf('--session-id') + 1]
      await fs.writeFile(args[2], `${JSON.stringify({ id, messages: [] })}\n`)
    })

  it("exports only the Session's Hermes harness sessions", async () => {
    const id = 'hermes-mixed'
    const file = sessionFile(id)
    file.harnessSessions = { Assistant: 'h-hermes', 'Game Agent': 'h-pi' }
    file.taskRunHarnessSessions = ['h-default']
    await createSessionFolder(file)
    await saveHarnessOn('h-hermes', 'hermes')
    await saveHarnessOn('h-pi', 'pi')
    await saveHarnessOn('h-default', undefined)
    const run = exportRunner()

    const target = path.join(destination, 'report.zip')
    const result = await writeSessionBugReport(id, target, reportDeps({ hermes: hermesWith(run) }))

    expect(run).toHaveBeenCalledTimes(1)
    expect(readEntries(target).filter((entry) => entry.startsWith('session/hermes/'))).toEqual([
      'session/hermes/h-hermes.jsonl',
    ])
    expect(result.entries).toContain('session/hermes/h-hermes.jsonl')
    const readme = new AdmZip(target).readAsText('README.txt')
    expect(readme).toContain('session/hermes/<hermes-session-id>.jsonl')
    expect(readme).toMatch(/fetched page content/)
    expect(readme).toMatch(/Hermes Transcripts[\s\S]*Included:\n {2}h-hermes/)
  })

  it('does not call Hermes for a Session with only Pi turns', async () => {
    const id = 'hermes-pi-only'
    const file = sessionFile(id)
    file.harnessSessions = { Assistant: 'h-pi-only' }
    await createSessionFolder(file)
    await saveHarnessOn('h-pi-only', 'pi')
    const run = exportRunner()

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps({ hermes: hermesWith(run) }))

    expect(run).not.toHaveBeenCalled()
    expect(readEntries(target).some((entry) => entry.startsWith('session/hermes/'))).toBe(false)
    expect(new AdmZip(target).readAsText('README.txt')).toMatch(
      /Hermes Transcripts\n-+\nNo Hermes harness sessions\./,
    )
  })

  it('says so when Hermes is not installed', async () => {
    const id = 'hermes-not-installed'
    const file = sessionFile(id)
    file.harnessSessions = { Assistant: 'h-orphan' }
    await createSessionFolder(file)
    await saveHarnessOn('h-orphan', 'hermes')

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps({ hermes: null }))

    expect(readEntries(target).some((entry) => entry.startsWith('session/hermes/'))).toBe(false)
    expect(new AdmZip(target).readAsText('README.txt')).toMatch(
      /Hermes Transcripts\n-+\nHermes is not installed; no transcripts were exported\./,
    )
  })

  it('notes a failed export and still saves the archive', async () => {
    const id = 'hermes-failed'
    const file = sessionFile(id)
    file.harnessSessions = { Assistant: 'h-broken' }
    await createSessionFolder(file)
    await saveHarnessOn('h-broken', 'hermes')
    const run = vi.fn(async () => {
      throw new Error('database is locked')
    })

    const target = path.join(destination, 'report.zip')
    await writeSessionBugReport(id, target, reportDeps({ hermes: hermesWith(run) }))

    expect(new AdmZip(target).readAsText('README.txt')).toMatch(
      /Not exported:\n {2}h-broken \(export failed: database is locked\)/,
    )
  })
})
