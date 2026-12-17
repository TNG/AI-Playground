import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ net: { fetch: vi.fn() } }))

vi.mock('../../observability/logger.ts', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { planThinkingRecovery, thinkingDirectionOf } =
  await import('../../chat/cloudThinkingRecovery')
const {
  bodyWithoutKeys,
  cloudThinkingCacheKey,
  cloudThinkingStripsFor,
  rememberCloudThinkingStrips,
  resetCloudRejectionMemoryForTest,
} = await import('../../chat/cloudRejectionMemory')

// The gating of the staged 400-retry: what makes a failure about the thinking
// parameters (and therefore retryable without them), what does not, and the
// order the strips are tried in. Pure, so no server is needed here — the
// end-to-end strips are covered by chatModelMain's fetch tests and the agent
// wrapper's own file.

const SENT = [
  'chat_template_kwargs',
  'thinking',
  'reasoning',
  'enable_thinking',
  'reasoning_effort',
  'thinking_budget',
]

describe('planThinkingRecovery', () => {
  it('stages the named keys first, then the hazardous ones, then everything', () => {
    const plan = planThinkingRecovery(400, '{"error": "reasoning_effort is not supported"}', SENT)
    expect(plan?.stages).toEqual([
      ['reasoning_effort'],
      ['reasoning_effort', 'thinking_budget'],
      [...SENT],
    ])
  })

  it('also answers a 422, not only a 400', () => {
    expect(
      planThinkingRecovery(422, '{"error": "unknown parameter: thinking"}', SENT),
    ).toBeDefined()
  })

  it('ignores statuses other than 400 and 422', () => {
    expect(planThinkingRecovery(500, '{"error": "thinking is bad"}', SENT)).toBeUndefined()
    expect(planThinkingRecovery(401, '{"error": "thinking"}', SENT)).toBeUndefined()
  })

  it('never retries a context-length failure', () => {
    const plan = planThinkingRecovery(
      400,
      '{"error": "This model maximum context length is 8192 tokens"}',
      SENT,
    )
    expect(plan).toBeUndefined()
  })

  it('leaves a failure alone that is not about the parameters', () => {
    expect(planThinkingRecovery(400, '{"error": "model not found"}', SENT)).toBeUndefined()
  })

  it('accepts generic validation phrasing when no key is named', () => {
    const plan = planThinkingRecovery(400, '{"error": "Extra inputs are not permitted"}', SENT)
    expect(plan?.stages).toEqual([['reasoning_effort', 'thinking_budget'], [...SENT]])
  })

  it('skips stages that would strip nothing', () => {
    const plan = planThinkingRecovery(400, '{"error": "unknown parameter: thinking"}', ['thinking'])
    expect(plan?.stages).toEqual([['thinking']])
  })

  it('dedupes stages that would strip the same keys', () => {
    // Every sent key is named and hazardous: the three stages collapse into
    // one strip.
    const plan = planThinkingRecovery(400, '{"error": "reasoning_effort is not supported"}', [
      'reasoning_effort',
    ])
    expect(plan?.stages).toEqual([['reasoning_effort']])
  })
})

describe('thinkingDirectionOf', () => {
  it('reads a disable as the off direction', () => {
    expect(thinkingDirectionOf({ thinking: { type: 'disabled' } })).toBe('off')
    expect(thinkingDirectionOf({ reasoning: { enabled: false } })).toBe('off')
    expect(thinkingDirectionOf({ enable_thinking: false })).toBe('off')
    expect(thinkingDirectionOf({ reasoning_effort: 'none' })).toBe('off')
    expect(thinkingDirectionOf({ thinking_budget: 0 })).toBe('off')
    expect(thinkingDirectionOf({ chat_template_kwargs: { enable_thinking: false } })).toBe('off')
  })

  it('reads an enable or an effort as the ask direction', () => {
    expect(thinkingDirectionOf({ thinking: { type: 'enabled' } })).toBe('ask')
    expect(thinkingDirectionOf({ reasoning: { enabled: true } })).toBe('ask')
    expect(thinkingDirectionOf({ enable_thinking: true })).toBe('ask')
    expect(thinkingDirectionOf({ reasoning_effort: 'medium' })).toBe('ask')
    expect(thinkingDirectionOf({ thinking_budget: 2048 })).toBe('ask')
    expect(thinkingDirectionOf({ chat_template_kwargs: { enable_thinking: true } })).toBe('ask')
  })

  it('stands down when the body speaks neither direction, or both', () => {
    expect(thinkingDirectionOf({ model: 'x', messages: [] })).toBeUndefined()
    expect(
      thinkingDirectionOf({ thinking: { type: 'disabled' }, reasoning_effort: 'high' }),
    ).toBeUndefined()
  })
})

describe('cloud rejection memory', () => {
  beforeEach(() => {
    resetCloudRejectionMemoryForTest()
  })

  it('keeps the off and the ask strips apart, per model', () => {
    const key = cloudThinkingCacheKey('gateway', 'glm-5.2')
    rememberCloudThinkingStrips(key, 'off', ['thinking'])
    rememberCloudThinkingStrips(key, 'ask', ['reasoning_effort'])
    expect(cloudThinkingStripsFor(key, 'off')).toEqual(['thinking'])
    expect(cloudThinkingStripsFor(key, 'ask')).toEqual(['reasoning_effort'])
    // A different model behind the same provider learns nothing from it.
    expect(cloudThinkingStripsFor(cloudThinkingCacheKey('gateway', 'other'), 'off')).toEqual([])
  })

  it('removes the given top-level keys from a JSON body', () => {
    expect(bodyWithoutKeys('{"a":1,"b":2}', ['a'])).toBe('{"b":2}')
    // Nothing to strip: undefined, so a retry is not pointlessly issued.
    expect(bodyWithoutKeys('{"a":1}', ['b'])).toBeUndefined()
    expect(bodyWithoutKeys('not json', ['a'])).toBeUndefined()
    expect(bodyWithoutKeys(undefined, ['a'])).toBeUndefined()
  })
})
