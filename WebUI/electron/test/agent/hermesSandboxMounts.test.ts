import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const dirs = vi.hoisted(() => ({ real: '', demo: '' }))
const preferences = vi.hoisted(() => ({ developerSettings: undefined as unknown }))

vi.mock('../../persist/userDataPaths.ts', () => ({
  getSessionsDir: () => dirs.real,
  getLegacySessionsDir: () => dirs.real,
  getAppWorkspacesDir: () => `${dirs.real}-workspaces`,
  getSessionsDemoDir: () => dirs.demo,
  getLegacySessionsDemoDir: () => dirs.demo,
  getAppWorkspacesDemoDir: () => `${dirs.demo}-workspaces`,
}))

vi.mock('../../persist/preferencesFile.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../persist/preferencesFile.ts')>()),
  readPreferenceSection: async (section: string) =>
    section === 'developerSettings' ? preferences.developerSettings : undefined,
}))

vi.mock('../../observability/logger', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { createSession, resetSessionsForTest, setSessionDeps } =
  await import('../../session/sessions')
const { ensureSessionWorkspace } = await import('../../session/sessionWorkspace')
const { sessionFolderPaths } = await import('../../persist/sessionFiles')
const { harnessSessionFor, markAssistantTurn } = await import('../../session/sessionHarness')
const { HARNESS_CHAT_PRESET } = await import('@/lib/harnessChatPreset')
const {
  hermesSandbox,
  hermesSandboxSessions,
  hermesToolSandboxEnabled,
  resolveHermesSandbox,
  sandboxTurnMounts,
  sandboxTurnOf,
} = await import('../../agent/hermes/hermesSandboxMounts')

const everything = { exists: () => true }

const turn = (overrides: Partial<Parameters<typeof sandboxTurnMounts>[0]> = {}) => ({
  sessionRef: 'one',
  harnessSessionId: 'aipg-agent-1',
  workspaceDir: '/home/me/ws-one',
  ownWorkspace: true,
  ownAttachments: true,
  attachments: { dir: '/data/sessions/one/att', reference: '/attachments' },
  ...overrides,
})

describe('where the tool container sees a turn', () => {
  it("puts a Session's own Workspace and attachments at paths named after the Session", () => {
    expect(sandboxTurnMounts(turn())).toEqual({
      workspaceMount: '/sessions/one',
      attachmentsMount: '/attachments/one',
    })
  })

  it("puts an Agent's override, which is no Session's Workspace, under its Harness Session", () => {
    expect(sandboxTurnMounts(turn({ ownWorkspace: false }))).toEqual({
      workspaceMount: '/runs/aipg-agent-1',
      attachmentsMount: '/attachments/one',
    })
  })

  it('keeps a game folder, whose attachments live in it, to one mount', () => {
    const game = turn({
      sessionRef: undefined,
      ownWorkspace: false,
      ownAttachments: false,
      attachments: { dir: '/home/me/games/asteroids/attachments', reference: 'attachments' },
    })
    expect(sandboxTurnMounts(game)).toEqual({ workspaceMount: '/runs/aipg-agent-1' })
  })

  it("keeps a trial Agent's attachments apart from the Session's", () => {
    expect(sandboxTurnMounts(turn({ ownWorkspace: false, ownAttachments: false }))).toEqual({
      workspaceMount: '/runs/aipg-agent-1',
      attachmentsMount: '/attachments/aipg-agent-1',
    })
  })
})

describe("the tool container's mounts", () => {
  const sessions = [
    { id: 'two', workspaceDir: '/home/me/ws-two', attachmentsDir: '/data/sessions/two/att' },
    { id: 'one', workspaceDir: '/home/me/ws-one', attachmentsDir: '/data/sessions/one/att' },
  ]

  it('mounts every Hermes Session, attachments read-only, and works in the turn Session', () => {
    const sandbox = hermesSandbox(sessions, turn(), everything)
    expect(sandbox.volumes).toEqual([
      '/data/sessions/one/att:/attachments/one:ro',
      '/data/sessions/two/att:/attachments/two:ro',
      '/home/me/ws-one:/sessions/one',
      '/home/me/ws-two:/sessions/two',
    ])
    expect(sandbox.cwd).toBe('/sessions/one')
    expect(sandbox.workspaceMount).toBe('/sessions/one')
    expect(sandbox.attachmentsMount).toBe('/attachments/one')
  })

  it("adds a turn folder that is no Session's beside them", () => {
    const site = turn({ ownWorkspace: false, workspaceDir: '/home/me/site' })
    const sandbox = hermesSandbox(sessions, site, everything)
    expect(sandbox.volumes).toContain('/home/me/site:/runs/aipg-agent-1')
    expect(sandbox.volumes).toContain('/home/me/ws-one:/sessions/one')
    expect(sandbox.cwd).toBe('/runs/aipg-agent-1')
  })

  it('leaves out folders that do not exist, so Docker does not create them', () => {
    const sandbox = hermesSandbox(sessions, null, { exists: (dir) => dir.includes('ws-') })
    expect(sandbox.volumes).toEqual([
      '/home/me/ws-one:/sessions/one',
      '/home/me/ws-two:/sessions/two',
    ])
  })

  it('gives the dashboard every Session with no turn of its own', () => {
    const sandbox = hermesSandbox(sessions, null, everything)
    expect(sandbox.cwd).toBe('/sessions')
    expect(sandbox.attachmentsMount).toBeUndefined()
  })

  it('keeps one fingerprint for the same mounts, whichever Session the turn is in', () => {
    const a = hermesSandbox(sessions, turn(), everything)
    const two = turn({
      sessionRef: 'two',
      workspaceDir: '/home/me/ws-two',
      attachments: { dir: '/data/sessions/two/att', reference: '/attachments' },
    })
    const b = hermesSandbox([...sessions].reverse(), two, everything)
    expect(a.fingerprint).toBe(b.fingerprint)
    expect(a.cwd).not.toBe(b.cwd)
  })

  it('changes the fingerprint when a Session, a Workspace or the image changes', () => {
    const base = hermesSandbox(sessions, null, everything).fingerprint
    const added = [...sessions, { id: 'three', workspaceDir: '/home/me/ws-three' }]
    expect(hermesSandbox(added, null, everything).fingerprint).not.toBe(base)
    const moved = [{ ...sessions[0], workspaceDir: '/home/me/elsewhere' }, sessions[1]]
    expect(hermesSandbox(moved, null, everything).fingerprint).not.toBe(base)
    expect(hermesSandbox(sessions, null, { ...everything, image: 'x' }).fingerprint).not.toBe(base)
  })
})

describe('reading the sandbox inputs', () => {
  beforeAll(async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'aipg-sandbox-')))
    dirs.real = path.join(root, 'sessions')
    dirs.demo = path.join(root, 'sessions-demo')
  })

  beforeEach(() => {
    setSessionDeps({ isDemoMode: () => false })
    preferences.developerSettings = undefined
  })

  afterEach(async () => {
    resetSessionsForTest()
    await fs.rm(dirs.real, { recursive: true, force: true })
    await fs.rm(`${dirs.real}-workspaces`, { recursive: true, force: true })
  })

  async function sessionOn(harness: 'pi' | 'hermes') {
    const { id } = await createSession()
    const workspace = await ensureSessionWorkspace(id)
    const { harnessSessionId } = await harnessSessionFor(id, HARNESS_CHAT_PRESET)
    await markAssistantTurn(id, harnessSessionId, harness)
    return { id, workspace: await fs.realpath(workspace), harnessSessionId }
  }

  it('is off until Settings → Developer turns it on', async () => {
    expect(await hermesToolSandboxEnabled()).toBe(false)
    preferences.developerSettings = { hermesToolSandbox: false }
    expect(await hermesToolSandboxEnabled()).toBe(false)
    preferences.developerSettings = { hermesToolSandbox: true }
    expect(await hermesToolSandboxEnabled()).toBe(true)
  })

  it('lists only the Sessions on Hermes, plus the one a turn names', async () => {
    const hermes = await sessionOn('hermes')
    const pi = await sessionOn('pi')

    const listed = await hermesSandboxSessions()
    expect(listed.map((session) => session.id)).toEqual([hermes.id])
    expect(listed[0].workspaceDir).toBe(hermes.workspace)

    const withPi = await hermesSandboxSessions(pi.id)
    expect(withPi.map((session) => session.id).sort()).toEqual([hermes.id, pi.id].sort())
  })

  it("recognises a Session's own Workspace and attachments", async () => {
    const hermes = await sessionOn('hermes')
    const attachments = sessionFolderPaths(hermes.id).attachmentsDir
    await fs.mkdir(attachments, { recursive: true })

    const own = sandboxTurnOf({
      sessionRef: hermes.id,
      harnessSessionId: hermes.harnessSessionId,
      workspaceDir: hermes.workspace,
      attachments: { dir: attachments, reference: '/attachments' },
    })
    expect(own.ownWorkspace).toBe(true)
    expect(own.ownAttachments).toBe(true)

    const elsewhere = await fs.mkdtemp(path.join(dirs.real, 'override-'))
    const override = sandboxTurnOf({
      sessionRef: hermes.id,
      harnessSessionId: 'aipg-agent-run',
      workspaceDir: elsewhere,
      attachments: { dir: attachments, reference: '/attachments' },
    })
    expect(override.ownWorkspace).toBe(false)
    expect(override.ownAttachments).toBe(true)
  })

  it("mounts the turn Session's real folders and works in its path", async () => {
    const hermes = await sessionOn('hermes')
    const attachments = sessionFolderPaths(hermes.id).attachmentsDir
    await fs.mkdir(attachments, { recursive: true })
    const sandbox = await resolveHermesSandbox(
      sandboxTurnOf({
        sessionRef: hermes.id,
        harnessSessionId: hermes.harnessSessionId,
        workspaceDir: hermes.workspace,
        attachments: { dir: attachments, reference: '/attachments' },
      }),
    )
    expect(sandbox.volumes).toEqual([
      `${await fs.realpath(attachments)}:/attachments/${hermes.id}:ro`,
      `${hermes.workspace}:/sessions/${hermes.id}`,
    ])
    expect(sandbox.cwd).toBe(`/sessions/${hermes.id}`)
  })
})
