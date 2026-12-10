import { computed } from 'vue'
import { usePresets } from '@/assets/js/store/presets'
import { useProductMode } from '@/assets/js/store/productMode'
import { useTextInference } from '@/assets/js/store/textInference'
import { useOemBranding } from '@/assets/js/store/oemBranding'
import { usePromptBarStyle } from '@/assets/js/store/promptBarStyle'
import { useMediaModes } from '@/assets/js/store/mediaModes'
import type { AgentHarness } from '@/lib/agentHarness'
import type { Preset } from '@/lib/presetSchemas'
import { promptBarModel, type PromptBarMachine } from '@/lib/promptBarModel'
import { usePromptBarPresetSwitch } from '@/lib/usePromptBarPresetSwitch'
import { usePromptBarAgentPick } from '@/lib/usePromptBarAgentPick'
import { agentMakerAvailable } from '@/lib/productModeFeatures'

type PromptBarModelSource = {
  /** Defaults to the presets store's active preset. */
  activePreset?: () => Preset | null
  /** Defaults to the chat backend alone. */
  machine?: () => PromptBarMachine
  /** Assistant only. Omitted leaves the harness chip out. */
  harness?: () => AgentHarness | undefined
}

/** The prompt-bar model every bar renders, built from the live stores. */
export function usePromptBarModel(source: PromptBarModelSource = {}) {
  const presetsStore = usePresets()
  const productMode = useProductMode()
  const textInference = useTextInference()
  const oemBranding = useOemBranding()
  const promptBarStyle = usePromptBarStyle()
  const mediaModes = useMediaModes()
  const { gateOf } = usePromptBarPresetSwitch()
  const { agents, pickedAgentId } = usePromptBarAgentPick()

  // The Agent Library (Agent Maker) is a full-mode feature; the reduced modes
  // list neither the saved Agents nor their "Manage Agents…" entry.
  const agentMaker = computed(() => agentMakerAvailable(productMode.productMode))

  return computed(() =>
    promptBarModel({
      activePreset: source.activePreset ? source.activePreset() : presetsStore.activePreset,
      presetLabel: (name) => oemBranding.presetLabel(name),
      machine: source.machine ? source.machine() : { chatBackend: textInference.backend },
      harness: source.harness?.(),
      catalog: presetsStore.getPresetsByCategories([]),
      lastUsed: presetsStore.lastUsedPresetsByMode,
      presetGate: gateOf,
      style: promptBarStyle.active,
      agents: agentMaker.value ? agents.value : [],
      pickedAgentId: pickedAgentId.value,
      showMediaModes: mediaModes.enabled,
      showManageAgents: agentMaker.value,
    }),
  )
}
