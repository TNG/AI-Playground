import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false, getAppPath: () => '/tmp' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => {}, on: () => {} },
  net: { fetch: () => Promise.reject(new Error('no network in tests')) },
}))

const { openHermesDashboard, wireHermesService } =
  await import('../../agent/hermes/hermesIntegration')
const { hermesDashboardError } = await import('../../adapters/backends/hermesBackendService')
const { onKernelEvent } = await import('../../kernel/kernelBus')
import type { HermesBackendService } from '../../adapters/backends/hermesBackendService'
import type { HermesDashboardTarget } from '../../agent/hermes/hermesDashboardWindow'
import type { HermesDashboardPhase, HermesDashboardState } from '@/types/agentIpc'

function fakeService(
  start: (onPhase: (phase: HermesDashboardPhase) => void) => Promise<string>,
  access?: { headers: Record<string, string> },
) {
  let running = false
  const service = {
    setIntegrationProvider: () => {},
    setDashboardHooks: () => {},
    dashboardIsRunning: () => running,
    dashboardAccess: () => access,
    ensureDashboard: vi.fn(async (onPhase: (phase: HermesDashboardPhase) => void) => {
      const url = await start(onPhase)
      running = true
      return url
    }),
  }
  wireHermesService(service as unknown as HermesBackendService)
  return service
}

function recordStates(): HermesDashboardState[] {
  const states: HermesDashboardState[] = []
  onKernelEvent((event) => {
    if (event.type === 'hermes-dashboard') states.push(event.state)
  })
  return states
}

describe('opening the Hermes dashboard', () => {
  it('opens one browser tab for clicks made while it starts, and says what it waits on', async () => {
    let finish: (url: string) => void = () => {}
    fakeService((onPhase) => {
      onPhase('gateway')
      onPhase('build')
      return new Promise((resolve) => (finish = resolve))
    })
    const states = recordStates()
    const openUrl = vi.fn(async (_target: HermesDashboardTarget) => {})

    const clicks = [
      openHermesDashboard(undefined, openUrl),
      openHermesDashboard(undefined, openUrl),
      openHermesDashboard(undefined, openUrl),
    ]
    await Promise.resolve()
    finish('http://127.0.0.1:19100')
    await Promise.all(clicks)

    expect(openUrl).toHaveBeenCalledTimes(1)
    expect(openUrl).toHaveBeenCalledWith({ launch: 'http://127.0.0.1:19100' })
    expect(states).toEqual([
      { status: 'starting', phase: 'gateway' },
      { status: 'starting', phase: 'build' },
      { status: 'ready' },
    ])
  })

  it("opens a one-use launch link minted with the dashboard token, then the Session's chat", async () => {
    const headers = { 'X-Hermes-Session-Token': 'secret' }
    fakeService(async () => 'http://127.0.0.1:19100', { headers })
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) =>
        String(input).endsWith('/api/webapp/window-ticket')
          ? new Response(JSON.stringify({ ticket: 'tkt-1' }), { status: 200 })
          : new Response('{}', { status: String(input).endsWith('/session-1') ? 200 : 404 }),
      )
    const open = vi.fn(async (_target: HermesDashboardTarget) => {})

    await openHermesDashboard('session-1', open)
    await openHermesDashboard('unknown', open)

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:19100/api/webapp/window-ticket',
      expect.objectContaining({ method: 'POST', headers }),
    )
    expect(open.mock.calls).toEqual([
      [
        {
          launch: 'http://127.0.0.1:19100/webapp/launch#ticket=tkt-1',
          chat: 'http://127.0.0.1:19100/chat?resume=session-1',
        },
      ],
      [{ launch: 'http://127.0.0.1:19100/webapp/launch#ticket=tkt-1', chat: undefined }],
    ])
    fetchMock.mockRestore()
  })

  it('ends on the Session asked for last when one is asked for while the window opens', async () => {
    fakeService(async () => 'http://127.0.0.1:19100', { headers: {} })
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) =>
        String(input).endsWith('/api/webapp/window-ticket')
          ? new Response(JSON.stringify({ ticket: 'tkt' }), { status: 200 })
          : new Response('{}', { status: 200 }),
      )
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

    expect(opened).toEqual([
      'http://127.0.0.1:19100/chat?resume=session-a',
      'http://127.0.0.1:19100/chat?resume=session-b',
    ])
    fetchMock.mockRestore()
  })

  it('says to update Hermes when it has no window-ticket endpoint', async () => {
    fakeService(async () => 'http://127.0.0.1:19100', { headers: {} })
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('<html>Not Found</html>', { status: 404 }))

    await expect(openHermesDashboard(undefined, async () => {})).rejects.toMatchObject({
      problem: 'outdated',
    })
    fetchMock.mockRestore()
  })

  it('reports a refused launch ticket without a parse error when the body is not JSON', async () => {
    fakeService(async () => 'http://127.0.0.1:19100', { headers: {} })
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('<html>Internal Server Error</html>', { status: 500 }))

    const failure = await openHermesDashboard(undefined, async () => {}).catch((e: Error) => e)

    expect(failure).toMatchObject({ message: expect.stringContaining('HTTP 500') })
    expect(failure).not.toHaveProperty('problem')
    fetchMock.mockRestore()
  })

  it('reports a launch ticket answer without a ticket as refused', async () => {
    fakeService(async () => 'http://127.0.0.1:19100', { headers: {} })
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 200 }))

    await expect(openHermesDashboard(undefined, async () => {})).rejects.toThrow(
      'Hermes refused a dashboard launch ticket (HTTP 200)',
    )
    fetchMock.mockRestore()
  })

  it('settles back to idle with the reason when the start fails', async () => {
    fakeService(async () => {
      throw hermesDashboardError('timeout', 'Hermes dashboard did not start in time')
    })
    const states = recordStates()

    await expect(openHermesDashboard(undefined, async () => {})).rejects.toMatchObject({
      problem: 'timeout',
    })
    expect(states.at(-1)).toEqual({ status: 'idle' })
  })
})
