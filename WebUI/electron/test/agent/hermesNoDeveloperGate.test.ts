import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false, getAppPath: () => '/tmp' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => {}, on: () => {} },
  net: { fetch: () => Promise.reject(new Error('no network in tests')) },
}))

vi.mock('../../kernel/developerMode.ts', () => ({ isDeveloperMode: () => false }))

const hermesService = vi.fn()
vi.mock('../../agent/hermes/hermesIntegration.ts', () => ({
  hermesService,
  hermesIntegration: vi.fn(),
}))

const { startHermesTurn } = await import('../../agent/hermes/hermesTurnRunner')

// An installed build runs a Hermes turn like any other; the harness is no longer developer-gated.

describe('Hermes outside developer mode', () => {
  it('proceeds to the service check instead of refusing the turn', async () => {
    const result = await startHermesTurn('turn-1', 'hi', {
      sessionId: 'aipg-agent-gate',
      workspaceDir: '/tmp',
      harness: 'hermes',
      modelConfig: { source: 'local', model: 'm', backend: 'llamaCPP', baseUrl: 'http://x' },
    } as never)
    expect(hermesService).toHaveBeenCalled()
    expect(result).toMatchObject({ success: false })
    expect(!result.success && result.error).toMatch(/not installed/)
  })
})
