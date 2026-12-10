import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ net: { fetch: vi.fn() } }))

vi.mock('../../observability/logger.ts', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { observeAgentCloudRecovery, resetAgentCloudRecoveryForTest } =
  await import('../../agent/piCloudRecovery')
const {
  cloudThinkingCacheKey,
  cloudThinkingStripsFor,
  rememberCloudThinkingStrips,
  resetCloudRejectionMemoryForTest,
} = await import('../../chat/cloudRejectionMemory')
const { onKernelEvent } = await import('../../kernel/kernelBus')

// The agent share of the staged thinking-parameter retry: a global fetch
// wrapper pointed at the registered cloud endpoint. Pi has no retry hook, so
// this is where an agent turn trims what a server already rejected, recovers a
// 400 by stripping the offending keys, and reports what it learned through the
// kernel event the renderer writes the Edit-Capabilities record from.

const API_BASE = 'https://gateway.example.com/v1'
const URL = `${API_BASE}/chat/completions`

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

function fetchCalls(): Array<{ url: unknown; body: Record<string, unknown> }> {
  return fetchMock.mock.calls.map(([url, init]) => ({
    url,
    body: JSON.parse((init as RequestInit).body as string) as Record<string, unknown>,
  }))
}

const fetchMock = vi.fn<(input: unknown, init?: RequestInit) => Promise<Response>>()

function observe(wordOff = false): void {
  observeAgentCloudRecovery(() => ({
    apiBase: API_BASE,
    providerId: 'gateway',
    modelId: 'zai-org/GLM-5.3-Flash',
    wordOff,
  }))
}

beforeEach(() => {
  resetCloudRejectionMemoryForTest()
  resetAgentCloudRecoveryForTest()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  observe()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('piCloudRecovery fetch wrapper', () => {
  it('trims what this server already rejected, per direction, before the request', async () => {
    rememberCloudThinkingStrips(cloudThinkingCacheKey('gateway', 'zai-org/GLM-5.3-Flash'), 'off', [
      'thinking',
      'reasoning',
    ])
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }))

    await globalThis.fetch(URL, {
      method: 'POST',
      body: JSON.stringify({
        model: 'zai-org/GLM-5.3-Flash',
        thinking: { type: 'disabled' },
        reasoning: { enabled: false },
        chat_template_kwargs: { enable_thinking: false },
      }),
    })

    const [call] = fetchCalls()
    expect(call.body.thinking).toBeUndefined()
    expect(call.body.reasoning).toBeUndefined()
    expect(call.body.chat_template_kwargs).toEqual({ enable_thinking: false })
  })

  it('leaves the ask direction alone when only the off was rejected', async () => {
    rememberCloudThinkingStrips(cloudThinkingCacheKey('gateway', 'zai-org/GLM-5.3-Flash'), 'off', [
      'thinking',
    ])
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }))

    await globalThis.fetch(URL, {
      method: 'POST',
      body: JSON.stringify({ model: 'x', thinking: { type: 'enabled' } }),
    })

    expect(fetchCalls()[0].body.thinking).toEqual({ type: 'enabled' })
  })

  it('recovers a 400 by stripping the keys the error names, and reports it', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: 'unknown parameter: thinking' }, 400))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
    const learned: unknown[] = []
    const unsubscribe = onKernelEvent((event) => {
      if (event.type === 'cloud-thinking-learned') learned.push(event)
    })

    const response = await globalThis.fetch(URL, {
      method: 'POST',
      body: JSON.stringify({
        model: 'x',
        thinking: { type: 'disabled' },
        chat_template_kwargs: { enable_thinking: false },
      }),
    })

    expect(response.ok).toBe(true)
    const calls = fetchCalls()
    expect(calls[0].body.thinking).toEqual({ type: 'disabled' })
    expect(calls[1].body.thinking).toBeUndefined()
    expect(calls[1].body.chat_template_kwargs).toEqual({ enable_thinking: false })
    // The same-run cache carries the lesson for the turn's later requests.
    expect(
      cloudThinkingStripsFor(cloudThinkingCacheKey('gateway', 'zai-org/GLM-5.3-Flash'), 'off'),
    ).toEqual(['thinking'])
    expect(learned).toEqual([
      expect.objectContaining({
        type: 'cloud-thinking-learned',
        providerId: 'gateway',
        modelId: 'zai-org/GLM-5.3-Flash',
        direction: 'off',
        strippedKeys: ['thinking'],
        allStripped: false,
      }),
    ])
    unsubscribe()
  })

  it('reports nothing learned when even the bare body fails', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: 'extra fields are not permitted' }, 400))
    const learned: unknown[] = []
    const unsubscribe = onKernelEvent((event) => {
      if (event.type === 'cloud-thinking-learned') learned.push(event)
    })

    const response = await globalThis.fetch(URL, {
      method: 'POST',
      body: JSON.stringify({ model: 'x', thinking: { type: 'disabled' } }),
    })

    expect(response.status).toBe(400)
    expect(learned).toEqual([
      expect.objectContaining({
        type: 'cloud-thinking-learned',
        providerId: 'gateway',
        modelId: 'zai-org/GLM-5.3-Flash',
        direction: 'off',
        strippedKeys: ['thinking'],
        allStripped: true,
        unresolved: true,
      }),
    ])
    unsubscribe()
  })

  it('passes the user-chosen off word through untrimmed and unretried', async () => {
    rememberCloudThinkingStrips(cloudThinkingCacheKey('gateway', 'zai-org/GLM-5.3-Flash'), 'off', [
      'thinking',
    ])
    fetchMock.mockResolvedValue(jsonResponse({ error: 'unknown parameter: thinking' }, 400))
    resetAgentCloudRecoveryForTest()
    vi.stubGlobal('fetch', fetchMock)
    observe(true)

    const response = await globalThis.fetch(URL, {
      method: 'POST',
      body: JSON.stringify({ model: 'x', thinking: { type: 'disabled' } }),
    })

    expect(response.status).toBe(400)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchCalls()[0].body.thinking).toEqual({ type: 'disabled' })
  })

  it('lets requests that are not about the thinking switch pass through', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }))

    await globalThis.fetch(URL, {
      method: 'POST',
      body: JSON.stringify({ model: 'x', messages: [] }),
    })

    expect(fetchCalls()[0].body).toEqual({ model: 'x', messages: [] })
  })

  it('does not touch a request outside the registered endpoint', async () => {
    rememberCloudThinkingStrips(cloudThinkingCacheKey('gateway', 'zai-org/GLM-5.3-Flash'), 'off', [
      'thinking',
    ])
    fetchMock.mockResolvedValue(jsonResponse({ ok: true }))

    await globalThis.fetch('http://127.0.0.1:39000/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'x', thinking: { type: 'disabled' } }),
    })

    expect(fetchCalls()[0].body.thinking).toEqual({ type: 'disabled' })
  })
})
