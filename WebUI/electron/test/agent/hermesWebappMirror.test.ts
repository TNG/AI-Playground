import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false, getAppPath: () => '/tmp' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => {}, on: () => {} },
  net: { fetch: () => Promise.reject(new Error('no network in tests')) },
}))

const mirrored = vi.hoisted(() => [] as { id: string; access: unknown }[])
vi.mock('../../agent/hermes/hermesSessionMirror', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../agent/hermes/hermesSessionMirror')>()),
  mirrorHermesSession: async (id: string, access: unknown) => {
    mirrored.push({ id, access })
  },
}))

const { openHermesDashboard, wireHermesService } =
  await import('../../agent/hermes/hermesIntegration')
const { onKernelEvent } = await import('../../kernel/kernelBus')
import type {
  HermesBackendService,
  HermesDashboardHooks,
} from '../../adapters/backends/hermesBackendService'
import type { HermesDashboardState } from '@/types/agentIpc'

// Turns typed in Hermes' Webapp are mirrored into their AIPG Session while the gateway serves it.

const WEBAPP = 'http://127.0.0.1:19200'
const headers = { 'X-Hermes-Session-Token': 'secret' }
const access = { baseUrl: WEBAPP, headers }

let hooks: HermesDashboardHooks = {}
let serving = false
let sessions: Record<string, unknown>[] = []

function wire() {
  wireHermesService({
    setIntegrationProvider: () => {},
    setDashboardHooks: (next: HermesDashboardHooks) => (hooks = next),
    gatewayAccess: () => ({ baseUrl: 'http://127.0.0.1:8642', headers: {} }),
    webappAccess: () => (serving ? access : undefined),
    waitForWebapp: async () => 'serving',
  } as unknown as HermesBackendService)
}

function setServing(value: boolean) {
  serving = value
  hooks.onWebappServing?.(value)
}

async function nextPoll() {
  await vi.advanceTimersByTimeAsync(3000)
}

beforeEach(() => {
  vi.useFakeTimers()
  mirrored.length = 0
  sessions = [{ id: 's1', last_active: 1, message_count: 2 }]
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    if (url.startsWith(`${WEBAPP}/api/sessions?`)) {
      return new Response(JSON.stringify({ sessions }), { status: 200 })
    }
    if (url === `${WEBAPP}/api/webapp/window-ticket`) {
      return new Response(JSON.stringify({ ticket: 't' }), { status: 200 })
    }
    return new Response('{}', { status: 404 })
  })
  wire()
})

afterEach(() => {
  setServing(false)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("mirroring the Webapp's turns", () => {
  it("reads the Webapp listener's sessions with the session token while the Webapp serves", async () => {
    setServing(true)
    await vi.waitFor(() => expect(mirrored).toEqual([{ id: 's1', access }]))
    expect(fetch).toHaveBeenCalledWith(
      `${WEBAPP}/api/sessions?limit=20&order=recent`,
      expect.objectContaining({ headers }),
    )
  })

  it('mirrors a session again only once it changed, under the id AIPG knows it by', async () => {
    setServing(true)
    await vi.waitFor(() => expect(mirrored).toHaveLength(1))
    await nextPoll()
    expect(mirrored).toHaveLength(1)

    sessions = [{ id: 's1-rotated', _lineage_root_id: 's1', last_active: 2, message_count: 1 }]
    await nextPoll()
    expect(mirrored.map((call) => call.id)).toEqual(['s1', 's1'])
  })

  it('stops polling while the Webapp does not serve, and rereads every session once it does', async () => {
    setServing(true)
    await vi.waitFor(() => expect(mirrored).toHaveLength(1))
    setServing(false)
    vi.mocked(fetch).mockClear()
    await nextPoll()
    expect(fetch).not.toHaveBeenCalled()

    setServing(true)
    await vi.waitFor(() => expect(mirrored).toHaveLength(2))
  })
})

describe('the Open Hermes state', () => {
  function recordStates(): HermesDashboardState[] {
    const states: HermesDashboardState[] = []
    onKernelEvent((event) => {
      if (event.type === 'hermes-dashboard') states.push(event.state)
    })
    return states
  }

  it('drops back to idle when the gateway stops serving the Webapp', async () => {
    setServing(true)
    await openHermesDashboard(undefined, async () => {})
    const states = recordStates()

    setServing(false)

    expect(states).toEqual([{ status: 'idle' }])
  })

  it('stays put while Open Hermes restarts the gateway', async () => {
    setServing(true)
    let release: (() => void) | undefined
    const opening = openHermesDashboard(
      undefined,
      () => new Promise<void>((resolve) => (release = resolve)),
    )
    await vi.waitFor(() => expect(release).not.toBe(undefined))
    const states = recordStates()

    setServing(false)
    release?.()
    await opening

    expect(states).toEqual([])
  })
})
