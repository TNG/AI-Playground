import { CLOUD_THINKING_BODY_KEYS } from '@/lib/cloudReasoning'
import {
  cloudThinkingCacheKey,
  cloudThinkingStripsFor,
  bodyWithoutKeys,
} from '../chat/cloudRejectionMemory.ts'
import {
  reportCloudThinkingRecovery,
  reportCloudThinkingRejectionExhausted,
  runThinkingRecovery,
  thinkingDirectionOf,
} from '../chat/cloudThinkingRecovery.ts'

// ── The agent share of the thinking-parameter 400-retry ──────────────────────
//
// Pi has no retry hook, so the staged recovery chat gets inside its model
// factory (chatModelMain) reaches an agent turn through this global fetch
// wrapper instead — the piCallTiming pattern: installed once, pointed at the
// registered cloud endpoint, inert for everything else (local backends, the
// nested media specialist's own managed calls, any other fetch).
//
// What it does for a matching request:
//
// - Trims what this server already rejected (per provider, model and
//   direction) before the request goes out, so only the first request of a run
//   pays the 400.
// - On a failure about the thinking parameters, runs the shared staged retry
//   (cloudThinkingRecovery) and reports what it learned — the same-run cache
//   plus the `cloud-thinking-learned` event the renderer turns into the
//   user-visible Edit-Capabilities state.
//
// The user's own off-mechanism word is never trimmed and never retried: it
// goes out and fails visibly if the server disagrees, exactly as in chat.

type CloudRecoveryContext = {
  apiBase: string
  providerId: string
  modelId: string
  /** The off direction carries the user's Edit-Capabilities word. */
  wordOff: boolean
}

let installed = false
let innerFetch: typeof fetch | null = null
let context: (() => CloudRecoveryContext | null) | null = null

/**
 * Point the recovery at the model the next agent session runs on. Idempotent;
 * `null` (a local registration) switches it off.
 */
export function observeAgentCloudRecovery(next: (() => CloudRecoveryContext) | null): void {
  context = next
  if (next) install()
}

export function resetAgentCloudRecoveryForTest(): void {
  if (innerFetch) {
    globalThis.fetch = innerFetch
    innerFetch = null
  }
  installed = false
  context = null
}

function install(): void {
  if (installed) return
  installed = true
  innerFetch = globalThis.fetch
  const original = innerFetch
  globalThis.fetch = async (input, init) => {
    const ctx = context?.()
    const body = init?.body
    if (!ctx || typeof body !== 'string') return original(input, init)
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (!url.startsWith(ctx.apiBase.replace(/\/+$/, ''))) return original(input, init)

    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(body) as Record<string, unknown>
    } catch {
      return original(input, init)
    }
    const sentKeys = CLOUD_THINKING_BODY_KEYS.filter((key) => key in parsed)
    const direction = thinkingDirectionOf(parsed)
    if (sentKeys.length === 0 || direction === undefined) return original(input, init)

    // The user's word on the off direction is not ours to trim or retry.
    if (direction === 'off' && ctx.wordOff) return original(input, init)

    // Trim what this server already rejected for this direction.
    const cached = cloudThinkingStripsFor(
      cloudThinkingCacheKey(ctx.providerId, ctx.modelId),
      direction,
    )
    const effectiveBody = bodyWithoutKeys(body, cached) ?? body
    let effectiveParsed = parsed
    try {
      effectiveParsed = JSON.parse(effectiveBody) as Record<string, unknown>
    } catch {
      // bodyWithoutKeys produced it from parsed; keep the original reading.
    }
    const effectiveKeys = sentKeys.filter((key) => key in effectiveParsed)
    const response = await original(input, { ...init, body: effectiveBody })
    if (response.ok || effectiveKeys.length === 0) return response

    const outcome = await runThinkingRecovery({
      response,
      requestBody: effectiveBody,
      sentKeys: effectiveKeys,
      refetch: (stripped) => original(input, { ...init, body: stripped }),
    })
    if (outcome.outcome === 'recovered') {
      reportCloudThinkingRecovery({
        providerId: ctx.providerId,
        modelId: ctx.modelId,
        direction,
        sentKeys: effectiveKeys,
        strippedKeys: outcome.strippedKeys,
      })
      return outcome.response
    }
    if (outcome.outcome === 'exhausted') {
      reportCloudThinkingRejectionExhausted({
        providerId: ctx.providerId,
        modelId: ctx.modelId,
        direction,
        sentKeys: effectiveKeys,
      })
    }
    return response
  }
}
