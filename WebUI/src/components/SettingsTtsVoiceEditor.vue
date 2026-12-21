<template>
  <div class="flex flex-col gap-4">
    <div>
      <SettingsHeading sub>{{
        draft.editingName
          ? languages.SETTINGS_SPEECH_EDIT_VOICE
          : languages.SETTINGS_SPEECH_CREATE_VOICE
      }}</SettingsHeading>
      <p class="text-xs text-muted-foreground">
        {{ languages.SETTINGS_SPEECH_VOICE_EDITOR_INTRO }}
      </p>
      <p v-if="draft.editingName" class="pt-1 text-xs text-primary">
        {{ fillTemplate(languages.SETTINGS_SPEECH_EDITING_VOICE, { name: draft.editingName }) }}
        <button class="underline hover:text-foreground" @click="resetVoiceForm">
          {{ languages.SETTINGS_SPEECH_CREATE_NEW_VOICE_INSTEAD }}
        </button>
      </p>
    </div>

    <div class="grid grid-cols-2 gap-4">
      <div class="flex flex-col gap-1">
        <Label for="tts-voice-name">{{ languages.SETTINGS_SPEECH_NAME }}</Label>
        <!-- No Enter-to-save: this button now generates and plays audio, which is
             too heavy an action to fire from a stray keypress in a text field. -->
        <Input
          id="tts-voice-name"
          v-model="draft.name"
          type="text"
          :placeholder="languages.SETTINGS_SPEECH_VOICE_NAME_PLACEHOLDER"
          class="h-[30px] text-sm"
        />
      </div>
      <div class="flex flex-col gap-1">
        <Label>{{ languages.SETTINGS_SPEECH_LANGUAGE }}</Label>
        <drop-down-new
          :title="languages.SETTINGS_SPEECH_LANGUAGE"
          :value="draft.language"
          :items="languageItems"
          @change="(v) => (draft.language = v as Qwen3TtsLanguage)"
        ></drop-down-new>
      </div>
    </div>

    <div class="flex flex-col gap-1">
      <Label for="tts-voice-description">{{ languages.SETTINGS_SPEECH_DESCRIPTION }}</Label>
      <Textarea
        id="tts-voice-description"
        v-model="draft.instruct"
        :placeholder="languages.SETTINGS_SPEECH_VOICE_DESCRIPTION_PLACEHOLDER"
        class="min-h-[72px] text-sm"
      />
    </div>

    <!-- Same seed row as the image workflows: type one in, roll the dice for a
         different speaker, or reset to the one this name + description imply. -->
    <div class="flex flex-col gap-1">
      <div class="flex items-center gap-1.5">
        <Label>{{ languages.SETTINGS_MODEL_SEED }}</Label>
        <TooltipProvider :delay-duration="200">
          <Tooltip>
            <TooltipTrigger as-child>
              <span class="svg-icon i-info h-4 w-4 shrink-0 cursor-help opacity-50" />
            </TooltipTrigger>
            <TooltipContent side="right" class="max-w-[300px] text-sm text-justify">
              {{ languages.SETTINGS_SPEECH_VOICE_SEED_TOOLTIP }}
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>
      <random-number
        v-model:value="draft.seed"
        :label="languages.SETTINGS_MODEL_SEED"
        :default="derivedSeed"
        :min="0"
        :max="2147483647"
        :scale="1"
        @change:current="draft.seedTouched = true"
      ></random-number>
    </div>

    <div>
      <Button size="sm" :disabled="!canSaveVoice || savingVoice" @click="saveCurrentVoice">
        {{ savingVoiceLabel }}
      </Button>
    </div>

    <!-- `min-w-0` on the list: the saved-voice rows must truncate their description
         instead of widening the panel and pushing the action buttons off screen. -->
    <div v-if="qwen3Tts.savedVoices.length > 0" class="flex flex-col gap-2">
      <Label>{{ languages.SETTINGS_SPEECH_YOUR_VOICES }}</Label>
      <!-- `list-none pl-0`: Preflight's list reset does not reach this <ul>, so the
           UA's 20px `padding-inline-start` survived and inset every voice card 20px
           right of the pickers above it (and made it 20px narrower). -->
      <TooltipProvider :delay-duration="200">
        <ul class="flex min-w-0 list-none flex-col gap-1 pl-0">
          <li
            v-for="voice in qwen3Tts.savedVoices"
            :key="voice.name"
            :aria-label="voice.name"
            class="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-1"
          >
            <div class="min-w-0 flex-1">
              <Tooltip>
                <TooltipTrigger as-child>
                  <div class="truncate text-sm text-foreground">
                    {{ voice.name }}
                  </div>
                </TooltipTrigger>
                <TooltipContent>{{ voice.name }}</TooltipContent>
              </Tooltip>
              <!-- The full description only fits in a tooltip; the row keeps to one line. -->
              <Tooltip>
                <TooltipTrigger as-child>
                  <div class="truncate text-xs text-muted-foreground">
                    {{ voice.instruct }}
                  </div>
                </TooltipTrigger>
                <TooltipContent class="max-w-[300px]">{{ voice.instruct }}</TooltipContent>
              </Tooltip>
            </div>
            <div class="flex shrink-0 items-center gap-2">
              <!-- Plays the WAV saved when the voice was created — no synthesis, so
                   no model load and no wait. That recording is also what later
                   synthesis clones, so this is exactly how the voice will sound.
                   Voices saved before previews existed have no file; re-saving them
                   creates one (and makes them reproducible). -->
              <Tooltip>
                <TooltipTrigger as-child>
                  <button
                    class="flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                    :aria-label="
                      fillTemplate(languages.SETTINGS_SPEECH_PLAY_VOICE, { name: voice.name })
                    "
                    :disabled="!voice.previewFilePath"
                    @click="togglePreview(voice)"
                  >
                    <span
                      class="svg-icon h-4 w-4"
                      :class="playingVoiceName === voice.name ? 'i-stop' : 'i-speaker'"
                    ></span>
                  </button>
                </TooltipTrigger>
                <TooltipContent>
                  {{
                    voice.previewFilePath
                      ? fillTemplate(languages.SETTINGS_SPEECH_PLAY_VOICE, { name: voice.name })
                      : languages.SETTINGS_SPEECH_NO_PREVIEW_YET
                  }}
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger as-child>
                  <button
                    class="flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                    :aria-label="
                      fillTemplate(languages.SETTINGS_SPEECH_EDIT_VOICE_NAME, { name: voice.name })
                    "
                    @click="editVoice(voice)"
                  >
                    <span class="svg-icon i-pen h-4 w-4"></span>
                  </button>
                </TooltipTrigger>
                <TooltipContent>
                  {{
                    fillTemplate(languages.SETTINGS_SPEECH_EDIT_VOICE_NAME, { name: voice.name })
                  }}
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger as-child>
                  <button
                    class="flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-destructive"
                    :aria-label="
                      fillTemplate(languages.SETTINGS_SPEECH_DELETE_VOICE, { name: voice.name })
                    "
                    @click="removeVoice(voice.name)"
                  >
                    <span class="svg-icon i-delete h-4 w-4"></span>
                  </button>
                </TooltipTrigger>
                <TooltipContent>
                  {{ fillTemplate(languages.SETTINGS_SPEECH_DELETE_VOICE, { name: voice.name }) }}
                </TooltipContent>
              </Tooltip>
            </div>
          </li>
        </ul>
      </TooltipProvider>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import DropDownNew from '@/components/DropDownNew.vue'
import RandomNumber from '@/components/RandomNumber.vue'
import SettingsHeading from '@/components/SettingsHeading.vue'
import { useI18N } from '@/assets/js/store/i18n'
import { useQwen3TextToSpeech } from '@/assets/js/store/qwen3TextToSpeech'
import { useDialogStore } from '@/assets/js/store/dialogs'
import { useErrors } from '@/assets/js/store/errors'
import * as toast from '@/assets/js/toast'
import { createAppError, isCancellation } from '@/assets/js/errors/appError'
import { stableVoiceSeed } from '@/lib/ttsVoiceSeed'
import { voicePreviewFileName, voicePreviewSentence } from '@/lib/ttsVoicePreview'
import { fillTemplate } from '@/lib/fillTemplate'
import { QWEN3_TTS_LANGUAGES } from '@/assets/js/qwen3TtsConstants'
import type { Qwen3TtsLanguage, Qwen3TtsSavedVoice } from '@/assets/js/qwen3TtsConstants'

const languages = useI18N().state
const qwen3Tts = useQwen3TextToSpeech()
const dialogs = useDialogStore()
const errors = useErrors()

// The draft lives in the qwen3 store so engine switches, settings tabs and dialog
// closes — every one of them unmounts this editor — leave it intact.
const draft = qwen3Tts.voiceDraft

const languageItems = QWEN3_TTS_LANGUAGES.map((lang) => ({
  label: lang,
  value: lang,
  active: true,
}))

const canSaveVoice = computed(
  () => draft.name.trim().length > 0 && draft.instruct.trim().length > 0,
)

// The seed the current name + description imply. The seed row's reset button returns
// here, which is also the seed a voice saved before the row existed already had.
const derivedSeed = computed(() => stableVoiceSeed(draft.name, draft.instruct))

watch(derivedSeed, (seed) => {
  if (!draft.seedTouched) draft.seed = seed
})

const savingVoice = ref(false)
const savingPhase = ref<'idle' | 'loading' | 'generating'>('idle')
const savingVoiceLabel = computed(() => {
  if (savingPhase.value === 'loading') return languages.SETTINGS_SPEECH_VOICE_LOADING_MODEL
  if (savingPhase.value === 'generating') return languages.SETTINGS_SPEECH_VOICE_GENERATING
  return languages.SETTINGS_SPEECH_VOICE_SAVE_PREVIEW
})

function resetVoiceForm() {
  draft.name = ''
  draft.instruct = ''
  draft.language = 'Auto'
  draft.seed = derivedSeed.value
  draft.seedTouched = false
  draft.editingName = ''
}

/** Load a saved voice back into the form so it can be adjusted and re-saved. */
function editVoice(voice: Qwen3TtsSavedVoice) {
  draft.name = voice.name
  draft.instruct = voice.instruct
  draft.language = voice.language ?? 'Auto'
  // The loaded voice's pinned seed is the point of editing it — don't let the
  // description watcher overwrite it.
  draft.seed = voice.seed ?? stableVoiceSeed(voice.name, voice.instruct)
  draft.seedTouched = true
  draft.editingName = voice.name
}

async function removeVoice(name: string) {
  // Stop first: the preview file is about to be deleted from under the player.
  if (playingVoiceName.value === name) stopPreview()
  if (draft.editingName.toLowerCase() === name.toLowerCase()) resetVoiceForm()
  await qwen3Tts.deleteVoice(name)
}

/**
 * Save & preview: synthesize "Hi, I'm <name>" with exactly the description, language
 * and seed on the form, play it, then store the voice together with that WAV. The
 * order matters — the user hears the voice before it is committed, and the file the
 * card plays later is the very take they approved.
 *
 * A voice is only saved once its preview generated: a failed or cancelled synthesis
 * leaves the form untouched so the input can be retried rather than retyped.
 */
async function saveCurrentVoice() {
  if (!canSaveVoice.value || savingVoice.value) return
  const name = draft.name.trim()
  const instruct = draft.instruct.trim()
  const language = draft.language
  const seed = draft.seed

  // Overwriting is destructive (the old speaker is gone), so it needs a yes —
  // whether the user got here via Edit or by retyping an existing name.
  const clash = qwen3Tts.resolveVoice(name)
  if (clash) {
    const confirmed = await dialogs.requestConfirmation(
      fillTemplate(languages.SETTINGS_SPEECH_VOICE_CLASH, { name: clash.name }),
    )
    if (!confirmed) return
  }

  savingVoice.value = true
  try {
    // A created voice needs two checkpoints, neither of them the preset speakers':
    // voice design *invents* it here, and voice cloning *reproduces* it later from
    // the preview. Fetch both now, at the one moment the user is deliberately making
    // a voice, so that using it never ambushes them with a download mid-chat.
    savingPhase.value = 'loading'
    await qwen3Tts.ensureModelInstalled('voice_design', { conversationKey: null })
    await qwen3Tts.ensureModelInstalled('voice_clone', { conversationKey: null })
    if (!(await qwen3Tts.isModelLoaded('voice_design'))) {
      await qwen3Tts.ensureModelLoaded('voice_design')
    }

    savingPhase.value = 'generating'
    const result = await qwen3Tts.synthesize({
      text: voicePreviewSentence(name),
      language,
      instruct,
      mode: 'voice_design',
      seed,
      // Draw a new speaker: without this, re-saving a voice that is currently active
      // would clone its old preview and the rolled seed would appear to do nothing.
      designNewVoice: true,
    })

    // One file per voice (overwrite), so re-saving replaces its preview instead of
    // leaving the previous take orphaned in the audio folder.
    const previewFilePath = await qwen3Tts.saveWavToDisk(
      result.audioBase64,
      voicePreviewFileName(name),
      { overwrite: true },
    )

    await playPreviewFile(previewFilePath, name)

    qwen3Tts.saveVoice({ name, instruct, language, seed, previewFilePath })
    // Make the just-heard voice the active one, and clear the form.
    qwen3Tts.applySavedVoice(name)
    resetVoiceForm()
    toast.success(fillTemplate(languages.SETTINGS_SPEECH_VOICE_SAVED, { name }))
  } catch (error) {
    // A cancelled model download is a decision, not a failure.
    if (isCancellation(error)) return
    errors.report(error, {
      category: 'inference',
      code: 'inference/tts-failed',
      userMessage: fillTemplate(languages.SETTINGS_SPEECH_VOICE_PREVIEW_FAILED, {
        reason: error instanceof Error ? error.message : String(error),
      }),
      surface: 'toast',
    })
  } finally {
    savingPhase.value = 'idle'
    savingVoice.value = false
  }
}

// --- Preview playback -------------------------------------------------------
// One shared element: starting a preview stops whichever was playing, so two
// voices can never talk over each other.
let previewAudio: HTMLAudioElement | null = null
const playingVoiceName = ref('')
// The engine switch can unmount this editor while a preview read is pending;
// a playback started from that dead closure could never be stopped.
let editorUnmounted = false

function stopPreview() {
  if (previewAudio) {
    previewAudio.pause()
    previewAudio.src = ''
    previewAudio = null
  }
  playingVoiceName.value = ''
}

/** Play a preview WAV off disk. No synthesis — the file is the saved take. */
async function playPreviewFile(filePath: string, voiceName: string) {
  if (editorUnmounted) return
  stopPreview()
  const result = await window.electronAPI.readLocalAudioAsDataUri(filePath)
  if (editorUnmounted) return
  if (!result.success) {
    errors.report(
      createAppError({
        category: 'file',
        code: 'tts/voice-preview-read-failed',
        userMessage: result.error,
        technicalMessage: result.error,
        context: { filePath },
      }),
    )
    return
  }
  const audio = new Audio(result.dataUri)
  previewAudio = audio
  playingVoiceName.value = voiceName
  audio.onended = stopPreview
  audio.onerror = stopPreview
  await audio.play().catch(() => stopPreview())
}

function togglePreview(voice: Qwen3TtsSavedVoice) {
  if (playingVoiceName.value === voice.name) {
    stopPreview()
    return
  }
  if (!voice.previewFilePath) return
  void playPreviewFile(voice.previewFilePath, voice.name)
}

onUnmounted(() => {
  editorUnmounted = true
  stopPreview()
})
</script>
