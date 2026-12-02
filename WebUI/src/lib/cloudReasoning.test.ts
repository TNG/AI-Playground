import { describe, expect, it } from 'vitest'
import {
  cloudReasoningCapable,
  cloudReasoningRequestBody,
  cloudThinkingDialect,
} from './cloudReasoning'

// The strict gate and the provider-dialect request body, both shared with
// electron/agent/piCloudReasoning.ts: a chat turn and an agent turn of the
// same cloud model must speak the same dialect.

describe('cloudReasoningCapable', () => {
  it('takes the provider at its word', () => {
    expect(cloudReasoningCapable({ model: 'o4-mini', reasoningAdvertised: true })).toBe(true)
  })

  it('recognizes a GLM however it is spelled, whoever serves it', () => {
    for (const model of ['glm-5.2', 'zai-org/GLM-5.3-Flash', 'zhipu/glm-z1']) {
      expect(cloudReasoningCapable({ model })).toBe(true)
    }
  })

  it('lets a manual capability override ask even when the provider said nothing', () => {
    expect(cloudReasoningCapable({ model: 'mistral-small-latest', overrideReasoning: true })).toBe(
      true,
    )
  })

  it('asks nothing of a model that passes no signal at all', () => {
    for (const model of ['gpt-4o', 'default', 'algminer-7b']) {
      expect(cloudReasoningCapable({ model })).toBe(false)
      expect(cloudReasoningCapable({ model, reasoningAdvertised: false })).toBe(false)
    }
  })
})

describe('cloudThinkingDialect', () => {
  it('reads the dialect from the upstream, then the model id', () => {
    expect(cloudThinkingDialect('any-model', 'https://api.z.ai/api/paas/v4')).toBe('zai')
    expect(cloudThinkingDialect('any-model', 'https://openrouter.ai/api/v1')).toBe('openrouter')
    expect(cloudThinkingDialect('any-model', 'https://api.deepseek.com/v1')).toBe('deepseek')
    expect(cloudThinkingDialect('any-model', 'https://api.together.xyz/v1')).toBe('together')
    // A resold GLM is asked in z.ai's dialect: that is the parameter its own
    // server reads, even though the gateway is not z.ai.
    expect(cloudThinkingDialect('zai-org/GLM-5.3-Flash', 'https://gateway.example.com/v1')).toBe(
      'zai',
    )
    expect(cloudThinkingDialect('o4-mini', 'https://api.openai.com/v1')).toBe('openai')
  })
})

describe('cloudReasoningRequestBody', () => {
  it('sends nothing when the model is not asked', () => {
    expect(
      cloudReasoningRequestBody({
        model: 'glm-5.2',
        upstreamBaseUrl: 'https://api.z.ai',
        enabled: false,
      }),
    ).toEqual({})
  })

  it('asks in the dialect the upstream implies', () => {
    expect(
      cloudReasoningRequestBody({
        model: 'glm-5.2',
        upstreamBaseUrl: 'https://api.z.ai/api/paas/v4',
        enabled: true,
      }),
    ).toEqual({ thinking: { type: 'enabled', clear_thinking: false } })
    expect(
      cloudReasoningRequestBody({
        model: 'o4-mini',
        upstreamBaseUrl: 'https://api.openai.com/v1',
        enabled: true,
      }),
    ).toEqual({ reasoning_effort: 'medium' })
    expect(
      cloudReasoningRequestBody({
        model: 'any-model',
        upstreamBaseUrl: 'https://openrouter.ai/api/v1',
        enabled: true,
      }),
    ).toEqual({ reasoning: { effort: 'medium' } })
    expect(
      cloudReasoningRequestBody({
        model: 'deepseek-reasoner',
        upstreamBaseUrl: 'https://api.deepseek.com/v1',
        enabled: true,
      }),
    ).toEqual({ thinking: { type: 'enabled' } })
    expect(
      cloudReasoningRequestBody({
        model: 'Qwen/Qwen3-235B',
        upstreamBaseUrl: 'https://api.together.ai/v1',
        enabled: true,
      }),
    ).toEqual({ reasoning: { enabled: true } })
  })
})
