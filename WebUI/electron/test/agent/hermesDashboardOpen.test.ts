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
    const openUrl = vi.fn(async (_url: string) => {})

    const clicks = [
      openHermesDashboard(undefined, openUrl),
      openHermesDashboard(undefined, openUrl),
      openHermesDashboard(undefined, openUrl),
    ]
    await Promise.resolve()
    finish('http://127.0.0.1:19100')
    await Promise.all(clicks)

    expect(openUrl).toHaveBeenCalledTimes(1)
    expect(openUrl).toHaveBeenCalledWith('http://127.0.0.1:19100')
    expect(states).toEqual([
      { status: 'starting', phase: 'gateway' },
      { status: 'starting', phase: 'build' },
      { status: 'ready' },
    ])
  })

  it('opens a one-use launch link minted with the dashboard token', async () => {
    const headers = { 'X-Hermes-Session-Token': 'secret' }
    fakeService(async () => 'http://127.0.0.1:19100', { headers })
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ ticket: 'tkt-1' }), { status: 200 }))
    const openUrl = vi.fn(async (_url: string) => {})

    await openHermesDashboard('session-1', openUrl)

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:19100/api/webapp/window-ticket',
      expect.objectContaining({ method: 'POST', headers }),
    )
    expect(openUrl).toHaveBeenCalledWith('http://127.0.0.1:19100/webapp/launch#ticket=tkt-1')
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
