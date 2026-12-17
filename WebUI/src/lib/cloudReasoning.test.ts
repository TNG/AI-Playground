import { describe, expect, it } from 'vitest'
import {
  cloudReasoningCapable,
  cloudReasoningRequestBody,
  cloudThinkingDialect,
  cloudThinkingOffBundle,
  isSelfHostedUpstream,
  resolveThinkingOffSelection,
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

describe('isSelfHostedUpstream', () => {
  it("sees the user's own machine and the local network", () => {
    expect(isSelfHostedUpstream('http://127.0.0.1:8080/v1')).toBe(true)
    expect(isSelfHostedUpstream('https://localhost:8080/v1')).toBe(true)
    expect(isSelfHostedUpstream('https://192.168.1.10:8000/v1')).toBe(true)
    expect(isSelfHostedUpstream('https://10.0.0.5/v1')).toBe(true)
    expect(isSelfHostedUpstream('https://172.16.0.1/v1')).toBe(true)
    expect(isSelfHostedUpstream('https://172.31.255.255/v1')).toBe(true)
    expect(isSelfHostedUpstream('https://169.254.3.4/v1')).toBe(true)
    expect(isSelfHostedUpstream('https://mybox.local:8080/v1')).toBe(true)
    expect(isSelfHostedUpstream('https://[fc00::1]:8080/v1')).toBe(true)
    expect(isSelfHostedUpstream('https://[fe80::1]:8080/v1')).toBe(true)
    expect(isSelfHostedUpstream('https://[::1]:8080/v1')).toBe(true)
  })

  it("treats any plain-HTTP upstream as the user's own endpoint", () => {
    // Commercial providers are TLS-only; plain HTTP is a self-run server on
    // whatever name it answers to.
    expect(isSelfHostedUpstream('http://my-nas.example.com:8000/v1')).toBe(true)
  })

  it('does not claim a commercial API on a public HTTPS host', () => {
    expect(isSelfHostedUpstream('https://gateway.example.com/v1')).toBe(false)
    expect(isSelfHostedUpstream('https://api.openai.com/v1')).toBe(false)
    expect(isSelfHostedUpstream('https://172.15.0.1/v1')).toBe(false)
    expect(isSelfHostedUpstream('https://172.32.0.1/v1')).toBe(false)
    expect(isSelfHostedUpstream('https://192.169.1.10/v1')).toBe(false)
    expect(isSelfHostedUpstream('https://fcbox.example.com/v1')).toBe(false)
    expect(isSelfHostedUpstream('not a url')).toBe(false)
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

  it('calls a self-hosted upstream by its own dialect, ahead of the GLM id rule', () => {
    // A GLM on the user's own llama.cpp/vLLM server reads the template kwarg,
    // not z.ai's parameter — whoever trained the model.
    expect(cloudThinkingDialect('glm-5.2', 'http://192.168.1.10:8080/v1')).toBe('selfHosted')
    expect(cloudThinkingDialect('any-model', 'https://mybox.local:8080/v1')).toBe('selfHosted')
    // The known commercial hosts still win wherever their server really lives.
    expect(cloudThinkingDialect('glm-5.2', 'https://api.z.ai/api/paas/v4')).toBe('zai')
  })

  it('reads a DeepSeek resale from the model id, like a resold GLM', () => {
    // A broker fronting DeepSeek reads the `thinking` parameter the model's
    // own API defines — the URL knows nothing about it.
    expect(
      cloudThinkingDialect('deepseek-ai/DeepSeek-V4.1-Flash-1017', 'https://api.broker.eu/v1'),
    ).toBe('deepseek')
    expect(cloudThinkingDialect('deepseek-chat', 'https://gateway.example.com/v1')).toBe('deepseek')
    // The self-hosted rule outranks the id: a DeepSeek on the user's own
    // llama.cpp/vLLM server reads the template kwarg, not the API parameter.
    expect(cloudThinkingDialect('deepseek-chat', 'http://192.168.1.10:8080/v1')).toBe('selfHosted')
    // Boundary-anchored: "deepseek" inside an unrelated word is not one.
    expect(cloudThinkingDialect('notdeepseek-7b', 'https://gateway.example.com/v1')).toBe('openai')
    expect(cloudThinkingDialect('deepseekbox-7b', 'https://gateway.example.com/v1')).toBe('openai')
  })
})

describe('resolveThinkingOffSelection', () => {
  it("lets the model's own word win over the provider's checkboxes", () => {
    expect(resolveThinkingOffSelection('zai', { enableThinking: false })).toEqual({
      kind: 'mechanism',
      mechanism: 'zai',
    })
    expect(resolveThinkingOffSelection('none', {})).toEqual({
      kind: 'mechanism',
      mechanism: 'none',
    })
  })

  it('reads the provider checkboxes when the model has no word', () => {
    expect(
      resolveThinkingOffSelection(undefined, { reasoningEffort: false, thinkingBudget: false }),
    ).toEqual({ kind: 'toggles', toggles: { reasoningEffort: false, thinkingBudget: false } })
    // A provider saved before the checkboxes existed: nothing stored means
    // every shape on — the default the bundle then sends.
    expect(resolveThinkingOffSelection(undefined, undefined)).toEqual({
      kind: 'toggles',
      toggles: {},
    })
  })
})

describe('cloudThinkingOffBundle', () => {
  it('merges every shape by default — an absent key means ON', () => {
    expect(cloudThinkingOffBundle({})).toEqual({
      chat_template_kwargs: { enable_thinking: false },
      thinking: { type: 'disabled' },
      reasoning: { enabled: false },
      enable_thinking: false,
      reasoning_effort: 'none',
      thinking_budget: 0,
    })
  })

  it('drops only the shapes the provider unchecked', () => {
    const body = cloudThinkingOffBundle({ reasoningEffort: false, thinkingBudget: false })
    expect(body).toEqual({
      chat_template_kwargs: { enable_thinking: false },
      thinking: { type: 'disabled' },
      reasoning: { enabled: false },
      enable_thinking: false,
    })
  })
})

describe('cloudReasoningRequestBody', () => {
  it('switches a hybrid model off explicitly in its dialect', () => {
    // These dialects' hybrid models think by default: sending nothing would
    // leave them reasoning behind a toggle that claims to have stopped it.
    expect(
      cloudReasoningRequestBody({
        model: 'glm-5.2',
        upstreamBaseUrl: 'https://api.z.ai/api/paas/v4',
        enabled: false,
      }),
    ).toEqual({ thinking: { type: 'disabled' } })
    expect(
      cloudReasoningRequestBody({
        model: 'deepseek-chat',
        upstreamBaseUrl: 'https://api.deepseek.com/v1',
        enabled: false,
      }),
    ).toEqual({ thinking: { type: 'disabled' } })
    expect(
      cloudReasoningRequestBody({
        model: 'any-model',
        upstreamBaseUrl: 'https://openrouter.ai/api/v1',
        enabled: false,
      }),
    ).toEqual({ reasoning: { enabled: false } })
    expect(
      cloudReasoningRequestBody({
        model: 'Qwen/Qwen3-235B',
        upstreamBaseUrl: 'https://api.together.ai/v1',
        enabled: false,
      }),
    ).toEqual({ reasoning: { enabled: false } })
  })

  it('sends the whole checkbox bundle by default, over the auto dialect', () => {
    // The provider's default: every shape at once, so a tolerant server reads
    // whichever one it knows — the reason the bundle is retried in stages when
    // a server rejects it (chatModelMain).
    expect(
      cloudReasoningRequestBody({
        model: 'o4-mini',
        upstreamBaseUrl: 'https://api.openai.com/v1',
        enabled: false,
        thinkingOff: { kind: 'toggles', toggles: {} },
      }),
    ).toEqual(cloudThinkingOffBundle({}))
    // A strict provider unchecks the shapes its server would reject; only the
    // four unambiguous disables remain.
    expect(
      cloudReasoningRequestBody({
        model: 'any-model',
        upstreamBaseUrl: 'https://gateway.example.com/v1',
        enabled: false,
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

  it('sends no off parameter in the OpenAI dialect without a selection', () => {
    // The legacy/absent-selection path: no safe universal off exists there —
    // `reasoning_effort: 'none'` is newer gpt-5 models only, and a model that
    // rejects it fails the whole request. A live turn always carries a
    // selection (resolveThinkingOffSelection defaults to all shapes on), so
    // this is only a stored config from before either existed.
    expect(
      cloudReasoningRequestBody({
        model: 'o4-mini',
        upstreamBaseUrl: 'https://api.openai.com/v1',
        enabled: false,
      }),
    ).toEqual({})
  })

  it('uses the user-chosen mechanism for the off, over the auto dialect', () => {
    // A custom gateway matches none of the known URLs, so the mechanism is the
    // user's word about what their server actually reads.
    expect(
      cloudReasoningRequestBody({
        model: 'Qwen3.6-35B-A3B-FP8',
        upstreamBaseUrl: 'https://gateway.example.com/v1',
        enabled: false,
        thinkingOff: { kind: 'mechanism', mechanism: 'template' },
      }),
    ).toEqual({ chat_template_kwargs: { enable_thinking: false } })
    expect(
      cloudReasoningRequestBody({
        model: 'any-model',
        upstreamBaseUrl: 'https://gateway.example.com/v1',
        enabled: false,
        thinkingOff: { kind: 'mechanism', mechanism: 'zai' },
      }),
    ).toEqual({ thinking: { type: 'disabled' } })
    expect(
      cloudReasoningRequestBody({
        model: 'any-model',
        upstreamBaseUrl: 'https://gateway.example.com/v1',
        enabled: false,
        thinkingOff: { kind: 'mechanism', mechanism: 'openrouter' },
      }),
    ).toEqual({ reasoning: { enabled: false } })
    expect(
      cloudReasoningRequestBody({
        model: 'any-model',
        upstreamBaseUrl: 'https://gateway.example.com/v1',
        enabled: false,
        thinkingOff: { kind: 'mechanism', mechanism: 'none' },
      }),
    ).toEqual({})
  })

  // The remaining candidate shapes a server may read, each only as the user's
  // explicit word: a top-level `enable_thinking` (some vLLM/SGLang stacks),
  // `reasoning_effort: 'none'` (translated by many OpenAI-compat gateways)
  // and a zero `thinking_budget` (the Gemini/LiteLLM knob).
  it('sends the remaining candidate shapes the user may name', () => {
    expect(
      cloudReasoningRequestBody({
        model: 'zai-org/GLM-5.3-long-context',
        upstreamBaseUrl: 'https://gateway.example.com/v1',
        enabled: false,
        thinkingOff: { kind: 'mechanism', mechanism: 'enableThinking' },
      }),
    ).toEqual({ enable_thinking: false })
    expect(
      cloudReasoningRequestBody({
        model: 'any-model',
        upstreamBaseUrl: 'https://gateway.example.com/v1',
        enabled: false,
        thinkingOff: { kind: 'mechanism', mechanism: 'reasoningEffort' },
      }),
    ).toEqual({ reasoning_effort: 'none' })
    expect(
      cloudReasoningRequestBody({
        model: 'any-model',
        upstreamBaseUrl: 'https://gateway.example.com/v1',
        enabled: false,
        thinkingOff: { kind: 'mechanism', mechanism: 'thinkingBudget' },
      }),
    ).toEqual({ thinking_budget: 0 })
  })

  it('leaves the ask on the auto dialect: the mechanism is an off-switch selector', () => {
    expect(
      cloudReasoningRequestBody({
        model: 'o4-mini',
        upstreamBaseUrl: 'https://api.openai.com/v1',
        enabled: true,
        thinkingOff: { kind: 'mechanism', mechanism: 'template' },
      }),
    ).toEqual({ reasoning_effort: 'medium' })
  })

  it('switches a self-hosted model with the template kwarg, in both directions', () => {
    // The llama.cpp/vLLM-style server on the LAN reads neither the commercial
    // thinking parameters nor `reasoning_effort` — only the kwarg the local
    // backends send. Its hybrid models think by default, so the off is
    // explicit and the on is the same switch.
    expect(
      cloudReasoningRequestBody({
        model: 'Qwen3.6-35B-A3B-FP8',
        upstreamBaseUrl: 'http://192.168.1.10:8080/v1',
        enabled: false,
      }),
    ).toEqual({ chat_template_kwargs: { enable_thinking: false } })
    expect(
      cloudReasoningRequestBody({
        model: 'glm-5.2',
        upstreamBaseUrl: 'https://mybox.local:8080/v1',
        enabled: true,
      }),
    ).toEqual({ chat_template_kwargs: { enable_thinking: true } })
    // The user's Edit-Capabilities word still outranks the auto dialect.
    expect(
      cloudReasoningRequestBody({
        model: 'any-model',
        upstreamBaseUrl: 'http://192.168.1.10:8080/v1',
        enabled: false,
        thinkingOff: { kind: 'mechanism', mechanism: 'none' },
      }),
    ).toEqual({})
    expect(
      cloudReasoningRequestBody({
        model: 'any-model',
        upstreamBaseUrl: 'http://192.168.1.10:8080/v1',
        enabled: false,
        thinkingOff: { kind: 'mechanism', mechanism: 'zai' },
      }),
    ).toEqual({ thinking: { type: 'disabled' } })
  })

  it('switches a DeepSeek resale with its native parameter, automatically', () => {
    // The broker fronting DeepSeek reads the `thinking` parameter the model's
    // own API defines — from the id, with no Edit-Capabilities word needed.
    expect(
      cloudReasoningRequestBody({
        model: 'deepseek-ai/DeepSeek-V4.1-Flash-1017',
        upstreamBaseUrl: 'https://api.broker.eu/v1',
        enabled: false,
      }),
    ).toEqual({ thinking: { type: 'disabled' } })
    expect(
      cloudReasoningRequestBody({
        model: 'deepseek-ai/DeepSeek-V4.1-Flash-1017',
        upstreamBaseUrl: 'https://api.broker.eu/v1',
        enabled: true,
      }),
    ).toEqual({ thinking: { type: 'enabled' } })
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
