<template>
  <div
    v-if="sessionSettings.holdsActivePreset"
    class="border-t border-border pt-4 flex flex-wrap items-center gap-2"
  >
    <Button variant="secondary" class="px-3 py-1.5 rounded text-sm" @click="saveAsDefault">
      {{ named(languages.SESSION_SETTINGS_SAVE_AS_DEFAULT_NAMED) }}
    </Button>
    <Button variant="secondary" class="px-3 py-1.5 rounded text-sm" @click="resetToDefault">
      {{ named(languages.SESSION_SETTINGS_RESET_TO_DEFAULT_NAMED) }}
    </Button>
    <Button
      v-if="factoryReset"
      variant="secondary"
      class="px-3 py-1.5 rounded text-sm"
      @click="onFactoryReset"
    >
      {{ named(languages.SESSION_SETTINGS_RESTORE_FACTORY_DEFAULTS_NAMED) }}
    </Button>
  </div>
  <slot v-else />
</template>

<script setup lang="ts">
import { useAgentMode } from '@/assets/js/store/agentMode'
import { useI18N } from '@/assets/js/store/i18n'
import { useImageGenerationPresets } from '@/assets/js/store/imageGenerationPresets'
import { useOemBranding } from '@/assets/js/store/oemBranding'
import { useOpenAiCompatibleChat } from '@/assets/js/store/openAiCompatibleChat'
import { usePresets } from '@/assets/js/store/presets'
import { useSessionSettings } from '@/assets/js/store/sessionSettings'
import { Button } from '@/components/ui/button'
import * as toast from '@/assets/js/toast'

const props = defineProps<{
  /** Restores the preset's Default Settings to factory values; the Session takes them too. */
  factoryReset?: () => void
}>()

const emit = defineEmits<{ reset: [] }>()

const languages = useI18N().state
const agentMode = useAgentMode()
const sessionSettings = useSessionSettings()
const presets = usePresets()
const oemBranding = useOemBranding()
const imageGeneration = useImageGenerationPresets()
const openAiCompatibleChat = useOpenAiCompatibleChat()

function named(template: string) {
  return template.replace('{preset}', oemBranding.presetLabel(presets.activePresetName ?? ''))
}

function saveAsDefault() {
  if (sessionSettings.saveAsDefault()) toast.success(languages.SESSION_SETTINGS_SAVED_AS_DEFAULT)
}

async function resetToDefault() {
  const inFlight = turnInFlight()
  if (!(await sessionSettings.resetToDefault())) return
  emit('reset')
  // The toast stage holds a single toast, so the in-flight case must not fire a second one.
  if (inFlight) toast.warning(languages.SESSION_SETTINGS_RESET_TO_DEFAULT_IN_FLIGHT)
  else toast.success(languages.AGENT_RESET_TO_DEFAULT_DONE)
}

function turnInFlight(): boolean {
  const preset = presets.activePresetWithVariant
  if (preset?.type === 'comfy')
    return (
      imageGeneration.processing ||
      imageGeneration.preparing ||
      imageGeneration.queuedLabel !== null
    )
  if (preset?.type === 'chat' && preset.agentPreset) return agentMode.processing
  return openAiCompatibleChat.processing
}

async function onFactoryReset() {
  if (!props.factoryReset) return
  const inFlight = turnInFlight()
  if (!(await sessionSettings.restoreFactoryDefaults(props.factoryReset))) return
  // The toast stage holds a single toast, so the in-flight case must not fire a second one.
  if (inFlight) toast.warning(languages.SESSION_SETTINGS_FACTORY_RESET_IN_FLIGHT)
  else toast.success(languages.FACTORY_DEFAULTS_RESTORED)
}
</script>
