import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false, getAppPath: () => '/tmp' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => {}, on: () => {} },
  net: { fetch: () => Promise.reject(new Error('no network in tests')) },
}))

const { openHermesDashboard, wireHermesService } =
  await import('../../agent/hermes/hermesIntegration')
const { onKernelEvent } = await import('../../kernel/kernelBus')
import type {
  HermesBackendService,
  HermesWebappReadiness,
} from '../../adapters/backends/hermesBackendService'
import type { HermesDashboardTarget } from '../../agent/hermes/hermesDashboardWindow'
import type { HermesDashboardState } from '@/types/agentIpc'

const WEBAPP = 'http://127.0.0.1:19200'
const headers = { 'X-Hermes-Session-Token': 'secret' }

type FakeHermes = {
  setUp?: boolean
  gatewayRunning?: boolean
  startGateway?: () => Promise<string>
  webappReady?: () => Promise<HermesWebappReadiness>
}

function fakeService(fake: FakeHermes = {}) {
  let gateway = fake.gatewayRunning ?? true
  let serving = false
  const service = {
    setIntegrationProvider: () => {},
    setDashboardHooks: () => {},
    serviceIsSetUp: async () => fake.setUp ?? true,
    gatewayAccess: () => (gateway ? { baseUrl: 'http://127.0.0.1:8642', headers: {} } : undefined),
    start: vi.fn(async () => {
      const status = fake.startGateway ? await fake.startGateway() : 'running'
      gateway = status === 'running'
      return status
    }),
    webappUrl: () => WEBAPP,
    webappAccess: () => (gateway && serving ? { baseUrl: WEBAPP, headers } : undefined),
    waitForWebapp: vi.fn(async () => {
      const readiness = fake.webappReady ? await fake.webappReady() : 'serving'
      serving = readiness === 'serving'
      return readiness
    }),
  }
  wireHermesService(service as unknown as HermesBackendService)
  return service
}

function fakeWebappHttp(knownSessions: string[] = []) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    if (url === `${WEBAPP}/api/webapp/window-ticket`) {
      return new Response(JSON.stringify({ ticket: 'tkt-1' }), { status: 200 })
    }
    const known = knownSessions.some((id) => url === `${WEBAPP}/api/sessions/${id}`)
    return new Response('{}', { status: known ? 200 : 404 })
  })
}

function recordStates(): HermesDashboardState[] {
  const states: HermesDashboardState[] = []
  onKernelEvent((event) => {
    if (event.type === 'hermes-dashboard') states.push(event.state)
  })
  return states
}

const LAUNCH = `${WEBAPP}/webapp/launch#ticket=tkt-1`

describe('opening Hermes', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("signs the window in with a launch link minted with the session token, then opens the Session's route", async () => {
    fakeService()
    const fetchMock = fakeWebappHttp(['session 1'].map(encodeURIComponent))
    const open = vi.fn(async (_target: HermesDashboardTarget) => {})

    await openHermesDashboard('session 1', open)

    expect(fetchMock).toHaveBeenCalledWith(
      `${WEBAPP}/api/sessions/session%201`,
      expect.objectContaining({ headers }),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      `${WEBAPP}/api/webapp/window-ticket`,
      expect.objectContaining({ method: 'POST', headers }),
    )
    expect(open).toHaveBeenCalledWith({ launch: LAUNCH, chat: `${WEBAPP}/#/session%201` })
  })

  it("opens the Webapp's start page for a Session Hermes does not know yet", async () => {
    fakeService()
    fakeWebappHttp([])
    const open = vi.fn(async (_target: HermesDashboardTarget) => {})

    await openHermesDashboard('unknown', open)
    await openHermesDashboard(undefined, open)

    expect(open.mock.calls).toEqual([[{ launch: LAUNCH }], [{ launch: LAUNCH }]])
  })

  it('opens one window for clicks made while the gateway starts, and says it waits on it', async () => {
    let finish: (status: string) => void = () => {}
    const service = fakeService({
      gatewayRunning: false,
      startGateway: () => new Promise((resolve) => (finish = resolve)),
    })
    fakeWebappHttp()
    const states = recordStates()
    const open = vi.fn(async (_target: HermesDashboardTarget) => {})

    const clicks = [
      openHermesDashboard(undefined, open),
      openHermesDashboard(undefined, open),
      openHermesDashboard(undefined, open),
    ]
    await vi.waitFor(() => expect(service.start).toHaveBeenCalled())
    finish('running')
    await Promise.all(clicks)

    expect(service.start).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledTimes(1)
    expect(states).toEqual([{ status: 'starting', phase: 'gateway' }, { status: 'ready' }])
  })

  it('opens without a starting state once the gateway already serves the Webapp', async () => {
    const service = fakeService()
    fakeWebappHttp()
    await openHermesDashboard(undefined, async () => {})
    const states = recordStates()

    await openHermesDashboard(undefined, async () => {})

    expect(service.waitForWebapp).toHaveBeenCalledTimes(1)
    expect(states).toEqual([{ status: 'ready' }])
  })

  it('ends on the Session asked for last when one is asked for while the window opens', async () => {
    fakeService()
    fakeWebappHttp(['session-a', 'session-b'])
    let release: () => void = () => {}
    const opened: (string | undefined)[] = []
    const open = vi.fn(async (target: HermesDashboardTarget) => {
      opened.push(target.chat)
      if (opened.length === 1) await new Promise<void>((resolve) => (release = resolve))
    })

    const first = openHermesDashboard('session-a', open)
    await vi.waitFor(() => expect(opened).toHaveLength(1))
    const second = openHermesDashboard('session-b', open)
    release()
    await Promise.all([first, second])

    expect(opened).toEqual([`${WEBAPP}/#/session-a`, `${WEBAPP}/#/session-b`])
  })

  it.each<[string, FakeHermes, string]>([
    ['Hermes is not installed', { setUp: false, gatewayRunning: false }, 'not-installed'],
    [
      'the gateway does not start',
      { gatewayRunning: false, startGateway: async () => 'failed' },
      'gateway',
    ],
    ['the Webapp bundle is missing', { webappReady: async () => 'missing' }, 'outdated'],
    ['the Webapp bundle is stale', { webappReady: async () => 'stale' }, 'outdated'],
    [
      'the Webapp is still starting after the wait',
      { webappReady: async () => 'starting' },
      'timeout',
    ],
    ['Hermes was stopped meanwhile', { webappReady: async () => 'stopped' }, 'stopped'],
  ])('reports why it cannot open when %s', async (_case, fake, problem) => {
    fakeService(fake)
    const fetchMock = fakeWebappHttp()
    const states = recordStates()
    const open = vi.fn(async (_target: HermesDashboardTarget) => {})

    await expect(openHermesDashboard(undefined, open)).rejects.toMatchObject({ problem })
    expect(open).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(states.at(-1)).toEqual({ status: 'idle' })
  })

  it('says to update Hermes when it has no window-ticket endpoint', async () => {
    fakeService()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html>Not Found</html>', { status: 404 }),
    )

    await expect(openHermesDashboard(undefined, async () => {})).rejects.toMatchObject({
      problem: 'outdated',
    })
  })

  it('reports a refused launch ticket without a parse error when the body is not JSON', async () => {
    fakeService()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html>Internal Server Error</html>', { status: 500 }),
    )

    const failure = await openHermesDashboard(undefined, async () => {}).catch((e: Error) => e)

    expect(failure).toMatchObject({ message: expect.stringContaining('HTTP 500') })
    expect(failure).not.toHaveProperty('problem')
  })

  it('reports a launch ticket answer without a ticket as refused', async () => {
    fakeService()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))

    await expect(openHermesDashboard(undefined, async () => {})).rejects.toThrow(
      'Hermes refused a window ticket (HTTP 200)',
    )
  })
})
