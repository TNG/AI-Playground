<template>
  <template v-if="agentMode.sessionScoped">
    <div class="border-t border-border pt-4 flex flex-wrap items-center gap-2">
      <Button variant="secondary" class="px-3 py-1.5 rounded text-sm" @click="saveAsDefault">
        {{ named(languages.SESSION_SETTINGS_SAVE_AS_DEFAULT_NAMED) }}
      </Button>
      <Button variant="secondary" class="px-3 py-1.5 rounded text-sm" @click="resetToDefault">
        {{ named(languages.SESSION_SETTINGS_RESET_TO_DEFAULT_NAMED) }}
      </Button>
      <Button
        variant="secondary"
        class="px-3 py-1.5 rounded text-sm"
        @click="restoreFactoryDefaults"
      >
        {{ named(languages.SESSION_SETTINGS_RESTORE_FACTORY_DEFAULTS_NAMED) }}
      </Button>
    </div>
  </template>
  <PresetResetButton
    v-else
    :reset="resetPresetSettings"
    :preset-name="agentMode.agentPresetName || undefined"
    :turn-in-flight="() => agentMode.processing"
  />
</template>

<script setup lang="ts">
import { useAgentMode } from '@/assets/js/store/agentMode'
import { useI18N } from '@/assets/js/store/i18n'
import { useOemBranding } from '@/assets/js/store/oemBranding'
import { useTextInference } from '@/assets/js/store/textInference'
import PresetResetButton from '@/components/PresetResetButton.vue'
import { Button } from '@/components/ui/button'
import * as toast from '@/assets/js/toast'

const emit = defineEmits<{ reset: [] }>()

const agentMode = useAgentMode()
const textInference = useTextInference()
const oemBranding = useOemBranding()
const languages = useI18N().state

function named(template: string) {
  return template.replace('{preset}', oemBranding.presetLabel(agentMode.agentPresetName ?? ''))
}

function saveAsDefault() {
  agentMode.saveAsDefault()
  toast.success(languages.AGENT_SAVED_AS_DEFAULT)
}

function resetToDefault() {
  const inFlight = agentMode.processing
  agentMode.resetToDefault()
  emit('reset')
  // The toast stage holds a single toast, so the in-flight case must not fire a second one.
  if (inFlight) toast.warning(languages.SESSION_SETTINGS_RESET_TO_DEFAULT_IN_FLIGHT)
  else toast.success(languages.AGENT_RESET_TO_DEFAULT_DONE)
}

function restoreFactoryDefaults() {
  const inFlight = agentMode.processing
  resetPresetSettings()
  // The toast stage holds a single toast, so the in-flight case must not fire a second one.
  if (inFlight) toast.warning(languages.SESSION_SETTINGS_FACTORY_RESET_IN_FLIGHT)
  else toast.success(languages.SESSION_SETTINGS_FACTORY_DEFAULTS_RESTORED)
}

// The workspace folder, its sandbox consent and the sessions are the user's, so they survive.
function resetPresetSettings() {
  textInference.resetActivePresetSettings()
  agentMode.resetPresetSettings()
  emit('reset')
}
</script>
