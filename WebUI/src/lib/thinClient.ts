/** This device renders a workstation's kernel, or is set to: the workstation owns shared runs. */
export async function isThinClient(): Promise<boolean> {
  try {
    const status = await window.electronAPI.remoteKernel.getStatus()
    return status.activeMode === 'client' || status.configuredMode === 'client'
  } catch {
    return false
  }
}
