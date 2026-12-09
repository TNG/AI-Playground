import {
  cloudReasoningRequestBody,
  isSelfHostedUpstream,
  DEEPSEEK_MODEL,
  GLM_MODEL,
  type CloudThinkingOffSelection,
} from '@/lib/cloudReasoning'

// ── Reasoning on a cloud agent turn ──────────────────────────────────────────
//
// Pi asks a provider to split its chain of thought off into `reasoning_content`,
// and its own stream reader is the only thing that turns that field into
// `thinking_*` events. A model registered with `reasoning: false` is never asked,
// so a gateway that would have split the trace instead leaves it inline as
// `<think&hellip;>` in the text — which is what Agent Mode used to show, while
// the same model read correctly in Chat (the AI SDK extracts the tags there).
//
// Two things stood between us and the CLI's behaviour. We registered every cloud
// model as `reasoning: false`, and Pi's `detectCompat` only recognizes a few
// hosts — a GLM resold by a gateway is not one of them. Both are decided here,
// from the provider base.
//
// Only a model believed to reason gets any of this: the cloud catalog assumes a
// silent provider is fully capable (`ASSUME_ALL_CAPABILITIES`), so keying off
// `supportsReasoning` would have every model asking for thinking, and providers
// reject parameters they do not model.

/**
 * The `openai-completions` compat fields that decide how thinking is requested.
 * Pi types `compat` as a union across every API it speaks and every member is
 * all-optional, so reading a field off it neither narrows nor catches a typo;
 * the cloud provider is always registered as `openai-completions`, so the fields
 * of that dialect are spelled out here instead. Names to check against pi-ai's
 * `OpenAICompletionsCompat` when Pi is upgraded.
 */
type CloudReasoningCompat = {
  thinkingFormat?: 'openai' | 'openrouter' | 'deepseek' | 'together' | 'zai'
  supportsReasoningEffort?: boolean
  supportsDeveloperRole?: boolean
  supportsStore?: boolean
  maxTokensField?: 'max_tokens'
  requiresReasoningContentOnAssistantMessages?: boolean
}

/**
 * What a cloud model contributes to its Pi registration on the reasoning front.
 * `reasoning` is spelled out: on Pi 1.0 it exists only on the chat member of
 * `ProviderModelConfig`, so `Pick` of the union no longer includes it.
 */
export type CloudReasoningRegistration = {
  reasoning: boolean
  compat?: CloudReasoningCompat
}

export type CloudReasoningInput = {
  /** Model id as the provider serves it. */
  model: string
  /** The provider's own base URL. */
  upstreamBaseUrl: string
  /** Whether the provider's `/v1/models` entry actually declared reasoning. */
  reasoningAdvertised?: boolean
  /**
   * The user's thinking toggle. Absent — a session stored before the toggle
   * existed — keeps the automatic gate below; `true` asks even when nothing was
   * advertised (a manual capability override), `false` never asks.
   */
  reasoningEnabled?: boolean
  /**
   * The renderer's strict gate (advertised / GLM id / capability override),
   * for the off case: a toggled-off model this still describes has a thinking
   * default to switch off explicitly.
   */
  reasoningCapable?: boolean
  /**
   * The resolved off-selection (lib/cloudReasoning): the model's own
   * Edit-Capabilities word as one mechanism, or the provider's checkbox
   * bundle — consulted only for the disable; the ask stays on the auto
   * dialect.
   */
  thinkingOff?: CloudThinkingOffSelection
  /**
   * The ask direction's learned state (lib/cloudReasoning): this server
   * rejected the model's thinking-on request, so the session never asks
   * rather than fail each turn — the registration drops to `reasoning:
   * false` and the self-hosted switch rides nothing. Never affects the
   * off direction.
   */
  thinkingAskRejected?: boolean
}

// The id rules come from lib/cloudReasoning, so a chat turn and an agent turn
// of the same gateway model speak the same dialect.

function upstreamMatches(upstreamBaseUrl: string, ...needles: string[]): boolean {
  const url = upstreamBaseUrl.toLowerCase()
  return needles.some((needle) => url.includes(needle))
}

/**
 * Whether this turn asks the model to think. Exported for the sampling wiring
 * (piSessionLifecycle), which needs the same answer to decide whether the
 * chat path's rejection memory may trim the thinking parameters: an ask is
 * always our guess, only a disable can be the user's word.
 */
export function asksForReasoning(input: CloudReasoningInput): boolean {
  // The user's toggle has the final word over the provider's own word.
  if (input.reasoningEnabled !== undefined) return input.reasoningEnabled
  return input.reasoningAdvertised === true || GLM_MODEL.test(input.model)
}

/**
 * Whether this turn still asks the model to think after the ask direction's
 * learned state: a server that already rejected the ask is not asked again.
 * The off direction never passes through here — that is the point of keeping
 * the two directions' state separate.
 */
function wantsReasoning(input: CloudReasoningInput): boolean {
  return asksForReasoning(input) && input.thinkingAskRejected !== true
}

/** Whether anything could be asked of this model at all, on any signal. */
function capableOfReasoning(input: CloudReasoningInput): boolean {
  return (
    input.reasoningCapable === true ||
    input.reasoningAdvertised === true ||
    GLM_MODEL.test(input.model)
  )
}

/**
 * The body parameters that carry this model's thinking switch for the turns'
 * sampling bag (piSampling merges it into every request body). Registration
 * alone is not enough: `reasoning: false` only stops the *ask*, and with no
 * parameter on the wire a hybrid model (a GLM most prominently) keeps thinking
 * by default — its `reasoning_content` then still arrives as thinking blocks.
 *
 * For a server behind a known commercial dialect this is the explicit disable
 * only, when a turn does not ask a model it otherwise would have. For a
 * self-hosted upstream it is the whole switch, both directions: those servers
 * speak neither Pi's thinking formats nor the commercial parameters, so the
 * registration stays `reasoning: false` and the template kwarg — the same one
 * the local backends send — rides the bag whether thinking is on or off.
 * Empty when there is nothing to send.
 */
export function cloudReasoningBody(input: CloudReasoningInput): Record<string, unknown> {
  if (!capableOfReasoning(input)) return {}
  if (isSelfHostedUpstream(input.upstreamBaseUrl)) {
    // A rejected ask is not an off: the switch rides nothing rather than
    // sending a disable the user never chose.
    if (asksForReasoning(input) && input.thinkingAskRejected === true) return {}
    return cloudReasoningRequestBody({
      model: input.model,
      upstreamBaseUrl: input.upstreamBaseUrl,
      enabled: asksForReasoning(input),
      thinkingOff: input.thinkingOff,
    })
  }
  if (asksForReasoning(input)) return {}
  return cloudReasoningRequestBody({
    model: input.model,
    upstreamBaseUrl: input.upstreamBaseUrl,
    enabled: false,
    thinkingOff: input.thinkingOff,
  })
}

/**
 * The dialect the upstream expects, mirroring what Pi's own `detectCompat` would
 * have concluded from the provider's URL. The companion fields travel with each
 * dialect on purpose: half of one (z.ai's `thinking` without its `max_tokens`)
 * is how a thinking fix turns into a rejected request.
 */
function reasoningCompat(input: CloudReasoningInput): CloudReasoningCompat {
  if (upstreamMatches(input.upstreamBaseUrl, 'api.z.ai', 'open.bigmodel.cn')) {
    return {
      thinkingFormat: 'zai',
      supportsReasoningEffort: false,
      supportsStore: false,
      maxTokensField: 'max_tokens',
    }
  }
  if (upstreamMatches(input.upstreamBaseUrl, 'openrouter.ai')) {
    return { thinkingFormat: 'openrouter' }
  }
  if (upstreamMatches(input.upstreamBaseUrl, 'deepseek.com')) {
    return {
      thinkingFormat: 'deepseek',
      supportsStore: false,
      // Pi infers this from a DeepSeek URL. Stating it keeps a gateway host
      // from replaying assistant messages without reasoning_content.
      requiresReasoningContentOnAssistantMessages: true,
    }
  }
  if (upstreamMatches(input.upstreamBaseUrl, 'api.together.ai', 'api.together.xyz')) {
    return {
      thinkingFormat: 'together',
      supportsReasoningEffort: false,
      supportsStore: false,
      maxTokensField: 'max_tokens',
    }
  }
  // A GLM served by someone else's gateway: ask in z.ai's dialect, since that is
  // the parameter the model's own server reads, but leave the request shape alone
  // — the gateway is not z.ai.
  if (GLM_MODEL.test(input.model)) {
    return { thinkingFormat: 'zai', supportsReasoningEffort: false }
  }
  // A DeepSeek resale gets the same courtesy: its server reads the `thinking`
  // parameter, and the replay quirk travels with the model — an assistant
  // message replayed without `reasoning_content` is rejected whoever fronts
  // the API. Stating it here is what Pi would have inferred from a DeepSeek
  // URL; the gateway host gives it nothing to infer from. The request shape
  // (no `store`) stays DeepSeek's own.
  if (DEEPSEEK_MODEL.test(input.model)) {
    return {
      thinkingFormat: 'deepseek',
      supportsReasoningEffort: false,
      requiresReasoningContentOnAssistantMessages: true,
    }
  }
  return { thinkingFormat: 'openai' }
}

/**
 * How to register a cloud model with Pi so its thinking arrives as thinking.
 *
 * `supportsDeveloperRole: false` rides along with every reasoning registration:
 * Pi sends the system prompt as a `developer` message once a model reasons, and
 * an arbitrary OpenAI-compatible gateway has never had to accept that role from
 * us before.
 */
export function cloudReasoningRegistration(input: CloudReasoningInput): CloudReasoningRegistration {
  // A self-hosted server cannot be asked through Pi's compat formats: its
  // template-kwarg switch rides the sampling bag instead (cloudReasoningBody).
  // `reasoning: false` only stops the ask — a trace the server still splits
  // off into `reasoning_content` keeps arriving as thinking events through
  // Pi's own stream reader.
  if (isSelfHostedUpstream(input.upstreamBaseUrl)) return { reasoning: false }
  // A server that rejected the ask is not asked again (wantsReasoning); the
  // user's off-word still flows through cloudReasoningBody either way.
  if (!wantsReasoning(input)) return { reasoning: false }
  return { reasoning: true, compat: { supportsDeveloperRole: false, ...reasoningCompat(input) } }
}
