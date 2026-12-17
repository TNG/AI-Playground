import { askRenderer } from '../chat/chatAsk.ts'
import type { MediaDeviceConsentAnswer } from '@/types/chatRequests'
import type { SessionDeviceChoice } from '@/types/chatIpc'

// The media-device consent gate (architecture-target §8 step 12 follow-up): an
// in-chat media run (generateImage / editImage, Chat's comfyUI tools, the NL
// media specialist) silently used whatever GPU the ComfyUI service sits on,
// which on a machine whose chat GPU is one ComfyUI can't see (an iGPU next to a
// dGPU on a CUDA build, say) reads like a bug. Before the run is queued, main
// asks in the open turn whether that is okay — once per device pair per app
// run, because the pair is a property of the machine, not of the prompt.

export type MediaDeviceStatus = {
  /** ComfyUI's own device list (torch names/uuids — ids do not cross stacks). */
  devices: readonly { name?: string; uuid?: string | null }[]
  /** The device the service would run on; the card names it. */
  effectiveName?: string
}

type StatusProvider = () => MediaDeviceStatus | null

let statusProvider: StatusProvider | null = null

export function setMediaDeviceStatusProvider(provider: StatusProvider): void {
  statusProvider = provider
}

export function resetMediaDeviceGateForTest(): void {
  statusProvider = null
  rememberedPairs.clear()
}

/**
 * Whether ComfyUI can run on the session's GPU: a device on its list matches.
 * UUID first (deterministic), then name exact → substring, like the
 * preferred-GPU matcher — but a boolean: `matchPreferredDevice` falls back to
 * the first GPU, which is exactly the silent swap this gate exists to catch.
 */
export function sessionDeviceUsableByComfy(
  devices: readonly { name?: string; uuid?: string | null }[],
  sessionDevice: SessionDeviceChoice,
): boolean {
  if (sessionDevice.uuid) {
    if (devices.some((d) => d.uuid != null && d.uuid === sessionDevice.uuid)) return true
  }
  const name = sessionDevice.name.trim()
  if (name === '') return true
  return devices.some(
    (d) =>
      typeof d.name === 'string' &&
      (d.name.trim() === name || d.name.includes(name) || name.includes(d.name.trim())),
  )
}

/** Device pairs confirmed this app run — deliberately not persisted anywhere. */
const rememberedPairs = new Set<string>()

/**
 * The session device a chat turn's model config carries in its trace
 * (`chatTraceContext()`): absent for a cloud turn, which is the "no ask" case.
 */
export function sessionDeviceFromTrace(
  trace: Record<string, unknown> | undefined,
): SessionDeviceChoice | undefined {
  const name = typeof trace?.deviceName === 'string' ? trace.deviceName : ''
  if (!name) return undefined
  return { ...(typeof trace?.device === 'string' ? { id: trace.device } : {}), name }
}

function pairKey(sessionDeviceName: string, mediaDeviceName: string): string {
  return `${sessionDeviceName}→${mediaDeviceName}`
}

/**
 * What the card should ask about, or null when no ask is warranted: no
 * provider wired, no session device (cloud turn), ComfyUI can use the session's
 * GPU, its device list is still the un-probed placeholder, or the pair was
 * confirmed earlier this app run.
 */
export function mediaDeviceConsentNeeded(
  sessionDevice: SessionDeviceChoice | undefined,
): { sessionDeviceName: string; mediaDeviceName: string } | null {
  if (!sessionDevice || !sessionDevice.name.trim()) return null
  const status = statusProvider?.()
  if (!status || status.devices.length === 0) return null
  // The pre-probe placeholder list: nothing real to compare against yet.
  if (status.devices.every((d) => !d.name || d.name === 'Auto select device')) return null
  if (sessionDeviceUsableByComfy(status.devices, sessionDevice)) return null
  const mediaDeviceName =
    status.effectiveName ?? status.devices.find((d) => d.name)?.name ?? 'another GPU'
  if (rememberedPairs.has(pairKey(sessionDevice.name, mediaDeviceName))) return null
  return { sessionDeviceName: sessionDevice.name, mediaDeviceName }
}

export type MediaDeviceConsentResult =
  | { state: 'proceed' }
  | { state: 'declined'; sessionDeviceName: string; mediaDeviceName: string }
  | { state: 'cancelled' }

/**
 * Asks in the open turn (via the confirmations card) before a media run moves
 * to a GPU the session's can't serve. Fail-open: no window / no answer channel
 * means today's silent behavior, never a blocked turn.
 */
export async function askMediaDeviceConsent(
  sessionDevice: SessionDeviceChoice | undefined,
  options: { conversationKey?: string; abortSignal?: AbortSignal },
): Promise<MediaDeviceConsentResult> {
  const needed = mediaDeviceConsentNeeded(sessionDevice)
  if (!needed) return { state: 'proceed' }
  // Without a conversation key the card has nowhere to render; proceed as before.
  if (!options.conversationKey) return { state: 'proceed' }
  try {
    const answer = await askRenderer<MediaDeviceConsentAnswer>(
      {
        kind: 'confirm-media-device',
        sessionDeviceName: needed.sessionDeviceName,
        mediaDeviceName: needed.mediaDeviceName,
      },
      { conversationKey: options.conversationKey, abortSignal: options.abortSignal },
    )
    if (answer?.proceed) {
      // Only a confirmation is remembered: remembering a decline would silently
      // refuse every future generation, which is worse than asking again.
      if (answer.remember) {
        rememberedPairs.add(pairKey(needed.sessionDeviceName, needed.mediaDeviceName))
      }
      return { state: 'proceed' }
    }
    return { state: 'declined', ...needed }
  } catch (error) {
    if (options.abortSignal?.aborted) return { state: 'cancelled' }
    console.warn(
      `[mediaDeviceGate] consent ask failed, proceeding: ${error instanceof Error ? error.message : String(error)}`,
    )
    return { state: 'proceed' }
  }
}
