import { describe, expect, it, vi } from 'vitest'
import { migrateLegacyChannels } from '@/assets/js/store/channels/legacyMigration'
import type { ChannelsLegacyState } from '@/types/channelHostIpc'

const legacy: ChannelsLegacyState = {
  masterEnabled: true,
  prefs: { telegram: { enabled: true, verified: true, identity: '@bot' } },
}

function setup(thinClient: boolean, stored: ChannelsLegacyState | null = legacy) {
  const migrate = vi.fn(async () => ({ success: true }))
  const forget = vi.fn()
  const run = () =>
    migrateLegacyChannels({
      legacy: () => stored,
      isThinClient: async () => thinClient,
      migrate,
      forget,
    })
  return { migrate, forget, run }
}

describe('migrateLegacyChannels', () => {
  it('hands the legacy Channels to this machine’s kernel once, then forgets them', async () => {
    const { migrate, forget, run } = setup(false)
    await run()
    expect(migrate).toHaveBeenCalledWith(legacy)
    expect(forget).toHaveBeenCalledOnce()
  })

  it('keeps them on a thin client, whose kernel is the workstation’s', async () => {
    const { migrate, forget, run } = setup(true)
    await run()
    expect(migrate).not.toHaveBeenCalled()
    expect(forget).not.toHaveBeenCalled()
  })

  it('does nothing without a legacy copy', async () => {
    const { migrate, forget, run } = setup(false, null)
    await run()
    expect(migrate).not.toHaveBeenCalled()
    expect(forget).not.toHaveBeenCalled()
  })
})
