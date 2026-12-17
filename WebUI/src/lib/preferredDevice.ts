import type { DeviceChoice } from '@/types/chatIpc'

/** Key by the strongest available identity (UUID → PCI id → name) so two
 *  identically-named GPUs don't collide and the selection stays stable. */
export function preferredDeviceKey(pref: PreferredDevice | null): string | null {
  if (!pref) return null
  return `gpu:${pref.uuid ?? pref.instanceId ?? pref.gpuDeviceId ?? pref.name}`
}

/**
 * The preference a picker shows: the stored one while the machine still offers it,
 * else the best available (options arrive best-first). A stored pick that is gone —
 * a removed GPU, or the CPU a GPU-only picker cannot show — must not leave the
 * picker empty.
 */
export function resolvePreferredDevice(
  stored: PreferredDevice | null | undefined,
  options: readonly { key: string; value: PreferredDevice }[],
): PreferredDevice | null {
  const key = preferredDeviceKey(stored ?? null)
  if (stored && key !== null && options.some((option) => option.key === key)) return stored
  return options[0]?.value ?? null
}

/** Best device on a service's list matching the preferred GPU:
 *  UUID first (deterministic), then name (exact → substring → first GPU).
 *  undefined if the list is empty. */
export function matchPreferredDevice(
  devices: readonly InferenceDevice[],
  pref: PreferredDevice,
): InferenceDevice | undefined {
  if (devices.length === 0) return undefined
  if (pref.uuid) {
    const byUuid = devices.find((d) => d.uuid != null && d.uuid === pref.uuid)
    if (byUuid) return byUuid
  }
  const byName =
    devices.find((d) => d.name === pref.name) ??
    devices.find((d) => d.name.includes(pref.name) || pref.name.includes(d.name))
  if (byName) return byName
  return devices.find((d) => d.id.toUpperCase().includes('GPU')) ?? devices[0]
}

/**
 * The device picks a new Session's bag starts with: the stored default GPU per
 * service, but only where it actually differs from the machine selection — an
 * equal match would pin a Session for no benefit and nothing is pinned on a
 * machine whose default is already what the services run on, and nothing at all
 * when no default was saved. Speech sub-services stay out of the seed.
 */
export function seededDevicePicks(
  services: readonly string[],
  pref: PreferredDevice | null,
  devicesFor: (serviceName: string) => readonly InferenceDevice[],
): Record<string, DeviceChoice> {
  const picks: Record<string, DeviceChoice> = {}
  if (!pref) return picks
  for (const serviceName of services) {
    const devices = devicesFor(serviceName)
    const matched = matchPreferredDevice(devices, pref)
    if (!matched) continue
    if (devices.find((d) => d.selected)?.id === matched.id) continue
    picks[serviceName] = { id: matched.id, uuid: matched.uuid ?? null }
  }
  return picks
}

/**
 * The default GPU the user saved, raw — never `resolvePreferredDevice`'s
 * best-available fallback, which would pin every fresh install to a device
 * nobody chose. Hydrated once at boot and refreshed at each save site.
 */
let storedPreferred: PreferredDevice | null = null

export function setStoredPreferredDevice(pref: PreferredDevice | null): void {
  storedPreferred = pref
}

export function getStoredPreferredDevice(): PreferredDevice | null {
  return storedPreferred
}

export async function hydrateStoredPreferredDevice(): Promise<void> {
  try {
    setStoredPreferredDevice((await window.electronAPI.getLocalSettings()).preferredDevice ?? null)
  } catch {
    setStoredPreferredDevice(null)
  }
}
