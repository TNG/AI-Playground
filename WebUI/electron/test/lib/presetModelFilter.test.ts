import { describe, expect, it } from 'vitest'
import { modelMeetsPresetRequirements } from '@/lib/presetModelFilter'

const open = {
  vision: false,
  toolCalling: false,
  reasoning: false,
  coding: false,
  npuSupport: false,
}

describe('modelMeetsPresetRequirements', () => {
  it('keeps a model that can call tools and drops one that cannot', () => {
    const gate = { ...open, toolCalling: true }
    expect(modelMeetsPresetRequirements({ supportsToolCalling: true }, gate)).toBe(true)
    expect(modelMeetsPresetRequirements({ supportsToolCalling: false }, gate)).toBe(false)
    expect(modelMeetsPresetRequirements({}, gate)).toBe(false)
  })

  it('requires every gate the preset sets', () => {
    const gate = { ...open, coding: true, toolCalling: true }
    expect(
      modelMeetsPresetRequirements({ supportsCoding: true, supportsToolCalling: true }, gate),
    ).toBe(true)
    expect(modelMeetsPresetRequirements({ supportsToolCalling: true }, gate)).toBe(false)
  })
})
