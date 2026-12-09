import { describe, expect, it, vi } from 'vitest'
import { registerAgentModeIpc } from '@/assets/js/store/agentModeIpc'
import { buildTurnConfig, createAgentTurnRuntimes } from '@/assets/js/store/agentModeTurn'
import type { ToolsForTurn } from '@/lib/storedSessionInference'
import type { MediaToolSettings } from '@/lib/mediaToolSettings'
import type { AgentTurnSnapshot } from '@/types/kernelEvents'

const chatResume = vi.hoisted(() => {
  const state: { resolve: (() => void) | null; promise: Promise<void> } = {
    resolve: null,
    promise: Promise.resolve(),
  }
  return {
    hold() {
      state.promise = new Promise<void>((resolve) => {
        state.resolve = resolve
      })
    },
    release() {
      state.resolve?.()
      state.resolve = null
    },
    get promise() {
      return state.promise
    },
  }
})

const toolSpecsMock = vi.hoisted(() => vi.fn((..._args: unknown[]): unknown[] => []))
vi.mock('@/assets/js/tools/agentBridge', () => ({
  getAgentToolSpecs: (...args: unknown[]) => toolSpecsMock(...args),
}))

const serializeInnerMock = vi.hoisted(() => vi.fn((..._args: unknown[]) => undefined))
vi.mock('@/assets/js/agents/mediaAgent', () => ({
  serializeMediaAgentInner: (...args: unknown[]) => serializeInnerMock(...args),
}))

vi.mock('@/assets/js/store/developerSettings', () => ({
  useDeveloperSettings: () => ({ keepModelsLoaded: false }),
}))

vi.mock('@/assets/js/store/agentModeIpc', () => ({
  registerAgentModeIpc: vi.fn(),
}))

vi.mock('@ai-sdk/vue', () => ({
  Chat: class {
    transport: { reconnectToStream: () => Promise<unknown> }
    constructor(options: { transport: { reconnectToStream: () => Promise<unknown> } }) {
      this.transport = options.transport
    }
    // Like the SDK, settles only once the resumed stream has been read to its end.
    async resumeStream() {
      await chatResume.promise
      const stream = (await this.transport.reconnectToStream()) as ReadableStream | null
      const reader = stream?.getReader()
      while (reader && !(await reader.read()).done) {
        // Drain.
      }
    }
  },
}))

function localInference(overrides: Record<string, unknown> = {}) {
  return {
    samplingRequestBody: {},
    temperature: 0.7,
    modelSupportsThinkingToggle: false,
    thinkingEnabled: false,
    thinkingActive: false,
    backend: 'llamaCPP',
    activeModel: 'Qwen3-9B',
    localBackendUrl: 'http://127.0.0.1:39000',
    modelSupportsVision: false,
    effectiveContextWindow: 32768,
    getCurrentDeviceId: () => 'GPU.0',
    getCurrentDeviceName: () => 'Intel Arc',
    contextSize: 8192,
    activeLlmModel: { llamaCppArgs: '--jinja' },
    readinessDeviceChoice: () => undefined,
    ...overrides,
  }
}

describe('buildTurnConfig media specialist', () => {
  const turn = (tools?: ToolsForTurn, capabilities: string[] = [], enableRequests?: boolean) =>
    buildTurnConfig({
      ...(enableRequests === undefined ? {} : { enableRequests }),
      sessionId: 'aipg-agent-1',
      workspaceDir: '/tmp/ws',
      presetName: 'Agent',
      instructions: 'Be helpful.',
      capabilities,
      unsandboxed: false,
      planningThinkingOnly: false,
      textInference: localInference() as never,
      cloudMode: {
        selectedProviderId: 'openai',
        activeProviderAuthStyle: 'bearer',
        capabilitiesFor: () => ({ reasoningAdvertised: false }),
      },
      tools,
    })

  it("builds a stored turn's specialist from that turn's own workflow settings", async () => {
    toolSpecsMock.mockReturnValueOnce([{ name: 'media' }])
    await turn({
      toolDelegationEnabled: true,
      builtinToolEnablement: { comfyUiImageEdit: false },
      builtinToolPresetEnablement: { 'Draft Image': false },
      builtinToolDefaultPresets: { 'comfyUI:image': 'HD Image' },
    })

    const settings = serializeInnerMock.mock.calls.at(-1)?.[0] as MediaToolSettings
    expect(settings.isWorkflowEnabled('Draft Image')).toBe(false)
    expect(settings.isWorkflowEnabled('HD Image')).toBe(true)
    expect(settings.isToolEnabled('comfyUiImageEdit')).toBe(false)
    expect(settings.defaultWorkflow('comfyUI:image', ['Pro Image', 'HD Image'])).toBe('HD Image')
  })

  it("builds a live turn's specialist from the window's settings", async () => {
    toolSpecsMock.mockReturnValueOnce([{ name: 'media' }])
    await turn()
    expect(serializeInnerMock).toHaveBeenLastCalledWith(undefined, { offerSwitchedOff: true })
  })

  it('offers nothing switched off when nobody can answer an Enable Request', async () => {
    toolSpecsMock.mockReturnValueOnce([{ name: 'media' }])
    await turn(undefined, ['media'], false)

    expect(toolSpecsMock).toHaveBeenLastCalledWith(undefined, undefined, {
      offerSwitchedOff: false,
    })
    expect(serializeInnerMock).toHaveBeenLastCalledWith(undefined, { offerSwitchedOff: false })
  })

  it.each(['game-studio', 'game-studio-quick'])(
    'offers a session %s shapes nothing switched off',
    async (shaper) => {
      toolSpecsMock.mockReturnValueOnce([{ name: 'media' }])
      await turn(undefined, [shaper, 'media'])

      expect(toolSpecsMock).toHaveBeenLastCalledWith(undefined, undefined, {
        offerSwitchedOff: false,
      })
      expect(serializeInnerMock).toHaveBeenLastCalledWith(undefined, { offerSwitchedOff: false })
    },
  )
})

describe('buildTurnConfig readiness (step 15)', () => {
  it('ships local backend load facts so main can occupy and load', async () => {
    const config = await buildTurnConfig({
      sessionId: 'aipg-agent-1',
      workspaceDir: '/tmp/ws',
      presetName: 'Agent',
      instructions: 'Be helpful.',
      capabilities: [],
      unsandboxed: false,
      planningThinkingOnly: false,
      textInference: localInference() as never,
      cloudMode: {
        selectedProviderId: 'openai',
        activeProviderAuthStyle: 'bearer',
        capabilitiesFor: () => ({ reasoningAdvertised: false }),
      },
    })
    expect(config.readiness).toEqual({
      serviceName: 'llamacpp-backend',
      llmModelName: 'Qwen3-9B',
      contextSize: 8192,
      modelArgs: '--jinja',
    })
  })

  it('tells main when the preset owns its prompt', async () => {
    const config = await buildTurnConfig({
      sessionId: 'aipg-agent-1',
      workspaceDir: '/tmp/ws',
      presetName: 'Assistant',
      instructions: 'Be helpful.',
      ownsPrompt: true,
      capabilities: [],
      unsandboxed: false,
      planningThinkingOnly: false,
      textInference: localInference() as never,
      cloudMode: {
        selectedProviderId: 'openai',
        activeProviderAuthStyle: 'bearer',
        capabilitiesFor: () => ({ reasoningAdvertised: false }),
      },
    })
    expect(config.ownsPrompt).toBe(true)
  })

  it('tells main to run a local turn on the Hermes harness', async () => {
    const turn = (harness?: 'pi' | 'hermes') =>
      buildTurnConfig({
        sessionId: 'aipg-agent-1',
        workspaceDir: '/tmp/ws',
        presetName: 'Assistant',
        instructions: '',
        harness,
        capabilities: ['media'],
        unsandboxed: false,
        planningThinkingOnly: false,
        textInference: localInference() as never,
        cloudMode: {
          selectedProviderId: 'openai',
          activeProviderAuthStyle: 'bearer',
          capabilitiesFor: () => ({ reasoningAdvertised: false }),
        },
      })
    expect((await turn('hermes')).harness).toBe('hermes')
    expect((await turn()).harness).toBeUndefined()
  })

  it('gives a Hermes turn on llama.cpp at least a 64k window, within the model', async () => {
    const turn = (harness: 'pi' | 'hermes', maxContextSizeFromModel?: number) =>
      buildTurnConfig({
        sessionId: 'aipg-agent-1',
        workspaceDir: '/tmp/ws',
        presetName: 'Assistant',
        instructions: '',
        harness,
        capabilities: [],
        unsandboxed: false,
        planningThinkingOnly: false,
        textInference: localInference({
          contextSize: 32768,
          maxContextSizeFromModel,
        }) as never,
        cloudMode: {
          selectedProviderId: 'openai',
          activeProviderAuthStyle: 'bearer',
          capabilitiesFor: () => ({ reasoningAdvertised: false }),
        },
      })
    const hermes = await turn('hermes', 262144)
    expect(hermes.readiness?.contextSize).toBe(64000)
    expect(hermes.modelConfig.contextWindow).toBe(64000)
    expect((await turn('hermes', 40960)).readiness?.contextSize).toBe(40960)
    expect((await turn('pi', 262144)).readiness?.contextSize).toBe(32768)
  })

  it('tells main what the local model can be given, an unverified one still granted tools', async () => {
    const turn = (activeLlmModel: Record<string, unknown>) =>
      buildTurnConfig({
        sessionId: 'aipg-agent-1',
        workspaceDir: '/tmp/ws',
        presetName: 'Assistant',
        instructions: 'Be helpful.',
        capabilities: [],
        unsandboxed: false,
        planningThinkingOnly: false,
        textInference: localInference({ activeLlmModel }) as never,
        cloudMode: {
          selectedProviderId: 'openai',
          activeProviderAuthStyle: 'bearer',
          capabilitiesFor: () => ({ reasoningAdvertised: false }),
        },
      })
    const tagged = await turn({ supportsToolCalling: true, supportsAgentic: false })
    expect(tagged.modelConfig).toMatchObject({ supportsToolCalling: true, supportsAgentic: false })
    const untagged = await turn({})
    expect(untagged.modelConfig).toMatchObject({
      supportsToolCalling: false,
      // Unknown agentic is offered as unverified, not withheld.
      supportsAgentic: true,
    })
  })

  it('warns once per session and model about an unverified-agentic model', async () => {
    const notified: string[] = []
    const turn = (sessionId: string, activeLlmModel: Record<string, unknown>) =>
      buildTurnConfig({
        sessionId,
        workspaceDir: '/tmp/ws',
        presetName: 'Assistant',
        instructions: 'Be helpful.',
        capabilities: [],
        unsandboxed: false,
        planningThinkingOnly: false,
        textInference: localInference({ activeLlmModel }) as never,
        cloudMode: {
          selectedProviderId: 'openai',
          activeProviderAuthStyle: 'bearer',
          capabilitiesFor: () => ({ reasoningAdvertised: false }),
        },
        notifyUnverifiedAgentic: (model) => notified.push(model),
      })
    await turn('aipg-agent-warn-1', {})
    await turn('aipg-agent-warn-1', {})
    await turn('aipg-agent-warn-2', {})
    await turn('aipg-agent-warn-2', { supportsAgentic: true })
    expect(notified).toEqual(['Qwen3-9B', 'Qwen3-9B'])
  })

  it("sends Assistant's max tokens, and its temperature to a cloud model too", async () => {
    const turn = (overrides: Record<string, unknown>, userSampling: boolean) =>
      buildTurnConfig({
        sessionId: 'aipg-agent-1',
        workspaceDir: '/tmp/ws',
        presetName: 'Assistant',
        instructions: 'Be helpful.',
        capabilities: [],
        unsandboxed: false,
        planningThinkingOnly: false,
        userSampling,
        textInference: localInference({
          temperature: 0.4,
          effectiveMaxTokens: 640,
          ...overrides,
        }) as never,
        cloudMode: {
          selectedProviderId: 'openai',
          activeProviderBaseUrl: 'https://api.example.test',
          activeProviderAuthStyle: 'bearer',
          capabilitiesFor: () => ({ reasoningAdvertised: false }),
        },
      })
    const cloud = { backend: 'cloud', activeModel: 'gpt-test', localBackendUrl: null }

    expect((await turn({}, true)).modelConfig).toMatchObject({
      maxOutputTokens: 640,
      samplingParams: { temperature: 0.4 },
    })
    expect((await turn(cloud, true)).modelConfig).toMatchObject({
      temperature: 0.4,
      maxOutputTokens: 640,
    })
    expect((await turn({}, false)).modelConfig).not.toHaveProperty('maxOutputTokens')
    const gameCloud = (await turn(cloud, false)).modelConfig
    expect(gameCloud).not.toHaveProperty('temperature')
    expect(gameCloud).not.toHaveProperty('maxOutputTokens')
  })

  // The user's thinking toggle crosses to main as `reasoningEnabled`; an
  // absent field (a session stored before the toggle) falls back to the
  // provider's own word in piCloudReasoning.
  it("ships the user's cloud thinking toggle on the model config", async () => {
    const turn = (cloudReasoningActive: boolean, modelSupportsCloudReasoning = true) =>
      buildTurnConfig({
        sessionId: 'aipg-agent-1',
        workspaceDir: '/tmp/ws',
        presetName: 'Assistant',
        instructions: 'Be helpful.',
        capabilities: [],
        unsandboxed: false,
        planningThinkingOnly: false,
        textInference: localInference({
          backend: 'cloud',
          activeModel: 'gpt-test',
          localBackendUrl: null,
          cloudReasoningActive,
          modelSupportsCloudReasoning,
        }) as never,
        cloudMode: {
          selectedProviderId: 'openai',
          activeProviderBaseUrl: 'https://api.example.test',
          activeProviderAuthStyle: 'bearer',
          capabilitiesFor: () => ({ reasoningAdvertised: false }),
        },
      })
    expect((await turn(true)).modelConfig).toMatchObject({
      reasoningEnabled: true,
      reasoningCapable: true,
    })
    // Off is distinguishable from not-capable: the off turn still names the
    // gate, so main can send the dialect's explicit disable.
    expect((await turn(false)).modelConfig).toMatchObject({
      reasoningEnabled: false,
      reasoningCapable: true,
    })
    expect((await turn(false, false)).modelConfig).toMatchObject({ reasoningCapable: false })
  })

  // The resolved off-selection: a custom gateway reads none of the auto
  // dialects, so the model's own word (or the provider's checkbox bundle) has
  // to cross to main for piCloudReasoning's off body.
  it('ships the resolved thinking-off selection on the cloud model config', async () => {
    const turn = (cloudThinkingOff?: { kind: 'mechanism'; mechanism: string }) =>
      buildTurnConfig({
        sessionId: 'aipg-agent-1',
        workspaceDir: '/tmp/ws',
        presetName: 'Assistant',
        instructions: 'Be helpful.',
        capabilities: [],
        unsandboxed: false,
        planningThinkingOnly: false,
        textInference: localInference({
          backend: 'cloud',
          activeModel: 'Qwen3.6-35B-A3B-FP8',
          localBackendUrl: null,
          cloudReasoningActive: false,
          modelSupportsCloudReasoning: true,
          ...(cloudThinkingOff ? { cloudThinkingOff } : {}),
        }) as never,
        cloudMode: {
          selectedProviderId: 'gateway',
          activeProviderBaseUrl: 'https://gateway.example.test',
          activeProviderAuthStyle: 'bearer',
          capabilitiesFor: () => ({ reasoningAdvertised: false }),
        },
      })
    expect((await turn({ kind: 'mechanism', mechanism: 'template' })).modelConfig).toMatchObject({
      reasoningEnabled: false,
      reasoningCapable: true,
      thinkingOff: { kind: 'mechanism', mechanism: 'template' },
    })
    // Absent selection stays absent: main falls back to the auto dialect.
    expect((await turn()).modelConfig).not.toHaveProperty('thinkingOff')
  })

  it('names the Session the turn belongs to, so main files its History Entry there', async () => {
    const config = await buildTurnConfig({
      sessionId: 'aipg-agent-1',
      sessionRef: 'session-1',
      workspaceDir: '/games/plum',
      presetName: 'Game Agent',
      instructions: '',
      capabilities: [],
      unsandboxed: false,
      planningThinkingOnly: false,
      textInference: localInference() as never,
      cloudMode: {
        selectedProviderId: 'openai',
        activeProviderAuthStyle: 'bearer',
        capabilitiesFor: () => ({ reasoningAdvertised: false }),
      },
    })
    expect(config.sessionRef).toBe('session-1')
  })

  it('omits readiness when no local model is selected', async () => {
    const config = await buildTurnConfig({
      sessionId: 'aipg-agent-1',
      workspaceDir: '/tmp/ws',
      presetName: 'Agent',
      instructions: '',
      capabilities: [],
      unsandboxed: false,
      planningThinkingOnly: false,
      textInference: localInference({ activeModel: null }) as never,
      cloudMode: {
        selectedProviderId: 'openai',
        activeProviderAuthStyle: 'bearer',
        capabilitiesFor: () => ({ reasoningAdvertised: false }),
      },
    })
    expect(config.readiness).toBeUndefined()
  })

  it('does not ship readiness for a cloud turn', async () => {
    const config = await buildTurnConfig({
      sessionId: 'aipg-agent-1',
      workspaceDir: '/tmp/ws',
      presetName: 'Agent',
      instructions: '',
      capabilities: [],
      unsandboxed: false,
      planningThinkingOnly: false,
      textInference: localInference({
        backend: 'cloud',
        activeModel: 'gpt-test',
        localBackendUrl: null,
      }) as never,
      cloudMode: {
        activeProviderBaseUrl: 'https://api.openai.com',
        selectedProviderId: 'openai',
        activeProviderAuthStyle: 'bearer',
        capabilitiesFor: () => ({ reasoningAdvertised: false }),
      },
    })
    expect(config.modelConfig.source).toBe('cloud')
    expect(config.readiness).toBeUndefined()
  })

  it('starts the embedding server with the LLM when rag is on and the model is downloaded', async () => {
    const config = await buildTurnConfig({
      sessionId: 'aipg-agent-1',
      workspaceDir: '/tmp/ws',
      presetName: 'Agent',
      instructions: '',
      capabilities: ['rag'],
      unsandboxed: false,
      planningThinkingOnly: false,
      textInference: localInference({
        embeddingBackend: 'llamaCPP',
        activeEmbeddingModel: 'bge-small',
        llmEmbeddingModels: [{ name: 'bge-small', type: 'llamaCPP', downloaded: true }],
      }) as never,
      cloudMode: {
        selectedProviderId: 'openai',
        activeProviderAuthStyle: 'bearer',
        capabilitiesFor: () => ({ reasoningAdvertised: false }),
      },
    })
    expect(config.readiness?.embeddingModelName).toBe('bge-small')
  })

  it('leaves the embedding server for the tool when the model is not on disk', async () => {
    const config = await buildTurnConfig({
      sessionId: 'aipg-agent-1',
      workspaceDir: '/tmp/ws',
      presetName: 'Agent',
      instructions: '',
      capabilities: ['rag'],
      unsandboxed: false,
      planningThinkingOnly: false,
      textInference: localInference({
        embeddingBackend: 'llamaCPP',
        activeEmbeddingModel: 'bge-small',
        llmEmbeddingModels: [{ name: 'bge-small', type: 'llamaCPP', downloaded: false }],
      }) as never,
      cloudMode: {
        selectedProviderId: 'openai',
        activeProviderAuthStyle: 'bearer',
        capabilitiesFor: () => ({ reasoningAdvertised: false }),
      },
    })
    expect(config.readiness?.embeddingModelName).toBeUndefined()
  })

  it('does not start an embedding server when rag is off', async () => {
    const config = await buildTurnConfig({
      sessionId: 'aipg-agent-1',
      workspaceDir: '/tmp/ws',
      presetName: 'Agent',
      instructions: '',
      capabilities: ['media'],
      unsandboxed: false,
      planningThinkingOnly: false,
      textInference: localInference({
        embeddingBackend: 'llamaCPP',
        activeEmbeddingModel: 'bge-small',
        llmEmbeddingModels: [{ name: 'bge-small', type: 'llamaCPP', downloaded: true }],
      }) as never,
      cloudMode: {
        selectedProviderId: 'openai',
        activeProviderAuthStyle: 'bearer',
        capabilitiesFor: () => ({ reasoningAdvertised: false }),
      },
    })
    expect(config.readiness?.embeddingModelName).toBeUndefined()
  })
})

function snapshotOf(turns: AgentTurnSnapshot[]) {
  return {
    scope: { kind: 'global' as const },
    sequence: 1,
    state: {
      services: [],
      agentTurns: turns,
      activeArtifactRun: null,
      chatTurns: [],
      activities: [],
      inferenceProfile: null,
    },
  }
}

function freshRuntimes() {
  const runtimes = createAgentTurnRuntimes({
    errors: { report: vi.fn() },
    buildTurnConfig: async () => ({}) as never,
  })
  const handlers = vi.mocked(registerAgentModeIpc).mock.calls.at(-1)?.[0]
  if (!handlers) throw new Error('expected registerAgentModeIpc')
  return { runtimes, handlers }
}

describe('pendingResume tool progress', () => {
  it('buffers onToolProgress onto the snapshot until reconnect adopts it', async () => {
    chatResume.hold()
    const { runtimes, handlers } = freshRuntimes()

    const turn: AgentTurnSnapshot = {
      sessionId: 'aipg-agent-1',
      turnId: 'turn-1',
      state: 'running',
      chunks: [],
      toolProgress: { 'call-1': 'start' },
      toolImages: {},
    }
    handlers.onSnapshot(snapshotOf([turn]))
    handlers.onToolProgress({
      sessionId: 'aipg-agent-1',
      turnId: 'turn-1',
      toolCallId: 'call-1',
      toolName: 'browser',
      text: 'halfway',
    })
    const runtime = runtimes.runtimeOf('aipg-agent-1')!
    expect(runtime.toolProgress.value).toEqual({})

    chatResume.release()
    await vi.waitFor(() => expect(runtime.toolProgress.value).toEqual({ 'call-1': 'halfway' }))
  })
})

describe('routing kernel events by session', () => {
  const turnOf = (sessionId: string, turnId: string): AgentTurnSnapshot => ({
    sessionId,
    turnId,
    state: 'running',
    chunks: [],
    toolProgress: {},
    toolImages: {},
  })

  it('adopts every open turn into its own session runtime', async () => {
    chatResume.hold()
    const { runtimes, handlers } = freshRuntimes()
    handlers.onSnapshot(snapshotOf([turnOf('session-a', 'turn-a'), turnOf('session-b', 'turn-b')]))
    chatResume.release()

    const a = runtimes.runtimeOf('session-a')!
    const b = runtimes.runtimeOf('session-b')!
    await vi.waitFor(() => expect(a.processing.value && b.processing.value).toBe(true))

    handlers.onToolProgress({
      sessionId: 'session-b',
      turnId: 'turn-b',
      toolCallId: 'call-1',
      toolName: 'bash',
      text: 'only B',
    })
    handlers.onToolImage({
      sessionId: 'session-a',
      turnId: 'turn-a',
      toolCallId: 'call-2',
      dataUri: 'data:image/png;base64,',
      label: 'only A',
    })

    expect(b.toolProgress.value).toEqual({ 'call-1': 'only B' })
    expect(a.toolProgress.value).toEqual({})
    expect(a.toolImages.value['call-2']).toHaveLength(1)
    expect(b.toolImages.value).toEqual({})
  })

  it('ignores events whose session id does not own the turn', async () => {
    chatResume.hold()
    const { runtimes, handlers } = freshRuntimes()
    handlers.onSnapshot(snapshotOf([turnOf('session-a', 'turn-a')]))
    chatResume.release()
    const a = runtimes.runtimeOf('session-a')!
    await vi.waitFor(() => expect(a.processing.value).toBe(true))

    handlers.onToolProgress({
      sessionId: 'session-z',
      turnId: 'turn-a',
      toolCallId: 'call-1',
      toolName: 'bash',
      text: 'stray',
    })

    expect(a.toolProgress.value).toEqual({})
    expect(runtimes.runtimeOf('session-z')).toBeUndefined()
  })

  it('hands store tools the session that called them', async () => {
    const offer = vi.fn(async () => ({ accepted: true }))
    const submitToolResult = vi.fn(async () => {})
    globalThis.window = {
      electronAPI: { agentMode: { submitToolResult } },
    } as unknown as Window & typeof globalThis
    createAgentTurnRuntimes({
      errors: { report: vi.fn() },
      buildTurnConfig: async () => ({}) as never,
      storeTools: { offerGameAgent: offer },
    })
    const handlers = vi.mocked(registerAgentModeIpc).mock.calls.at(-1)![0]

    await handlers.onExecuteTool({
      requestId: 'req-1',
      sessionId: 'session-b',
      toolCallId: 'call-1',
      toolName: 'offerGameAgent',
      input: { reason: 'boss' },
    })

    expect(offer).toHaveBeenCalledWith({ reason: 'boss' }, 'session-b')
    expect(submitToolResult).toHaveBeenCalledWith('req-1', { accepted: true })
  })
})
