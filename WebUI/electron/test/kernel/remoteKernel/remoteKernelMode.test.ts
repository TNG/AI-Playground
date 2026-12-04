import { describe, expect, it, vi } from 'vitest'
import { LocalSettingsSchema, type LocalSettings } from '../../../kernel/localSettings'
import type { ProtectedJsonFile } from '../../../persist/remoteKernelSecrets'
import type { LanDiscovery } from '../../../adapters/lanDiscovery'
import type { PairedTarget } from '../../../kernel/remoteKernel/client'
import { createRemoteKernel } from '../../../kernel/remoteKernel/remoteKernel'

function memoryFile<T>(initial: T | null = null): ProtectedJsonFile<T> {
  let value = initial
  return {
    read: () => value,
    write: (next) => {
      value = next
    },
    remove: () => {
      value = null
    },
  }
}

const pairedHost: PairedTarget = {
  host: '127.0.0.1',
  port: 1,
  hostname: 'workstation-1',
  certPem: '',
  fingerprint: 'ab',
  token: 'token',
  deviceId: 'device-1',
}

function kernelIn(mode: LocalSettings['remoteKernelMode'], developerMode: boolean) {
  const settings = LocalSettingsSchema.parse({
    remoteKernelMode: mode,
    remoteKernelHostPort: 47999,
  })
  const discovery = {
    advertise: vi.fn(async () => {}),
    browse: vi.fn(async () => []),
    stop: vi.fn(async () => {}),
  } as unknown as LanDiscovery
  const pairedHostFile = memoryFile<PairedTarget>(pairedHost)
  const read = vi.spyOn(pairedHostFile, 'read')
  const kernel = createRemoteKernel({
    settings: () => settings,
    developerMode: () => developerMode,
    persistSettings: () => {},
    files: { tls: memoryFile(), devices: memoryFile(), pairedHost: pairedHostFile },
    discovery,
    log: () => {},
    relaunch: () => {},
  })
  return { kernel, discovery, readPairedHost: read }
}

const hostWiring = {
  sender: () => null,
  resolveMediaPath: () => null,
  isServicePort: () => false,
  onKernelEvent: () => () => {},
}

describe('remote kernel mode outside developer mode', () => {
  it('does not serve the LAN from a machine left in host mode', async () => {
    const { kernel, discovery } = kernelIn('host', false)
    await kernel.startHost(hostWiring)
    expect(discovery.advertise).not.toHaveBeenCalled()
    expect(kernel.status()).toMatchObject({
      activeMode: 'off',
      configuredMode: 'off',
      developerMode: false,
    })
    await kernel.close()
  })

  it('runs a device left in client mode as an ordinary local app', async () => {
    const { kernel, readPairedHost } = kernelIn('client', false)
    expect(kernel.isThinClientDevice()).toBe(false)
    const started = await kernel.startClient({
      relayKernelEvent: () => {},
      deliverPush: () => {},
      rehydrate: () => {},
    })
    expect(started).toBe(false)
    expect(readPairedHost).not.toHaveBeenCalled()
    expect(kernel.isClient()).toBe(false)
    await kernel.close()
  })

  it('keeps honouring the saved mode in developer mode', () => {
    const { kernel } = kernelIn('client', true)
    expect(kernel.isThinClientDevice()).toBe(true)
    expect(kernel.status()).toMatchObject({ configuredMode: 'client', developerMode: true })
  })
})

describe('remote kernel host with unreadable secrets', () => {
  it('refuses to start and says why instead of minting a new certificate', async () => {
    const settings = LocalSettingsSchema.parse({
      remoteKernelMode: 'host',
      remoteKernelHostPort: 47998,
    })
    const advertise = vi.fn(async () => {})
    const write = vi.fn()
    const locked = {
      read: () => {
        throw new Error('Error while decrypting the ciphertext')
      },
      write,
      remove: () => {},
    }
    const kernel = createRemoteKernel({
      settings: () => settings,
      developerMode: () => true,
      persistSettings: () => {},
      files: { tls: locked, devices: memoryFile(), pairedHost: memoryFile() },
      discovery: { advertise, browse: vi.fn(), stop: vi.fn(async () => {}) } as never,
      log: () => {},
      relaunch: () => {},
    })
    await kernel.startHost(hostWiring)
    expect(write).not.toHaveBeenCalled()
    expect(advertise).not.toHaveBeenCalled()
    expect(kernel.status()).toMatchObject({
      activeMode: 'off',
      configuredMode: 'host',
      lastError: expect.stringContaining('decrypting'),
    })
    await kernel.close()
  })
})
