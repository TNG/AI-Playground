import { describe, expect, it } from 'vitest'
import en from '@/assets/i18n/en-US.json'
import type { RemoteKernelStatus } from '@/types/remoteKernelIpc'
import { formatHostAddresses, remoteKernelStatusLine } from './remoteKernelStatus'

function status(overrides: Partial<RemoteKernelStatus>): RemoteKernelStatus {
  return {
    activeMode: 'off',
    configuredMode: 'off',
    developerMode: true,
    hostPort: 47800,
    hostAddresses: [],
    hostPeers: 0,
    pairing: null,
    devices: [],
    pairedHost: null,
    connection: 'off',
    ...overrides,
  }
}

describe('remote kernel settings status', () => {
  it('lists the addresses with the port the workstation runs on', () => {
    const running = status({ activeMode: 'host', hostAddresses: ['10.0.0.2', '192.168.1.5'] })
    expect(formatHostAddresses(running)).toBe('10.0.0.2:47800, 192.168.1.5:47800')
  })

  it('words a known client problem itself rather than showing main’s English text', () => {
    const revoked = status({
      configuredMode: 'client',
      connection: 'disconnected',
      lastError: 'This device is no longer paired. Running locally; pair again',
      problem: 'no-longer-paired',
    })
    expect(remoteKernelStatusLine(revoked, en)).toBe(
      en.SETTINGS_REMOTE_KERNEL_PROBLEM_NO_LONGER_PAIRED,
    )
    const retrying = status({ configuredMode: 'client', lastError: 'x', problem: 'retrying' })
    expect(remoteKernelStatusLine(retrying, en)).toBe(en.SETTINGS_REMOTE_KERNEL_PROBLEM_RETRYING)
  })

  it('says why a workstation did not start', () => {
    const failed = status({ configuredMode: 'host', lastError: 'decrypt failed' })
    expect(remoteKernelStatusLine(failed, en)).toBe(
      en.SETTINGS_REMOTE_KERNEL_STATUS_HOST_FAILED.replace('{error}', 'decrypt failed'),
    )
  })
})
