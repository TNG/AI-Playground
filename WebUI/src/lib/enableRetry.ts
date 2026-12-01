// ── The automatic retry that follows an accepted Enable offer ─────────────────
//
// A Pi session's tool set is frozen at construction (piSessionLifecycle's
// config key), so a tool enabled mid-turn cannot run in that turn. Instead of
// asking the user to resend, the store re-runs the request itself: the enable
// tool records a retry here, and the turn's settlement sends the continuation
// note below as a fresh turn, which resolves the tool set again and rebuilds
// the session with the tool callable. Pure, so the store stays wiring.

import type { UIMessage } from 'ai'

/** What an accepted enable leaves behind for the enabling turn's settlement. */
export type EnableRetryRequest = {
  /** The continuation note the retry turn sends as its prompt. */
  prompt: string
  /** The user's request it re-runs, recorded in the History Entry instead of the note. */
  request: string
}

/** The last user text of a transcript: the request the enabling turn was answering. */
export function lastUserRequest(messages: readonly UIMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.role !== 'user') continue
    const text =
      message.parts
        ?.filter((part): part is { type: 'text'; text: string } => part.type === 'text')
        .map((part) => part.text)
        .join(' ')
        .trim() ?? ''
    if (text) return text
  }
  return ''
}

/**
 * The continuation note the retry sends: the user's own words travel in quotes
 * so the model needs no other context, and the note says the request is being
 * re-run so the reply neither offers the Enable card again nor asks the user
 * to send anything.
 */
export function enableRetryPrompt(label: string, request: string): string {
  return (
    `The user enabled ${label}, and this message re-runs their earlier request automatically: ` +
    `"${request}". ${label} is callable now — do the work the user asked for, and do not ` +
    'ask them to send anything again.'
  )
}

/**
 * What an accepted enable re-runs. `request` is the enabling turn's user text,
 * falling back to the reason the model gave on the offer; null when there is
 * nothing to re-run.
 */
export function buildEnableRetry(label: string, request: string): EnableRetryRequest | null {
  const trimmed = request.trim()
  if (!trimmed) return null
  return { prompt: enableRetryPrompt(label, trimmed), request: trimmed }
}
