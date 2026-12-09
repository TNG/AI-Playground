import { acceptHMRUpdate, defineStore } from 'pinia'
import { watch } from 'vue'
import { useAgentMode } from '@/assets/js/store/agentMode'
import { useAgentTasks } from '@/assets/js/store/agentTasks'
import { useCloudMode } from '@/assets/js/store/cloudMode'
import { useTextInference } from '@/assets/js/store/textInference'
import { connectKernelEventStream } from '@/assets/js/projection/kernelProjection'
import type { KernelHermesModelPickedEvent } from '@/types/kernelEvents'

/**
 * Keeps the open Hermes Session and Hermes' dashboard in step: a pick in the dashboard's model
 * picker becomes the Session's model, and the Session's model and tools serve the dashboard's chats.
 */
export const useHermesModelSync = defineStore('hermesModelSync', () => {
  const agentMode = useAgentMode()
  const agentTasks = useAgentTasks()
  const cloudMode = useCloudMode()
  const textInference = useTextInference()

  function offered(pick: KernelHermesModelPickedEvent): boolean {
    if (pick.backend === 'cloud') {
      const provider = cloudMode.providers.find((entry) => entry.id === pick.providerId)
      return cloudMode.isFeatureEnabled && !!provider?.models.includes(pick.model)
    }
    return textInference.llmModels.some(
      (model) => model.type === pick.backend && model.name === pick.model && model.downloaded,
    )
  }

  /** The same change the Inferencing tab's backend and model pickers make. */
  function applyPick(pick: KernelHermesModelPickedEvent): void {
    if (agentMode.harness !== 'hermes' || !agentMode.sessionScoped) return
    if (agentTasks.openSessionSettingsReadOnly || !offered(pick)) return
    if (pick.backend === 'cloud' && pick.providerId) cloudMode.selectProvider(pick.providerId)
    textInference.backend = pick.backend
    textInference.selectModel(pick.backend, pick.model)
  }

  let sent = false
  let latest = 0
  async function sendIdleTarget(): Promise<void> {
    const call = (latest += 1)
    const target = await agentMode.hermesIdleTarget()
    if (call !== latest || (!target && !sent)) return
    sent = target !== null
    await window.electronAPI.hermes.setIdleTarget(target).catch(() => undefined)
  }

  if (typeof window !== 'undefined' && window.electronAPI) {
    const projection = connectKernelEventStream(
      (event) => {
        if (event.type === 'hermes-model-picked') applyPick(event)
      },
      () => undefined,
    )
    projection.ready.catch(() => {})
    const stop = watch(
      () => [
        agentMode.harness,
        agentMode.sessionScoped,
        agentMode.openSessionId,
        textInference.backend,
        textInference.activeModel,
        textInference.contextSize,
        cloudMode.selectedProviderId,
        agentMode.workspaceDir,
        [...agentMode.capabilities].join(','),
        // The dashboard's tools are built from these switches; a stale build would skip their gates.
        textInference.aipgToolsEnabled,
        textInference.toolDelegationEnabled,
        textInference.builtinToolEnablement,
        textInference.builtinToolPresetEnablement,
        textInference.builtinToolDefaultPresets,
      ],
      () => void sendIdleTarget(),
      { immediate: true },
    )
    if (import.meta.hot) {
      import.meta.hot.dispose(() => {
        stop()
        projection.dispose()
      })
    }
  }

  return {}
})

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useHermesModelSync, import.meta.hot))
}
