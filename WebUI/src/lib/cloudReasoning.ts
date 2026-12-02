// ── How a Hybrid Cloud model is asked to think ──────────────────────────────
//
// A remote OpenAI-compatible provider is asked for reasoning through a request
// parameter, and which parameter it reads depends on the provider: z.ai wants
// `thinking`, OpenRouter a nested `reasoning`, DeepSeek its own `thinking`
// shape, Together `reasoning.enabled`, and the OpenAI default is
// `reasoning_effort`. The detection lives here — shared with
// `electron/agent/piCloudReasoning.ts`, which needs the same dialect to
// register a model with Pi — so chat turns and agent turns speak the same one.
//
// The wire shapes mirror what pi-ai sends for each `thinkingFormat`
// (`openai-completions.js`): a model never asked (`enabled: false`) gets no
// parameter at all, the same way a Pi registration with `reasoning: false`
// sends none.

/** A GLM however it is spelled: z.ai's own, OpenRouter's, or a gateway's. */
export const GLM_MODEL = /(?:^|[/:._-])(?:glm|chatglm)[-_.\d]|zai-org\/|zhipu/i

export type CloudThinkingDialect = 'zai' | 'openrouter' | 'deepseek' | 'together' | 'openai'

/** The effort a reasoning request defaults to when the caller has none. */
export const DEFAULT_REASONING_EFFORT = 'medium'

/** What decides whether a cloud model may be asked to think at all. */
export type CloudReasoningCapabilityInput = {
  /** Model id as the provider serves it. */
  model: string
  /** Whether the provider's `/v1/models` entry actually declared reasoning. */
  reasoningAdvertised?: boolean
  /**
   * The user's own word from the model library's Edit Capabilities: a ticked
   * Reasoning box asks this model to think even when the provider said nothing.
   */
  overrideReasoning?: boolean
}

/**
 * The strict gate both surfaces key off: the provider's own catalog declared
 * reasoning, the id is a GLM's (whose thinking travels whichever gateway
 * resells it), or the user overrode the capability by hand. Deliberately not
 * the loose `supportsReasoning` — the cloud catalog assumes a silent provider
 * is fully capable, which is too loose a signal to put request parameters on
 * (see electron/agent/piCloudReasoning.ts, which speaks the same gate).
 */
export function cloudReasoningCapable(input: CloudReasoningCapabilityInput): boolean {
  return (
    input.reasoningAdvertised === true ||
    GLM_MODEL.test(input.model) ||
    input.overrideReasoning === true
  )
}

function upstreamMatches(upstreamBaseUrl: string, ...needles: string[]): boolean {
  const url = upstreamBaseUrl.toLowerCase()
  return needles.some((needle) => url.includes(needle))
}

/** Whether the upstream is z.ai itself, as opposed to a gateway reselling a GLM. */
export function isZaiUpstream(upstreamBaseUrl: string): boolean {
  return upstreamMatches(upstreamBaseUrl, 'api.z.ai', 'open.bigmodel.cn')
}

/**
 * The dialect the upstream expects, mirroring what Pi's own `detectCompat`
 * would have concluded from the provider's URL. A GLM served by someone
 * else's gateway is asked in z.ai's dialect — the parameter the model's own
 * server reads — even though the gateway itself is not z.ai.
 */
export function cloudThinkingDialect(model: string, upstreamBaseUrl: string): CloudThinkingDialect {
  if (isZaiUpstream(upstreamBaseUrl)) return 'zai'
  if (upstreamMatches(upstreamBaseUrl, 'openrouter.ai')) return 'openrouter'
  if (upstreamMatches(upstreamBaseUrl, 'deepseek.com')) return 'deepseek'
  if (upstreamMatches(upstreamBaseUrl, 'api.together.ai', 'api.together.xyz')) {
    return 'together'
  }
  if (GLM_MODEL.test(model)) return 'zai'
  return 'openai'
}

export type CloudReasoningRequestInput = {
  /** Model id as the provider serves it. */
  model: string
  /** The provider's own base URL. */
  upstreamBaseUrl: string
  /** Whether the turn asks the model to think. */
  enabled: boolean
}

/**
 * The request-body parameters that ask this provider's model to think, in the
 * dialect its URL (or, for a resold GLM, its model id) implies. Empty when the
 * model is not asked, so nothing is sent to a provider that was never told.
 */
export function cloudReasoningRequestBody(
  input: CloudReasoningRequestInput,
): Record<string, unknown> {
  if (!input.enabled) return {}
  switch (cloudThinkingDialect(input.model, input.upstreamBaseUrl)) {
    case 'zai':
      return { thinking: { type: 'enabled', clear_thinking: false } }
    case 'openrouter':
      return { reasoning: { effort: DEFAULT_REASONING_EFFORT } }
    case 'deepseek':
      return { thinking: { type: 'enabled' } }
    case 'together':
      return { reasoning: { enabled: true } }
    case 'openai':
      return { reasoning_effort: DEFAULT_REASONING_EFFORT }
  }
}
