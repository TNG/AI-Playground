<template>
  <div class="@container flex flex-col gap-4">
    <section class="rounded-md border border-border" :aria-labelledby="ttsHeadingId">
      <SettingsHeading :id="ttsHeadingId" class="px-3 py-2">
        {{ languages.SETTINGS_SPEECH_TTS_HEADING }}
      </SettingsHeading>
      <div class="flex flex-col gap-4 border-t border-border p-3">
        <AppSettingsRow
          v-slot="{ id, describedBy }"
          :label="languages.SETTINGS_SPEECH_TTS_ENDPOINT"
          :description="languages.SETTINGS_SPEECH_TTS_ENDPOINT_INFO"
        >
          <Switch
            :id="id"
            v-model="textToSpeech.fallback.enabled"
            :aria-describedby="describedBy"
          />
        </AppSettingsRow>
        <SettingsTtsInferencing />
        <SettingsTtsVoicePickers />
      </div>
    </section>

    <section
      v-if="textToSpeech.selectedEngine === 'qwen3'"
      class="rounded-md border border-border"
      :aria-labelledby="voicesHeadingId"
    >
      <SettingsHeading :id="voicesHeadingId" class="px-3 py-2">
        {{ languages.SETTINGS_SPEECH_CUSTOM_VOICES }}
      </SettingsHeading>
      <div class="flex flex-col gap-4 border-t border-border p-3">
        <SettingsTtsVoiceEditor />
      </div>
    </section>

    <section class="rounded-md border border-border" :aria-labelledby="sttHeadingId">
      <SettingsHeading :id="sttHeadingId" class="px-3 py-2">
        {{ languages.SETTINGS_SPEECH_STT_HEADING }}
      </SettingsHeading>
      <div class="flex flex-col gap-4 border-t border-border p-3">
        <AppSettingsRow
          v-slot="{ id, describedBy }"
          :label="languages.SETTINGS_SPEECH_STT_ENDPOINT"
          :description="languages.SETTINGS_SPEECH_STT_ENDPOINT_INFO"
        >
          <Switch
            :id="id"
            v-model="speechToText.fallback.enabled"
            :aria-describedby="describedBy"
          />
        </AppSettingsRow>
        <SettingsStt />
      </div>
    </section>

    <div class="border-t border-border pt-4">
      <TooltipProvider :delay-duration="200">
        <Tooltip>
          <TooltipTrigger as-child>
            <Button
              variant="secondary"
              class="px-3 py-1.5 rounded text-sm"
              :disabled="speechBusy"
              @click="resetSpeech"
            >
              {{ languages.SETTINGS_SPEECH_RESET_DEFAULT }}
            </Button>
          </TooltipTrigger>
          <TooltipContent v-if="speechBusy">
            {{ languages.SETTINGS_SPEECH_RESET_BUSY }}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, useId } from 'vue'
import * as toast from '@/assets/js/toast'
import { useSpeechSettingsReset } from '@/assets/js/activeAudioPreset'
import { useAudioRecorder } from '@/assets/js/store/audioRecorder'
import { useSpeechToText } from '@/assets/js/store/speechToText'
import { useTextToSpeech } from '@/assets/js/store/textToSpeech'
import { useI18N } from '@/assets/js/store/i18n'
import AppSettingsRow from '@/components/AppSettingsRow.vue'
import SettingsHeading from '@/components/SettingsHeading.vue'
import SettingsStt from '@/components/SettingsStt.vue'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import SettingsTtsInferencing from '@/components/SettingsTtsInferencing.vue'
import SettingsTtsVoiceEditor from '@/components/SettingsTtsVoiceEditor.vue'
import SettingsTtsVoicePickers from '@/components/SettingsTtsVoicePickers.vue'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'

const speechToText = useSpeechToText()
const textToSpeech = useTextToSpeech()
const languages = useI18N().state
const audioRecorder = useAudioRecorder()
const { resetAllSpeechSettings } = useSpeechSettingsReset()

// Naming the cards lets the e2e page object scope by card (MachineSettingsGroup pattern).
const ttsHeadingId = useId()
const voicesHeadingId = useId()
const sttHeadingId = useId()

const speechBusy = computed(() => audioRecorder.isRecording || audioRecorder.isTranscribing)

function resetSpeech() {
  if (!resetAllSpeechSettings()) return
  toast.success(languages.SETTINGS_SPEECH_RESET_DEFAULT_DONE)
}
</script>
