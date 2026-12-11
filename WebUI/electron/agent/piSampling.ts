import type { ExtensionFactory } from '@earendil-works/pi-coding-agent'

// ── Sampling on an agent request ─────────────────────────────────────────────
//
// `Model.samplingParams` is a pi-ai field. pi-ai merges it into an
// openai-completions body, and Pi 1.0 copies it onto a model at registration,
// but a session does not read a bag kept beside the model. Models here are
// registered without it, so everything the app sends
// alongside a local agent turn — the publisher's recommended sampling from
// models.json, the temperature the user set, and `chat_template_kwargs` with
// the thinking switch — was silently dropped, and only chat turns honoured it.
//
// `before_provider_request` is Pi's supported seam for this: it fires per
// request with the assembled body, and what a handler returns replaces it. The
// bag is read through a callback rather than captured, so a change between two
// steps of the same turn (planningPhase.ts switching thinking off once the plan
// is written) applies to the very next request.

export function createSamplingExtension(
  getSampling: () => Record<string, unknown> | undefined,
  getMtpArmed?: () => boolean,
): ExtensionFactory {
  return (pi) => {
    pi.on('before_provider_request', (event) => {
      const sampling = getSampling()
      if (!sampling || typeof event.payload !== 'object' || event.payload === null) return
      // Pi owns the shape of the request (model, messages, tools, stream); this
      // only adds the sampling fields on top.
      const payload = event.payload as Record<string, unknown>
      const body = { ...payload, ...withoutThinkingForSummary(payload, sampling) }
      // A stale snapshot starts OVMS without the draft graph; asking for drafted
      // tokens then fails the request, so drop them until the launch is armed.
      if (body.num_assistant_tokens !== undefined && getMtpArmed && !getMtpArmed()) {
        delete body.num_assistant_tokens
      }
      return body
    })
  }
}

// Pi's compaction and branch summaries share this system prompt (compaction/utils.js).
const SUMMARY_PROMPT_START = 'You are a context summarization assistant.'

function isSummaryRequest(payload: Record<string, unknown>): boolean {
  const messages = payload.messages
  if (!Array.isArray(messages)) return false
  const first = messages[0] as { role?: string; content?: unknown } | undefined
  const role = first?.role
  return (
    (role === 'system' || role === 'developer') &&
    typeof first?.content === 'string' &&
    first.content.startsWith(SUMMARY_PROMPT_START)
  )
}

/**
 * A summary needs no reasoning, and Pi holds the turn open until compaction ends:
 * with thinking on, a small local model spent minutes per summary after the reply.
 */
function withoutThinkingForSummary(
  payload: Record<string, unknown>,
  sampling: Record<string, unknown>,
): Record<string, unknown> {
  const kwargs = sampling.chat_template_kwargs
  if (!kwargs || typeof kwargs !== 'object' || !('enable_thinking' in kwargs)) return sampling
  if (!isSummaryRequest(payload)) return sampling
  return { ...sampling, chat_template_kwargs: { ...kwargs, enable_thinking: false } }
}
