import type { ChannelsLegacyState } from '@/types/channelHostIpc'

export type LegacyChannelsMigrationDeps = {
  legacy: () => ChannelsLegacyState | null
  /** This window is a thin client, whose kernel is the workstation's. */
  isThinClient: () => Promise<boolean>
  migrate: (legacy: ChannelsLegacyState) => Promise<unknown>
  forget: () => void
}

/**
 * Hands this window's legacy switch and prefs to its kernel once. A thin client keeps them: its
 * kernel is the workstation's, whose Channels are not this machine's to set.
 */
export async function migrateLegacyChannels(deps: LegacyChannelsMigrationDeps): Promise<void> {
  const legacy = deps.legacy()
  if (!legacy || (await deps.isThinClient())) return
  await deps.migrate(legacy)
  deps.forget()
}
