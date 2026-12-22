import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useAudioPlayback } from '@/assets/js/store/audioPlayback'
import { isDevicePreferenceSection } from '@/types/ipcRouting'

const storedSections = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))
const reported = vi.hoisted(() => ({ value: [] as unknown[] }))

vi.mock('@/assets/js/demoAwareStorage', () => ({
  demoAwareStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
}))

vi.mock('@/assets/js/store/errors', () => ({
  useErrors: () => ({ report: (error: unknown) => reported.value.push(error) }),
}))

let writes: { section: string; value: unknown }[] = []

beforeEach(() => {
  setActivePinia(createPinia())
  storedSections.value = {}
  reported.value = []
  writes = []
  ;(globalThis as Record<string, unknown>).window = {
    electronAPI: {
      preferences: {
        read: async () => ({ success: true, sections: storedSections.value }),
        migrate: async () => ({ success: true }),
        write: async (section: string, value: unknown) => {
          writes.push({ section, value })
          return { success: true }
        },
      },
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  }
})

async function settleWrites() {
  await new Promise((resolve) => setTimeout(resolve, 400))
}

describe('audioPlayback', () => {
  it('is a device preference section', () => {
    expect(isDevicePreferenceSection('audioPlayback')).toBe(true)
  })

  it('boots at full volume, unmuted', () => {
    const playback = useAudioPlayback()
    expect(playback.volume).toBe(100)
    expect(playback.muted).toBe(false)
  })

  it('hydrates the saved volume and mute state from its section', async () => {
    storedSections.value = { audioPlayback: { volume: 42, muted: true } }
    const playback = useAudioPlayback()
    await playback.init()
    expect(playback.volume).toBe(42)
    expect(playback.muted).toBe(true)
  })

  it('writes a volume change through to its preferences section', async () => {
    const playback = useAudioPlayback()
    await playback.init()
    playback.volume = 7
    playback.muted = true
    await settleWrites()
    const last = writes.at(-1)
    expect(last?.section).toBe('audioPlayback')
    expect(last?.value).toEqual({ volume: 7, muted: true })
  })

  it('boots defaults when the preferences file does not answer', async () => {
    ;(globalThis as Record<string, unknown>).window = {
      electronAPI: {
        preferences: { read: async () => ({ success: false, error: 'no file' }) },
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    }
    const playback = useAudioPlayback()
    await playback.init()
    expect(playback.volume).toBe(100)
    expect(playback.muted).toBe(false)
    expect(reported.value).toHaveLength(1)
  })
})
