import type { RemoteKernelProblem, RemoteKernelStatus } from '@/types/remoteKernelIpc'

type Words = Record<string, string>

const PROBLEM_KEYS: Record<RemoteKernelProblem, string> = {
  'no-longer-paired': 'SETTINGS_REMOTE_KERNEL_PROBLEM_NO_LONGER_PAIRED',
  'certificate-mismatch': 'SETTINGS_REMOTE_KERNEL_PROBLEM_CERTIFICATE',
  retrying: 'SETTINGS_REMOTE_KERNEL_PROBLEM_RETRYING',
  restarting: 'SETTINGS_REMOTE_KERNEL_PROBLEM_RESTARTING',
}

/** The port the running workstation listens on, not the one being edited for the next start. */
export function formatHostAddresses(status: RemoteKernelStatus): string {
  return status.hostAddresses.map((address) => `${address}:${status.hostPort}`).join(', ')
}

export function hostStartFailed(status: RemoteKernelStatus): boolean {
  return status.configuredMode === 'host' && status.activeMode !== 'host' && !!status.lastError
}

export function remoteKernelStatusTone(status: RemoteKernelStatus): 'ok' | 'warn' {
  return hostStartFailed(status) ||
    (status.configuredMode === 'client' && status.connection !== 'connected')
    ? 'warn'
    : 'ok'
}

export function remoteKernelStatusLine(s: RemoteKernelStatus, words: Words): string {
  if (s.problem && s.configuredMode === 'client') return words[PROBLEM_KEYS[s.problem]]
  if (s.activeMode === 'host') {
    return words.SETTINGS_REMOTE_KERNEL_STATUS_HOST.replace('{port}', String(s.hostPort)).replace(
      '{count}',
      String(s.hostPeers),
    )
  }
  if (hostStartFailed(s)) {
    return words.SETTINGS_REMOTE_KERNEL_STATUS_HOST_FAILED.replace('{error}', s.lastError ?? '')
  }
  if (s.activeMode !== 'client') {
    return s.configuredMode === 'client' && s.lastError
      ? words.SETTINGS_REMOTE_KERNEL_STATUS_DISCONNECTED.replace('{error}', s.lastError)
      : ''
  }
  if (s.connection === 'connected') {
    return words.SETTINGS_REMOTE_KERNEL_STATUS_CONNECTED.replace(
      '{hostname}',
      s.remoteHostname ?? s.pairedHost?.hostname ?? '',
    )
  }
  if (s.connection === 'connecting') return words.SETTINGS_REMOTE_KERNEL_STATUS_CONNECTING
  return words.SETTINGS_REMOTE_KERNEL_STATUS_DISCONNECTED.replace('{error}', s.lastError ?? '')
}
