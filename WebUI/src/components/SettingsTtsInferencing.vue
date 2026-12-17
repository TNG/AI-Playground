<template>
  <div class="flex flex-col gap-4">
    <!-- Install guidance: the Qwen3-TTS backend is required for the Qwen engine.
         Only relevant while Qwen is the selected engine (Kokoro runs on OpenVINO). -->
    <p
      v-if="textToSpeech.selectedEngine === 'qwen3' && !qwen3BackendSetUp"
      class="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning"
    >
      {{ languages.SETTINGS_SPEECH_TTS_INSTALL_BACKEND }}
    </p>

    <!-- Model not yet downloaded for the selected voice: the weights install via the
         standard model-download popup (like every other model). Qwen engine only. -->
    <div
      v-else-if="textToSpeech.selectedEngine === 'qwen3' && !ttsModelDownloaded"
      class="flex items-center justify-between gap-3 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning"
    >
      <span>
        {{
          qwen3Tts.defaultMode === 'voice_design'
            ? languages.SETTINGS_SPEECH_TTS_MODEL_NOT_INSTALLED_CREATED
            : languages.SETTINGS_SPEECH_TTS_MODEL_NOT_INSTALLED_BUILTIN
        }}
        {{ languages.SETTINGS_SPEECH_TTS_MODEL_NOT_INSTALLED_HINT }}
      </span>
      <Button size="sm" :disabled="installing" @click="installModel">
        {{
          installing
            ? languages.SETTINGS_SPEECH_INSTALLING
            : languages.SETTINGS_SPEECH_INSTALL_MODEL
        }}
      </Button>
    </div>

    <div class="grid grid-cols-[120px_1fr] items-center gap-4">
      <Label class="whitespace-nowrap">{{ languages.MODEL }}</Label>
      <drop-down-new
        :title="languages.MODEL"
        :value="textToSpeech.selectedEngine"
        :items="engineItems"
        @change="(v) => (textToSpeech.selectedEngine = v as TtsEngine)"
      ></drop-down-new>
    </div>

    <!-- The device row moved to the Session area — see SettingsAudioInferencing. -->

    <!-- Enabled via the checkbox in App Settings; the endpoint itself is configured
         here. Points at any OpenAI-compatible /v1/audio/speech server. -->
    <template v-if="textToSpeech.selectedEngine === 'external'">
      <div class="grid grid-cols-[120px_1fr] items-center gap-4">
        <Label class="whitespace-nowrap">{{ languages.SETTINGS_SPEECH_BASE_URL }}</Label>
        <Input v-model="textToSpeech.fallback.baseUrl" placeholder="http://127.0.0.1:8080/v1" />
      </div>
      <div class="grid grid-cols-[120px_1fr] items-center gap-4">
        <Label class="whitespace-nowrap">{{ languages.MODEL }}</Label>
        <Input v-model="textToSpeech.fallback.model" placeholder="tts-1" />
      </div>
      <div class="grid grid-cols-[120px_1fr] items-center gap-4">
        <Label class="whitespace-nowrap">{{ languages.SETTINGS_SPEECH_VOICE }}</Label>
        <Input
          v-model="textToSpeech.fallback.voice"
          :placeholder="languages.SETTINGS_SPEECH_OPTIONAL"
        />
      </div>
      <div class="grid grid-cols-[120px_1fr] items-center gap-4">
        <Label class="whitespace-nowrap">{{ languages.SETTINGS_SPEECH_API_KEY }}</Label>
        <Input
          v-model="textToSpeech.fallback.apiKey"
          type="password"
          :placeholder="languages.SETTINGS_SPEECH_OPTIONAL"
        />
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import DropDownNew from '@/components/DropDownNew.vue'
import { useI18N } from '@/assets/js/store/i18n'
import { useQwen3TextToSpeech } from '@/assets/js/store/qwen3TextToSpeech'
import { useTextToSpeech } from '@/assets/js/store/textToSpeech'
import type { TtsEngine } from '@/assets/js/store/textToSpeech'
import { useBackendServices } from '@/assets/js/store/backendServices'
import { useOfferedTtsEngines } from '@/assets/js/activeAudioPreset'
import { fillTemplate } from '@/lib/fillTemplate'

const languages = useI18N().state
const qwen3Tts = useQwen3TextToSpeech()
const textToSpeech = useTextToSpeech()
const backendServices = useBackendServices()
const offeredEngines = useOfferedTtsEngines()

const qwen3BackendSetUp = computed(
  () => backendServices.info.find((s) => s.serviceName === 'qwen3-tts-backend')?.isSetUp === true,
)

// Qwen TTS ships as two separate downloads — one for the built-in voices
// (`custom_voice`) and one for created voices (`voice_design`) — so track each.
const customVoiceModelDownloaded = ref(false)
const voiceDesignModelDownloaded = ref(false)
const installing = ref(false)

// The model the active voice needs (mode is set implicitly by the voice selection).
const ttsModelDownloaded = computed(() =>
  qwen3Tts.defaultMode === 'voice_design'
    ? voiceDesignModelDownloaded.value
    : customVoiceModelDownloaded.value,
)

// Engine dot: full when both models are on disk, half when one is, grey when neither.
const ttsModelsDownloadedCount = computed(
  () => Number(customVoiceModelDownloaded.value) + Number(voiceDesignModelDownloaded.value),
)

type EngineItem = {
  label: string
  value: string
  active: boolean
  partial?: boolean
  description?: string
}

const engineItems = computed(() =>
  offeredEngines.value.map((engine): EngineItem => {
    if (engine === 'kokoro') {
      return { label: 'Kokoro (OpenVINO)', value: engine, active: textToSpeech.isKokoroAvailable }
    }
    if (engine === 'external') {
      return {
        label: languages.SETTINGS_SPEECH_EXTERNAL_ENDPOINT,
        value: engine,
        active: textToSpeech.isExternalAvailable,
      }
    }
    return {
      label: 'Qwen TTS',
      value: engine,
      active: ttsModelsDownloadedCount.value === 2,
      partial: ttsModelsDownloadedCount.value === 1,
      description: fillTemplate(languages.SETTINGS_SPEECH_TTS_ENGINE_DESC, {
        builtin: customVoiceModelDownloaded.value
          ? languages.SETTINGS_SPEECH_DOWNLOADED
          : languages.SETTINGS_SPEECH_NOT_DOWNLOADED,
        created: voiceDesignModelDownloaded.value
          ? languages.SETTINGS_SPEECH_DOWNLOADED
          : languages.SETTINGS_SPEECH_NOT_DOWNLOADED,
      }),
    }
  }),
)

async function refreshModelInstalled() {
  if (!qwen3BackendSetUp.value) {
    customVoiceModelDownloaded.value = false
    voiceDesignModelDownloaded.value = false
    return
  }
  try {
    const [customVoice, voiceDesign] = await Promise.all([
      qwen3Tts.isModelInstalled('custom_voice'),
      qwen3Tts.isModelInstalled('voice_design'),
    ])
    customVoiceModelDownloaded.value = customVoice
    voiceDesignModelDownloaded.value = voiceDesign
  } catch {
    customVoiceModelDownloaded.value = false
    voiceDesignModelDownloaded.value = false
  }
}

async function installModel() {
  installing.value = true
  try {
    await qwen3Tts.ensureModelInstalled(qwen3Tts.defaultMode)
    await refreshModelInstalled()
  } catch {
    // Cancellation / failure is surfaced by the download dialog itself.
  } finally {
    installing.value = false
  }
}

onMounted(refreshModelInstalled)
watch(qwen3BackendSetUp, refreshModelInstalled)
watch(() => qwen3Tts.defaultMode, refreshModelInstalled)
</script>
