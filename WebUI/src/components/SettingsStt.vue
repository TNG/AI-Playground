<template>
  <div class="flex flex-col gap-4">
    <!-- Install guidance: Whisper needs OpenVINO; External needs an endpoint set up
         in App Settings. Shown when neither is usable. -->
    <p
      v-if="
        !openVinoSetUp && !speechToText.isStandaloneAvailable && !speechToText.isExternalAvailable
      "
      class="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning"
    >
      {{ languages.SETTINGS_SPEECH_STT_INSTALL_BACKEND }}
    </p>

    <!-- Backend row: pick the transcription backend (OpenVINO / Standalone / External).
         The dot reflects usability of each. -->
    <div class="grid grid-cols-[120px_1fr] items-center gap-4">
      <Label class="whitespace-nowrap">{{ languages.SETTINGS_SPEECH_BACKEND }}</Label>
      <drop-down-new
        :title="languages.SETTINGS_SPEECH_BACKEND"
        :value="speechToText.selectedSttEngine"
        :items="engineItems"
        @change="(v) => (speechToText.selectedSttEngine = v as SttEngine)"
      ></drop-down-new>
    </div>

    <!-- OpenVINO (OVMS) Whisper: pick the model. OVMS takes the model per server
         launch, so switching restarts it on the next transcription. The device
         row moved to the Session area — see SettingsAudioInferencing. -->
    <template v-if="speechToText.selectedSttEngine === 'whisper'">
      <div class="grid grid-cols-[120px_1fr] items-center gap-4">
        <Label class="whitespace-nowrap">{{ languages.MODEL }}</Label>
        <drop-down-new
          :title="languages.MODEL"
          :value="speechToText.selectedOvmsModel"
          :items="ovmsModelItems"
          @change="(v) => (speechToText.selectedOvmsModel = v as WhisperOvmsModel)"
        ></drop-down-new>
      </div>
    </template>

    <!-- Standalone (torch) Whisper: pick the model. The device row moved to the
         Session area — see SettingsAudioInferencing. -->
    <template v-if="speechToText.selectedSttEngine === 'standalone'">
      <div class="grid grid-cols-[120px_1fr] items-center gap-4">
        <Label class="whitespace-nowrap">{{ languages.MODEL }}</Label>
        <drop-down-new
          :title="languages.MODEL"
          :value="speechToText.selectedStandaloneModel"
          :items="standaloneModelItems"
          @change="(v) => (speechToText.selectedStandaloneModel = v as WhisperStandaloneModel)"
        ></drop-down-new>
      </div>
      <p v-if="!speechToText.isStandaloneAvailable" class="text-xs text-warning">
        {{ languages.SETTINGS_SPEECH_STT_STANDALONE_HINT }}
      </p>
    </template>

    <!-- External endpoint config: enabled via the checkbox in App Settings; the
         endpoint itself is configured here. Any OpenAI-compatible transcription
         server (e.g. a local whisper.cpp whisper-server). -->
    <template v-if="speechToText.selectedSttEngine === 'external'">
      <div class="grid grid-cols-[120px_1fr] items-center gap-4">
        <Label class="whitespace-nowrap">{{ languages.SETTINGS_SPEECH_BASE_URL }}</Label>
        <Input v-model="speechToText.fallback.baseUrl" placeholder="http://127.0.0.1:2022/v1" />
      </div>
      <div class="grid grid-cols-[120px_1fr] items-center gap-4">
        <Label class="whitespace-nowrap">{{ languages.MODEL }}</Label>
        <Input v-model="speechToText.fallback.model" placeholder="whisper-1" />
      </div>
      <div class="grid grid-cols-[120px_1fr] items-center gap-4">
        <Label class="whitespace-nowrap">{{ languages.SETTINGS_SPEECH_API_KEY }}</Label>
        <Input
          v-model="speechToText.fallback.apiKey"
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
import DropDownNew from '@/components/DropDownNew.vue'
import { useI18N } from '@/assets/js/store/i18n'
import { useSpeechToText } from '@/assets/js/store/speechToText'
import type { SttEngine } from '@/assets/js/store/speechToText'
import { WHISPER_OVMS_MODELS, WHISPER_STANDALONE_MODELS } from '@/assets/js/whisperConstants'
import type { WhisperOvmsModel, WhisperStandaloneModel } from '@/assets/js/whisperConstants'
import { useBackendServices } from '@/assets/js/store/backendServices'
import { useModels } from '@/assets/js/store/models'
import { useDialogStore } from '@/assets/js/store/dialogs'

const languages = useI18N().state
const speechToText = useSpeechToText()
const backendServices = useBackendServices()
const models = useModels()
const dialogs = useDialogStore()

const openVinoSetUp = computed(
  () => backendServices.info.find((s) => s.serviceName === 'openvino-backend')?.isSetUp === true,
)

// Which engines are offered (OpenVINO only off NVIDIA, Standalone only when its
// optional backend feature is on, External always) is decided by the store, so the
// dropdown and every other consumer agree. Here we only add the label and the dot,
// which reflects usability.
const engineItems = computed(() =>
  speechToText.offeredSttEngines.map((engine) => ({
    label:
      engine === 'whisper'
        ? 'OpenVINO'
        : engine === 'standalone'
          ? languages.SETTINGS_SPEECH_STANDALONE
          : languages.SETTINGS_SPEECH_EXTERNAL_ENDPOINT,
    value: engine,
    active:
      engine === 'whisper'
        ? speechToText.isWhisperAvailable
        : engine === 'standalone'
          ? speechToText.isStandaloneAvailable
          : speechToText.isExternalAvailable,
  })),
)

// Downloaded state per selectable Whisper model (both engines share the STT model
// dir), so the dropdown dot is grey until the weights are on disk. Re-checked on
// mount, when the backend/engine changes, and whenever the model-download popup
// closes — the weights are pulled by `ensureStandaloneReady` / `ensureWhisperReady`
// through that popup, so without the last watch the dot stays grey until the panel
// is remounted.
const downloaded = ref<Record<string, boolean>>({})
async function refreshDownloaded() {
  try {
    const entries = await Promise.all(
      [...WHISPER_STANDALONE_MODELS, ...WHISPER_OVMS_MODELS].map(
        async (m) => [m.repo, await models.checkTranscriptionModelExists(m.repo)] as const,
      ),
    )
    downloaded.value = Object.fromEntries(entries)
  } catch {
    downloaded.value = {}
  }
}
onMounted(refreshDownloaded)
watch(() => speechToText.isStandaloneAvailable, refreshDownloaded)
watch(() => speechToText.selectedSttEngine, refreshDownloaded)
watch(
  () => dialogs.downloadDialogVisible,
  (visible) => {
    if (!visible) refreshDownloaded()
  },
)

const standaloneModelItems = computed(() =>
  WHISPER_STANDALONE_MODELS.map((m) => ({
    label: m.label,
    value: m.repo,
    active: downloaded.value[m.repo] === true,
  })),
)

const ovmsModelItems = computed(() =>
  WHISPER_OVMS_MODELS.map((m) => ({
    label: m.label,
    value: m.repo,
    active: downloaded.value[m.repo] === true,
  })),
)

// Note: keeping the selected engine valid for the current mode/flags is handled in
// the speechToText store (preferredSttEngine), so it applies to every consumer.
</script>
