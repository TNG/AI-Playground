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
// Since no detection can see behind a custom gateway, the provider-level
// default is the opposite bet: send EVERY off-shape at once (the checkbox
// bundle, all on by default) and let the server read the one it knows. Tolerant
// stacks ignore what they don't read; the ones that validate a field they do
// know are recovered per model by the staged 400-retry in
// electron/chat/chatModelMain.ts, which drops the hazardous body keys first
// and everything on a second failure.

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
 * provider's checkbox bundle in the cloud setup form. The provider default is
 * the full bundle: every shape below is sent at once, so a tolerant server
 * reads whichever of them it knows — a strict one is recovered per model by the
 * staged 400-retry (see electron/chat/chatModelMain.ts). The ask (thinking on)
 * always stays on the auto dialect: only the off needs the user's word about
 * what their server reads.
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
 * Nothing stored therefore means "send every shape" — the default — and a
 * model's own Edit-Capabilities word still wins over all of it.
 */
export type CloudThinkingOffToggles = Partial<Record<CloudThinkingOffShape, boolean>>

/** What a turn actually carries: the model's word, or the provider's bundle. */
export type CloudThinkingOffSelection =
  | { kind: 'mechanism'; mechanism: CloudThinkingOffMechanism }
  | { kind: 'toggles'; toggles: CloudThinkingOffToggles }

/**
 * i18n key of each mechanism's label. Both surfaces that offer the choice —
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
 * The off-selection a turn actually uses: the model's own Edit-Capabilities
 * word, else its provider's checkbox bundle (absent = every shape on). Both
 * merge points (the live cloud rows and the stored-session catalog in
 * textInference) resolve through this one seam, so the precedence cannot
 * differ between an interactive turn and a Channel turn.
 */
export function resolveThinkingOffSelection(
  modelOverride?: CloudThinkingOffMechanism,
  providerToggles?: CloudThinkingOffToggles,
): CloudThinkingOffSelection | undefined {
  if (modelOverride) return { kind: 'mechanism', mechanism: modelOverride }
  return { kind: 'toggles', toggles: providerToggles ?? {} }
}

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
   * Edit-Capabilities word, or the provider's checkbox bundle. Only consulted
   * for the disable — the ask stays on the auto dialect.
   */
  thinkingOff?: CloudThinkingOffSelection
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
 * server that rejects even one of them is what the staged 400-retry recovers
 * (chatModelMain) — dropping first the hazardous body keys, then all.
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
 * ask (`enabled`) always rides the auto dialect; the disable follows the
 * selection: the model's own word as that one shape, the provider's bundle as
 * the union of enabled shapes, or — a turn config from before either existed —
 * the auto dialect's single shape, as before. Only the OpenAI dialect has no
 * safe auto off (see the header): its non-reasoning models are off by default
 * and its o-series think regardless.
 */
export function cloudReasoningRequestBody(
  input: CloudReasoningRequestInput,
): Record<string, unknown> {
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
