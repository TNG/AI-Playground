import type { AgentSessionSettings } from '@/types/agentSessionIpc'
import type { DeviceChoice } from '@/types/chatIpc'
import type {
  PresetSessionSettings,
  SelectedPreset,
  SessionSettingsMap,
} from '@/types/sessionSettings'

/**
 * The service a run's device pick is keyed under. Mirrors `backendToService`
 * (textInference) without the store graph, so stores mocked in tests stay mockable.
 */
export function deviceServiceOfBackend(backend: string | undefined): string {
  return backend === 'openVINO' ? 'openvino-backend' : 'llamacpp-backend'
}

/** A raw bag `values.devices` entry, before its shape is trusted. */
function devicePickOf(raw: unknown, serviceName: string): DeviceChoice | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const pick = (raw as Record<string, unknown>)[serviceName]
  if (typeof pick !== 'object' || pick === null) return undefined
  const { id, uuid } = pick as Record<string, unknown>
  if (typeof id !== 'string' || id.length === 0) return undefined
  return uuid === undefined || uuid === null || typeof uuid === 'string'
    ? (pick as DeviceChoice)
    : undefined
}

/**
 * The device pick a Session's settings carry for a service. Its selected preset's bag is
 * the pick to honor; the scan behind it covers a bag saved under another key before the
 * preset was switched. Picks never fail a run: none found means the machine selection.
 */
export function sessionDevicePickFrom(
  settings: SessionSettingsMap | undefined,
  selected: SelectedPreset | null | undefined,
  serviceName: string,
): DeviceChoice | undefined {
  if (!settings) return undefined
  if (selected) {
    const key = selected.variant ? `${selected.preset}:${selected.variant}` : selected.preset
    const entry: PresetSessionSettings | undefined = settings[selected.preset]
    const pick = entry ? devicePickOf(entry.bags[key]?.values.devices, serviceName) : undefined
    if (pick) return pick
  }
  for (const entry of Object.values(settings)) {
    for (const bag of Object.values(entry.bags)) {
      const pick = devicePickOf(bag.values.devices, serviceName)
      if (pick) return pick
    }
  }
  return undefined
}

/**
 * Fill the device services a Settings Template leaves unpinned: its runs use the device of
 * the Session they run in (a run's start) or the picks an earlier run of the same
 * conversation inherited (a follow-up). A template pin always wins.
 */
export function mergeDevicePicks(
  base: AgentSessionSettings,
  inherited: Record<string, DeviceChoice> | undefined,
): AgentSessionSettings {
  if (!inherited) return base
  const devices = { ...(base.devices ?? {}) }
  let changed = false
  for (const [service, pick] of Object.entries(inherited)) {
    if (!devices[service] && pick) {
      devices[service] = pick
      changed = true
    }
  }
  return changed ? { ...base, devices } : base
}
