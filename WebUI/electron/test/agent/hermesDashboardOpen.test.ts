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
import type { HermesBackendService } from '../../adapters/backends/hermesBackendService'
import type { HermesDashboardTarget } from '../../agent/hermes/hermesDashboardWindow'
import type { HermesDashboardPhase, HermesDashboardState } from '@/types/agentIpc'

const WEBAPP = 'http://127.0.0.1:19200'
const headers = { 'X-Hermes-Session-Token': 'secret' }

type OnPhase = (phase: HermesDashboardPhase) => void

function fakeService(ensure?: (onPhase: OnPhase) => Promise<void>) {
  let serving = false
  const service = {
    setIntegrationProvider: () => {},
    setDashboardHooks: () => {},
    webappAccess: () => (serving ? { baseUrl: WEBAPP, headers } : undefined),
    ensureWebapp: vi.fn(async (onPhase: OnPhase) => {
      if (serving) return { baseUrl: WEBAPP, headers }
      await ensure?.(onPhase)
      serving = true
      return { baseUrl: WEBAPP, headers }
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

  it('opens one window for clicks made while Hermes gets ready, and says what it waits on', async () => {
    let finish: () => void = () => {}
    const service = fakeService(async (onPhase) => {
      onPhase('gateway')
      await new Promise<void>((resolve) => (finish = resolve))
      onPhase('build')
    })
    fakeWebappHttp()
    const states = recordStates()
    const open = vi.fn(async (_target: HermesDashboardTarget) => {})

    const clicks = [
      openHermesDashboard(undefined, open),
      openHermesDashboard(undefined, open),
      openHermesDashboard(undefined, open),
    ]
    await vi.waitFor(() => expect(service.ensureWebapp).toHaveBeenCalled())
    finish()
    await Promise.all(clicks)

    expect(service.ensureWebapp).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledTimes(1)
    expect(states).toEqual([
      { status: 'starting', phase: 'gateway' },
      { status: 'starting', phase: 'build' },
      { status: 'ready' },
    ])
  })

  it('opens without a starting state once the gateway already serves the Webapp', async () => {
    fakeService(async (onPhase) => onPhase('gateway'))
    fakeWebappHttp()
    await openHermesDashboard(undefined, async () => {})
    const states = recordStates()

    await openHermesDashboard(undefined, async () => {})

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

  it('reports why Hermes cannot serve its Webapp, without asking it for a window', async () => {
    fakeService(async () => {
      throw Object.assign(new Error("Hermes' Webapp build failed"), { problem: 'build' })
    })
    const fetchMock = fakeWebappHttp()
    const states = recordStates()
    const open = vi.fn(async (_target: HermesDashboardTarget) => {})

    await expect(openHermesDashboard(undefined, open)).rejects.toMatchObject({ problem: 'build' })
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
