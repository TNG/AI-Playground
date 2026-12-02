import { beforeEach, describe, expect, it } from 'vitest'
import { isThinClient, rendersWorkstation, resetThinClientForTest } from './thinClient'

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

  it('is a plain app when the status cannot be read', async () => {
    ;(globalThis as Record<string, unknown>).window = { electronAPI: {} }
    expect(await rendersWorkstation()).toBe(false)
  })
})
