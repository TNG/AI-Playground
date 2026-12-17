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
// (`openai-completions.js`). Off is explicit in the dialects whose hybrid
// models think *by default* — sending nothing there would leave the model
// reasoning behind a toggle that claims to have stopped it — and empty only
// where no safe parameter exists (the OpenAI dialect: `reasoning_effort:
// 'none'` is newer gpt-5 models only, and a model that rejects it fails the
// whole request). A self-hosted server is the fifth dialect: the llama.cpp/
// vLLM-style gateway on the LAN, which reads neither the commercial thinking
// parameters nor `reasoning_effort`, but the same `chat_template_kwargs`
// switch the local backends send — in both directions, since its hybrid
// models think by default.
//
// Since no detection can see behind a custom gateway, the checkbox bundle (all
// shapes at once) is only the default where no rule names the provider: a known
// upstream — one of the URLs above, or a GLM/DeepSeek id behind any gateway —
// is sent just its own dialect's off shape on the first request
// (isKnownCloudUpstream). An unknown gateway gets the bundle; a tolerant stack
// reads whichever shape it knows, and a strict one is recovered per model by
// the shared staged retry (electron/chat/cloudThinkingRecovery.ts): it fires
// only when the 400/422 body names one of the thinking keys, strips the keys
// the error names first, then the hazardous ones, then everything. What worked
// is written back into the model's Edit-Capabilities state (the renderer's
// write-back of the `cloud-thinking-learned` kernel event), so the learned
// result is user-visible, survives restarts, and never strips the on-direction
// — a rejected off-bundle and a rejected ask are remembered separately.

/** A GLM however it is spelled: z.ai's own, OpenRouter's, or a gateway's. */
export const GLM_MODEL = /(?:^|[/:._-])(?:glm|chatglm)[-_.\d]|zai-org\/|zhipu/i

/**
 * A DeepSeek however it is spelled: DeepSeek's own API or a gateway's resale
 * (`deepseek-ai/DeepSeek-V4.1-Flash-1017`, `deepseek-chat`, `DeepSeek-R1`).
 * Boundary-anchored, so `notdeepseek` or `deepseekbox` is not one.
 */
export const DEEPSEEK_MODEL = /(?:^|[/:._-])deepseek[-_.\d]/i

export type CloudThinkingDialect =
  'zai' | 'openrouter' | 'deepseek' | 'together' | 'selfHosted' | 'openai'

/**
 * How a cloud model's thinking is switched off when a single known parameter
 * is not enough — set per model in the library's Edit Capabilities, or as the
 * provider's checkbox bundle in the cloud setup form. The model's per-model
 * bundle (Edit Capabilities again, populated by the write-back of what the
 * server rejected) outranks the provider's; a model with neither falls back to
 * its dialect's own shape on a known upstream, and to the full bundle — every
 * shape at once, so a tolerant server reads whichever it knows — only behind a
 * gateway no rule recognises. The ask (thinking on) always stays on the auto
 * dialect: only the off needs the user's word about what their server reads.
 */
export type CloudThinkingOffMechanism =
  | 'template'
  | 'zai'
  | 'openrouter'
  | 'enableThinking'
  | 'reasoningEffort'
  | 'thinkingBudget'
  | 'none'

export const CLOUD_THINKING_OFF_MECHANISMS = [
  'template',
  'zai',
  'openrouter',
  'enableThinking',
  'reasoningEffort',
  'thinkingBudget',
  'none',
] as const satisfies readonly CloudThinkingOffMechanism[]

/** A single off-parameter the provider checkboxes can put on the wire. */
export type CloudThinkingOffShape = Exclude<CloudThinkingOffMechanism, 'none'>

export const CLOUD_THINKING_OFF_SHAPES = [
  'template',
  'zai',
  'openrouter',
  'enableThinking',
  'reasoningEffort',
  'thinkingBudget',
] as const satisfies readonly CloudThinkingOffShape[]

/**
 * The provider's checkboxes: one flag per shape, where an absent key means ON.
 * Nothing stored therefore means the default (see resolveThinkingOffSelection),
 * and a model's own Edit-Capabilities word still wins over all of it.
 */
export type CloudThinkingOffToggles = Partial<Record<CloudThinkingOffShape, boolean>>

/** What a turn actually carries: the model's word, or a checkbox bundle. */
export type CloudThinkingOffSelection =
  | { kind: 'mechanism'; mechanism: CloudThinkingOffMechanism }
  | { kind: 'toggles'; toggles: CloudThinkingOffToggles }

/**
 * The i18n key of each mechanism's label. Both surfaces that offer the choice —
 * the model library's Edit Capabilities and the cloud provider form's
 * checkboxes — build their controls from this map so the two can never drift
 * apart.
 */
export const CLOUD_THINKING_OFF_LABEL_KEYS: Record<CloudThinkingOffMechanism, string> = {
  template: 'MODEL_MANAGER_CAP_THINKING_OFF_TEMPLATE',
  zai: 'MODEL_MANAGER_CAP_THINKING_OFF_ZAI',
  openrouter: 'MODEL_MANAGER_CAP_THINKING_OFF_OPENROUTER',
  enableThinking: 'MODEL_MANAGER_CAP_THINKING_OFF_ENABLE_THINKING',
  reasoningEffort: 'MODEL_MANAGER_CAP_THINKING_OFF_REASONING_EFFORT',
  thinkingBudget: 'MODEL_MANAGER_CAP_THINKING_OFF_THINKING_BUDGET',
  none: 'MODEL_MANAGER_CAP_THINKING_OFF_NONE',
}

/**
 * The single top-level request-body key each off-mechanism's shape writes —
 * `chat_template_kwargs` for the template kwarg, `thinking` for both z.ai and
 * DeepSeek, and so on. The 400-retry's write-back maps a rejected body key back
 * to the checkbox(es) whose shape put it there.
 */
export const CLOUD_THINKING_OFF_SHAPE_BODY_KEYS: Record<CloudThinkingOffShape, string> = {
  template: 'chat_template_kwargs',
  zai: 'thinking',
  openrouter: 'reasoning',
  enableThinking: 'enable_thinking',
  reasoningEffort: 'reasoning_effort',
  thinkingBudget: 'thinking_budget',
}

/**
 * The off-mechanism shapes whose body key a rejection named — how a write-back
 * maps a rejected request key back to the checkbox whose shape put it there.
 */
export function shapesStrippedBy(strippedKeys: readonly string[]): CloudThinkingOffShape[] {
  return Object.entries(CLOUD_THINKING_OFF_SHAPE_BODY_KEYS)
    .filter(([, bodyKey]) => strippedKeys.includes(bodyKey))
    .map(([shape]) => shape as CloudThinkingOffShape)
}

/**
 * Every top-level request-body key any thinking parameter — off shape or ask —
 * can occupy. The staged retry strips only keys from this vocabulary, so it
 * can never touch `model`, `messages` or a sampling field.
 */
export const CLOUD_THINKING_BODY_KEYS: readonly string[] = [
  ...new Set([
    ...Object.values(CLOUD_THINKING_OFF_SHAPE_BODY_KEYS),
    'reasoning_effort', // also the OpenAI-dialect ask
  ]),
]

/**
 * The body keys a strict-but-tolerant server is likeliest to reject even when
 * it tolerates unknown fields: both belong to fields many gateways have
 * implemented (`reasoning_effort` rejects the 'none' value on older OpenAI
 * dialects, `thinking_budget: 0` means "dynamic" to Gemini). The staged
 * 400-retry drops these first, keeping the four unambiguous disables.
 */
export const CLOUD_THINKING_OFF_HAZARDOUS_BODY_KEYS: readonly string[] = [
  'reasoning_effort',
  'thinking_budget',
]

/**
 * The off-selection a turn actually uses. Precedence, highest first:
 *
 * 1. the model's own Edit-Capabilities mechanism word — it goes out verbatim
 *    and fails visibly if the server disagrees;
 * 2. the model's per-model checkbox bundle (Edit Capabilities, where the
 *    write-back of a server's rejection lands);
 * 3. the provider's checkbox bundle;
 * 4. on a known upstream with nothing stored — **`undefined`**: the turn
 *    falls back to `cloudReasoningRequestBody`'s auto dialect, whose single
 *    off shape is the right first request for every preset provider;
 * 5. an unknown gateway (HTTPS on a host no rule recognises) — the full
 *    bundle, every shape at once.
 *
 * Both merge points (the live cloud rows and the stored-session catalog in
 * textInference) resolve through this one seam, so the precedence cannot
 * differ between an interactive turn and a Channel turn. An `upstream` that
 * carries no base URL (a stored turn from before the change) keeps the bundle
 * — the same bet as before, never worse.
 */
export function resolveThinkingOffSelection(
  modelOverride?: CloudThinkingOffMechanism,
  providerToggles?: CloudThinkingOffToggles,
  upstream?: {
    model: string
    upstreamBaseUrl: string
    /** The model's own checkbox bundle, winning over the provider's. */
    modelToggles?: CloudThinkingOffToggles
  },
): CloudThinkingOffSelection | undefined {
  if (modelOverride) return { kind: 'mechanism', mechanism: modelOverride }
  const stored = upstream?.modelToggles ?? providerToggles
  if (stored && Object.keys(stored).length > 0) return { kind: 'toggles', toggles: stored }
  if (upstream && isKnownCloudUpstream(upstream.model, upstream.upstreamBaseUrl)) return undefined
  return { kind: 'toggles', toggles: {} }
}

/** The effort a reasoning request defaults to when the caller has none. */
export const DEFAULT_REASONING_EFFORT = 'medium'

/**
 * Whether the URL or the model id names a provider whose thinking dialect is
 * known: z.ai, OpenRouter, DeepSeek, Together, a self-hosted server, or
 * OpenAI's own API — plus the GLM/DeepSeek id rules, which reach the model's
 * own dialect behind any gateway. `api.openai.com` needs its own rule because
 * 'openai' is otherwise the *fallback* dialect in `cloudThinkingDialect`, so
 * without it an unknown gateway and OpenAI itself are indistinguishable here.
 */
export function isKnownCloudUpstream(model: string, upstreamBaseUrl: string): boolean {
  if (isZaiUpstream(upstreamBaseUrl)) return true
  if (upstreamMatches(upstreamBaseUrl, 'openrouter.ai')) return true
  if (upstreamMatches(upstreamBaseUrl, 'deepseek.com')) return true
  if (upstreamMatches(upstreamBaseUrl, 'api.together.ai', 'api.together.xyz')) return true
  if (upstreamMatches(upstreamBaseUrl, 'api.openai.com')) return true
  if (isSelfHostedUpstream(upstreamBaseUrl)) return true
  return GLM_MODEL.test(model) || DEEPSEEK_MODEL.test(model)
}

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
 * Whether an upstream looks like the user's own server rather than a
 * commercial API: plain HTTP, or an address on the local network. Commercial
 * providers are all HTTPS on public hosts, so this separates "a llama.cpp/
 * vLLM-style server on the LAN" — whose template-kwarg thinking switch is
 * exactly what the local backends send — from a strict cloud provider that
 * would reject unknown request parameters.
 */
export function isSelfHostedUpstream(upstreamBaseUrl: string): boolean {
  let url: URL
  try {
    url = new URL(upstreamBaseUrl)
  } catch {
    return false
  }
  // Commercial APIs are TLS-only; a plain-HTTP upstream is somebody's own
  // endpoint, whatever name it answers to.
  if (url.protocol === 'http:') return true
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  // An IPv6 literal (bracket-stripped): loopback, link-local, or unique-local.
  if (host.includes(':')) {
    return (
      host === '::1' || host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd')
    )
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (!ipv4) return false
  const [a, b] = [Number(ipv4[1]), Number(ipv4[2])]
  if (a === 127 || a === 10) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  return false
}

/**
 * The dialect the upstream expects, mirroring what Pi's own `detectCompat`
 * would have concluded from the provider's URL. A GLM served by someone
 * else's gateway is asked in z.ai's dialect — the parameter the model's own
 * server reads — even though the gateway itself is not z.ai; a DeepSeek
 * resale gets the same courtesy for the same reason. A self-hosted upstream
 * outranks both id rules: a hybrid on the user's own llama.cpp server reads
 * the template kwarg, not its native parameter, whoever trained it.
 */
export function cloudThinkingDialect(model: string, upstreamBaseUrl: string): CloudThinkingDialect {
  if (isZaiUpstream(upstreamBaseUrl)) return 'zai'
  if (upstreamMatches(upstreamBaseUrl, 'openrouter.ai')) return 'openrouter'
  if (upstreamMatches(upstreamBaseUrl, 'deepseek.com')) return 'deepseek'
  if (upstreamMatches(upstreamBaseUrl, 'api.together.ai', 'api.together.xyz')) {
    return 'together'
  }
  if (isSelfHostedUpstream(upstreamBaseUrl)) return 'selfHosted'
  if (GLM_MODEL.test(model)) return 'zai'
  if (DEEPSEEK_MODEL.test(model)) return 'deepseek'
  return 'openai'
}

export type CloudReasoningRequestInput = {
  /** Model id as the provider serves it. */
  model: string
  /** The provider's own base URL. */
  upstreamBaseUrl: string
  /**
   * Whether the turn asks the model to think. Only set for a model that passes
   * the strict gate: `false` is a model the user toggled off, and gets the
   * explicit disable — a model the gate never let through is not this
   * function's business and is sent nothing at all.
   */
  enabled: boolean
  /**
   * The resolved off-selection (resolveThinkingOffSelection): the model's own
   * Edit-Capabilities word, or a checkbox bundle. Only consulted for the
   * disable — the ask stays on the auto dialect.
   */
  thinkingOff?: CloudThinkingOffSelection
  /**
   * The learned state of the ask direction (Edit Capabilities again): this
   * provider already rejected the model's thinking-on request, so an
   * `enabled` turn asks for nothing rather than fail.
   */
  askRejected?: boolean
}

/** The single body shape one off-mechanism puts on the wire. */
function offBodyOfShape(shape: CloudThinkingOffShape): Record<string, unknown> {
  switch (shape) {
    // The kwarg a vLLM/SGLang-style server renders into the model's template
    // — the same switch the local llama.cpp path sends.
    case 'template':
      return { chat_template_kwargs: { enable_thinking: false } }
    case 'zai':
      return { thinking: { type: 'disabled' } }
    case 'openrouter':
      return { reasoning: { enabled: false } }
    // Some vLLM/SGLang stacks read the switch un-nested, at the top level.
    case 'enableThinking':
      return { enable_thinking: false }
    // The OpenAI knob many OpenAI-compat gateways translate per model; safe
    // to send only as the user's explicit word, since older OpenAI servers
    // reject the value.
    case 'reasoningEffort':
      return { reasoning_effort: 'none' }
    // The Gemini/LiteLLM budget, which zero means no thinking; the same
    // gateways that translate it map zero to the provider's disable.
    case 'thinkingBudget':
      return { thinking_budget: 0 }
  }
}

/**
 * The provider's checkbox bundle: every enabled shape's body merged into one
 * request object, so a tolerant server reads whichever shape it knows. A
 * server that rejects even one of them is what the staged retry recovers
 * (cloudThinkingRecovery) — dropping first the keys the error names, then the
 * hazardous ones, then all.
 */
export function cloudThinkingOffBundle(toggles: CloudThinkingOffToggles): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  for (const shape of CLOUD_THINKING_OFF_SHAPES) {
    if (toggles[shape] === false) continue
    Object.assign(body, offBodyOfShape(shape))
  }
  return body
}

/**
 * The request-body parameters that carry this provider's thinking switch. The
 * ask (`enabled`) always rides the auto dialect — unless the server already
 * rejected it (`askRejected`, the on-direction's own learned state, which
 * never touches the off). The disable follows the selection: the model's own
 * word as that one shape, a checkbox bundle as the union of enabled shapes, or
 * — `thinkingOff` absent, a known upstream with nothing stored — the auto
 * dialect's single shape. Only the OpenAI dialect has no safe auto off (see
 * the header): its non-reasoning models are off by default and its o-series
 * think regardless.
 */
export function cloudReasoningRequestBody(
  input: CloudReasoningRequestInput,
): Record<string, unknown> {
  if (input.enabled && input.askRejected) return {}
  if (!input.enabled && input.thinkingOff) {
    if (input.thinkingOff.kind === 'mechanism') {
      // 'none' is the user's word that no parameter exists: send nothing.
      return input.thinkingOff.mechanism === 'none'
        ? {}
        : offBodyOfShape(input.thinkingOff.mechanism)
    }
    return cloudThinkingOffBundle(input.thinkingOff.toggles)
  }
  switch (cloudThinkingDialect(input.model, input.upstreamBaseUrl)) {
    case 'zai':
      return input.enabled
        ? { thinking: { type: 'enabled', clear_thinking: false } }
        : { thinking: { type: 'disabled' } }
    case 'openrouter':
      return input.enabled
        ? { reasoning: { effort: DEFAULT_REASONING_EFFORT } }
        : { reasoning: { enabled: false } }
    case 'deepseek':
      return input.enabled ? { thinking: { type: 'enabled' } } : { thinking: { type: 'disabled' } }
    case 'together':
      return { reasoning: { enabled: input.enabled } }
    case 'selfHosted':
      // The kwarg a llama.cpp/vLLM-style server renders into the model's chat
      // template — the same switch the local backends send. Both directions:
      // these servers ignore the commercial thinking parameters, and their
      // hybrid models think by default.
      return { chat_template_kwargs: { enable_thinking: input.enabled } }
    case 'openai':
      return input.enabled ? { reasoning_effort: DEFAULT_REASONING_EFFORT } : {}
  }
}
