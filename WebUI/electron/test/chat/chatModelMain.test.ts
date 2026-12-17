import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LanguageModelV4 } from '@ai-sdk/provider'
import { net } from 'electron'

vi.mock('electron', () => ({
  net: { fetch: vi.fn() },
}))

vi.mock('../../observability/logger.ts', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const {
  createMainChatModel,
  setChatModelDeps,
  resetChatModelDepsForTest,
  chatInferenceStreamsActive,
} = await import('../../chat/chatModelMain')

type FetchMock = ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<Response>>>

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function completionBody(content: string): unknown {
  return {
    id: 'cmpl-1',
    object: 'chat.completion',
    created: 123,
    model: 'test-model',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  }
}

function localConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    backend: 'llamaCPP',
    modelId: 'Qwen/Qwen3-9B',
    baseUrl: 'http://127.0.0.1:39100',
    readiness: {
      serviceName: 'llamacpp-backend',
      llmModelName: 'Qwen---Qwen3-9B',
    },
    ...overrides,
  }
}

function wireDeps(overrides: Record<string, unknown> = {}): {
  llmApiBase: ReturnType<typeof vi.fn>
  ensureBackendReadiness: ReturnType<typeof vi.fn>
  readCloudProviderKey: ReturnType<typeof vi.fn>
} {
  const llmApiBase = vi.fn(() => 'http://127.0.0.1:39100')
  const ensureBackendReadiness = vi.fn(async () => {})
  const readCloudProviderKey = vi.fn(() => 'sk-secret')
  setChatModelDeps({
    llmApiBase: llmApiBase as never,
    ensureBackendReadiness: ensureBackendReadiness as never,
    readCloudProviderKey,
    ...overrides,
  })
  return { llmApiBase, ensureBackendReadiness, readCloudProviderKey }
}

async function generate(model: ReturnType<typeof createMainChatModel>): Promise<unknown> {
  return await (model as unknown as LanguageModelV4).doGenerate({
    prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  } as never)
}

describe('createMainChatModel', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    resetChatModelDepsForTest()
    vi.mocked(net.fetch).mockReset()
  })

  it('encodes local model ids with --- but not cloud ones', async () => {
    wireDeps()
    const fetchMock = vi.fn(async () => jsonResponse(completionBody('hi'))) as FetchMock
    vi.stubGlobal('fetch', fetchMock)
    await generate(createMainChatModel(localConfig() as never))
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)
    expect(body.model).toBe('Qwen---Qwen3-9B')

    await generate(
      createMainChatModel(
        localConfig({ backend: 'cloud', modelId: 'gpt-test', readiness: undefined }) as never,
      ),
    )
    const cloudBody = JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string)
    expect(cloudBody.model).toBe('gpt-test')
  })

  it('re-roots each request onto the live backend base, port and version path', async () => {
    const { llmApiBase } = wireDeps()
    const fetchMock = vi.fn(async () => jsonResponse(completionBody('hi'))) as FetchMock
    vi.stubGlobal('fetch', fetchMock)
    const model = createMainChatModel(localConfig() as never)
    await generate(model)
    llmApiBase.mockReturnValue('http://127.0.0.1:39200/v3')
    await generate(model)
    const urls = fetchMock.mock.calls.map((call) => String(call[0]))
    expect(urls[0]).toBe('http://127.0.0.1:39100/v1/chat/completions')
    expect(urls[1]).toBe('http://127.0.0.1:39200/v3/chat/completions')
  })

  it('merges sampling and chat_template_kwargs and can omit the model', async () => {
    wireDeps()
    const fetchMock = vi.fn(async () => jsonResponse(completionBody('hi'))) as FetchMock
    vi.stubGlobal('fetch', fetchMock)
    await generate(
      createMainChatModel(
        localConfig({
          backend: 'cloud',
          modelId: 'default',
          omitModelInBody: true,
          samplingRequestBody: { top_p: 0.9, min_p: 0.05 },
          chatTemplateKwargs: { enable_thinking: false },
        }) as never,
      ),
    )
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)
    expect(body.model).toBeUndefined()
    expect(body.top_p).toBe(0.9)
    expect(body.min_p).toBe(0.05)
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false })
  })

  // A cloud turn asked to think gets the parameter its provider reads — the
  // same dialect an agent turn of the same model sends (lib/cloudReasoning). A
  // toggled-off capable model gets the explicit disable instead of silence, and
  // a model the gate never let through gets nothing at all.
  it('asks a cloud model to think in its dialect, only when told', async () => {
    wireDeps()
    // A fresh Response per call: a body can only be read once, and this turn asks four times.
    vi.mocked(net.fetch).mockImplementation(async () => jsonResponse(completionBody('hi')))
    const cloud = {
      providerId: 'openai',
      upstreamBaseUrl: 'https://api.openai.com',
      authStyle: 'bearer',
    }
    const cloudConfig = (modelId: string, extra: Record<string, unknown> = {}) =>
      localConfig({
        backend: 'cloud',
        modelId,
        readiness: undefined,
        cloud,
        ...extra,
      })

    await generate(createMainChatModel(cloudConfig('o4-mini', { cloudReasoning: true }) as never))
    // A GLM on someone else's gateway is asked in z.ai's dialect, from its id.
    await generate(
      createMainChatModel(cloudConfig('zai-org/GLM-5.3-Flash', { cloudReasoning: true }) as never),
    )
    // Capable but toggled off: the explicit disable, not silence — the hybrid
    // model behind this dialect thinks by default.
    await generate(
      createMainChatModel(cloudConfig('zai-org/GLM-5.3-Flash', { cloudReasoning: false }) as never),
    )
    // Not a reasoning model (field absent): nothing reasoning-related at all.
    await generate(createMainChatModel(cloudConfig('o4-mini') as never))

    const bodies = vi
      .mocked(net.fetch)
      .mock.calls.map(
        (call) => JSON.parse((call[1] as RequestInit).body as string) as Record<string, unknown>,
      )
    expect(bodies[0].reasoning_effort).toBe('medium')
    expect(bodies[1].thinking).toEqual({ type: 'enabled', clear_thinking: false })
    expect(bodies[2].thinking).toEqual({ type: 'disabled' })
    expect(bodies[3].reasoning_effort).toBeUndefined()
    expect(bodies[3].thinking).toBeUndefined()
  })

  // The Edit-Capabilities mechanism override: a custom gateway reads none of
  // the auto dialects, so the user's word decides which parameter carries the
  // disable — same seam as the agent turn (lib/cloudReasoning).
  it('switches a toggled-off cloud model off in the user-chosen mechanism', async () => {
    wireDeps()
    vi.mocked(net.fetch).mockImplementation(async () => jsonResponse(completionBody('hi')))
    const cloud = {
      providerId: 'gateway',
      upstreamBaseUrl: 'https://gateway.example.com',
      authStyle: 'bearer',
    }
    await generate(
      createMainChatModel(
        localConfig({
          backend: 'cloud',
          modelId: 'Qwen3.6-35B-A3B-FP8',
          readiness: undefined,
          cloud,
          cloudReasoning: false,
          cloudThinkingOff: { kind: 'mechanism', mechanism: 'template' },
        }) as never,
      ),
    )
    const body = JSON.parse((vi.mocked(net.fetch).mock.calls[0][1] as RequestInit).body as string)
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false })
  })

  // A self-hosted upstream speaks the template-kwarg switch, not the
  // commercial parameters — automatically, with no Edit-Capabilities word
  // needed. Both directions, since its hybrid models think by default.
  it('switches a self-hosted model through the template kwarg automatically', async () => {
    wireDeps()
    vi.mocked(net.fetch).mockImplementation(async () => jsonResponse(completionBody('hi')))
    const lanConfig = (extra: Record<string, unknown> = {}) =>
      localConfig({
        backend: 'cloud',
        modelId: 'glm-5.2',
        readiness: undefined,
        cloud: {
          providerId: 'lan',
          upstreamBaseUrl: 'http://192.168.1.10:8080',
          authStyle: 'bearer',
        },
        ...extra,
      })

    await generate(createMainChatModel(lanConfig({ cloudReasoning: false }) as never))
    await generate(createMainChatModel(lanConfig({ cloudReasoning: true }) as never))

    const bodies = vi
      .mocked(net.fetch)
      .mock.calls.map(
        (call) => JSON.parse((call[1] as RequestInit).body as string) as Record<string, unknown>,
      )
    expect(bodies[0].chat_template_kwargs).toEqual({ enable_thinking: false })
    expect(bodies[1].chat_template_kwargs).toEqual({ enable_thinking: true })
  })

  // The safety net around the auto-detected parameters: a server that answers
  // them with a 400 must not lose the chat turn — retry once without exactly
  // those parameters, and never guess at that provider again this run.
  it('retries without the auto-detected thinking parameters when the server rejects them', async () => {
    wireDeps()
    vi.mocked(net.fetch)
      .mockResolvedValueOnce(
        jsonResponse({ error: 'Unknown parameter: chat_template_kwargs' }, 400),
      )
      .mockResolvedValueOnce(jsonResponse(completionBody('hi')))
      .mockResolvedValueOnce(jsonResponse(completionBody('hi')))
    const lanConfig = () =>
      localConfig({
        backend: 'cloud',
        modelId: 'glm-5.2',
        readiness: undefined,
        cloud: {
          providerId: 'lan',
          upstreamBaseUrl: 'http://192.168.1.10:8080',
          authStyle: 'bearer',
        },
        cloudReasoning: false,
      })

    await generate(createMainChatModel(lanConfig() as never))
    await generate(createMainChatModel(lanConfig() as never))

    const bodies = vi
      .mocked(net.fetch)
      .mock.calls.map(
        (call) => JSON.parse((call[1] as RequestInit).body as string) as Record<string, unknown>,
      )
    expect(bodies[0].chat_template_kwargs).toEqual({ enable_thinking: false })
    expect(bodies[1].chat_template_kwargs).toBeUndefined()
    // The provider is remembered: the next turn does not guess again.
    expect(bodies[2].chat_template_kwargs).toBeUndefined()
    expect(vi.mocked(net.fetch)).toHaveBeenCalledTimes(3)
  })

  // The rejection memory is per model, not per provider: a broker runs many
  // models behind one address, and one model's rejected parameter must not
  // strip its siblings' working one.
  it('remembers a rejected parameter per model, not per provider', async () => {
    wireDeps()
    vi.mocked(net.fetch)
      .mockResolvedValueOnce(jsonResponse({ error: 'Unknown parameter: thinking' }, 400))
      .mockResolvedValueOnce(jsonResponse(completionBody('hi')))
      .mockResolvedValueOnce(jsonResponse(completionBody('hi')))
    const brokerConfig = (modelId: string) =>
      localConfig({
        backend: 'cloud',
        modelId,
        readiness: undefined,
        cloud: {
          providerId: 'broker',
          upstreamBaseUrl: 'https://api.trustedtokens.eu/v1',
          authStyle: 'bearer',
        },
        cloudReasoning: false,
      })

    // The GLM's auto z.ai shape is rejected; the turn survives stripped.
    await generate(createMainChatModel(brokerConfig('zai-org/GLM-5.3-Flash') as never))
    // The sibling DeepSeek on the same broker keeps its working parameter.
    await generate(
      createMainChatModel(brokerConfig('deepseek-ai/DeepSeek-V4.1-Flash-1017') as never),
    )

    const bodies = vi
      .mocked(net.fetch)
      .mock.calls.map(
        (call) => JSON.parse((call[1] as RequestInit).body as string) as Record<string, unknown>,
      )
    expect(bodies[0].thinking).toEqual({ type: 'disabled' })
    expect(bodies[1].thinking).toBeUndefined()
    expect(bodies[2].thinking).toEqual({ type: 'disabled' })
    expect(vi.mocked(net.fetch)).toHaveBeenCalledTimes(3)
  })

  // The staged retry: the keys the error names go first (that is the
  // complaint, verbatim), so only the offending parameter is dropped and the
  // rest of the bundle keeps flowing on the retry.
  it('retries a rejected bundle in stages, dropping the named key first', async () => {
    wireDeps()
    vi.mocked(net.fetch)
      .mockResolvedValueOnce(jsonResponse({ error: 'reasoning_effort is not supported' }, 400))
      .mockResolvedValueOnce(jsonResponse(completionBody('hi')))
      .mockResolvedValueOnce(jsonResponse(completionBody('hi')))
    const bundleConfig = () =>
      localConfig({
        backend: 'cloud',
        modelId: 'Qwen3.6-35B-A3B-FP8',
        readiness: undefined,
        cloud: {
          providerId: 'gateway',
          upstreamBaseUrl: 'https://gateway.example.com',
          authStyle: 'bearer',
        },
        cloudReasoning: false,
        // The provider's default: every shape on.
        cloudThinkingOff: { kind: 'toggles', toggles: {} },
      })

    await generate(createMainChatModel(bundleConfig() as never))
    await generate(createMainChatModel(bundleConfig() as never))

    const bodies = vi
      .mocked(net.fetch)
      .mock.calls.map(
        (call) => JSON.parse((call[1] as RequestInit).body as string) as Record<string, unknown>,
      )
    // The first try carries the whole bundle...
    expect(bodies[0].reasoning_effort).toBe('none')
    expect(bodies[0].thinking_budget).toBe(0)
    expect(bodies[0].thinking).toEqual({ type: 'disabled' })
    // ...the retry drops exactly what the error named, and nothing else.
    expect(bodies[1].reasoning_effort).toBeUndefined()
    expect(bodies[1].thinking_budget).toBe(0)
    expect(bodies[1].thinking).toEqual({ type: 'disabled' })
    expect(bodies[1].chat_template_kwargs).toEqual({ enable_thinking: false })
    // What worked is remembered per direction: the next turn is pre-trimmed
    // to it.
    expect(bodies[2].reasoning_effort).toBeUndefined()
    expect(bodies[2].thinking_budget).toBe(0)
    expect(bodies[2].thinking).toEqual({ type: 'disabled' })
    expect(vi.mocked(net.fetch)).toHaveBeenCalledTimes(3)
  })

  // The stages escalate only as they fail: after the named strip is refused
  // too, the hazardous keys go, and only then everything the turn carried.
  it('drops the whole bundle only after the narrower strips fail too', async () => {
    wireDeps()
    vi.mocked(net.fetch)
      .mockResolvedValueOnce(jsonResponse({ error: 'reasoning_effort is not supported' }, 400))
      .mockResolvedValueOnce(jsonResponse({ error: 'thinking is not supported' }, 400))
      .mockResolvedValueOnce(jsonResponse({ error: 'invalid request parameters' }, 400))
      .mockResolvedValueOnce(jsonResponse(completionBody('hi')))
      .mockResolvedValueOnce(jsonResponse(completionBody('hi')))
    const bundleConfig = () =>
      localConfig({
        backend: 'cloud',
        modelId: 'Qwen3.6-35B-A3B-FP8',
        readiness: undefined,
        cloud: {
          providerId: 'gateway',
          upstreamBaseUrl: 'https://gateway.example.com',
          authStyle: 'bearer',
        },
        cloudReasoning: false,
        cloudThinkingOff: { kind: 'toggles', toggles: {} },
      })

    await generate(createMainChatModel(bundleConfig() as never))
    await generate(createMainChatModel(bundleConfig() as never))

    const bodies = vi
      .mocked(net.fetch)
      .mock.calls.map(
        (call) => JSON.parse((call[1] as RequestInit).body as string) as Record<string, unknown>,
      )
    // The named strip kept the hazards; the hazardous strip kept the disables.
    expect(bodies[1].thinking_budget).toBe(0)
    expect(bodies[2].thinking).toEqual({ type: 'disabled' })
    expect(bodies[2].thinking_budget).toBeUndefined()
    // The third strip removed everything; it is what the next turn is sent as.
    expect(bodies[3].thinking).toBeUndefined()
    expect(bodies[3].chat_template_kwargs).toBeUndefined()
    expect(bodies[3].enable_thinking).toBeUndefined()
    expect(bodies[4].thinking).toBeUndefined()
    expect(vi.mocked(net.fetch)).toHaveBeenCalledTimes(5)
  })

  // A rejection learned from a guess never silences the user's own word: the
  // Edit-Capabilities mechanism goes out untrimmed and fails visibly, which is
  // the point of a word.
  it('does not trim the user-chosen mechanism by a remembered rejection', async () => {
    wireDeps()
    vi.mocked(net.fetch)
      .mockResolvedValueOnce(jsonResponse({ error: 'Unknown parameter: thinking' }, 400))
      .mockResolvedValueOnce(jsonResponse(completionBody('hi')))
      .mockResolvedValueOnce(jsonResponse(completionBody('hi')))
    const config = (thinkingOff: Record<string, unknown> | undefined) =>
      localConfig({
        backend: 'cloud',
        modelId: 'glm-5.2',
        readiness: undefined,
        cloud: {
          providerId: 'gateway',
          upstreamBaseUrl: 'https://gateway.example.com',
          authStyle: 'bearer',
        },
        cloudReasoning: false,
        ...(thinkingOff ? { cloudThinkingOff: thinkingOff } : {}),
      })

    // A guessed turn is rejected, retried bare, and remembered as level 'all'.
    await generate(createMainChatModel(config(undefined) as never))
    // The same model with the user's word still sends that word in full.
    await generate(
      createMainChatModel(config({ kind: 'mechanism', mechanism: 'template' }) as never),
    )

    const bodies = vi
      .mocked(net.fetch)
      .mock.calls.map(
        (call) => JSON.parse((call[1] as RequestInit).body as string) as Record<string, unknown>,
      )
    expect(bodies[0].thinking).toEqual({ type: 'disabled' })
    expect(bodies[1].thinking).toBeUndefined()
    expect(bodies[2].thinking).toBeUndefined()
    expect(bodies[2].chat_template_kwargs).toEqual({ enable_thinking: false })
    expect(vi.mocked(net.fetch)).toHaveBeenCalledTimes(3)
  })

  // The user's explicit off-param is their own word, not our guess: it still
  // goes out and still fails visibly if the server disagrees with it.
  it('lets an explicit off-param fail visibly instead of silently retrying', async () => {
    wireDeps()
    vi.mocked(net.fetch).mockResolvedValue(
      jsonResponse({ error: 'Unknown parameter: chat_template_kwargs' }, 400),
    )
    const model = createMainChatModel(
      localConfig({
        backend: 'cloud',
        modelId: 'Qwen3.6-35B-A3B-FP8',
        readiness: undefined,
        cloud: {
          providerId: 'gateway',
          upstreamBaseUrl: 'https://gateway.example.com',
          authStyle: 'bearer',
        },
        cloudReasoning: false,
        cloudThinkingOff: { kind: 'mechanism', mechanism: 'template' },
      }) as never,
    )
    await expect(generate(model)).rejects.toThrow()
    expect(vi.mocked(net.fetch)).toHaveBeenCalledTimes(1)
  })

  // A DeepSeek resale reads its own `thinking` parameter, picked from the
  // model id — the z.ai/GLM id rule's twin, so "Automatic" needs no
  // Edit-Capabilities word here either.
  it('switches a gateway DeepSeek off automatically in its native parameter', async () => {
    wireDeps()
    vi.mocked(net.fetch).mockImplementation(async () => jsonResponse(completionBody('hi')))
    const brokerConfig = (extra: Record<string, unknown> = {}) =>
      localConfig({
        backend: 'cloud',
        modelId: 'deepseek-ai/DeepSeek-V4.1-Flash-1017',
        readiness: undefined,
        cloud: {
          providerId: 'broker',
          upstreamBaseUrl: 'https://api.trustedtokens.eu/v1',
          authStyle: 'bearer',
        },
        ...extra,
      })

    await generate(createMainChatModel(brokerConfig({ cloudReasoning: false }) as never))
    await generate(createMainChatModel(brokerConfig({ cloudReasoning: true }) as never))

    const bodies = vi
      .mocked(net.fetch)
      .mock.calls.map(
        (call) => JSON.parse((call[1] as RequestInit).body as string) as Record<string, unknown>,
      )
    expect(bodies[0].thinking).toEqual({ type: 'disabled' })
    expect(bodies[1].thinking).toEqual({ type: 'enabled' })
  })

  it('sends a local turn straight to the backend, even from a stale Home Agent config', async () => {
    wireDeps()
    const fetchMock = vi.fn(async () => jsonResponse(completionBody('hi'))) as FetchMock
    vi.stubGlobal('fetch', fetchMock)
    await generate(
      createMainChatModel(
        localConfig({ homeAgentUpstreamUrl: 'http://127.0.0.1:59000/v1' }) as never,
      ),
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toBe('http://127.0.0.1:39100/v1/chat/completions')
    const headers = new Headers((fetchMock.mock.calls[0][1] as RequestInit).headers)
    expect(headers.get('X-Upstream-Url')).toBeNull()
    expect(headers.get('X-AIPG-Auth')).toBeNull()
  })

  it('retries a transient restart signal until the route is mounted', async () => {
    wireDeps()
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: 'Invalid request URL' }, 400))
      .mockResolvedValueOnce(jsonResponse(completionBody('hi'))) as unknown as FetchMock
    vi.stubGlobal('fetch', fetchMock)
    await generate(createMainChatModel(localConfig() as never))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('relaunches the backend once and retries a thrown fetch', async () => {
    const { ensureBackendReadiness } = wireDeps()
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(jsonResponse(completionBody('hi'))) as unknown as FetchMock
    vi.stubGlobal('fetch', fetchMock)
    await generate(createMainChatModel(localConfig() as never))
    expect(ensureBackendReadiness).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not relaunch when the request was aborted', async () => {
    const { ensureBackendReadiness } = wireDeps()
    const fetchMock = vi
      .fn()
      .mockRejectedValue(new DOMException('aborted', 'AbortError')) as unknown as FetchMock
    vi.stubGlobal('fetch', fetchMock)
    await expect(
      (async () => {
        const model = createMainChatModel(localConfig() as never)
        const controller = new AbortController()
        controller.abort()
        await (model as unknown as LanguageModelV4).doGenerate({
          prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
          abortSignal: controller.signal,
        } as never)
      })(),
    ).rejects.toThrow()
    expect(ensureBackendReadiness).not.toHaveBeenCalled()
  })

  it('tracks the inference stream from dispatch until the body drains', async () => {
    wireDeps()
    const fetchMock = vi.fn(async () => jsonResponse(completionBody('hi'))) as FetchMock
    vi.stubGlobal('fetch', fetchMock)
    expect(chatInferenceStreamsActive()).toBe(0)
    const model = createMainChatModel(localConfig() as never)
    await generate(model)
    expect(chatInferenceStreamsActive()).toBe(0)
  })

  it('settles the stream counter when the body errors', async () => {
    wireDeps()
    const fetchMock = vi.fn(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.error(new Error('socket reset'))
            },
          }),
          { status: 200 },
        ),
    ) as FetchMock
    vi.stubGlobal('fetch', fetchMock)
    const model = createMainChatModel(localConfig() as never)
    await expect(generate(model)).rejects.toThrow()
    expect(chatInferenceStreamsActive()).toBe(0)
  })

  it('extracts cloud <think> reasoning into a reasoning part', async () => {
    wireDeps()
    vi.mocked(net.fetch).mockResolvedValue(
      jsonResponse(completionBody('<think>plan first</think>Hello')),
    )
    const model = createMainChatModel(
      localConfig({
        backend: 'cloud',
        modelId: 'gpt-test',
        extractReasoning: true,
        readiness: undefined,
        cloud: {
          providerId: 'openai',
          upstreamBaseUrl: 'https://api.openai.com',
          authStyle: 'bearer',
        },
      }) as never,
    )
    const result = (await generate(model)) as {
      content: Array<{ type: string; text?: string }>
    }
    const types = result.content.map((part) => part.type)
    expect(types).toContain('reasoning')
    const reasoning = result.content.find((part) => part.type === 'reasoning')
    expect(reasoning?.text).toContain('plan first')
    const text = result.content.find((part) => part.type === 'text')
    expect(text?.text).toBe('Hello')
  })

  it('fetches the provider directly with the stored key', async () => {
    const { readCloudProviderKey } = wireDeps()
    vi.mocked(net.fetch).mockResolvedValue(jsonResponse(completionBody('hi')))
    await generate(
      createMainChatModel(
        localConfig({
          backend: 'cloud',
          modelId: 'gpt-test',
          readiness: undefined,
          cloud: {
            providerId: 'openai',
            upstreamBaseUrl: 'https://api.openai.com',
            authStyle: 'bearer',
          },
        }) as never,
      ),
    )
    expect(readCloudProviderKey).toHaveBeenCalledWith('openai')
    const [target, init] = vi.mocked(net.fetch).mock.calls[0]
    expect(String(target)).toBe('https://api.openai.com/v1/chat/completions')
    const headers = new Headers(init?.headers)
    expect(headers.get('authorization')).toBe('Bearer sk-secret')
    expect(headers.get('X-AIPG-Auth')).toBeNull()
    expect(headers.get('X-Cloud-Provider')).toBeNull()
    expect(headers.get('X-Cloud-Upstream')).toBeNull()
    expect(headers.get('X-Cloud-Auth-Style')).toBeNull()
    expect(init?.redirect).toBe('error')
  })
})
