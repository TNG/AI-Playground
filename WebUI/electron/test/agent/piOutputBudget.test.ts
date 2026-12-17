import { describe, expect, it } from 'vitest'
import { outputBudgetFor } from '../../agent/piOutputBudget.ts'

function bodyOf(promptTokens: number): Record<string, unknown> {
  return { messages: [{ role: 'user', content: 'x'.repeat(promptTokens * 4) }], tools: [] }
}

describe('an agent step’s output budget', () => {
  it('leaves room to answer on an 8k window once the prompt passes 4k, where pi-ai left 1', () => {
    expect(outputBudgetFor(bodyOf(4600), 8192, 4096)).toBeGreaterThan(2000)
  })

  it('stays within what the window has left after the prompt and its slack', () => {
    const budget = outputBudgetFor(bodyOf(4600), 8192, 4096)
    expect(4600 + budget + 1024).toBeLessThanOrEqual(8192)
  })

  it('never exceeds the step budget on a roomy window', () => {
    expect(outputBudgetFor(bodyOf(3000), 131072, 32768)).toBe(32768)
  })

  it('keeps a usable floor when the prompt alone fills the window', () => {
    expect(outputBudgetFor(bodyOf(8000), 8192, 4096)).toBe(512)
  })
})
