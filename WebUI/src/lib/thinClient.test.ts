import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isThinClient,
  pickWorkstationFolder,
  rendersWorkstation,
  resetThinClientForTest,
} from './thinClient'

function status(activeMode: string, configuredMode: string) {
  ;(globalThis as Record<string, unknown>).window = {
    electronAPI: { remoteKernel: { getStatus: async () => ({ activeMode, configuredMode }) } },
  }
}

beforeEach(() => resetThinClientForTest())

describe('thin client detection', () => {
  it("renders the workstation's files only while actually connected as a client", async () => {
    status('client', 'client')
    expect(await rendersWorkstation()).toBe(true)
  })

  it('owns its files when it fell back to running locally, though it still yields schedules', async () => {
    status('off', 'client')
    expect(await rendersWorkstation()).toBe(false)
    expect(await isThinClient()).toBe(true)
  })

  it("never opens this device's folder dialog for a folder the workstation will use", async () => {
    const showOpenDialog = vi.fn(async () => ({ canceled: false, filePaths: ['/home/me/x'] }))
    status('client', 'client')
    ;(window.electronAPI as Record<string, unknown>).showOpenDialog = showOpenDialog

    expect(await pickWorkstationFolder()).toBeUndefined()
    expect(showOpenDialog).not.toHaveBeenCalled()

    resetThinClientForTest()
    status('off', 'off')
    ;(window.electronAPI as Record<string, unknown>).showOpenDialog = showOpenDialog
    expect(await pickWorkstationFolder()).toBe('/home/me/x')
  })

  it('is a plain app when the status cannot be read', async () => {
    ;(globalThis as Record<string, unknown>).window = { electronAPI: {} }
    expect(await rendersWorkstation()).toBe(false)
  })
})
