import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false, getAppPath: () => '/tmp' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => {}, on: () => {} },
  net: { fetch: () => Promise.reject(new Error('no network in tests')) },
}))

vi.mock('../../kernel/developerMode.ts', () => ({ isDeveloperMode: () => true }))

const preferences = vi.hoisted(() => ({ hermesToolSandbox: true }))
vi.mock('../../persist/preferencesFile.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../persist/preferencesFile.ts')>()),
  readPreferenceSection: async (section: string) =>
    section === 'developerSettings' ? { hermesToolSandbox: preferences.hermesToolSandbox } : {},
}))

const runtime = vi.hoisted(() => ({ ready: false }))
vi.mock('../../adapters/containerRuntime.ts', () => ({
  findContainerRuntime: () => '/opt/homebrew/bin/docker',
  containerRuntimeStatus: async () =>
    runtime.ready
      ? { ready: true, binary: '/opt/homebrew/bin/docker' }
      : { ready: false, binary: '/opt/homebrew/bin/docker', reason: 'colima is not running' },
  removeLabelledContainers: async () => 0,
}))

const hermesService = vi.fn(() => null)
vi.mock('../../agent/hermes/hermesIntegration.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../agent/hermes/hermesIntegration.ts')>()),
  hermesService,
}))

const { startHermesTurn } = await import('../../agent/hermes/hermesTurnRunner')
const { HERMES_SANDBOX_UNAVAILABLE } = await import('../../agent/hermes/hermesIntegration')

const turn = (id: string) =>
  startHermesTurn(id, 'hi', {
    sessionId: `aipg-agent-${id}`,
    workspaceDir: '/tmp',
    harness: 'hermes',
    modelConfig: { source: 'local', model: 'm', backend: 'llamaCPP', baseUrl: 'http://x' },
  } as never)

// Settings → Developer asked for the container: without a runtime the turn must not fall back
// to Hermes' unsandboxed host tools.
describe('Hermes with its tools set to run in a container', () => {
  beforeEach(() => {
    hermesService.mockClear()
    preferences.hermesToolSandbox = true
    runtime.ready = false
  })

  it('refuses the turn before touching the sidecar when no runtime answers', async () => {
    const result = await turn('no-runtime')
    expect(result).toEqual({ success: false, error: HERMES_SANDBOX_UNAVAILABLE })
    expect(HERMES_SANDBOX_UNAVAILABLE).toMatch(/colima start/)
    expect(hermesService).not.toHaveBeenCalled()
  })

  it('goes on to the sidecar once the runtime answers', async () => {
    runtime.ready = true
    const result = await turn('runtime-up')
    expect(result).toMatchObject({ success: false, error: expect.stringMatching(/not installed/) })
    expect(hermesService).toHaveBeenCalled()
  })

  it('needs no runtime while the setting is off', async () => {
    preferences.hermesToolSandbox = false
    const result = await turn('setting-off')
    expect(result).toMatchObject({ success: false, error: expect.stringMatching(/not installed/) })
    expect(hermesService).toHaveBeenCalled()
  })
})
