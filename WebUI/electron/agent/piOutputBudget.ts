import type { ExtensionFactory } from '@earendil-works/pi-coding-agent'
import { contextSlackFor } from './piCompaction.ts'

// pi-ai clamps every request's output to `window − estimated prompt − 4096`, floored at 1
// token. The 4096 is fixed, so on an 8k window a prompt past ~4k leaves the model a single
// token: the step ends empty and the turn with it, long before compaction (window − ¼ window)
// would free anything. The budget is recomputed here with the window-scaled slack compaction
// already plans around.

const CHARS_PER_TOKEN = 4
const MIN_OUTPUT_TOKENS = 512

/** The prompt's size as the budget estimates it: its messages and tools as JSON. */
export function promptChars(body: Record<string, unknown>): number {
  return (JSON.stringify({ messages: body.messages, tools: body.tools }) ?? '').length
}

/**
 * What one step may generate: up to `maxTokens`, within what the window has left. Without a
 * measured `charsPerToken` the prompt is estimated at 4, which overcounts JSON-heavy prompts.
 */
export function outputBudgetFor(
  body: Record<string, unknown>,
  contextWindow: number,
  maxTokens: number,
  charsPerToken = CHARS_PER_TOKEN,
): number {
  const promptTokens = Math.ceil(promptChars(body) / charsPerToken)
  const available = contextWindow - promptTokens - contextSlackFor(contextWindow)
  return Math.min(maxTokens, Math.max(MIN_OUTPUT_TOKENS, available))
}

export function createOutputBudgetExtension(
  contextWindow: number,
  maxTokens: number,
): ExtensionFactory {
  return (pi) => {
    pi.on('before_provider_request', (event) => {
      if (typeof event.payload !== 'object' || event.payload === null) return
      const body = event.payload as Record<string, unknown>
      const field = 'max_tokens' in body ? 'max_tokens' : 'max_completion_tokens'
      if (typeof body[field] !== 'number') return
      return { ...body, [field]: outputBudgetFor(body, contextWindow, maxTokens) }
    })
  }
}
