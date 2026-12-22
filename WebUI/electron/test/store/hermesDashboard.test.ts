import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import enUS from '@/assets/i18n/en-US.json'

const report = vi.fn()
vi.mock('@/assets/js/store/errors', () => ({ useErrors: () => ({ report }) }))
vi.mock('@/assets/js/store/i18n', () => ({ useI18N: () => ({ state: enUS }) }))
let pushEvent: (event: unknown) => void = () => {}
vi.mock('@/assets/js/projection/kernelProjection', () => ({
  connectKernelEventStream: (onEvent: (event: unknown) => void) => {
    pushEvent = onEvent
    return { ready: Promise.resolve(), dispose: () => undefined }
  },
}))

import { useHermesDashboard } from '@/assets/js/store/hermesDashboard'

const openDashboard = vi.fn()

describe('hermesDashboard', () => {
  beforeEach(() => {
    report.mockClear()
    vi.stubGlobal('window', { electronAPI: { hermes: { openDashboard } } })
    setActivePinia(createPinia())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('tells the user to update Hermes when the install is outdated', async () => {
    openDashboard.mockResolvedValue({ success: false, problem: 'outdated', error: 'HTTP 404' })

    await useHermesDashboard().open()

    expect(report).toHaveBeenCalledOnce()
    expect(report.mock.calls[0][0]).toMatchObject({
      userMessage: enUS.SETTINGS_HERMES_OPEN_OUTDATED,
      technicalMessage: 'HTTP 404',
    })
  })

  it('says it starts Hermes while the gateway gets ready', () => {
    const store = useHermesDashboard()

    pushEvent({ type: 'hermes-dashboard', state: { status: 'starting', phase: 'gateway' } })

    expect(store.starting).toBe(true)
    expect(store.startingLabel).toBe(enUS.SETTINGS_HERMES_STARTING_GATEWAY)
  })

  it("says it prepares Hermes' window while the Webapp builds", () => {
    const store = useHermesDashboard()

    pushEvent({ type: 'hermes-dashboard', state: { status: 'starting', phase: 'build' } })

    expect(store.startingLabel).toBe(enUS.SETTINGS_HERMES_STARTING_BUILD)
  })

  it("says preparing Hermes' window failed when the Webapp build fails", async () => {
    openDashboard.mockResolvedValue({ success: false, problem: 'build', error: 'exit code 1' })

    await useHermesDashboard().open()

    expect(report.mock.calls[0][0]).toMatchObject({
      userMessage: enUS.SETTINGS_HERMES_OPEN_BUILD_FAILED,
    })
  })

  it('tells the user to retry when Hermes did not get ready in time', async () => {
    openDashboard.mockResolvedValue({ success: false, problem: 'timeout', error: 'still starting' })

    await useHermesDashboard().open()

    expect(report.mock.calls[0][0]).toMatchObject({
      userMessage: enUS.SETTINGS_HERMES_OPEN_TIMEOUT,
    })
  })

  it('stays quiet when Hermes was stopped while it opened', async () => {
    openDashboard.mockResolvedValue({ success: false, problem: 'stopped', error: 'stopped' })

    await useHermesDashboard().open()

    expect(report).not.toHaveBeenCalled()
  })
})
