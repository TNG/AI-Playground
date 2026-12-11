import { HARNESS_CHAT_PRESET } from '@/lib/harnessChatPreset'
import type { AgentSessionSettings } from '@/types/agentSessionIpc'
import {
  enabledCapabilityIds,
  FILES_CAPABILITY_ID,
  HERMES_UNSUPPORTED_CAPABILITY_IDS,
} from '@/types/agentCapabilities'
import type { SessionSettingsMap } from '@/types/sessionSettings'

export type AgentHarness = 'pi' | 'hermes'

/** Hermes refuses an agent session below this window. */
export const HERMES_MIN_CONTEXT = 64_000

/** The window a Hermes turn asks for: at least Hermes' minimum, unless the model cannot hold it. */
export function hermesContextSize(requested: number, modelMax?: number): number {
  return Math.max(requested, Math.min(HERMES_MIN_CONTEXT, modelMax ?? HERMES_MIN_CONTEXT))
}

/** A Session's own choice wins over its preset's; neither set means Pi. */
export function sessionHarness(
  settings: Pick<AgentSessionSettings, 'harness'> | null | undefined,
  preset?: { harness?: AgentHarness } | null,
): AgentHarness {
  return settings?.harness ?? preset?.harness ?? 'pi'
}

/** What `sessionHarnessOf` needs of the Session beyond its settings. */
export type SessionAssistantTurns = {
  presetsUsed: readonly string[]
  assistantHarness?: AgentHarness | 'none'
}

/** The Session's own turns name its Harness, so its settings are not needed to resolve it. */
export function harnessRecorded(session: SessionAssistantTurns): boolean {
  return session.assistantHarness === 'pi' || session.assistantHarness === 'hermes'
}

/** No open Session: nothing has run, so nothing is fixed. */
export const NO_ASSISTANT_TURNS: SessionAssistantTurns = {
  presetsUsed: [],
  assistantHarness: 'none',
}

/**
 * The Session's Harness, and whether its own Assistant turns have fixed it (ADR-0018): the
 * Harness always, the Workspace only on Hermes. A Session from before the turns were marked
 * counts a sent Assistant bag instead.
 */
export function sessionHarnessOf(
  settings: SessionSettingsMap,
  session: SessionAssistantTurns,
): { harness: AgentHarness; locked: boolean; harnessLocked: boolean } {
  const bag = settings[HARNESS_CHAT_PRESET]?.bags[HARNESS_CHAT_PRESET]
  const chosen: AgentHarness = bag?.values.harness === 'hermes' ? 'hermes' : 'pi'
  const marked = session.assistantHarness
  const legacy =
    session.presetsUsed.includes(HARNESS_CHAT_PRESET) && bag?.fromDefaults === false
      ? chosen
      : undefined
  const ran = marked === undefined ? legacy : marked === 'none' ? undefined : marked
  return { harness: ran ?? chosen, locked: ran === 'hermes', harnessLocked: ran !== undefined }
}

export function hermesInstalled(
  services: readonly { serviceName: string; isSetUp: boolean }[],
): boolean {
  return services.some((service) => service.serviceName === 'hermes-backend' && service.isSetUp)
}

export function hermesSupportsCapability(id: string): boolean {
  return !HERMES_UNSUPPORTED_CAPABILITY_IDS.includes(id)
}

/** Marks what a Hermes turn would leave out, the way a model gate marks what it cannot run. */
export function gateCatalogForHarness<T extends { id: string; unavailableReason?: string }>(
  catalog: readonly T[],
  harness: AgentHarness,
  reason: string,
): T[] {
  if (harness !== 'hermes') return [...catalog]
  return catalog.map((capability) =>
    capability.unavailableReason || hermesSupportsCapability(capability.id)
      ? capability
      : { ...capability, unavailableReason: reason },
  )
}

/** Hermes gets its file and terminal toolsets exactly when Pi would keep its file and shell tools. */
export function hermesFileTools(config: {
  ownsPrompt?: boolean
  capabilities?: string[]
  mcpServerIds?: string[]
}): boolean {
  return config.ownsPrompt !== true || enabledCapabilityIds(config).includes(FILES_CAPABILITY_ID)
}
