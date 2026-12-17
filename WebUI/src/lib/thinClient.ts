import { readonly, ref, type Ref } from 'vue'

/** This device renders a workstation's kernel, or is set to: the workstation owns shared runs. */
export async function isThinClient(): Promise<boolean> {
  try {
    const status = await window.electronAPI.remoteKernel.getStatus()
    return status.activeMode === 'client' || status.configuredMode === 'client'
  } catch {
    return false
  }
}

let renders: Promise<boolean> | null = null

/**
 * This window renders a paired workstation's kernel right now: its files, folders and desktop are
 * the workstation's. Fixed for the life of the window (a mode change restarts the app).
 */
export function rendersWorkstation(): Promise<boolean> {
  renders ??= (async () => {
    try {
      return (await window.electronAPI.remoteKernel.getStatus()).activeMode === 'client'
    } catch {
      return false
    }
  })()
  return renders
}

/**
 * Pick a folder for the workstation to use. A thin client's own dialog would name a folder on
 * this device, which the workstation cannot reach, so there it opens none.
 */
export async function pickWorkstationFolder(): Promise<string | undefined> {
  if (await rendersWorkstation()) return undefined
  const picked = await window.electronAPI.showOpenDialog({ properties: ['openDirectory'] })
  return picked.canceled ? undefined : picked.filePaths[0]
}

let shared: Ref<boolean> | null = null

/** `rendersWorkstation()` for a template: false until the answer arrives. */
export function useRendersWorkstation(): Readonly<Ref<boolean>> {
  if (!shared) {
    const value = ref(false)
    shared = value
    void rendersWorkstation().then((answer) => (value.value = answer))
  }
  return readonly(shared)
}

export function resetThinClientForTest(): void {
  renders = null
  shared = null
}
