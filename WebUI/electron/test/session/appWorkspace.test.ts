import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaItem } from '@/types/mediaItem'

const dirs = vi.hoisted(() => ({ root: '' }))

vi.mock('../../persist/userDataPaths.ts', () => ({
  getSessionsDir: () => path.join(dirs.root, 'userData', 'sessions'),
  getSessionsDemoDir: () => path.join(dirs.root, 'userData', 'sessions-demo'),
  getLegacySessionsDir: () => path.join(dirs.root, 'AI-Playground', 'sessions'),
  getLegacySessionsDemoDir: () => path.join(dirs.root, 'AI-Playground', 'sessions-demo'),
  getAppWorkspacesDir: () => path.join(dirs.root, 'AI-Playground', 'Readable'),
  getAppWorkspacesDemoDir: () => path.join(dirs.root, 'AI-Playground', 'Readable-demo'),
  getGamesDir: () => path.join(dirs.root, 'AI-Playground', 'games'),
}))

vi.mock('../../observability/logger', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

// How many more session.json writes succeed before one fails as Windows fails a held-open file.
const sessionWrites = vi.hoisted(() => ({ left: Infinity }))

vi.mock('../../persist/fsJsonStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../persist/fsJsonStore')>()
  return {
    ...actual,
    atomicWriteJson: async (file: string, data: unknown) => {
      if (file.endsWith('session.json') && sessionWrites.left-- <= 0) {
        throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
      }
      return actual.atomicWriteJson(file, data)
    },
  }
})

const { createSession, renameSession, resetSessionsForTest, setSessionDeps } =
  await import('../../session/sessions')
const { readSessionFolders, addSessionFolder, starSessionFolder } =
  await import('../../session/sessionFolders')
const { ensureSessionWorkspace, turnWorkspaceDir } = await import('../../session/sessionWorkspace')
const { ensureFolderEntry, settleWorkspaceRenames } = await import('../../session/appWorkspace')
const { recordMediaTurn } = await import('../../session/sessionMediaTurn')
const { readHistoryEntries } = await import('../../session/sessionHistory')
const { artifactHostPath } = await import('../../session/historyArtifacts')
const { claimSessionTurn, releaseSessionTurn, resetSessionTurnsForTest } =
  await import('../../session/sessionTurns')
const { harnessSessionFor } = await import('../../session/sessionHarness')
const { onWorkspaceRenamed } = await import('../../session/workspaceRenames')

const readable = () => path.join(dirs.root, 'AI-Playground', 'Readable')
const media = () => path.join(dirs.root, 'media')

beforeEach(async () => {
  dirs.root = await fs.mkdtemp(path.join(os.tmpdir(), 'aipg-app-workspace-'))
  await fs.mkdir(media(), { recursive: true })
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 19, 9, 0))
  setSessionDeps({ isDemoMode: () => false })
  sessionWrites.left = Infinity
})

afterEach(async () => {
  await settleWorkspaceRenames()
  vi.useRealTimers()
  resetSessionsForTest()
  resetSessionTurnsForTest()
  await fs.rm(dirs.root, { recursive: true, force: true })
})

async function onDisk(): Promise<string[]> {
  return fs.readdir(readable()).catch(() => [])
}

async function workspaceOf(id: string) {
  const list = await readSessionFolders(id)
  return list.folders.find((folder) => folder.id === list.workspaceId)!
}

async function imageTurn(sessionId: string, name: string, prompt = 'a red fox') {
  await fs.writeFile(path.join(media(), name), `bytes of ${name}`)
  const item = {
    id: `item-${name}`,
    mode: 'imageGen',
    state: 'done',
    type: 'image',
    imageUrl: `aipg-media://media/${name}`,
    settings: { preset: 'Image Gen', prompt },
    dynamicSettings: [],
    createdAt: 1,
  } as MediaItem
  return recordMediaTurn({
    sessionId,
    runId: `run-${name}`,
    mode: 'imageGen',
    preset: 'Image Gen',
    prompt,
    status: 'completed',
    items: [item],
    localPathOf: (url) => path.join(media(), url.slice('aipg-media://media/'.length)),
  })
}

describe("a new Session's app-created Workspace", () => {
  it('is named after the date and "New session", and is not on disk before it is used', async () => {
    const { id } = await createSession()

    const workspace = await workspaceOf(id)

    expect(workspace.hostPath).toBe(path.join(readable(), '2026-11-19 New session'))
    expect(workspace.appCreated).toBe(true)
    expect(await onDisk()).toEqual([])
  })

  it('is created by the first turn, which lands its Artifact there', async () => {
    const { id } = await createSession()

    await imageTurn(id, 'fox.png')

    const workspace = await workspaceOf(id)
    expect(await fs.readdir(workspace.hostPath)).toEqual(['fox.png'])
  })

  it('is created when it is opened', async () => {
    const { id } = await createSession()
    const { workspaceId } = await readSessionFolders(id)

    const entry = await ensureFolderEntry(id, workspaceId)

    expect((await fs.stat(entry.hostPath)).isDirectory()).toBe(true)
    expect(await onDisk()).toEqual(['2026-11-19 New session'])
  })

  it('takes the title the Session already has when it is first created', async () => {
    const { id } = await createSession()
    await renameSession(id, 'Cat poster')

    expect(await onDisk()).toEqual([])
    await ensureSessionWorkspace(id)

    expect(await onDisk()).toEqual(['2026-11-19 Cat poster'])
  })

  it('gets a suffix when the name is taken', async () => {
    const first = await createSession()
    const second = await createSession()
    await fs.mkdir(path.join(readable(), '2026-11-19 New session 2'), { recursive: true })

    await ensureSessionWorkspace(first.id)
    const dir = await ensureSessionWorkspace(second.id)

    expect(path.basename(dir)).toBe('2026-11-19 New session 3')
    expect((await workspaceOf(second.id)).hostPath).toBe(dir)
  })

  it('is the working directory of the Assistant', async () => {
    const { id } = await createSession()

    const harness = await harnessSessionFor(id, 'Assistant')

    expect(harness.workspaceDir).toBe(path.join(readable(), '2026-11-19 New session'))
  })
})

describe('renaming the app-created Workspace with the Session', () => {
  it('follows the generated title of the first turn', async () => {
    const { id } = await createSession()

    await imageTurn(id, 'fox.png', 'A red fox: in the snow?')

    expect(await onDisk()).toEqual(['2026-11-19 A red fox in the snow'])
    expect(await fs.readdir(path.join(readable(), '2026-11-19 A red fox in the snow'))).toEqual([
      'fox.png',
    ])
  })

  it('follows a manual rename, keeping its slug and its History', async () => {
    const { id } = await createSession()
    await imageTurn(id, 'fox.png')
    const before = await workspaceOf(id)

    await renameSession(id, 'Cat poster')

    const after = await workspaceOf(id)
    expect(await onDisk()).toEqual(['2026-11-19 Cat poster'])
    expect(after.slug).toBe(before.slug)
    expect(after.id).toBe(before.id)
    const [entry] = await readHistoryEntries(id)
    const file = artifactHostPath(id, entry.artifacts[0], await readSessionFolders(id))
    expect(await fs.readFile(file!, 'utf8')).toBe('bytes of fox.png')
  })

  it('moves the folder back when its new path cannot be saved', async () => {
    const { id } = await createSession()
    await imageTurn(id, 'fox.png')
    const before = await workspaceOf(id)
    const moved: Array<[string, string]> = []
    const stop = onWorkspaceRenamed((from, to) => moved.push([from, to]))
    try {
      // The title is saved; the Workspace's new path is not.
      sessionWrites.left = 1
      await renameSession(id, 'Cat poster')
    } finally {
      stop()
    }

    expect(await onDisk()).toEqual([path.basename(before.hostPath)])
    expect((await workspaceOf(id)).hostPath).toBe(before.hostPath)
    expect(moved).toEqual([])
    const [entry] = await readHistoryEntries(id)
    const file = artifactHostPath(id, entry.artifacts[0], await readSessionFolders(id))
    expect(await fs.readFile(file!, 'utf8')).toBe('bytes of fox.png')
  })

  it('tells the preview runtime where the folder moved', async () => {
    const { id } = await createSession()
    await ensureSessionWorkspace(id)
    const before = (await workspaceOf(id)).hostPath
    const moved: Array<[string, string]> = []
    const stop = onWorkspaceRenamed((from, to) => moved.push([from, to]))
    try {
      await renameSession(id, 'Cat poster')
    } finally {
      stop()
    }

    expect(moved).toEqual([[before, path.join(readable(), '2026-11-19 Cat poster')]])
  })

  it('waits while something is in flight in the Session, then renames once idle', async () => {
    const { id } = await createSession()
    await ensureSessionWorkspace(id)
    const before = (await workspaceOf(id)).hostPath
    claimSessionTurn(id, { turnId: 'turn-1', kind: 'media' })
    const moved: Array<[string, string]> = []
    const stop = onWorkspaceRenamed((from, to) => moved.push([from, to]))
    try {
      await renameSession(id, 'Cat poster')
      expect(await onDisk()).toEqual(['2026-11-19 New session'])
      expect(moved).toEqual([])

      releaseSessionTurn(id, 'turn-1')
      await settleWorkspaceRenames()
    } finally {
      stop()
    }
    expect(await onDisk()).toEqual(['2026-11-19 Cat poster'])
    expect(moved).toEqual([[before, path.join(readable(), '2026-11-19 Cat poster')]])
  })

  it('takes a suffix when another folder already has the name', async () => {
    const { id } = await createSession()
    await ensureSessionWorkspace(id)
    await fs.mkdir(path.join(readable(), '2026-11-19 Cat poster'))
    const moved: Array<[string, string]> = []
    const stop = onWorkspaceRenamed((from, to) => moved.push([from, to]))
    try {
      await renameSession(id, 'Cat poster')
    } finally {
      stop()
    }

    const hostPath = path.join(readable(), '2026-11-19 Cat poster 2')
    expect((await workspaceOf(id)).hostPath).toBe(hostPath)
    expect(moved[0]?.[1]).toBe(hostPath)
  })

  it('never renames a folder the user added', async () => {
    const { id } = await createSession()
    const own = path.join(dirs.root, 'Projects', 'posters')
    await fs.mkdir(own, { recursive: true })
    await addSessionFolder(id, own)

    await renameSession(id, 'Cat poster')

    const { folders } = await readSessionFolders(id)
    expect(folders.map((folder) => folder.hostPath)).toContain(own)
    expect((await fs.stat(own)).isDirectory()).toBe(true)
  })

  it('stops following the title once another folder is the Workspace', async () => {
    const { id } = await createSession()
    await imageTurn(id, 'fox.png')
    const previous = (await workspaceOf(id)).hostPath
    const own = path.join(dirs.root, 'Projects', 'posters')
    await fs.mkdir(own, { recursive: true })
    const { list } = await addSessionFolder(id, own)
    await starSessionFolder(id, list.folders.find((folder) => folder.hostPath === own)!.id)

    await renameSession(id, 'Cat poster')

    const { folders } = await readSessionFolders(id)
    expect(folders.map((folder) => folder.hostPath)).toContain(previous)
    expect(await onDisk()).toEqual([path.basename(previous)])
  })

  it('leaves the folder of an older Session where it is', async () => {
    const { id } = await createSession()
    await imageTurn(id, 'fox.png')
    const legacy = path.join(dirs.root, 'AI-Playground', 'sessions', id, 'files')
    await fs.mkdir(legacy, { recursive: true })
    const recordFile = path.join(dirs.root, 'userData', 'sessions', id, 'session.json')
    const record = JSON.parse(await fs.readFile(recordFile, 'utf8'))
    record.folders[0].hostPath = legacy
    await fs.writeFile(recordFile, JSON.stringify(record))
    const moved: Array<[string, string]> = []
    const stop = onWorkspaceRenamed((from, to) => moved.push([from, to]))
    try {
      await renameSession(id, 'Cat poster')
    } finally {
      stop()
    }

    expect((await workspaceOf(id)).hostPath).toBe(legacy)
    expect(moved).toEqual([])
  })
})

describe('naming the Workspace before a harness turn sees it', () => {
  it("moves an untitled Session's folder to its first turn's title before the turn runs", async () => {
    const { id } = await createSession()
    const before = (await harnessSessionFor(id, 'Assistant')).workspaceDir

    const dir = await turnWorkspaceDir(id, before, 'Use the write_file tool')

    expect(dir).toBe(path.join(readable(), '2026-11-19 Use the write_file tool'))
    expect(await onDisk()).toEqual(['2026-11-19 Use the write_file tool'])
  })

  it('creates a folder not yet on disk under that name', async () => {
    const { id } = await createSession()
    const planned = (await workspaceOf(id)).hostPath

    const dir = await turnWorkspaceDir(id, planned, 'Use the write_file tool')

    expect(dir).toBe(path.join(readable(), '2026-11-19 Use the write_file tool'))
    expect((await fs.stat(dir)).isDirectory()).toBe(true)
  })

  it('leaves nothing for the Title the turn then gives to rename', async () => {
    const { id } = await createSession()
    const before = (await harnessSessionFor(id, 'Assistant')).workspaceDir
    await turnWorkspaceDir(id, before, 'Cat poster')
    const moved: Array<[string, string]> = []
    const stop = onWorkspaceRenamed((from, to) => moved.push([from, to]))
    try {
      await renameSession(id, 'Cat poster')
    } finally {
      stop()
    }

    expect(moved).toEqual([])
    expect(await onDisk()).toEqual(['2026-11-19 Cat poster'])
  })

  it('leaves a Session that already has a title alone', async () => {
    const { id } = await createSession()
    await renameSession(id, 'Cat poster')
    const before = await ensureSessionWorkspace(id)

    expect(await turnWorkspaceDir(id, before, 'Something else')).toBe(before)
    expect(await onDisk()).toEqual(['2026-11-19 Cat poster'])
  })
})
