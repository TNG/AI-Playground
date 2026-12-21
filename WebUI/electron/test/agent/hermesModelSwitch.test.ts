import { describe, expect, it } from 'vitest'
import {
  hermesModelId,
  parseHermesModelId,
  turnModelChoice,
} from '../../agent/hermes/hermesModelId'
import {
  cloudHermesModelIds,
  cloudProviderIdOf,
  cloudProviderLabels,
  localHermesModelIds,
} from '../../agent/hermes/hermesModelCatalog'
import {
  buildHermesConfig,
  configModelDefault,
  HERMES_PROXY_MODEL,
  HERMES_PROXY_PROVIDER,
} from '../../adapters/backends/hermesConfig'

// The dashboard shows and picks models by these ids, and a pick comes back to AIPG through them.

describe('Hermes model ids', () => {
  it('round-trips local and cloud models, slashes in the model name included', () => {
    const choices = [
      { backend: 'llamaCPP', model: 'unsloth/Qwen3.5-9B-GGUF/Qwen3.5-9B-Q4_K_M.gguf' },
      { backend: 'openVINO', model: 'OpenVINO/Qwen3-8B-int4-ov' },
      { backend: 'cloud', providerId: 'openrouter', model: 'qwen/qwen3-coder' },
    ] as const
    for (const choice of choices) expect(parseHermesModelId(hermesModelId(choice))).toEqual(choice)
  })

  it('rejects what AIPG cannot serve', () => {
    expect(parseHermesModelId(HERMES_PROXY_MODEL)).toBeNull()
    expect(parseHermesModelId('ollama/llama3')).toBeNull()
    expect(parseHermesModelId('cloud/openrouter')).toBeNull()
    expect(parseHermesModelId('llamaCPP/')).toBeNull()
  })

  it('names a local turn by the model its readiness loads, not the served id', () => {
    const local = {
      source: 'local' as const,
      model: 'unsloth---Qwen3.5-9B-GGUF/Qwen3.5-9B-Q4_K_M.gguf',
      baseUrl: 'http://127.0.0.1:1',
      backend: 'llamaCPP' as const,
    }
    expect(turnModelChoice(local, 'unsloth/Qwen3.5-9B-GGUF/Qwen3.5-9B-Q4_K_M.gguf')).toEqual({
      backend: 'llamaCPP',
      model: 'unsloth/Qwen3.5-9B-GGUF/Qwen3.5-9B-Q4_K_M.gguf',
    })
    expect(turnModelChoice({ ...local, backend: undefined })).toBeNull()
  })
})

describe("Hermes' configured model", () => {
  const base = { llm: { url: 'http://127.0.0.1:1', key: 'k' }, contextLength: 131072 }

  it('is the turn model, or the alias before any turn chose one', () => {
    const model = (input: { model?: string }) =>
      (buildHermesConfig({ ...base, ...input }).model as { default: string }).default
    expect(model({ model: 'llamaCPP/a.gguf' })).toBe('llamaCPP/a.gguf')
    expect(model({})).toBe(HERMES_PROXY_MODEL)
  })

  it("is served by a named provider, the only kind Hermes' model picker will switch on", () => {
    const config = buildHermesConfig(base)
    expect(config.model).toMatchObject({ provider: `custom:${HERMES_PROXY_PROVIDER}` })
    expect(config.providers).toEqual({
      [HERMES_PROXY_PROVIDER]: {
        name: 'AI Playground',
        base_url: 'http://127.0.0.1:1/v1',
        api_key: 'k',
        transport: 'openai_chat',
      },
    })
  })

  it("is saved by the Webapp's chat picker, which otherwise switches only its own chat", () => {
    expect(buildHermesConfig(base).model).toMatchObject({ persist_switch_by_default: true })
  })

  it('is read back from the JSON AIPG writes and the YAML the picker writes', () => {
    const json = JSON.stringify(buildHermesConfig({ ...base, model: 'llamaCPP/a.gguf' }))
    expect(configModelDefault(json)).toBe('llamaCPP/a.gguf')
    const yaml = [
      'model:',
      '  provider: custom',
      "  default: 'openVINO/OpenVINO/Qwen3-8B-int4-ov' # picked",
      'platform_toolsets:',
      '  api_server: [hermes-acp]',
    ].join('\n')
    expect(configModelDefault(yaml)).toBe('openVINO/OpenVINO/Qwen3-8B-int4-ov')
    expect(configModelDefault('model: "cloud/x/y"\n')).toBe('cloud/x/y')
    // What Hermes' picker saved for real: AIPG's JSON, round-tripped with unquoted keys added.
    const roundTripped =
      '{"model": {"default": "cloud/trustedtokens.eu/Qwen/Qwen3.6-35B-A3B-FP8", ' +
      '"provider": "ai-playground", api_mode: chat_completions}, _config_version: 53}\n'
    expect(configModelDefault(roundTripped)).toBe('cloud/trustedtokens.eu/Qwen/Qwen3.6-35B-A3B-FP8')
    expect(configModelDefault('{"model": {')).toBeUndefined()
    expect(configModelDefault('platform_toolsets: {}\n')).toBeUndefined()
  })
})

describe('the models the dashboard picker offers', () => {
  it('lists catalog chat models that are on disk, under their backend', () => {
    const catalog = [
      { name: 'repo/a.gguf', type: 'llamaCPP' },
      { name: 'repo/b.gguf', type: 'llamaCPP' },
      { name: 'OpenVINO/c', type: 'openVINO' },
      { name: 'repo/embed.gguf', type: 'embedding' },
    ]
    const downloaded = { llamaCPP: ['repo/a.gguf', 'repo/embed.gguf'], openVINO: ['OpenVINO/c'] }
    expect(localHermesModelIds(catalog, downloaded)).toEqual([
      'llamaCPP/repo/a.gguf',
      'openVINO/OpenVINO/c',
    ])
  })

  it('lists saved cloud models of keyed providers only while Cloud Mode is on', () => {
    const cloudMode = {
      isFeatureEnabled: true,
      providers: [
        { id: 'openrouter', models: ['qwen/qwen3-coder', 42] },
        { id: 'groq', models: ['llama'] },
        { id: 'bad/id', models: ['x'] },
      ],
    }
    const hasKey = (id: string) => id !== 'groq'
    expect(cloudHermesModelIds(cloudMode, hasKey)).toEqual(['cloud/openrouter/qwen/qwen3-coder'])
    expect(cloudHermesModelIds({ ...cloudMode, isFeatureEnabled: false }, hasKey)).toEqual([])
    expect(cloudHermesModelIds('garbage', hasKey)).toEqual([])
    expect(cloudHermesModelIds({ isFeatureEnabled: true, providers: [null] }, hasKey)).toEqual([])
  })

  it('names cloud providers by their display name, and by id where two names collide', () => {
    const cloudMode = {
      isFeatureEnabled: true,
      providers: [
        { id: 'be1880c4-15d5', name: 'OpenRouter', models: ['qwen/qwen3.6-27b'] },
        { id: '9f2864db-0ceb', name: 'Work vLLM', models: ['Qwen/Qwen3.6-35B'] },
        { id: 'aa11', name: 'Work vLLM', models: ['m'] },
      ],
    }
    expect(cloudHermesModelIds(cloudMode, () => true)).toEqual([
      'cloud/openrouter/qwen/qwen3.6-27b',
      'cloud/9f2864db-0ceb/Qwen/Qwen3.6-35B',
      'cloud/aa11/m',
    ])
    expect(cloudProviderLabels(cloudMode).get('be1880c4-15d5')).toBe('openrouter')
    expect(cloudProviderIdOf(cloudMode, 'openrouter')).toBe('be1880c4-15d5')
    expect(cloudProviderIdOf(cloudMode, 'aa11')).toBe('aa11')
    expect(cloudProviderIdOf(cloudMode, 'nobody')).toBeUndefined()
  })
})
