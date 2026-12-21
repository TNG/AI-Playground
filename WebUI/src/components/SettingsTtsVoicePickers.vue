<template>
  <div class="flex flex-col gap-4">
    <template v-if="textToSpeech.selectedEngine === 'qwen3'">
      <div class="grid grid-cols-2 gap-4">
        <div role="group" :aria-labelledby="voiceLabelId" class="flex flex-col gap-1">
          <Label :id="voiceLabelId">{{ languages.SETTINGS_SPEECH_VOICE }}</Label>
          <drop-down-new
            :title="languages.SETTINGS_SPEECH_VOICE"
            :value="selectedVoiceValue"
            :items="voiceItems"
            @change="onSelectVoice"
          ></drop-down-new>
        </div>
        <div class="flex flex-col gap-1">
          <Label>{{ languages.SETTINGS_SPEECH_LANGUAGE }}</Label>
          <drop-down-new
            :title="languages.SETTINGS_SPEECH_LANGUAGE"
            :value="qwen3Tts.defaultLanguage"
            :items="languageItems"
            @change="(v) => (qwen3Tts.defaultLanguage = v as Qwen3TtsLanguage)"
          ></drop-down-new>
        </div>
      </div>
    </template>

    <template v-else-if="textToSpeech.selectedEngine === 'kokoro'">
      <div role="group" :aria-labelledby="voiceLabelId" class="flex flex-col gap-1">
        <Label :id="voiceLabelId">{{ languages.SETTINGS_SPEECH_VOICE }}</Label>
        <drop-down-new
          :title="languages.SETTINGS_SPEECH_VOICE"
          :value="textToSpeech.selectedKokoroVoice"
          :items="kokoroVoiceItems"
          @change="(v) => (textToSpeech.selectedKokoroVoice = v as KokoroVoice)"
        ></drop-down-new>
      </div>
    </template>

    <p v-else class="text-xs text-muted-foreground">
      {{ languages.AUDIO_TTS_EXTERNAL_VOICE_IN_INFERENCING }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed, useId } from 'vue'
import { Label } from '@/components/ui/label'
import DropDownNew from '@/components/DropDownNew.vue'
import { useI18N } from '@/assets/js/store/i18n'
import { useQwen3TextToSpeech } from '@/assets/js/store/qwen3TextToSpeech'
import { useTextToSpeech, KOKORO_VOICES } from '@/assets/js/store/textToSpeech'
import type { KokoroVoice } from '@/assets/js/store/textToSpeech'
import { useOfferedTtsEngines } from '@/assets/js/activeAudioPreset'
import { QWEN3_TTS_LANGUAGES, QWEN3_TTS_SPEAKERS } from '@/assets/js/qwen3TtsConstants'
import type { Qwen3TtsLanguage, Qwen3TtsSpeakerId } from '@/assets/js/qwen3TtsConstants'

const voiceLabelId = useId()
const languages = useI18N().state
const qwen3Tts = useQwen3TextToSpeech()
const textToSpeech = useTextToSpeech()
useOfferedTtsEngines()

const kokoroVoiceItems = KOKORO_VOICES.map((v) => ({ label: v, value: v, active: true }))

const languageItems = QWEN3_TTS_LANGUAGES.map((lang) => ({
  label: lang,
  value: lang,
  active: true,
}))

// Preset speakers and created voices in one list.
const voiceItems = computed(() => {
  const presets = QWEN3_TTS_SPEAKERS.map((sp) => ({
    label: `${sp.id} — ${sp.nativeLanguage}`,
    value: `preset:${sp.id}`,
    active: true,
    description: sp.description,
  }))
  const saved = qwen3Tts.savedVoices.map((v) => ({
    label: `${v.name} (${languages.SETTINGS_SPEECH_YOUR_VOICE_SUFFIX})`,
    value: `saved:${v.name}`,
    active: true,
    description: v.instruct,
  }))
  return [...presets, ...saved]
})

// Which voice is active: a saved voice by name (preferred) or by matching
// description (older persisted sessions), else a preset speaker.
const selectedVoiceValue = computed(() => {
  if (qwen3Tts.defaultMode === 'voice_design') {
    const byName = qwen3Tts.defaultVoiceName
      ? qwen3Tts.savedVoices.find(
          (v) => v.name.toLowerCase() === qwen3Tts.defaultVoiceName.toLowerCase(),
        )
      : undefined
    if (byName) return `saved:${byName.name}`
    const match = qwen3Tts.savedVoices.find((v) => v.instruct === qwen3Tts.defaultInstruct)
    return match ? `saved:${match.name}` : ''
  }
  return `preset:${qwen3Tts.defaultSpeaker}`
})

function onSelectVoice(value: string) {
  if (value.startsWith('saved:')) {
    qwen3Tts.applySavedVoice(value.slice('saved:'.length))
  } else {
    qwen3Tts.applyPresetSpeaker(value.replace(/^preset:/, '') as Qwen3TtsSpeakerId)
  }
}
</script>
