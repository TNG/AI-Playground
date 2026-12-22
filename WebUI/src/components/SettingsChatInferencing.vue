<template>
  <SettingsTabLayout :factory-reset="textInference.resetActivePresetSettings">
    <template #picker>
      <PresetSelector
        type="chat"
        :categories="['chat']"
        :model-value="presetsStore.activePresetName || undefined"
        @update:model-value="handlePresetChange"
      />
    </template>

    <SettingsRow
      v-if="!isBackendLocked"
      role="group"
      :aria-label="languages.BACKEND"
      :label="languages.BACKEND"
    >
      <drop-down-new
        :title="languages.AGENT_SETTINGS_SELECT_BACKEND"
        @change="handleBackendChange"
        :value="textInference.backend"
        :items="availableBackendItems"
      ></drop-down-new>
    </SettingsRow>
    <SettingsRow
      v-if="textInference.backend === 'cloud'"
      role="group"
      :aria-label="languages.AGENT_SETTING_PROVIDER"
      :label="languages.AGENT_SETTING_PROVIDER"
    >
      <ProviderSelector />
    </SettingsRow>
    <!-- The picker's trigger is named after the selected model, so the row carries the stable name. -->
    <SettingsRow role="group" :aria-label="languages.MODEL">
      <!-- The gear sits in the label column so it never narrows the picker's model name. -->
      <template #label>
        <div class="flex items-center justify-between gap-2">
          <Label class="min-w-0 truncate">{{ languages.MODEL }}</Label>
          <SettingsButton
            class="shrink-0"
            :title="languages.MODEL_MANAGER_MANAGE"
            :aria-label="languages.MODEL_MANAGER_MANAGE"
            @click="uiStore.openModelLibrary()"
          />
        </div>
      </template>
      <div class="flex items-center gap-2 min-w-0">
        <div class="flex-1 min-w-0">
          <ModelSelector auto-select />
        </div>
        <CapabilityIcons v-if="currentModel" :model="currentModel" />
      </div>
    </SettingsRow>
    <!-- A Session-owned pick: it applies at the Session's next turn, not machine-wide. -->
    <SettingsRow
      v-if="textInference.backend !== 'cloud'"
      role="group"
      :aria-label="languages.DEVICE"
      :label="languages.DEVICE"
    >
      <DeviceSelector
        :backend="deviceServiceName"
        :model-value="textInference.sessionDeviceDisplayId(deviceServiceName)"
        @update:model-value="
          (_id: string, device: InferenceDevice | undefined) =>
            device &&
            textInference.setSessionDevice(deviceServiceName, {
              id: device.id,
              uuid: device.uuid,
            })
        "
      />
    </SettingsRow>
    <div class="grid grid-cols-1 @2xl:grid-cols-2 gap-4">
      <SettingsRow :label="languages.ANSWER_MAX_TOKENS" label-for="chat-max-tokens">
        <div class="flex flex-col gap-1">
          <input
            id="chat-max-tokens"
            type="number"
            v-model="textInference.maxTokens"
            min="0"
            max="32768"
            step="1"
            class="rounded-sm text-foreground text-center h-[30px] w-20 leading-[30px] p-0 bg-transparent border border-border"
          />
          <span
            v-if="textInference.effectiveMaxTokens < textInference.maxTokens"
            class="text-xs text-muted-foreground"
          >
            {{
              languages.SETTINGS_MAX_TOKENS_CAPPED.replace(
                '{tokens}',
                String(textInference.effectiveMaxTokens),
              )
            }}
          </span>
        </div>
      </SettingsRow>
      <SettingsRow
        v-if="textInference.contextSizeSettingSupported"
        :label="languages.ANSWER_CONTEXT_SIZE"
        label-for="chat-context-size"
      >
        <div class="flex flex-col gap-1">
          <input
            id="chat-context-size"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            :value="contextSizeField.draft"
            class="rounded-sm text-foreground text-center h-[30px] w-24 leading-[30px] p-0 bg-transparent border border-border"
            @focus="contextSizeField.onFocus"
            @input="contextSizeField.onInput"
            @blur="contextSizeField.commit"
            @keydown.enter="contextSizeField.commit"
          />
          <p v-if="textInference.enforceKmContextFloor" class="text-xs text-muted-foreground">
            {{ languages.PHISON_KM_CONTEXT_HINT }}
          </p>
        </div>
      </SettingsRow>
    </div>
    <SettingsRow
      :label="
        languages.SETTINGS_TEMPERATURE.replace('{value}', textInference.temperature.toFixed(1))
      "
    >
      <Slider v-model="textInference.temperature" :min="0" :max="2" :step="0.1" />
    </SettingsRow>
    <SettingsRow
      v-if="textInference.modelSupportsMtp"
      :label="languages.SETTINGS_MTP_DRAFT_TOKENS"
      label-for="chat-mtp-assistant-tokens"
    >
      <input
        id="chat-mtp-assistant-tokens"
        type="number"
        v-model.number="textInference.numAssistantTokens"
        :min="OVMS_MTP_ASSISTANT_TOKENS_MIN"
        :max="OVMS_MTP_ASSISTANT_TOKENS_MAX"
        step="1"
        class="rounded-sm text-foreground text-center h-[30px] w-20 leading-[30px] p-0 bg-transparent border border-border"
      />
    </SettingsRow>
    <!-- `for` already forwards a label click to the checkbox, so a handler here would toggle it twice. -->
    <div class="flex min-h-[30px] flex-wrap items-center gap-2">
      <!-- One checkbox, two capabilities: a local template that reads
           `enable_thinking`, or a cloud model that passes the strict reasoning
           gate — the toggle then asks it to think via a request parameter. -->
      <template
        v-if="
          textInference.modelSupportsThinkingToggle || textInference.modelSupportsCloudReasoning
        "
      >
        <Label for="thinking" class="cursor-pointer whitespace-nowrap">{{
          languages.AGENT_SETTINGS_THINKING
        }}</Label>
        <Checkbox
          id="thinking"
          :model-value="textInference.thinkingEnabled"
          @click="() => (textInference.thinkingEnabled = !textInference.thinkingEnabled)"
        />
      </template>
      <Label
        for="metrics"
        class="cursor-pointer whitespace-nowrap"
        :class="{
          'ml-6':
            textInference.modelSupportsThinkingToggle || textInference.modelSupportsCloudReasoning,
        }"
        >{{ languages.ANSWER_METRICS }}</Label
      >
      <Checkbox
        id="metrics"
        :model-value="textInference.metricsEnabled"
        @click="() => (textInference.metricsEnabled = !textInference.metricsEnabled)"
      />
    </div>
    <SettingsRow
      v-if="textInference.modelSupportsReasoningEffort && textInference.thinkingActive"
      :label="languages.SETTINGS_REASONING_EFFORT"
    >
      <drop-down-new
        :title="languages.SETTINGS_REASONING_EFFORT"
        :value="textInference.effectiveReasoningEffort ?? ''"
        :items="reasoningEffortItems"
        @change="(value: string) => (textInference.reasoningEffort = value as ReasoningEffort)"
      ></drop-down-new>
    </SettingsRow>

    <template #reset-fallback>
      <PresetResetButton
        :reset="textInference.resetActivePresetSettings"
        :turn-in-flight="() => openAiCompatibleChat.processing"
      />
    </template>
  </SettingsTabLayout>
</template>

<script setup lang="ts">
import { computed, toRef } from 'vue'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Slider } from '@/components/ui/slider'
import {
  backendToService,
  LlmBackend,
  useTextInference,
  textInferenceBackendDisplayName,
} from '@/assets/js/store/textInference.ts'
import { useBackendServices } from '@/assets/js/store/backendServices.ts'
import { useOpenAiCompatibleChat } from '@/assets/js/store/openAiCompatibleChat'
import { usePresets } from '@/assets/js/store/presets.ts'
import { useProductMode } from '@/assets/js/store/productMode'
import { useCloudMode } from '@/assets/js/store/cloudMode'
import { useUIStore } from '@/assets/js/store/ui'
import { useI18N } from '@/assets/js/store/i18n'
import CapabilityIcons from '@/components/CapabilityIcons.vue'
import DeviceSelector from '@/components/DeviceSelector.vue'
import DropDownNew from '@/components/DropDownNew.vue'
import ModelSelector from '@/components/ModelSelector.vue'
import PresetResetButton from '@/components/PresetResetButton.vue'
import PresetSelector from '@/components/PresetSelector.vue'
import ProviderSelector from '@/components/ProviderSelector.vue'
import SettingsButton from '@/components/SettingsButton.vue'
import SettingsRow from '@/components/SettingsRow.vue'
import SettingsTabLayout from '@/components/SettingsTabLayout.vue'
import { useActiveChatPreset } from '@/assets/js/activeChatPreset'
import { useContextSizeField } from '@/assets/js/contextSizeField'
import { usePresetPicker } from '@/assets/js/presetPicker'
import { OVMS_MTP_ASSISTANT_TOKENS_MAX, OVMS_MTP_ASSISTANT_TOKENS_MIN } from '@/lib/ovmsMtp'
import { reasoningEfforts, type ReasoningEffort } from '@/types/shared'

const languages = useI18N().state
const textInference = useTextInference()
const openAiCompatibleChat = useOpenAiCompatibleChat()
const contextSizeField = useContextSizeField(toRef(textInference, 'contextSize'), () =>
  textInference.markContextSizeEdited(),
)
const presetsStore = usePresets()
const backendServices = useBackendServices()
const productModeStore = useProductMode()
const cloudMode = useCloudMode()
const uiStore = useUIStore()

const { activeChatPreset } = useActiveChatPreset()
const { changePreset } = usePresetPicker({})

// Non-null service name for the local-backend DeviceSelector (only rendered for
// non-cloud backends; cloud uses ProviderSelector instead).
const deviceServiceName = computed(
  () => backendToService[textInference.backend] ?? 'llamacpp-backend',
)

const isBackendLocked = computed(() => activeChatPreset.value?.backends?.length === 1)

// Active model (capabilities) for the icon row next to the selector — same
// source as ModelSelector / PromptStatusBar.
const currentModel = computed(() =>
  textInference.llmModels.find((m) => m.active && m.type === textInference.backend),
)

const availableBackends = computed(() => {
  let base = activeChatPreset.value?.backends ?? (['llamaCPP', 'openVINO'] as LlmBackend[])
  if (productModeStore.productMode === 'nvidia') {
    base = base.filter((b) => b !== 'openVINO')
  }
  if (cloudMode.isFeatureEnabled && !base.includes('cloud')) {
    base = [...base, 'cloud']
  }
  return base
})

// Reasoning-effort choices, cheapest first. The one the model recommends is
// marked active so the dropdown shows where the default came from.
const reasoningEffortItems = computed(() =>
  reasoningEfforts.map((effort) => ({
    label: effort,
    value: effort,
    active: effort === textInference.effectiveReasoningEffort,
  })),
)

const availableBackendItems = computed(() =>
  availableBackends.value.map((backend) => ({
    label: textInferenceBackendDisplayName[backend] || backend,
    value: backend,
    active: isBackendRunning(backend),
  })),
)

function handleBackendChange(newBackend: string) {
  textInference.backend = newBackend as LlmBackend
  // Switching to Cloud Mode refreshes the selected provider's model list
  // (overwriting it on success) so the picker reflects the live provider state.
  if (newBackend === 'cloud') {
    cloudMode.refreshSelectedProviderModels()
  }
}

// The mode follows the preset: an agent preset in this list switches the app to Agent Mode.
async function handlePresetChange(presetName: string) {
  await changePreset(presetName)
}

function isBackendRunning(backend: LlmBackend): boolean {
  // Cloud Mode has no local service — it's "ready" once a provider base URL is configured.
  if (backend === 'cloud') return !!cloudMode.activeProviderBaseUrl
  const serviceName = backendToService[backend]
  return backendServices.info.find((item) => item.serviceName === serviceName)?.status === 'running'
}
</script>
