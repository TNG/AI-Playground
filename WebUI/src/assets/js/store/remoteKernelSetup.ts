import { acceptHMRUpdate, defineStore } from 'pinia'
import { ref } from 'vue'
import type { RemoteKernelMode } from '@/types/remoteKernelIpc'

// Memory-only — never persisted: the pairing code is a live, 2-minute secret
// and unsaved drafts should not outlive the app session. They exist only so
// closing App Settings mid-setup loses nothing.
export const useRemoteKernelSetup = defineStore('remoteKernelSetup', () => {
  const mode = ref<RemoteKernelMode>('off')
  const hostPort = ref(47800)
  const clientHost = ref('')
  const clientPort = ref(47800)
  const code = ref('')

  let seeded = false

  /** Seed the save-form from the live config on the session's first open;
   *  afterwards the drafts are the form's source of truth, so an unsaved
   *  change survives close/reopen. Save & restart starts a fresh session,
   *  which re-seeds from the just-saved config. */
  function seedFrom(config: { mode: RemoteKernelMode; hostPort: number }) {
    if (seeded) return
    seeded = true
    mode.value = config.mode
    hostPort.value = config.hostPort
  }

  /** Discard is an explicit re-seed: back to the live config and the pristine
   *  pairing drafts, even after the first seed was spent. */
  function discardChanges(config: { mode: RemoteKernelMode; hostPort: number }) {
    seeded = true
    mode.value = config.mode
    hostPort.value = config.hostPort
    clientHost.value = ''
    clientPort.value = 47800
    code.value = ''
  }

  return { mode, hostPort, clientHost, clientPort, code, seedFrom, discardChanges }
})

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useRemoteKernelSetup, import.meta.hot))
}
