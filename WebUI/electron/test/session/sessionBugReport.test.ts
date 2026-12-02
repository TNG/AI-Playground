import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import AdmZip from 'adm-zip'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionFile } from '@/types/sessionIpc'

const dirs = vi.hoisted(() => ({ real: '', demo: '' }))

vi.mock('../../persist/userDataPaths.ts', () => ({
  getSessionsDir: () => dirs.real,
  getLegacySessionsDir: () => dirs.real,
  getAppWorkspacesDir: () => `${dirs.real}-workspaces`,
  getSessionsDemoDir: () => dirs.demo,
  getLegacySessionsDemoDir: () => dirs.demo,
  getAppWorkspacesDemoDir: () => `${dirs.demo}-workspaces`,
}))

vi.mock('../../observability/logger', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('../../kernel/kernelBus', () => ({
  emitSessionChanged: vi.fn(),
  emitSessionGroupsChanged: vi.fn(),
}))

const {
  createSessionFolder,
  readSessionFile,
  resetSessionFilesForTest,
  setSessionFileDeps,
  writeHistoryLines,
} = await import('../../persist/sessionFiles')
const { bugReportFileName, writeSessionBugReport } = await import('../../session/sessionBugReport')

let root = ''
let demo = false
let destination = ''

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

function readEntries(zipPath: string): string[] {
  return new AdmZip(zipPath)
    .getEntries()
    .map((entry) => entry.entryName)
    .sort()
}

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'aipg-bug-report-'))
  dirs.real = path.join(root, 'sessions')
  dirs.demo = path.join(root, 'sessions-demo')
  destination = path.join(root, 'out')
})

beforeEach(async () => {
  demo = false
  setSessionFileDeps({ isDemoMode: () => demo })
  await fs.rm(dirs.real, { recursive: true, force: true })
  await fs.rm(dirs.demo, { recursive: true, force: true })
  await fs.rm(destination, { recursive: true, force: true })
  await fs.mkdir(destination, { recursive: true })
})

afterEach(() => {
  resetSessionFilesForTest()
})

describe('Session Bug Report archive', () => {
  it('writes exactly the record, the history ledger and a README', async () => {
    const id = 'minimal'
    await createSessionFolder(sessionFile(id))
    await writeHistoryLines(id, ['{"id":"entry-1"}', '{"id":"entry-2"}'])

    const target = path.join(destination, 'report.zip')
    const result = await writeSessionBugReport(id, target, { now: fixedNow })

    expect(result.path).toBe(target)
    expect(readEntries(target)).toEqual([
      'README.txt',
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
    expect(zip.readAsText('README.txt')).toContain('My Session')
  })

  it('fails on a missing Session without leaving a partial archive', async () => {
    const target = path.join(destination, 'report.zip')

    await expect(writeSessionBugReport('missing', target, { now: fixedNow })).rejects.toThrow(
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
    await expect(writeSessionBugReport(id, target, { now: fixedNow })).rejects.toThrow(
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
    await writeSessionBugReport(id, target, { now: fixedNow })

    const zip = new AdmZip(target)
    expect(readEntries(target)).toEqual([
      'README.txt',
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

    await writeSessionBugReport(id, path.join(destination, 'report.zip'), { now: fixedNow })

    expect(await fs.readFile(path.join(dirs.real, id, 'session.json'), 'utf8')).toBe(before)
    expect((await readSessionFile(id)).status).toBe('ok')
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
