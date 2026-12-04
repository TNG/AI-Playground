import os from 'node:os'
import type { KernelEvent } from '@/types/kernelEvents'
import type {
  DiscoveredHost,
  PairingWindowInfo,
  RemoteKernelConfigUpdate,
  RemoteKernelMode,
  RemoteKernelPairRequest,
  RemoteKernelProblem,
  RemoteKernelStatus,
} from '@/types/remoteKernelIpc'
import type { LocalSettings } from '../localSettings'
import type { ProtectedJsonFile } from '../../persist/remoteKernelSecrets'
import type { LanDiscovery } from '../../adapters/lanDiscovery'
import { setRemoteForwarder } from './dispatch'
import {
  CERTIFICATE_MISMATCH,
  NO_LONGER_PAIRED,
  pairWithHost,
  probeRemoteKernel,
  startRemoteKernelClient,
  type PairedTarget,
  type RemoteKernelClient,
} from './client'
import { startRemoteKernelHost, type RemoteKernelHost } from './host'
import { createDeviceRegistry, createPairing, type PairedDevice, type Pairing } from './pairing'
import { createTlsIdentity, type StoredIdentity, type TlsIdentity } from './tlsIdentity'

export type RemoteKernelDeps = {
  settings: () => LocalSettings
  /** Remote inference is a developer preview: outside developer mode a saved mode is ignored. */
  developerMode: () => boolean
  persistSettings: () => void
  files: {
    tls: ProtectedJsonFile<StoredIdentity>
    devices: ProtectedJsonFile<PairedDevice[]>
    pairedHost: ProtectedJsonFile<PairedTarget>
  }
  discovery: LanDiscovery
  log: (message: string, level?: 'info' | 'warn' | 'error') => void
  /** Restart the app: a thin client that started locally switches to the workstation this way. */
  relaunch: () => void
  /** Background retry after a startup that could not reach the workstation. */
  retryDelays?: { firstMs: number; maxMs: number }
}

export type RemoteKernelClientWiring = {
  relayKernelEvent: (event: KernelEvent) => void
  deliverPush: (channel: string, payload: unknown) => void
  rehydrate: () => void
}

export type RemoteKernelHostWiring = {
  sender: () => unknown
  resolveMediaPath: (url: string) => string | null
  isServicePort: (port: number) => boolean
  onKernelEvent: (tap: (event: KernelEvent) => void) => () => void
  currentSeq?: () => number
}

const DISCOVERY_MS = 3000
// The window waits on this probe, so it stays short (~6 s at most); a background retry follows.
const STARTUP_ATTEMPTS = 2
const STARTUP_PROBE_MS = 2500
const STARTUP_RETRY_MS = 1000
const RETRY_DELAYS = { firstMs: 5000, maxMs: 60_000 }

/** A revoked token or a swapped certificate will not get better by waiting. */
function isFinalProblem(problem: string): boolean {
  return problem === NO_LONGER_PAIRED || problem === CERTIFICATE_MISMATCH
}

/** Whether the paired workstation answers this device's token; one still starting gets a retry. */
export async function startupProblem(
  target: PairedTarget,
  retryMs = STARTUP_RETRY_MS,
): Promise<string | null> {
  let last = ''
  for (let attempt = 0; attempt < STARTUP_ATTEMPTS; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, retryMs))
    try {
      await probeRemoteKernel(target, STARTUP_PROBE_MS)
      return null
    } catch (error) {
      last = error instanceof Error ? error.message : String(error)
      if (isFinalProblem(last)) return last
    }
  }
  return last
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Status must render even when a secrets file cannot be read; startup reports why. */
function readOr<T>(read: () => T, fallback: T): T {
  try {
    return read()
  } catch {
    return fallback
  }
}

function lanAddresses(): string[] {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((entry) => !!entry && entry.family === 'IPv4' && !entry.internal)
    .map((entry) => entry!.address)
}

export function createRemoteKernel(deps: RemoteKernelDeps) {
  const tlsIdentity = createTlsIdentity(deps.files.tls, `AI Playground on ${os.hostname()}`)
  const devices = createDeviceRegistry(deps.files.devices)
  let activeMode: RemoteKernelMode = 'off'
  let client: RemoteKernelClient | null = null
  let host: RemoteKernelHost | null = null
  let identity: TlsIdentity | null = null
  let pairing: Pairing | null = null
  let hostWiring: RemoteKernelHostWiring | null = null
  let clientProblem: string | null = null
  let hostProblem: string | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retryPhase: 'retrying' | 'restarting' | null = null

  function stopRetrying(): void {
    if (retryTimer) clearTimeout(retryTimer)
    retryTimer = null
    retryPhase = null
  }

  function problemOf(lastError: string | undefined): RemoteKernelProblem | undefined {
    if (lastError?.startsWith(NO_LONGER_PAIRED)) return 'no-longer-paired'
    if (lastError?.startsWith(CERTIFICATE_MISMATCH)) return 'certificate-mismatch'
    return retryPhase ?? undefined
  }

  /** A client that started locally keeps probing and restarts once the workstation answers. */
  function retryInBackground(target: PairedTarget): void {
    const delays = deps.retryDelays ?? RETRY_DELAYS
    let delay = delays.firstMs
    const attempt = async () => {
      try {
        await probeRemoteKernel(target, STARTUP_PROBE_MS)
      } catch (error) {
        if (!retryTimer) return
        const problem = errorText(error)
        if (isFinalProblem(problem)) {
          retryTimer = null
          retryPhase = null
          clientProblem = `${problem}. Running locally; pair again`
          deps.log(`remote kernel client: ${problem}; no longer retrying`, 'warn')
          return
        }
        clientProblem = `${problem}. Running locally; retrying in the background`
        delay = Math.min(delay * 2, delays.maxMs)
        retryTimer = setTimeout(attempt, delay)
        return
      }
      if (!retryTimer) return
      retryTimer = null
      retryPhase = 'restarting'
      clientProblem = 'The workstation is reachable again; restarting to connect'
      deps.log(`remote kernel client: ${target.hostname} is reachable again; restarting`)
      deps.relaunch()
    }
    retryPhase = 'retrying'
    retryTimer = setTimeout(attempt, delay)
  }

  function effectiveMode(): RemoteKernelMode {
    return deps.developerMode() ? deps.settings().remoteKernelMode : 'off'
  }

  function advertise(): void {
    if (!host || !identity) return
    deps.discovery
      .advertise({
        port: host.port,
        name: os.hostname(),
        fingerprint: identity.fingerprint,
        pairingOpen: pairing?.isOpen() ?? false,
      })
      .catch((error) => deps.log(`mDNS advertise failed: ${String(error)}`, 'warn'))
  }

  /** Runs before the registries register: a thin client's remote rows become forwarders. */
  async function startClient(wiring: RemoteKernelClientWiring): Promise<boolean> {
    if (effectiveMode() !== 'client') return false
    let target: PairedTarget | null
    try {
      target = deps.files.pairedHost.read()
    } catch (error) {
      clientProblem = `Cannot read the paired workstation: ${errorText(error)}`
      deps.log(`remote kernel client: ${clientProblem}; running locally`, 'error')
      return false
    }
    if (!target) {
      deps.log(
        'remote kernel client mode set without a paired workstation; running locally',
        'warn',
      )
      return false
    }
    // Forwarding to a workstation that refuses every call leaves a blank window; running
    // locally keeps Settings usable so the device can be paired again.
    const problem = await startupProblem(target)
    if (problem) {
      const final = isFinalProblem(problem)
      clientProblem = final
        ? `${problem}. Running locally; pair again`
        : `${problem}. Running locally; retrying in the background`
      deps.log(`remote kernel client: ${problem}; running locally`, 'warn')
      if (!final) retryInBackground(target)
      return false
    }
    client = await startRemoteKernelClient({ target, ...wiring, log: deps.log })
    setRemoteForwarder(client.forwarder)
    activeMode = 'client'
    deps.log(`remote kernel client → ${target.hostname} (${target.host}:${target.port})`)
    return true
  }

  async function listen(wiring: RemoteKernelHostWiring): Promise<void> {
    identity = await tlsIdentity.current()
    devices.list()
    const current = identity
    pairing = createPairing({
      devices,
      fingerprint: async () => current.fingerprint,
      onChange: advertise,
    })
    host = await startRemoteKernelHost({
      port: deps.settings().remoteKernelHostPort,
      tls: current,
      devices,
      pairing,
      hostname: os.hostname(),
      ...wiring,
      log: deps.log,
    })
    activeMode = 'host'
    advertise()
  }

  async function startHost(wiring: RemoteKernelHostWiring): Promise<void> {
    if (effectiveMode() !== 'host') return
    hostWiring = wiring
    try {
      await listen(wiring)
      hostProblem = null
    } catch (error) {
      hostProblem = `The workstation could not start: ${errorText(error)}`
      deps.log(`remote kernel host failed to start: ${String(error)}`, 'error')
    }
  }

  function requireHost(): Pairing {
    if (!host || !pairing) throw new Error('Restart in workstation mode to pair devices')
    return pairing
  }

  function status(): RemoteKernelStatus {
    const s = deps.settings()
    const clientState = client?.status()
    const paired = readOr(() => deps.files.pairedHost.read(), null)
    const lastError = clientState?.lastError ?? clientProblem ?? hostProblem ?? undefined
    return {
      activeMode,
      configuredMode: effectiveMode(),
      developerMode: deps.developerMode(),
      hostPort: s.remoteKernelHostPort,
      hostAddresses: lanAddresses(),
      hostFingerprint: identity?.fingerprint,
      hostPeers: host?.peerCount() ?? 0,
      pairing: pairing?.state() ?? null,
      devices: readOr(() => devices.list(), []),
      pairedHost: paired
        ? {
            host: paired.host,
            port: paired.port,
            hostname: paired.hostname,
            fingerprint: paired.fingerprint,
          }
        : null,
      connection: clientState?.connection ?? (clientProblem ? 'disconnected' : 'off'),
      remoteHostname: clientState?.remoteHostname,
      lastError,
      problem: problemOf(lastError),
    }
  }

  function saveConfig(update: RemoteKernelConfigUpdate): void {
    const s = deps.settings()
    s.remoteKernelMode = update.mode
    if (update.hostPort !== undefined) s.remoteKernelHostPort = update.hostPort
    deps.persistSettings()
  }

  return {
    startClient,
    startHost,
    status,
    saveConfig,
    openPairing: (): Promise<PairingWindowInfo> => requireHost().open(),
    closePairing: (): void => pairing?.close(),
    revokeDevice(id: string): boolean {
      const revoked = devices.revoke(id)
      host?.disconnectDevice(id)
      return revoked
    },
    /** New certificate, no paired devices: every client has to pair again. */
    async resetPairing(): Promise<void> {
      for (const device of readOr(() => devices.list(), [])) host?.disconnectDevice(device.id)
      devices.clear()
      pairing?.close()
      await tlsIdentity.rotate()
      if (host) {
        await host.close()
        host = null
      }
      // Also the way out of a host that refused to start over unreadable secrets.
      if (hostWiring) {
        await listen(hostWiring)
        hostProblem = null
      }
    },
    discover: (): Promise<DiscoveredHost[]> => deps.discovery.browse(DISCOVERY_MS),
    async pair(request: RemoteKernelPairRequest): Promise<string> {
      stopRetrying()
      clientProblem = null
      const previous = readOr(() => deps.files.pairedHost.read(), null)
      const target = await pairWithHost({
        host: request.host.trim(),
        port: request.port,
        code: request.code.trim(),
        deviceName: os.hostname(),
        deviceId: previous?.deviceId,
      })
      deps.files.pairedHost.write(target)
      return target.hostname
    },
    forgetHost: (): void => {
      stopRetrying()
      deps.files.pairedHost.remove()
    },
    isClient: () => activeMode === 'client',
    /** A device set up as a thin client runs no backends of its own, paired yet or not. */
    isThinClientDevice: () => effectiveMode() === 'client',
    fetchMedia: (request: Request) => client?.fetchMedia(request) ?? null,
    close: async () => {
      stopRetrying()
      client?.close()
      pairing?.close()
      await host?.close()
      await deps.discovery.stop()
    },
  }
}

export type RemoteKernel = ReturnType<typeof createRemoteKernel>
