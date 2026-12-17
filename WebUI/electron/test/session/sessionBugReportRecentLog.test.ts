import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import AdmZip from 'adm-zip'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionFile } from '@/types/sessionIpc'
import type { RecentLogEntry } from '../../observability/recentLogBuffer'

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
  emitSessionTurns: vi.fn(),
  emitStored: vi.fn(),
}))

const { createSessionFolder, resetSessionFilesForTest, setSessionFileDeps } =
  await import('../../persist/sessionFiles')
const { resetAgentSessionFilesForTest, saveAgentSession, setAgentSessionFileDeps } =
  await import('../../persist/agentSessionFiles')
const { BUG_REPORT_LOG_BUDGET_BYTES, writeSessionBugReport } =
  await import('../../session/sessionBugReport')
type BugReportDeps = import('../../session/sessionBugReport').BugReportDeps
const { claimSessionTurn, resetSessionTurnsForTest } = await import('../../session/sessionTurns')

const SESSION_ID = 'recent-session'
const PI = 'aipg-agent-pi000001'
const HERMES = 'aipg-agent-dc277a22'

let root = ''
let destination = ''
let logsPrimary = ''
let logsFallback = ''
let hermesHome = ''

function summaryMessage(startedAt: string, endedAt: string, sessionRef = SESSION_ID): string {
  return JSON.stringify({
    sessionRef,
    harnessSessionId: sessionRef === SESSION_ID ? PI : 'aipg-agent-elsewhere',
    turnId: 'turn-1',
    harness: 'pi',
    origin: 'app',
    toolNames: [],
    startedAt,
    endedAt,
    outcome: 'completed',
  })
}

const entry = (time: string, level: RecentLogEntry['level'], source: string, message: string) => ({
  time,
  level,
  source,
  message,
})

const BUFFER: RecentLogEntry[] = [
  entry('2026-12-11T09:05:00.000Z', 'info', 'boot', 'app started'),
  entry('2026-12-11T10:00:10.000Z', 'info', 'agent', 'turn running'),
  entry('2026-12-11T10:00:20.000Z', 'warn', 'chat', 'slow step'),
  entry('2026-12-11T10:20:00.000Z', 'error', 'other', 'unrelated failure'),
]

function sessionFile(harnessIds: string[]): SessionFile {
  return {
    schemaVersion: 1,
    id: SESSION_ID,
    title: 'Recent Session',
    renamed: false,
    pinned: false,
    createdAt: Date.UTC(2026, 11, 11, 9, 0, 0),
    updatedAt: Date.UTC(2026, 11, 11, 10, 1, 0),
    presetsUsed: [],
    timeline: [],
    settings: {},
    harnessSessions: { Assistant: harnessIds[0] ?? '' },
    harnessWorkspaces: {},
    retiredHarnessSessions: harnessIds.slice(1),
    taskRunHarnessSessions: [],
    updateCursors: {},
    hiddenMessageIds: [],
    reachable: false,
    includedInOverviews: false,
  }
}

async function saveHarness(id: string, harness: 'pi' | 'hermes') {
  const createdAt = Date.UTC(2026, 11, 11, 9, 30, 0)
  await saveAgentSession({
    id,
    workspaceDir: '',
    title: id,
    createdAt,
    updatedAt: createdAt,
    settings: { harness },
    messages: [],
  })
}

async function writeAppLog(lines: string[]) {
  await fs.mkdir(logsPrimary, { recursive: true })
  await fs.writeFile(path.join(logsPrimary, 'aip-2026-12-11.log'), `${lines.join('\r\n')}\r\n`)
}

function reportDeps(overrides: Partial<BugReportDeps> = {}): BugReportDeps {
  return {
    now: () => new Date(Date.UTC(2026, 11, 11, 10, 30, 0)),
    logDirectory: logsPrimary,
    fallbackLogDirectory: logsFallback,
    comfyuiLogPath: null,
    hermes: null,
    environment: {
      app: { version: '1.2.3', commit: 'abc1234' },
      platform: 'darwin',
      arch: 'arm64',
      osRelease: '25.0.0',
      timeZone: 'Europe/Berlin',
      utcOffsetMinutes: 60,
      hardwareMode: 'studio',
      device: null,
      backendVersions: {},
      selectedModelIds: [],
    },
    recentLog: { entries: BUFFER, dropped: false },
    ...overrides,
  }
}

async function report(overrides: Partial<BugReportDeps> = {}): Promise<AdmZip> {
  const target = path.join(destination, 'report.zip')
  await writeSessionBugReport(SESSION_ID, target, reportDeps(overrides))
  return new AdmZip(target)
}

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'aipg-bug-report-recent-'))
  dirs.real = path.join(root, 'sessions')
  dirs.demo = path.join(root, 'sessions-demo')
  dirs.agent = path.join(root, 'agent-sessions')
  dirs.agentDemo = path.join(root, 'agent-sessions-demo')
  destination = path.join(root, 'out')
  logsPrimary = path.join(root, 'logs')
  logsFallback = path.join(root, 'logs-fallback')
  hermesHome = path.join(root, 'hermes')
})

beforeEach(async () => {
  setSessionFileDeps({ isDemoMode: () => false })
  setAgentSessionFileDeps({ isDemoMode: () => false })
  for (const dir of Object.values(dirs)) await fs.rm(dir, { recursive: true, force: true })
  for (const dir of [destination, logsPrimary, logsFallback, hermesHome]) {
    await fs.rm(dir, { recursive: true, force: true })
  }
  await fs.mkdir(destination, { recursive: true })
})

afterEach(() => {
  resetSessionFilesForTest()
  resetAgentSessionFilesForTest()
  resetSessionTurnsForTest()
  vi.useRealTimers()
})

describe('Bug Report recent app log', () => {
  it("writes the buffered lines inside the Session's Turn Summary windows from the app log", async () => {
    await createSessionFolder(sessionFile([PI]))
    await saveHarness(PI, 'pi')
    await writeAppLog([
      `2026-12-11T10:01:00.000Z|turn-summary|${summaryMessage('2026-12-11T10:00:00.000Z', '2026-12-11T10:01:00.000Z')}`,
    ])

    const zip = await report()

    expect(zip.readAsText('logs/app-recent.log')).toBe(
      '2026-12-11T10:00:10.000Z|info|agent|turn running\n' +
        '2026-12-11T10:00:20.000Z|warn|chat|slow step\n',
    )
    const manifest = zip.readAsText('logs/manifest.txt')
    expect(manifest).toContain('only the app run this report was made in')
    expect(manifest).toContain('2026-12-11T09:05:00.000Z')
  })

  it('covers the turn still running when the report is made, from when it started', async () => {
    await createSessionFolder(sessionFile([PI]))
    await saveHarness(PI, 'pi')
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-11T10:15:00.000Z'))
    claimSessionTurn(SESSION_ID, { turnId: 'running', kind: 'agent' })
    vi.useRealTimers()

    const zip = await report()

    expect(zip.readAsText('logs/app-recent.log')).toBe(
      '2026-12-11T10:20:00.000Z|error|other|unrelated failure\n',
    )
  })

  it('takes Turn Summaries from the buffer when the app log has none', async () => {
    await createSessionFolder(sessionFile([PI]))
    await saveHarness(PI, 'pi')
    const summary = entry(
      '2026-12-11T10:01:00.000Z',
      'info',
      'turn-summary',
      summaryMessage('2026-12-11T10:00:00.000Z', '2026-12-11T10:01:00.000Z'),
    )

    const zip = await report({ recentLog: { entries: [...BUFFER, summary], dropped: true } })

    expect(zip.readAsText('logs/app-recent.log')).toContain('turn running')
    expect(zip.readAsText('logs/manifest.txt')).toContain('had already dropped')
  })

  it("replaces the user's home folder with ~ and keeps the rest of the line", async () => {
    await createSessionFolder(sessionFile([PI]))
    await saveHarness(PI, 'pi')
    const opened = entry(
      '2026-12-11T10:00:30.000Z',
      'info',
      'agent',
      `opened ${path.join(os.homedir(), 'work', 'game.js')}`,
    )
    const summary = entry(
      '2026-12-11T10:01:00.000Z',
      'info',
      'turn-summary',
      summaryMessage('2026-12-11T10:00:00.000Z', '2026-12-11T10:01:00.000Z'),
    )

    const zip = await report({ recentLog: { entries: [opened, summary], dropped: false } })

    const text = zip.readAsText('logs/app-recent.log')
    expect(text).toContain(`|info|agent|opened ${path.join('~', 'work', 'game.js')}\n`)
    expect(text).not.toContain(os.homedir())
  })

  it('says when the turn windows came from an app log day the budget then dropped', async () => {
    await createSessionFolder(sessionFile([PI]))
    await saveHarness(PI, 'pi')
    await writeAppLog([
      `2026-12-11T10:01:00.000Z|turn-summary|${summaryMessage('2026-12-11T10:00:00.000Z', '2026-12-11T10:01:00.000Z')}`,
    ])
    const comfyLog = path.join(root, 'comfyui_5010.log')
    await fs.writeFile(comfyLog, '')
    await fs.truncate(comfyLog, BUG_REPORT_LOG_BUDGET_BYTES)
    const during = new Date(Date.UTC(2026, 11, 11, 10, 5, 0))
    await fs.utimes(comfyLog, during, during)

    const zip = await report({ comfyuiLogPath: comfyLog })

    expect(zip.getEntry('logs/aip-2026-12-11.log')).toBeNull()
    expect(zip.readAsText('logs/manifest.txt')).toContain(
      'Turn windows were also taken from Turn Summaries in aip-2026-12-11.log, which the budget dropped.',
    )
  })

  it('does not mention dropped Turn Summary days when they were kept', async () => {
    await createSessionFolder(sessionFile([PI]))
    await saveHarness(PI, 'pi')
    await writeAppLog([
      `2026-12-11T10:01:00.000Z|turn-summary|${summaryMessage('2026-12-11T10:00:00.000Z', '2026-12-11T10:01:00.000Z')}`,
    ])

    const zip = await report()

    expect(zip.readAsText('logs/manifest.txt')).not.toContain('which the budget dropped')
  })

  it('writes no recent log for a Session without turns in this run', async () => {
    await createSessionFolder(sessionFile([PI]))
    await saveHarness(PI, 'pi')
    await writeAppLog([
      `2026-12-11T10:01:00.000Z|turn-summary|${summaryMessage('2026-12-11T10:00:00.000Z', '2026-12-11T10:01:00.000Z', 'another-session')}`,
    ])

    const zip = await report()

    expect(zip.getEntry('logs/app-recent.log')).toBeNull()
    expect(zip.readAsText('logs/manifest.txt')).toContain(
      "No buffered line falls inside the Session's turn windows",
    )
  })

  it("cuts Hermes' untagged lines to the Turn Summary windows too", async () => {
    await createSessionFolder(sessionFile([HERMES, PI]))
    await saveHarness(HERMES, 'hermes')
    await saveHarness(PI, 'pi')
    await writeAppLog([
      `2026-12-11T10:01:00.000Z|turn-summary|${summaryMessage('2026-12-11T10:00:00.000Z', '2026-12-11T10:01:00.000Z')}`,
    ])
    const hermesLog = [
      `2026-12-11 10:40:00,000 INFO [${HERMES}] agent.turn_context: conversation turn: session=${HERMES} history=0 msg='hi'`,
      `2026-12-11 10:41:00,000 INFO [${HERMES}] agent.conversation_loop: Turn ended: reason=text_response(finish_reason=stop) api_calls=1`,
      '2026-12-11 11:00:30,000 INFO tools.web_tools: Web extract via firecrawl: 1 URL(s)',
      '2026-12-11 11:15:00,000 INFO tools.web_tools: Web search via keenable: unrelated (limit: 5)',
      '',
    ].join('\n')
    await fs.mkdir(path.join(hermesHome, 'logs'), { recursive: true })
    await fs.writeFile(path.join(hermesHome, 'logs', 'agent.log'), hermesLog)

    const zip = await report({ hermes: { home: hermesHome, env: {}, cli: async () => undefined } })

    const lines = zip.readAsText('logs/hermes/agent.log')
    expect(lines).toContain('Web extract via firecrawl')
    expect(lines).not.toContain('Web search via keenable')
  })

  it('says in the README how app log lines reach the file and where info lines are', async () => {
    await createSessionFolder(sessionFile([PI]))

    const readme = (await report()).readAsText('README.txt')

    expect(readme).not.toContain('Only warn and error lines are reliably written')
    expect(readme).toContain('at most 10 lines a second')
    expect(readme).toContain('logs/app-recent.log')
  })
})
