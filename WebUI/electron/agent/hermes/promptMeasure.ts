/**
 * Characters per token of the conversation's last prompt, by the server's own count. A flat 4
 * overcounted Hermes' prompts by a third, dropping the output cap to its floor near the window end.
 */
export type PromptMeasure = {
  record(model: string, chars: number, promptTokens: number | undefined): void
  /** The measured rate for this model, or undefined until a reply reported one. */
  charsPerToken(model: string): number | undefined
}

export function createPromptMeasure(): PromptMeasure {
  let last: { model: string; charsPerToken: number } | undefined
  return {
    record(model, chars, promptTokens) {
      if (!promptTokens || promptTokens <= 0 || chars <= 0) return
      last = { model, charsPerToken: chars / promptTokens }
    },
    charsPerToken: (model) => (last?.model === model ? last.charsPerToken : undefined),
  }
}
