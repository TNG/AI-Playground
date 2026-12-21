import { describe, expect, it } from 'vitest'
import { audioOffersSessionActions } from '@/lib/audioSessionSettings'

describe('audioOffersSessionActions', () => {
  it('hides the session actions row for the speech presets', () => {
    expect(audioOffersSessionActions({ type: 'chat', ttsPreset: true })).toBe(false)
    expect(audioOffersSessionActions({ type: 'chat', sttPreset: true })).toBe(false)
  })

  it('keeps the row for a plain chat preset, a non-chat preset and no preset', () => {
    expect(audioOffersSessionActions({ type: 'chat' })).toBe(true)
    expect(audioOffersSessionActions({ type: 'comfy' })).toBe(true)
    expect(audioOffersSessionActions(null)).toBe(true)
  })
})
