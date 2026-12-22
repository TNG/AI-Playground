<template>
  <div role="group" class="flex w-full items-center gap-2" :aria-label="label">
    <button
      type="button"
      class="flex size-7 shrink-0 items-center justify-center rounded-sm text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"
      :aria-label="playing ? languages.AUDIO_PLAYER_PAUSE : languages.AUDIO_PLAYER_PLAY"
      @click="togglePlay"
    >
      <PauseIcon v-if="playing" class="size-5" aria-hidden="true" />
      <PlayIcon v-else class="size-5" aria-hidden="true" />
    </button>
    <span class="shrink-0 text-xs tabular-nums text-muted-foreground">
      {{ formatTime(currentTime) }}
    </span>
    <Slider
      :model-value="currentTime"
      :max="seekMax"
      :step="0.1"
      :aria-label="languages.AUDIO_PLAYER_SEEK"
      class="min-w-0 flex-1"
      @update:model-value="seek"
    />
    <span class="shrink-0 text-xs tabular-nums text-muted-foreground">
      {{ formatTime(duration) }}
    </span>
    <div class="group relative shrink-0">
      <button
        type="button"
        class="flex size-7 items-center justify-center rounded-sm text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"
        :aria-label="muted ? languages.AUDIO_PLAYER_UNMUTE : languages.AUDIO_PLAYER_MUTE"
        @click="toggleMute"
      >
        <SpeakerXMarkIcon v-if="muted || volume === 0" class="size-5" aria-hidden="true" />
        <SpeakerWaveIcon v-else class="size-5" aria-hidden="true" />
      </button>
      <!-- Revealed on hover and keyboard focus; pointer-events bridges the drag from button to
           slider, and the tabbable slider is why this hides by opacity, not display:none. -->
      <div
        class="pointer-events-none absolute bottom-full right-0 flex pb-2 opacity-0 transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100"
      >
        <div
          class="flex h-28 w-8 items-center justify-center rounded-md border border-border bg-popover p-1.5 shadow-md"
        >
          <Slider
            orientation="vertical"
            :model-value="volume"
            :max="100"
            :aria-label="languages.AUDIO_PLAYER_VOLUME"
            @update:model-value="setVolume"
          />
        </div>
      </div>
    </div>
    <audio
      ref="player"
      class="hidden"
      preload="metadata"
      :src="src"
      :aria-label="label"
      @play="playing = true"
      @pause="playing = false"
      @ended="playing = false"
      @timeupdate="onTimeUpdate"
      @loadedmetadata="onLoadedMetadata"
      @error="reportPlaybackError"
    />
  </div>
</template>

<script setup lang="ts">
import { PauseIcon, PlayIcon, SpeakerWaveIcon, SpeakerXMarkIcon } from '@heroicons/vue/24/outline'
import { storeToRefs } from 'pinia'
import { computed, ref, watch } from 'vue'
import { useAudioPlayback } from '@/assets/js/store/audioPlayback'
import { createAppError } from '@/assets/js/errors/appError'
import { useErrors } from '@/assets/js/store/errors'
import { useI18N } from '@/assets/js/store/i18n'
import { Slider } from '@/components/ui/slider'

const props = defineProps<{ src: string; label?: string }>()

const languages = useI18N().state
const errors = useErrors()
const { volume, muted } = storeToRefs(useAudioPlayback())

const player = ref<HTMLAudioElement | null>(null)
const playing = ref(false)
const currentTime = ref(0)
const duration = ref(0)

const seekMax = computed(() => (duration.value > 0 ? duration.value : 1))

function applyVolume() {
  const el = player.value
  if (!el) return
  el.volume = volume.value / 100
  el.muted = muted.value
}

watch(() => [volume.value, muted.value], applyVolume, { immediate: true })

function togglePlay() {
  const el = player.value
  if (!el) return
  if (el.paused) void el.play()
  else el.pause()
}

function seek(value: number | number[]) {
  const el = player.value
  const time = Array.isArray(value) ? value[0] : value
  if (el) el.currentTime = time
  currentTime.value = time
}

function onTimeUpdate() {
  if (player.value) currentTime.value = player.value.currentTime
}

function onLoadedMetadata() {
  if (player.value && Number.isFinite(player.value.duration)) {
    duration.value = player.value.duration
  }
  applyVolume()
}

function toggleMute() {
  muted.value = !muted.value
  if (!muted.value && volume.value === 0) volume.value = 100
}

function setVolume(value: number | number[]) {
  const next = Array.isArray(value) ? value[0] : value
  volume.value = next
  if (next > 0) muted.value = false
}

function reportPlaybackError() {
  errors.report(
    createAppError({
      category: 'generation',
      code: 'artifact/audio-playback-failed',
      userMessage: languages.SESSION_AUDIO_LOAD_FAILED,
      technicalMessage: 'the audio element raised a playback error',
      context: { src: props.src.slice(0, 120) },
    }),
  )
}

function formatTime(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
}
</script>
