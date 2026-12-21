import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import enUS from '@/assets/i18n/en-US.json'

const report = vi.fn()
vi.mock('@/assets/js/store/errors', () => ({ useErrors: () => ({ report }) }))
vi.mock('@/assets/js/store/i18n', () => ({ useI18N: () => ({ state: enUS }) }))
vi.mock('@/assets/js/projection/kernelProjection', () => ({
  connectKernelEventStream: () => ({ ready: Promise.resolve(), dispose: () => undefined }),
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
})
