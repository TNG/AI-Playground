import { acceptHMRUpdate, defineStore } from 'pinia'
import { ref } from 'vue'
import { makeFileBackedPreference } from '@/lib/fileBackedPreferences'

/** Volume shared by every audio clip player (0–100) and its mute state; a device preference. */
export const useAudioPlayback = defineStore('audioPlayback', () => {
  const volume = ref(100)
  const muted = ref(false)

  const prefs = makeFileBackedPreference({ section: 'audioPlayback', refs: { volume, muted } })
  if (import.meta.hot) import.meta.hot.dispose(() => prefs.dispose())

  return {
    volume,
    muted,
    init: () => prefs.init(),
  }
})

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useAudioPlayback, import.meta.hot))
}
