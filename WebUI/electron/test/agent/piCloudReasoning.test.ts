import { describe, expect, it } from 'vitest'
import { cloudReasoningBody, cloudReasoningRegistration } from '../../agent/piCloudReasoning.ts'
import { cloudThinkingOffBundle } from '../../../src/lib/cloudReasoning'

// Whether a cloud agent turn asks its provider to split thinking off, and in
// whose dialect. Both used to be decided by Pi from the model's `baseUrl`,
// which did not identify the provider, so a GLM's chain of thought arrived
// inline as `<think>` text instead of as reasoning.

const zai = 'https://api.z.ai/api/paas/v4'

describe('cloudReasoningRegistration', () => {
  it('asks a GLM served by an unknown gateway in z.ai dialect', () => {
    expect(
      cloudReasoningRegistration({
        model: 'zai-org/GLM-5.3-Flash',
        upstreamBaseUrl: 'https://gateway.example.com/v1',
      }),
    ).toEqual({
      reasoning: true,
      compat: {
        supportsDeveloperRole: false,
        thinkingFormat: 'zai',
        supportsReasoningEffort: false,
      },
    })
  })

  // The gateway is not z.ai, so only the thinking parameter is borrowed: its
  // request shape (max_tokens, no `store`) is z.ai's own and stays there.
  it('leaves an unknown gateway to the OpenAI request shape', () => {
    const compat = cloudReasoningRegistration({
      model: 'glm-5.2',
      upstreamBaseUrl: 'https://gateway.example.com/v1',
    }).compat
    expect(compat).not.toHaveProperty('maxTokensField')
    expect(compat).not.toHaveProperty('supportsStore')
  })

  it('gives z.ai itself the whole z.ai dialect', () => {
    expect(cloudReasoningRegistration({ model: 'glm-5.2', upstreamBaseUrl: zai })).toEqual({
      reasoning: true,
      compat: {
        supportsDeveloperRole: false,
        thinkingFormat: 'zai',
        supportsReasoningEffort: false,
        supportsStore: false,
        maxTokensField: 'max_tokens',
      },
    })
  })

  it('reads reasoning per upstream for the providers with their own dialect', () => {
    const dialect = (model: string, upstreamBaseUrl: string) =>
      cloudReasoningRegistration({ model, upstreamBaseUrl, reasoningAdvertised: true }).compat
        ?.thinkingFormat

    expect(dialect('anthropic/claude-opus-4-5', 'https://openrouter.ai/api/v1')).toBe('openrouter')
    expect(dialect('deepseek-reasoner', 'https://api.deepseek.com/v1')).toBe('deepseek')
    expect(dialect('Qwen/Qwen3-235B', 'https://api.together.xyz/v1')).toBe('together')
    expect(dialect('o4-mini', 'https://api.openai.com/v1')).toBe('openai')
  })

  // Pi infers this from a DeepSeek URL; behind the proxy it has to be stated or
  // replayed assistant messages are rejected.
  it('keeps DeepSeek reasoning_content on replayed assistant messages', () => {
    const compat = cloudReasoningRegistration({
      model: 'deepseek-reasoner',
      upstreamBaseUrl: 'https://api.deepseek.com/v1',
      reasoningAdvertised: true,
    }).compat
    expect(compat?.requiresReasoningContentOnAssistantMessages).toBe(true)
  })

  // A silent provider is assumed fully capable elsewhere, which is too loose a
  // signal to hang request parameters on: every model would ask for thinking and
  // providers reject parameters they do not model.
  it('asks nothing of a model whose provider never claimed reasoning', () => {
    for (const model of ['gpt-4o', 'default', 'mistral-small-latest']) {
      expect(
        cloudReasoningRegistration({ model, upstreamBaseUrl: 'https://api.example.com/v1' }),
      ).toEqual({ reasoning: false })
    }
  })

  // The user's thinking toggle has the final word over the provider's own word:
  // off never asks — even a model the provider advertised — and on asks even
  // when nothing was advertised (a manual capability override).
  it('lets the toggle turn a capable model off', () => {
    expect(
      cloudReasoningRegistration({
        model: 'glm-5.2',
        upstreamBaseUrl: zai,
        reasoningEnabled: false,
      }),
    ).toEqual({ reasoning: false })
    expect(
      cloudReasoningRegistration({
        model: 'o4-mini',
        upstreamBaseUrl: 'https://api.openai.com/v1',
        reasoningAdvertised: true,
        reasoningEnabled: false,
      }),
    ).toEqual({ reasoning: false })
  })

  it('lets the toggle force the ask for a model nothing advertised', () => {
    expect(
      cloudReasoningRegistration({
        model: 'mistral-small-latest',
        upstreamBaseUrl: 'https://api.example.com/v1',
        reasoningEnabled: true,
      }),
    ).toEqual({
      reasoning: true,
      compat: { supportsDeveloperRole: false, thinkingFormat: 'openai' },
    })
  })

  // Sessions stored before the toggle existed ship no field at all.
  it('falls back to the advertised word when the toggle is absent', () => {
    expect(
      cloudReasoningRegistration({
        model: 'gpt-4o',
        upstreamBaseUrl: 'https://api.example.com/v1',
        reasoningAdvertised: true,
      }).reasoning,
    ).toBe(true)
    expect(
      cloudReasoningRegistration({ model: 'gpt-4o', upstreamBaseUrl: 'https://api.example.com/v1' })
        .reasoning,
    ).toBe(false)
  })

  it('recognizes the GLM family however it is spelled', () => {
    for (const model of [
      'glm-5.2',
      'GLM-4.6',
      'zai-org/GLM-5.3-Flash',
      'thudm/chatglm3-6b',
      'zhipu/glm-z1',
    ]) {
      expect(
        cloudReasoningRegistration({ model, upstreamBaseUrl: 'https://gateway.example.com/v1' })
          .reasoning,
      ).toBe(true)
    }
  })

  // The GLM id rule's twin: a DeepSeek resale asks in DeepSeek's thinking
  // format from the id, and the replay quirk travels with the model — an
  // assistant message replayed without reasoning_content is rejected whoever
  // fronts the API.
  it('asks a gateway DeepSeek in the deepseek thinking format', () => {
    expect(
      cloudReasoningRegistration({
        model: 'deepseek-ai/DeepSeek-V4.1-Flash-1017',
        upstreamBaseUrl: 'https://api.broker.eu/v1',
        reasoningAdvertised: true,
      }),
    ).toEqual({
      reasoning: true,
      compat: {
        supportsDeveloperRole: false,
        thinkingFormat: 'deepseek',
        supportsReasoningEffort: false,
        requiresReasoningContentOnAssistantMessages: true,
      },
    })
  })

  // "glm" inside an unrelated word is not a GLM.
  it('does not read a GLM into an unrelated model id', () => {
    expect(
      cloudReasoningRegistration({
        model: 'algminer-7b',
        upstreamBaseUrl: 'https://api.example.com/v1',
      }).reasoning,
    ).toBe(false)
  })

  // Pi sends the system prompt as a `developer` message once a model reasons,
  // and an arbitrary gateway has never had to accept that role from us.
  it('never promotes the system prompt to a developer message', () => {
    expect(
      cloudReasoningRegistration({ model: 'glm-5.2', upstreamBaseUrl: zai }).compat
        ?.supportsDeveloperRole,
    ).toBe(false)
  })
})

describe('cloudReasoningBody', () => {
  // Registration alone is not an off: `reasoning: false` only stops the ask,
  // and a hybrid model left untold thinks by default — so a toggled-off turn
  // says so on the wire, in the same dialect, through the sampling bag.
  it('stops a toggled-off capable model in its dialect', () => {
    expect(
      cloudReasoningBody({
        model: 'glm-5.2',
        upstreamBaseUrl: zai,
        reasoningAdvertised: true,
        reasoningEnabled: false,
      }),
    ).toEqual({ thinking: { type: 'disabled' } })
    expect(
      cloudReasoningBody({
        model: 'anthropic/claude-opus-4-5',
        upstreamBaseUrl: 'https://openrouter.ai/api/v1',
        reasoningAdvertised: true,
        reasoningEnabled: false,
      }),
    ).toEqual({ reasoning: { enabled: false } })
  })

  it('stops a model the override made capable even when nothing was advertised', () => {
    expect(
      cloudReasoningBody({
        model: 'mistral-small-latest',
        upstreamBaseUrl: 'https://openrouter.ai/api/v1',
        reasoningEnabled: false,
        reasoningCapable: true,
      }),
    ).toEqual({ reasoning: { enabled: false } })
  })

  it('sends nothing to a model with no thinking default to switch off', () => {
    expect(
      cloudReasoningBody({
        model: 'gpt-4o',
        upstreamBaseUrl: 'https://api.example.com/v1',
        reasoningEnabled: false,
      }),
    ).toEqual({})
  })

  it('stays silent while the turn asks, or when a legacy session never said', () => {
    expect(
      cloudReasoningBody({ model: 'glm-5.2', upstreamBaseUrl: zai, reasoningEnabled: true }),
    ).toEqual({})
    expect(
      cloudReasoningBody({ model: 'glm-5.2', upstreamBaseUrl: zai, reasoningAdvertised: true }),
    ).toEqual({})
  })

  // No safe universal off exists there: `reasoning_effort: 'none'` is newer
  // gpt-5 models only, and a model that rejects it fails the whole request.
  it('sends no off parameter in the OpenAI dialect', () => {
    expect(
      cloudReasoningBody({
        model: 'o4-mini',
        upstreamBaseUrl: 'https://api.openai.com/v1',
        reasoningAdvertised: true,
        reasoningEnabled: false,
      }),
    ).toEqual({})
  })

  // A DeepSeek resale needs no user word either: the id picks the dialect, so
  // the auto disable is the `thinking` parameter the model's own API reads.
  it('stops a gateway DeepSeek in its native parameter, automatically', () => {
    expect(
      cloudReasoningBody({
        model: 'deepseek-ai/DeepSeek-V4.1-Flash-1017',
        upstreamBaseUrl: 'https://api.broker.eu/v1',
        reasoningAdvertised: true,
        reasoningEnabled: false,
      }),
    ).toEqual({ thinking: { type: 'disabled' } })
  })

  // A custom gateway matches none of the known URLs, so the auto dialect sends
  // nothing (OpenAI) or a parameter the gateway ignores (zai for a resold GLM).
  // The Edit-Capabilities mechanism is the user's word about what it reads.
  it('switches a custom-gateway model off in the user-chosen mechanism', () => {
    expect(
      cloudReasoningBody({
        model: 'Qwen3.6-35B-A3B-FP8',
        upstreamBaseUrl: 'https://gateway.example.com/v1',
        reasoningEnabled: false,
        reasoningCapable: true,
        thinkingOff: { kind: 'mechanism', mechanism: 'template' },
      }),
    ).toEqual({ chat_template_kwargs: { enable_thinking: false } })
    expect(
      cloudReasoningBody({
        model: 'GLM-5.3-long-context',
        upstreamBaseUrl: 'https://gateway.example.com/v1',
        reasoningEnabled: false,
        reasoningCapable: true,
        thinkingOff: { kind: 'mechanism', mechanism: 'template' },
      }),
    ).toEqual({ chat_template_kwargs: { enable_thinking: false } })
  })

  it('sends the whole provider bundle by default, trimmed per its checkboxes', () => {
    expect(
      cloudReasoningBody({
        model: 'any-model',
        upstreamBaseUrl: 'https://gateway.example.com/v1',
        reasoningEnabled: false,
        reasoningCapable: true,
        thinkingOff: { kind: 'toggles', toggles: {} },
      }),
    ).toEqual(cloudThinkingOffBundle({}))
    expect(
      cloudReasoningBody({
        model: 'any-model',
        upstreamBaseUrl: 'https://gateway.example.com/v1',
        reasoningEnabled: false,
        reasoningCapable: true,
        thinkingOff: {
          kind: 'toggles',
          toggles: { reasoningEffort: false, thinkingBudget: false },
        },
      }),
    ).toEqual({
      chat_template_kwargs: { enable_thinking: false },
      thinking: { type: 'disabled' },
      reasoning: { enabled: false },
      enable_thinking: false,
    })
  })

  it('still needs the strict gate before any mechanism is sent', () => {
    expect(
      cloudReasoningBody({
        model: 'any-model',
        upstreamBaseUrl: 'https://gateway.example.com/v1',
        reasoningEnabled: false,
        thinkingOff: { kind: 'mechanism', mechanism: 'template' },
      }),
    ).toEqual({})
  })

  it('stays silent while the turn asks, whatever mechanism is set', () => {
    expect(
      cloudReasoningBody({
        model: 'glm-5.2',
        upstreamBaseUrl: zai,
        reasoningEnabled: true,
        thinkingOff: { kind: 'mechanism', mechanism: 'none' },
      }),
    ).toEqual({})
  })
})

describe('self-hosted upstreams', () => {
  const lan = 'http://192.168.1.10:8080/v1'

  // The llama.cpp/vLLM-style server speaks none of Pi's compat formats: the
  // registration cannot ask it for thinking, so it stays `reasoning: false`
  // and the whole switch rides the sampling bag (below) — whatever the server
  // still splits into reasoning_content keeps arriving as thinking events
  // through Pi's own stream reader.
  it('registers a self-hosted model without a compat thinking format', () => {
    expect(cloudReasoningRegistration({ model: 'glm-5.2', upstreamBaseUrl: lan })).toEqual({
      reasoning: false,
    })
    expect(
      cloudReasoningRegistration({
        model: 'glm-5.2',
        upstreamBaseUrl: lan,
        reasoningAdvertised: true,
      }),
    ).toEqual({ reasoning: false })
  })

  it('carries the self-hosted switch in the sampling bag, both directions', () => {
    expect(
      cloudReasoningBody({ model: 'glm-5.2', upstreamBaseUrl: lan, reasoningEnabled: false }),
    ).toEqual({ chat_template_kwargs: { enable_thinking: false } })
    expect(
      cloudReasoningBody({ model: 'glm-5.2', upstreamBaseUrl: lan, reasoningEnabled: true }),
    ).toEqual({ chat_template_kwargs: { enable_thinking: true } })
  })

  // Even the self-hosted bag needs the strict gate: no signal, no parameters.
  it('carries nothing for a model no signal called capable', () => {
    expect(
      cloudReasoningBody({ model: 'any-model', upstreamBaseUrl: lan, reasoningEnabled: false }),
    ).toEqual({})
  })

  it('lets the user-chosen mechanism outrank the self-hosted guess', () => {
    expect(
      cloudReasoningBody({
        model: 'glm-5.2',
        upstreamBaseUrl: lan,
        reasoningEnabled: false,
        thinkingOff: { kind: 'mechanism', mechanism: 'none' },
      }),
    ).toEqual({})
  })
})
