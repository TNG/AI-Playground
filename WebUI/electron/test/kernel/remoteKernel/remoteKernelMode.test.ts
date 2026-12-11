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

function kernelIn(
  mode: LocalSettings['remoteKernelMode'],
  target: PairedTarget | null = pairedHost,
) {
  const settings = LocalSettingsSchema.parse({
    remoteKernelMode: mode,
    remoteKernelHostPort: 47999,
  })
  const discovery = {
    advertise: vi.fn(async () => {}),
    browse: vi.fn(async () => []),
    stop: vi.fn(async () => {}),
  } as unknown as LanDiscovery
  const pairedHostFile = memoryFile<PairedTarget>(target)
  const read = vi.spyOn(pairedHostFile, 'read')
  const kernel = createRemoteKernel({
    settings: () => settings,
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

describe('remote kernel mode is honored on any install', () => {
  it('flags a device left in client mode as a thin client', () => {
    const { kernel } = kernelIn('client')
    expect(kernel.isThinClientDevice()).toBe(true)
    expect(kernel.status()).toMatchObject({ activeMode: 'off', configuredMode: 'client' })
    return kernel.close()
  })

  it('enters the client start path; without a paired workstation it runs locally', async () => {
    const { kernel, readPairedHost } = kernelIn('client', null)
    const started = await kernel.startClient({
      relayKernelEvent: () => {},
      deliverPush: () => {},
      rehydrate: () => {},
    })
    expect(started).toBe(false)
    expect(readPairedHost).toHaveBeenCalled()
    expect(kernel.isClient()).toBe(false)
    await kernel.close()
  })

  it('reports a saved host mode', () => {
    const { kernel } = kernelIn('host')
    expect(kernel.status()).toMatchObject({ activeMode: 'off', configuredMode: 'host' })
    return kernel.close()
  })

  it('leaves an off device as an ordinary local app', () => {
    const { kernel } = kernelIn('off')
    expect(kernel.isThinClientDevice()).toBe(false)
    expect(kernel.status()).toMatchObject({ activeMode: 'off', configuredMode: 'off' })
    return kernel.close()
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
