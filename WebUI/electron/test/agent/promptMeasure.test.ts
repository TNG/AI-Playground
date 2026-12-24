import { describe, expect, it } from 'vitest'
import { createPromptMeasure } from '../../agent/hermes/promptMeasure.ts'

describe('the prompt measure', () => {
  it("knows nothing until a reply reports the server's own count", () => {
    expect(createPromptMeasure().charsPerToken('m.gguf')).toBeUndefined()
  })

  it('keeps the rate of the last prompt, for the model that measured it', () => {
    const measure = createPromptMeasure()
    measure.record('m.gguf', 520_000, 100_000)
    expect(measure.charsPerToken('m.gguf')).toBe(5.2)
    expect(measure.charsPerToken('other.gguf')).toBeUndefined()
    measure.record('m.gguf', 400_000, 100_000)
    expect(measure.charsPerToken('m.gguf')).toBe(4)
  })

  it('ignores a reply that reports no prompt tokens', () => {
    const measure = createPromptMeasure()
    measure.record('m.gguf', 520_000, 100_000)
    measure.record('m.gguf', 520_000, undefined)
    measure.record('m.gguf', 520_000, 0)
    expect(measure.charsPerToken('m.gguf')).toBe(5.2)
  })
})
