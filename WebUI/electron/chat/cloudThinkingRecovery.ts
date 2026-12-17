import { CLOUD_THINKING_OFF_HAZARDOUS_BODY_KEYS } from '@/lib/cloudReasoning'
import { appLoggerInstance } from '../observability/logger'
import { emitCloudThinkingLearned } from '../kernel/kernelBus'
import {
  bodyWithoutKeys,
  cloudThinkingCacheKey,
  rememberCloudThinkingStrips,
  type CloudThinkingDirection,
} from './cloudRejectionMemory'

// ── The staged 400-retry for a cloud server that rejects a thinking parameter ──
//
// Shared by chat (chatModelMain, whose per-model fetch wrapper calls this) and
// agent turns (piCloudRecovery, a global fetch wrapper of the piCallTiming
// kind, since Pi has no retry hook). A server that answers our thinking
// parameters with a 400/422 must not lose the whole turn to a guess:
//
// - It only fires when the failure is about the parameters: the error body
//   names one of the keys we sent, or reads like generic parameter validation.
//   A context-length 400 never does — retrying it would burn the request again
//   and teach the memory something false.
// - The strips are staged: the keys the error names first (that is the
//   complaint, verbatim), then the hazardous body keys, then everything we
//   added. The first stage whose request succeeds wins, and what it stripped is
//   what the server rejected.
//
// What worked is then remembered: here in the same-run cache (per provider,
// model and direction — off and ask never contaminate each other), and as the
// durable, user-visible record through the `cloud-thinking-learned` kernel
// event, which the renderer writes into the model's Edit-Capabilities state.

const appLogger = appLoggerInstance

/** Signals a request too big for the model, not a parameter it disliked. */
const CONTEXT_LENGTH_ERROR =
  /maximum context|context length|context_window|too many tokens|prompt is too long|reduce the length|input (?:is )?too long/

/** A validation complaint that does not repeat the offending field's name. */
const GENERIC_PARAMETER_VALIDATION =
  /unknown (?:parameter|field|argument|key)|unrecognized|unexpected (?:field|parameter|key)|not permitted|unsupported (?:field|parameter)|extra(?:_forbidden| fields?| parameters?| keys?)|invalid (?:parameter|field)/

/**
 * Whether the error body names this key: as a word, so `reasoning` is not
 * "named" by an error about `reasoning_effort` — the shorter key is a
 * substring of the longer one.
 */
function errorNamesKey(lowerBody: string, key: string): boolean {
  return new RegExp(`(?<!\\w)${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\w)`).test(lowerBody)
}

export type ThinkingRecoveryPlan = {
  /** Each stage's top-level body keys to strip, in try order. */
  stages: string[][]
}

/**
 * Whether a failed response is worth a stripped retry, and what to strip in
 * which order. Pure, so the gating is unit-testable without a server.
 */
export function planThinkingRecovery(
  status: number,
  bodyText: string,
  sentKeys: string[],
): ThinkingRecoveryPlan | undefined {
  if (status !== 400 && status !== 422) return undefined
  if (sentKeys.length === 0) return undefined
  const lower = bodyText.toLowerCase()
  if (CONTEXT_LENGTH_ERROR.test(lower)) return undefined
  const named = sentKeys.filter((key) => errorNamesKey(lower, key))
  if (named.length === 0 && !GENERIC_PARAMETER_VALIDATION.test(lower)) return undefined
  const stages: string[][] = []
  const signature = (keys: string[]) => [...keys].sort().join('\u0000')
  const push = (keys: string[]) => {
    if (keys.length === 0) return
    const sig = signature(keys)
    if (stages.some((stage) => signature(stage) === sig)) return
    stages.push(keys)
  }
  push(named)
  push(CLOUD_THINKING_OFF_HAZARDOUS_BODY_KEYS.filter((key) => sentKeys.includes(key)))
  push([...sentKeys])
  return stages.length > 0 ? { stages } : undefined
}

export type ThinkingRecoveryOutcome =
  | { outcome: 'recovered'; response: Response; strippedKeys: string[] }
  /** The failure was about the parameters, but even the bare body did not pass. */
  | { outcome: 'exhausted' }
  /** Not a thinking-parameter complaint (or unreadable) — leave the failure alone. */
  | { outcome: 'unrelated' }

/**
 * Read the failed response's body text, best-effort: an unreadable body leaves
 * the failure untouched rather than guessing at a retry.
 */
async function errorBodyText(response: Response): Promise<string | undefined> {
  try {
    return await response.clone().text()
  } catch {
    return undefined
  }
}

/**
 * Run the staged retry: each plan stage is the request body minus that stage's
 * keys; the first body the server accepts becomes the response the caller
 * serves the turn from, with what it stripped reported back.
 */
export async function runThinkingRecovery(input: {
  response: Response
  requestBody: BodyInit | null | undefined
  sentKeys: string[]
  refetch: (body: string) => Promise<Response>
}): Promise<ThinkingRecoveryOutcome> {
  const bodyText = await errorBodyText(input.response)
  if (bodyText === undefined) return { outcome: 'unrelated' }
  const plan = planThinkingRecovery(input.response.status, bodyText, input.sentKeys)
  if (!plan) return { outcome: 'unrelated' }
  for (const stage of plan.stages) {
    const stripped = bodyWithoutKeys(input.requestBody, stage)
    if (stripped === undefined) continue
    const retried = await input.refetch(stripped)
    if (retried.ok) return { outcome: 'recovered', response: retried, strippedKeys: stage }
  }
  return { outcome: 'exhausted' }
}

/**
 * Remember one recovery: the same-run cache (so the turn's later requests skip
 * the rejected keys), and the `cloud-thinking-learned` kernel event, whose
 * renderer handler writes the durable Edit-Capabilities state and raises the
 * "it won't be sent any more" notice.
 */
export function reportCloudThinkingRecovery(input: {
  providerId: string
  modelId: string
  direction: CloudThinkingDirection
  /** What the whole request carried (before any strip). */
  sentKeys: string[]
  /** What the successful stage removed. */
  strippedKeys: string[]
}): void {
  const key = cloudThinkingCacheKey(input.providerId, input.modelId)
  rememberCloudThinkingStrips(key, input.direction, input.strippedKeys)
  const allStripped =
    input.strippedKeys.length >= input.sentKeys.length &&
    input.sentKeys.every((sent) => input.strippedKeys.includes(sent))
  emitCloudThinkingLearned({
    providerId: input.providerId,
    modelId: input.modelId,
    direction: input.direction,
    strippedKeys: input.strippedKeys,
    allStripped,
  })
  appLogger.warn(
    `[cloud-thinking] ${input.providerId}/${input.modelId} rejected ` +
      `${input.strippedKeys.join(', ')} on a thinking-${input.direction} request; ` +
      `retried without ${input.strippedKeys.length === input.sentKeys.length ? 'them' : 'the rejected ones'}`,
    'electron-backend',
  )
}

/**
 * Report a server that rejected every stage: the turn fails with its own error,
 * and the user is pointed at Edit Capabilities — the one place a human can pick
 * a parameter that does pass. No learned state is written: nothing worked.
 */
export function reportCloudThinkingRejectionExhausted(input: {
  providerId: string
  modelId: string
  direction: CloudThinkingDirection
  sentKeys: string[]
}): void {
  rememberCloudThinkingStrips(
    cloudThinkingCacheKey(input.providerId, input.modelId),
    input.direction,
    input.sentKeys,
  )
  emitCloudThinkingLearned({
    providerId: input.providerId,
    modelId: input.modelId,
    direction: input.direction,
    strippedKeys: input.sentKeys,
    allStripped: true,
    unresolved: true,
  })
  appLogger.warn(
    `[cloud-thinking] ${input.providerId}/${input.modelId} rejected every thinking parameter ` +
      `(${input.sentKeys.join(', ')}) on a thinking-${input.direction} request; nothing worked`,
    'electron-backend',
  )
}

/**
 * Which direction of the thinking switch a request body carries, read off its
 * values: a disable value is 'off', an enable/effort value is 'ask'. Undefined
 * when the body speaks neither (or both), in which case recovery stands down.
 */
export function thinkingDirectionOf(
  body: Record<string, unknown>,
): CloudThinkingDirection | undefined {
  let off = false
  let ask = false
  const value = (v: unknown): unknown =>
    v && typeof v === 'object' ? (v as Record<string, unknown>) : v
  const thinking = value(body.thinking) as Record<string, unknown> | undefined
  if (thinking && typeof thinking === 'object') {
    if (thinking.type === 'disabled') off = true
    else if (thinking.type === 'enabled') ask = true
  } else if (body.thinking !== undefined) {
    ask = true
  }
  const reasoning = value(body.reasoning) as Record<string, unknown> | undefined
  if (reasoning && typeof reasoning === 'object') {
    if (reasoning.enabled === false) off = true
    else if (reasoning.enabled === true || reasoning.effort !== undefined) ask = true
  } else if (body.reasoning !== undefined) {
    ask = true
  }
  if (body.enable_thinking !== undefined) {
    if (body.enable_thinking === false) off = true
    else ask = true
  }
  if (body.reasoning_effort !== undefined) {
    if (body.reasoning_effort === 'none') off = true
    else ask = true
  }
  if (body.thinking_budget !== undefined) {
    if (body.thinking_budget === 0) off = true
    else ask = true
  }
  const kwargs = value(body.chat_template_kwargs) as Record<string, unknown> | undefined
  if (kwargs && typeof kwargs === 'object' && kwargs.enable_thinking !== undefined) {
    if (kwargs.enable_thinking === false) off = true
    else ask = true
  }
  if (off && ask) return undefined
  if (off) return 'off'
  if (ask) return 'ask'
  return undefined
}
