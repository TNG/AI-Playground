import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { ChatPreset } from '@/assets/js/store/presets'
import type { AgentSessionSettings } from '@/types/agentSessionIpc'
import type { AgentModeTurnConfig, AgentToolExecuteRequest } from '@/types/agentIpc'
import type { KernelEvent, KernelSnapshot } from '@/types/kernelEvents'

// The background send path: a session can be created and sent a turn without being
// the Open Session, and such a turn runs on the session's stored Session Settings
// rather than on the live panel controls. A settled-turn hook reports how each
// session's turn ended.

const AGENT: ChatPreset = {
  type: 'chat',
  category: 'chat',
  name: 'Agent',
  backends: ['llamaCPP'],
  agentPreset: true,
  agentWorkspace: 'pick',
  systemPrompt: 'You are the agent.',
} as ChatPreset

const GAME_AGENT: ChatPreset = { ...AGENT, name: 'Game Agent', agentWorkspace: 'games' }

vi.mock('@/assets/js/speech/speechIO', () => ({
  synthesizeToolAvailable: () => true,
  transcriptionAvailable: () => true,
}))

vi.mock('@/assets/js/store/presets', () => ({
  usePresets: () => ({ presets: [AGENT, GAME_AGENT], activePresetWithVariant: AGENT }),
}))

vi.mock('@/assets/js/store/presetSwitching', () => ({
  usePresetSwitching: () => ({ switchPreset: vi.fn(async () => ({ success: true })) }),
}))

/** The live panel controls, and the stored-settings resolution the store asks for. */
const inference = vi.hoisted(() => {
  const base = {
    samplingRequestBody: {},
    temperature: 0.7,
    modelSupportsThinkingToggle: false,
    thinkingEnabled: false,
    thinkingActive: false,
    localBackendUrl: 'http://127.0.0.1:39100',
    modelSupportsVision: false,
    effectiveContextWindow: 8192,
    getCurrentDeviceId: () => '0',
    getCurrentDeviceName: () => 'Arc B580',
    readinessDeviceChoice: () => undefined,
    activeLlmModel: null,
    embeddingBackend: 'llamaCPP' as const,
  }
  const live = { ...base, backend: 'llamaCPP', activeModel: 'Live-9B', contextSize: 8192 }
  return {
    base,
    live,
    catalog: [] as { name: string; type: string }[],
  }
})

vi.mock('@/assets/js/store/textInference', () => ({
  useTextInference: () => ({
    ...inference.live,
    get activeModel() {
      return inference.live.activeModel
    },
    settingsPerPreset: {},
    readinessDeviceChoice: () => undefined,
    ensureReadyForInference: vi.fn(),
    bindSessionSettings: vi.fn(),
    loadSettingsForActivePreset: vi.fn(),
    get settingsAvailability() {
      return {
        models: inference.catalog,
        embeddingModels: [],
        services: [],
        cloudEnabled: false,
        cloudProviderIds: [],
        embeddingBackend: 'llamaCPP',
      }
    },
    inferenceForSettings: (_presetName: string, settings: AgentSessionSettings) => ({
      inference: {
        ...inference.base,
        backend: settings.backend ?? 'llamaCPP',
        activeModel: settings.model,
        contextSize: settings.contextSize,
      },
      cloud: {
        selectedProviderId: 'custom',
        activeProviderAuthStyle: 'bearer',
        capabilitiesFor: () => ({ reasoningAdvertised: false }),
      },
      tools: { toolDelegationEnabled: true, builtinToolEnablement: {} },
    }),
  }),
  backendToAipgBackendName: { llamaCPP: 'llama_cpp', openVINO: 'openvino' },
}))

vi.mock('@/assets/js/store/models', () => ({
  useModels: () => ({ checkModelAlreadyLoaded: vi.fn().mockResolvedValue([]) }),
}))

vi.mock('@/assets/js/store/cloudMode', () => ({
  useCloudMode: () => ({}),
  CLOUD_DEFAULT_MODEL: 'test-model',
}))

vi.mock('@/assets/js/store/developerSettings', () => ({
  useDeveloperSettings: () => ({ keepModelsLoaded: false }),
}))

vi.mock('@/assets/js/store/errors', () => ({ useErrors: () => ({ report: vi.fn() }) }))

vi.mock('@/assets/js/store/i18n', () => ({
  useI18N: () => ({
    langName: 'en-US',
    state: {
      AGENT_ENABLE_CAPABILITY_TITLE: 'Switch on {name}?',
      AGENT_ENABLE_REQUEST_SUMMARY: 'For this Session only.',
    },
  }),
}))

vi.mock('@/assets/js/toast', () => ({ show: vi.fn() }))

vi.mock('@/assets/js/tools/agentBridge', () => ({ getAgentToolSpecs: () => [] }))

const STORED: AgentSessionSettings = {
  backend: 'llamaCPP',
  model: 'Stored-27B',
  contextSize: 32768,
  planningThinkingOnly: false,
  capabilities: ['files', 'web'],
}

const openRecord = {
  id: 'session-open',
  workspaceDir: '/work/open',
  title: 'what I am doing',
  messages: [{ id: 'open-u1', role: 'user', parts: [{ type: 'text', text: 'what I am doing' }] }],
  createdAt: 1,
  updatedAt: 2,
  presetName: 'Agent',
  settings: { backend: 'llamaCPP', model: 'Live-9B' },
}

let pushKernelEvent: (event: KernelEvent) => void = () => {}
let executeTool: (request: AgentToolExecuteRequest) => Promise<void> = async () => {}
const submitToolResult = vi.fn(async (_requestId: string, _result: unknown, _error?: string) => {})
let seq = 10

/** The kernel snapshot a renderer boots from; tests swap in an in-flight turn. */
const EMPTY_SNAPSHOT: KernelSnapshot = {
  scope: { kind: 'global' },
  sequence: 5,
  state: {
    services: [],
    agentTurns: [],
    activeArtifactRun: null,
    chatTurns: [],
    activities: [],
    inferenceProfile: null,
  },
}

const getKernelSnapshot = vi.fn(async (): Promise<KernelSnapshot> => EMPTY_SNAPSHOT)

/** Faithful to main (electron/agent/harnessTurns.ts): a session with a turn in flight refuses deletions. */
const runningSessions = new Set<string>()

function pushEvent(payload: Record<string, unknown>): void {
  if (payload.type === 'agent-turn-done') runningSessions.delete(payload.sessionId as string)
  pushKernelEvent({ ...payload, scope: { kind: 'global' }, seq: ++seq } as KernelEvent)
}

const startTurn = vi.fn(async (_turnId: string, _prompt: string, _config: AgentModeTurnConfig) => ({
  success: true as boolean,
  error: undefined as string | undefined,
}))
const cancel = vi.fn(async (_sessionId: string, _turnId?: string) => {})
const saveSession = vi.fn(async (_record: Record<string, unknown>) => ({ success: true }))
const existsPath = vi.fn(async (dir: string) => dir !== '/missing')
const deleteTurns = vi.fn(async (request: { harnessSessionId: string }) =>
  runningSessions.has(request.harnessSessionId)
    ? { success: false, error: 'This session already has a turn in flight.' }
    : { success: true, unrestorable: [] },
)

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  seq = 10
  runningSessions.clear()
  inference.live.activeModel = 'Live-9B'
  inference.catalog = []
  startTurn.mockImplementation(
    async (_turnId: string, _prompt: string, config: AgentModeTurnConfig) => {
      runningSessions.add(config.sessionId)
      return { success: true, error: undefined }
    },
  )
  // clearAllMocks keeps implementations, so a test's in-flight snapshot must
  // not leak into the next one.
  getKernelSnapshot.mockImplementation(async () => EMPTY_SNAPSHOT)
  const storage = new Map<string, string>()
  const storageShim = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  }
  globalThis.localStorage = storageShim as unknown as Storage
  globalThis.sessionStorage = storageShim as unknown as Storage
  globalThis.window = {
    electronAPI: {
      onKernelEvent: vi.fn((listener: (event: KernelEvent) => void) => {
        pushKernelEvent = listener
        return () => {}
      }),
      getKernelSnapshot,
      existsPath,
      isFolderPath: vi.fn(async () => true),
      sessions: { missingWorkspace: vi.fn(async () => ({ success: true, missing: null })) },
      agentMode: {
        sessionDocuments: vi.fn(async () => []),
        startTurn,
        deleteTurns,
        cancel,
        saveSession,
        readSession: vi.fn(async (_id: string) => undefined),
        onExecuteTool: vi.fn((listener: typeof executeTool) => {
          executeTool = listener
          return () => {}
        }),
        submitToolResult,
        deleteSession: vi.fn(async () => ({ success: true })),
        bootstrapSessions: vi.fn(async () => ({
          status: 'ok',
          activeSessionId: 'session-open',
          sessions: [openRecord],
        })),
        migrateSessions: vi.fn(),
        saveActiveSessionId: vi.fn(async () => ({ success: true })),
        readWorkspaceState: vi.fn(async () => ({
          success: true,
          section: { workspaceDir: '/work/open', lastWorkspaceByKind: { pick: '/work/open' } },
        })),
        migrateWorkspaceState: vi.fn(async () => ({ success: true })),
        writeWorkspaceState: vi.fn(async () => ({ success: true })),
      },
      getLocaleSettings: vi.fn(async () => ({ languageOverride: null })),
      games: { read: vi.fn(async () => null), list: vi.fn(async () => []) },
    },
  } as unknown as Window & typeof globalThis
})

afterEach(async () => {
  vi.useRealTimers()
  registerRemoteTurnPort(null)
  const { unregisterAgentModeIpc } = await import('@/assets/js/store/agentModeIpc')
  unregisterAgentModeIpc()
})

const { useAgentMode, ENABLE_REQUEST_TIMEOUT_MS } = await import('@/assets/js/store/agentMode')
const { useSessions } = await import('@/assets/js/store/sessions')
const { useChatAware } = await import('@/assets/js/store/chatAware')
const { useConfirmations } = await import('@/assets/js/store/confirmations')
const { registerRemoteTurnPort, remoteTurnPort } =
  await import('@/assets/js/permissions/remoteTurnPort')

const REPLY_LANGUAGE = 'Use English as the default response language.'

async function readyStore() {
  const store = useAgentMode()
  await store.init()
  return store
}

function createTaskSession(
  store: Awaited<ReturnType<typeof readyStore>>,
  workspaceDir = '/work/task',
) {
  return store.createSession({
    workspaceDir,
    settings: { ...STORED },
    presetName: 'Agent',
    title: 'Nightly cleanup',
  })
}

const sentConfig = (call: number) => startTurn.mock.calls[call][2]

async function turnIdOf(call: number): Promise<string> {
  await vi.waitFor(() => expect(startTurn.mock.calls.length).toBeGreaterThan(call))
  return startTurn.mock.calls[call][0]
}

async function finishTurn(sessionId: string, call: number, reply = 'done'): Promise<void> {
  const turnId = await turnIdOf(call)
  for (const chunk of [
    { type: 'start' },
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: reply },
    { type: 'text-end', id: 't' },
    { type: 'finish' },
  ]) {
    pushEvent({ type: 'agent-chunk', sessionId, turnId, chunk })
  }
  pushEvent({ type: 'agent-turn-done', sessionId, turnId })
}

async function sentInstructions(call: number): Promise<string> {
  await turnIdOf(call)
  return sentConfig(call).instructions ?? ''
}

function recordOutcomes(store: Awaited<ReturnType<typeof readyStore>>) {
  const outcomes: Array<{ sessionId: string; outcome: unknown }> = []
  store.onTurnSettled((sessionId, outcome) => outcomes.push({ sessionId, outcome }))
  return outcomes
}

const lastSaved = (id: string) =>
  saveSession.mock.calls.map(([saved]) => saved).findLast((saved) => saved.id === id)

describe('creating a session in the background', () => {
  it('stores it in the history without opening it', async () => {
    const store = await readyStore()

    const id = createTaskSession(store)

    expect(store.openSessionId).toBe('session-open')
    expect(JSON.stringify(store.messages)).toContain('what I am doing')
    expect(store.sessions[id]).toMatchObject({
      workspaceDir: '/work/task',
      title: 'Nightly cleanup',
      presetName: 'Agent',
      settings: STORED,
      messages: [],
    })
    expect(lastSaved(id)).toMatchObject({ workspaceDir: '/work/task', title: 'Nightly cleanup' })
  })
})

describe('sending to a session that is not open', () => {
  it('runs on the session’s stored settings, not the live controls', async () => {
    const store = await readyStore()
    const outcomes = recordOutcomes(store)
    const id = createTaskSession(store)
    inference.live.activeModel = 'Changed-4B'

    const result = await store.sendToSession(id, 'tidy the folder')

    expect(result).toEqual({ ok: true })
    await turnIdOf(0)
    expect(startTurn.mock.calls[0][1]).toBe('tidy the folder')
    expect(sentConfig(0)).toMatchObject({
      sessionId: id,
      workspaceDir: '/work/task',
      presetName: 'Agent',
      capabilities: ['files', 'web'],
      modelConfig: { model: 'Stored-27B' },
      readiness: { llmModelName: 'Stored-27B', contextSize: 32768 },
    })
    expect(sentConfig(0).instructions).toContain('You are the agent.')
    expect(store.openSessionId).toBe('session-open')
    expect(store.processing).toBe(false)

    await finishTurn(id, 0)
    await vi.waitFor(() =>
      expect(outcomes).toEqual([{ sessionId: id, outcome: { kind: 'completed' } }]),
    )
    expect(lastSaved(id)).toMatchObject({ title: 'Nightly cleanup', settings: STORED })
    expect(JSON.stringify(lastSaved(id)?.messages)).toContain('tidy the folder')
  })

  it('sends the next prompt on the same settings after the first turn settled', async () => {
    const store = await readyStore()
    const outcomes = recordOutcomes(store)
    const id = createTaskSession(store)
    await store.sendToSession(id, 'step one')
    await finishTurn(id, 0)
    await vi.waitFor(() => expect(outcomes).toHaveLength(1))
    inference.live.activeModel = 'Changed-4B'

    await store.sendToSession(id, 'step two')
    await turnIdOf(1)

    expect(sentConfig(1).modelConfig).toMatchObject({ model: 'Stored-27B' })
    await finishTurn(id, 1)
    await vi.waitFor(() => expect(outcomes).toHaveLength(2))
    const sent = JSON.stringify(lastSaved(id)?.messages)
    expect(sent).toContain('step one')
    expect(sent).toContain('step two')
  })

  it('marks only the turn an Answer started with where the Answer came from', async () => {
    const store = await readyStore()
    const outcomes = recordOutcomes(store)
    const id = createTaskSession(store)
    const answer = { channel: 'telegram' as const, replyTo: '1300' }
    await store.sendToSession(id, 'try again', { useStoredSettings: true, answer })
    await turnIdOf(0)
    expect(sentConfig(0).answer).toEqual(answer)
    await finishTurn(id, 0)
    await vi.waitFor(() => expect(outcomes).toHaveLength(1))

    await store.sendToSession(id, 'next step')
    await turnIdOf(1)

    expect(sentConfig(1).answer).toBeUndefined()
  })

  it('refuses a session that already has a turn in flight', async () => {
    const store = await readyStore()
    const id = createTaskSession(store)
    await store.sendToSession(id, 'first')
    await turnIdOf(0)

    const result = await store.sendToSession(id, 'second')

    expect(result).toMatchObject({ ok: false, reason: 'busy' })
    expect(startTurn).toHaveBeenCalledTimes(1)
  })
})

describe('regenerating the latest turn', () => {
  it('sends its prompt again, rewinding past the harness turn it replaces', async () => {
    const store = await readyStore()
    const outcomes = recordOutcomes(store)
    const id = createTaskSession(store)
    await store.sendToSession(id, 'name a fruit')
    await finishTurn(id, 0, 'plum')
    await vi.waitFor(() => expect(outcomes).toHaveLength(1))
    const [prompt, answer] = lastSaved(id)?.messages as Array<{ id: string }>

    await store.regenerateTurn({
      harnessSessionId: id,
      promptId: prompt.id,
      messageIds: [prompt.id, answer.id],
      turnIds: ['h1'],
    })
    await turnIdOf(1)

    expect(startTurn.mock.calls[1][1]).toBe('name a fruit')
    expect(sentConfig(1)).toMatchObject({ sessionId: id, rewindTurnId: 'h1' })
    await finishTurn(id, 1, 'pear')
    await vi.waitFor(() => expect(outcomes).toHaveLength(2))
    const messages = JSON.stringify(lastSaved(id)?.messages)
    expect(messages.match(/name a fruit/g)).toHaveLength(1)
    expect(messages).toContain('pear')
    expect(messages).not.toContain('plum')
  })

  async function answeredInSession(store: Awaited<ReturnType<typeof readyStore>>) {
    const outcomes = recordOutcomes(store)
    const id = store.createSession({
      workspaceDir: '/work/task',
      sessionRef: 'session-1',
      settings: { ...STORED },
      presetName: 'Agent',
      title: 'Fruit',
    })
    await store.sendToSession(id, 'name a fruit')
    await finishTurn(id, 0, 'plum')
    await vi.waitFor(() => expect(outcomes).toHaveLength(1))
    const [prompt, answer] = lastSaved(id)?.messages as Array<{ id: string }>
    const ref = {
      harnessSessionId: id,
      promptId: prompt.id,
      messageIds: [prompt.id, answer.id],
      turnIds: ['h1'],
    }
    return { id, outcomes, answer, ref }
  }

  it('keeps the old answer when the turn fails before it rewound', async () => {
    const store = await readyStore()
    const sessionsStore = useSessions()
    const forgetSpy = vi.spyOn(sessionsStore, 'forgetTimelineMessages')
    const restoreSpy = vi.spyOn(sessionsStore, 'restoreForgottenTimelineMessages')
    const { id, outcomes, answer, ref } = await answeredInSession(store)

    await store.regenerateTurn(ref)
    // The replaced answers left the open timeline the moment the turn started.
    expect(forgetSpy).toHaveBeenCalledWith('session-1', [answer.id])
    const turnId = await turnIdOf(1)
    pushEvent({
      type: 'agent-chunk',
      sessionId: id,
      turnId,
      chunk: { type: 'error', errorText: 'The download was declined.' },
    })
    pushEvent({ type: 'agent-turn-done', sessionId: id, turnId })
    await vi.waitFor(() => expect(outcomes).toHaveLength(2))

    // Nothing streamed, so the premature forget was undone, not committed.
    expect(restoreSpy).toHaveBeenCalledWith('session-1')
    expect(deleteTurns).not.toHaveBeenCalled()
    expect(JSON.stringify(lastSaved(id)?.messages)).toContain('plum')
  })

  it('keeps the truncated view when the turn was rewound before it failed', async () => {
    const store = await readyStore()
    const sessionsStore = useSessions()
    const forgetSpy = vi.spyOn(sessionsStore, 'forgetTimelineMessages')
    const restoreSpy = vi.spyOn(sessionsStore, 'restoreForgottenTimelineMessages')
    const { id, outcomes, answer, ref } = await answeredInSession(store)

    await store.regenerateTurn(ref)
    // The replaced answers left the open timeline the moment the turn started.
    expect(forgetSpy).toHaveBeenCalledWith('session-1', [answer.id])
    const turnId = await turnIdOf(1)
    // Main announces the rewind before anything else can fail.
    pushEvent({
      type: 'agent-turn-rewound',
      sessionId: id,
      turnId,
      rewoundTurnId: ref.turnIds[0],
    })
    pushEvent({
      type: 'agent-chunk',
      sessionId: id,
      turnId,
      chunk: { type: 'error', errorText: 'The download was declined.' },
    })
    pushEvent({ type: 'agent-turn-done', sessionId: id, turnId })
    await vi.waitFor(() => expect(outcomes).toHaveLength(2))

    // The turn was rewound, so its answers are gone from what the model sees:
    // the failed re-run does not bring them back into the view, and the
    // renderer sends no delete of its own — main owns the file side.
    expect(restoreSpy).not.toHaveBeenCalled()
    expect(deleteTurns).not.toHaveBeenCalled()
    // The settle's snapshot is the one write left that could put them back:
    // it saves what the turn's own transcript holds, and that holds no plum.
    expect(JSON.stringify(lastSaved(id)?.messages)).not.toContain('plum')
  })

  it('sends no deletion of its own when a regenerate replaces an answer: main owns the file', async () => {
    const store = await readyStore()
    const sessionsStore = useSessions()
    const forgetSpy = vi.spyOn(sessionsStore, 'forgetTimelineMessages')
    const restoreSpy = vi.spyOn(sessionsStore, 'restoreForgottenTimelineMessages')
    const { id, outcomes, answer, ref } = await answeredInSession(store)

    await store.regenerateTurn(ref)
    // The replaced answers left the open timeline the moment the turn started.
    expect(forgetSpy).toHaveBeenCalledWith('session-1', [answer.id])
    expect(restoreSpy).not.toHaveBeenCalled()
    const turnId = await turnIdOf(1)
    // The new answer is streaming, and the view keeps the truncated state.
    for (const chunk of [
      { type: 'start' },
      { type: 'text-start', id: 't' },
      { type: 'text-delta', id: 't', delta: 'pear' },
      { type: 'text-end', id: 't' },
      { type: 'finish' },
    ]) {
      pushEvent({ type: 'agent-chunk', sessionId: id, turnId, chunk })
    }
    expect(deleteTurns).not.toHaveBeenCalled()
    expect(restoreSpy).not.toHaveBeenCalled()

    pushEvent({ type: 'agent-turn-done', sessionId: id, turnId })
    await vi.waitFor(() => expect(outcomes).toHaveLength(2))
    // The replaced answer is main's to take out of the Session's file when the
    // turn settles; the renderer sends no delete of its own, and nothing is
    // brought back into the view.
    expect(deleteTurns).not.toHaveBeenCalled()
    expect(restoreSpy).not.toHaveBeenCalled()
    expect(JSON.stringify(lastSaved(id)?.messages)).not.toContain('plum')
  })

  it('sends a plain prompt without a rewind', async () => {
    const store = await readyStore()
    const id = createTaskSession(store)

    await store.sendToSession(id, 'name a fruit')
    await turnIdOf(0)

    expect(sentConfig(0)).not.toHaveProperty('rewindTurnId')
  })
})

describe('a record another window stored mid-turn', () => {
  /** The readSession mock as the vi.fn the window shim installs. */
  const readSessionMock = () =>
    window.electronAPI.agentMode.readSession as unknown as ReturnType<typeof vi.fn>

  it('refreshes the panel copy but never the live transcript, whose copy is what gets saved', async () => {
    const store = await readyStore()
    const outcomes = recordOutcomes(store)
    const diskRecord = {
      id: 'session-open',
      workspaceDir: '/work/open',
      title: 'what I am doing',
      createdAt: 1,
      updatedAt: 99,
      presetName: 'Agent',
      settings: { backend: 'llamaCPP', model: 'Live-9B' },
      messages: [
        { id: 'open-u1', role: 'user', parts: [{ type: 'text', text: 'what I am doing' }] },
        {
          id: 'open-a1',
          role: 'assistant',
          parts: [{ type: 'text', text: 'the answer from disk' }],
          metadata: { harnessTurnId: 'h1' },
        },
      ],
    }

    await store.sendToSession('session-open', 'name a fruit')
    await turnIdOf(0)
    readSessionMock().mockResolvedValueOnce(diskRecord)
    pushEvent({ type: 'stored', kind: 'session', id: 'session-open' })

    // The panel's copy takes what the file holds; the live transcript does
    // not — a running turn owns its window's copy, which is why a stranded
    // regenerate must be cleaned before the records load, never against a
    // turn that is already running.
    await vi.waitFor(() =>
      expect(JSON.stringify(store.sessions['session-open'])).toContain('the answer from disk'),
    )
    expect(JSON.stringify(store.messages)).not.toContain('the answer from disk')

    await finishTurn('session-open', 0, 'fresh plum')
    await vi.waitFor(() => expect(outcomes).toHaveLength(1))
    const saved = JSON.stringify(lastSaved('session-open')?.messages)
    expect(saved).toContain('fresh plum')
    expect(saved).not.toContain('the answer from disk')
  })
})

describe('a renderer that reconnected mid-regenerate', () => {
  // A record last written before the rewind still holds the answers the
  // replacing turn owes its branch to; the kernel snapshot carries the rewind.
  const staleRecord = {
    id: 'agent-live',
    workspaceDir: '/work/live',
    title: 'the replaced answer',
    createdAt: 1,
    updatedAt: 2,
    presetName: 'Agent',
    sessionRef: 'session-1',
    messages: [
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'name a fruit' }] },
      {
        id: 'a1',
        role: 'assistant',
        parts: [{ type: 'text', text: 'plum' }],
        metadata: { harnessTurnId: 'h1' },
      },
    ],
  }

  /** The bootstrap mock as the vi.fn the window shim installs. */
  const bootstrapMock = () =>
    window.electronAPI.agentMode.bootstrapSessions as unknown as ReturnType<typeof vi.fn>

  function bootStaleRecord() {
    bootstrapMock().mockResolvedValue({
      status: 'ok',
      activeSessionId: 'agent-live',
      sessions: [staleRecord],
    })
  }

  /** The kernel snapshot as a reconnected renderer receives it: the replacing turn in flight. */
  function inFlightSnapshot(): KernelSnapshot {
    return {
      scope: { kind: 'global' },
      sequence: 5,
      state: {
        services: [],
        agentTurns: [
          {
            sessionId: 'agent-live',
            turnId: 't9',
            state: 'running',
            chunks: [],
            toolProgress: {},
            toolImages: {},
            rewoundTurnId: 'h1',
          },
        ],
        activeArtifactRun: null,
        chatTurns: [],
        activities: [],
        inferenceProfile: null,
      },
    }
  }

  async function settleAdoptedTurn(store: Awaited<ReturnType<typeof readyStore>>): Promise<void> {
    const outcomes = recordOutcomes(store)
    pushEvent({ type: 'agent-turn-done', sessionId: 'agent-live', turnId: 't9' })
    await vi.waitFor(() => expect(lastSaved('agent-live')).toBeTruthy())
    expect(outcomes).toHaveLength(1)
  }

  it('drops the replaced answers out of the chat and the view it adopts', async () => {
    bootStaleRecord()
    // The snapshot arrives only after the records hydrated, so the adopted
    // chat starts from the stale record.
    let releaseSnapshot: (snapshot: KernelSnapshot) => void = () => {}
    getKernelSnapshot.mockImplementation(
      () => new Promise<KernelSnapshot>((resolve) => (releaseSnapshot = resolve)),
    )
    const sessionsStore = useSessions()
    const forgetSpy = vi.spyOn(sessionsStore, 'forgetTimelineMessages')
    const store = useAgentMode()
    const initDone = store.init()
    await vi.waitFor(() => expect(store.sessions['agent-live']).toBeTruthy())
    releaseSnapshot(inFlightSnapshot())
    await initDone

    // The rewound turn's answer left the adopted chat; the prompt stayed.
    await vi.waitFor(() => expect(JSON.stringify(store.messages)).not.toContain('plum'))
    expect(JSON.stringify(store.messages)).toContain('name a fruit')
    expect(forgetSpy).toHaveBeenCalledWith('session-1', ['a1'])

    await settleAdoptedTurn(store)
    // The record the settle rewrote carries no trace of the replaced answer.
    expect(JSON.stringify(lastSaved('agent-live')?.messages)).not.toContain('plum')
    expect(JSON.stringify(lastSaved('agent-live')?.messages)).toContain('name a fruit')
  })

  it('keeps a record hydrated after adoption from putting the answers back', async () => {
    // The snapshot installs before the records hydrate: adoption commits
    // against an empty chat, and the hydrated transcript is merged into it.
    getKernelSnapshot.mockResolvedValue(inFlightSnapshot())
    let releaseBootstrap: (value: unknown) => void = () => {}
    bootstrapMock().mockImplementation(() => new Promise((resolve) => (releaseBootstrap = resolve)))
    const store = useAgentMode()
    const initDone = store.init()
    // Adoption runs to its commit before hydration starts; there was nothing
    // in the chat to drop yet, so the merge is what must keep the answer out.
    await vi.waitFor(() => expect(store.isSessionProcessing('agent-live')).toBe(true))
    releaseBootstrap({ status: 'ok', activeSessionId: 'agent-live', sessions: [staleRecord] })
    await initDone

    // The merge skips the rewound turn's answer — the model's branch does not
    // have it, so the chat must not take it back from the stale record.
    await vi.waitFor(() => expect(JSON.stringify(store.messages)).not.toContain('plum'))
    expect(JSON.stringify(store.messages)).toContain('name a fruit')

    await settleAdoptedTurn(store)
    expect(JSON.stringify(lastSaved('agent-live')?.messages)).not.toContain('plum')
    expect(JSON.stringify(lastSaved('agent-live')?.messages)).toContain('name a fruit')
  })
})

describe('an Answer from a channel', () => {
  it('is stored with the channel it came from', async () => {
    const store = await readyStore()
    const outcomes = recordOutcomes(store)
    const id = createTaskSession(store)

    await store.sendToSession(id, 'make it faster', { answer: { channel: 'telegram' } })
    await finishTurn(id, 0)
    await vi.waitFor(() => expect(outcomes).toHaveLength(1))

    const messages = lastSaved(id)?.messages as Array<{ role: string; metadata?: unknown }>
    expect(messages.find((m) => m.role === 'user')?.metadata).toEqual({ origin: 'telegram' })
  })

  it('leaves a prompt typed on the desktop without an origin', async () => {
    const store = await readyStore()
    const outcomes = recordOutcomes(store)
    const id = createTaskSession(store)

    await store.sendToSession(id, 'tidy up')
    await finishTurn(id, 0)
    await vi.waitFor(() => expect(outcomes).toHaveLength(1))

    const messages = lastSaved(id)?.messages as Array<{ role: string; metadata?: unknown }>
    expect(messages.find((m) => m.role === 'user')?.metadata).toBeUndefined()
  })

  it('streams live in the session open on the desktop, marked with its channel', async () => {
    const store = await readyStore()
    const id = createTaskSession(store)
    await store.switchSession(id)

    await store.sendToSession(id, 'make it faster', {
      useStoredSettings: true,
      answer: { channel: 'slack' },
    })
    const turnId = await turnIdOf(0)
    pushEvent({ type: 'agent-chunk', sessionId: id, turnId, chunk: { type: 'start' } })
    pushEvent({
      type: 'agent-chunk',
      sessionId: id,
      turnId,
      chunk: { type: 'text-start', id: 't' },
    })
    pushEvent({
      type: 'agent-chunk',
      sessionId: id,
      turnId,
      chunk: { type: 'text-delta', id: 't', delta: 'on it' },
    })

    await vi.waitFor(() => expect(JSON.stringify(store.messages)).toContain('on it'))
    expect(store.processing).toBe(true)
    expect(store.messages[0]).toMatchObject({ role: 'user', metadata: { origin: 'slack' } })
  })
})

describe('sending to the Open Session', () => {
  it('uses the record when flagged to use its stored settings', async () => {
    const store = await readyStore()
    const id = createTaskSession(store)
    await store.switchSession(id)
    inference.live.activeModel = 'Changed-4B'

    await store.sendToSession(id, 'frozen', { useStoredSettings: true })
    await turnIdOf(0)

    expect(sentConfig(0).modelConfig).toMatchObject({ model: 'Stored-27B' })
  })

  it('uses the live controls otherwise', async () => {
    const store = await readyStore()
    inference.live.activeModel = 'Changed-4B'

    await store.sendToSession('session-open', 'live')
    await turnIdOf(0)

    expect(sentConfig(0).modelConfig).toMatchObject({ model: 'Changed-4B' })
    expect(sentConfig(0).workspaceDir).toBe('/work/open')
  })
})

describe('the reply-language line in the instructions', () => {
  it('rides a turn on the live controls by default, and not with Chat Aware off', async () => {
    const store = await readyStore()
    const outcomes = recordOutcomes(store)

    await store.sendToSession('session-open', 'first')
    expect(await sentInstructions(0)).toContain(REPLY_LANGUAGE)
    await finishTurn('session-open', 0)
    await vi.waitFor(() => expect(outcomes).toHaveLength(1))
    useChatAware().enabled = false

    await store.sendToSession('session-open', 'second')

    expect(await sentInstructions(1)).toContain('You are the agent.')
    expect(await sentInstructions(1)).not.toContain(REPLY_LANGUAGE)
  })

  it('rides a turn on stored settings by default, and not with Chat Aware off', async () => {
    const store = await readyStore()
    const outcomes = recordOutcomes(store)
    const id = createTaskSession(store)

    await store.sendToSession(id, 'first')
    expect(await sentInstructions(0)).toContain(REPLY_LANGUAGE)
    await finishTurn(id, 0)
    await vi.waitFor(() => expect(outcomes).toHaveLength(1))
    useChatAware().enabled = false

    await store.sendToSession(id, 'second')

    expect(await sentInstructions(1)).toContain('You are the agent.')
    expect(await sentInstructions(1)).not.toContain(REPLY_LANGUAGE)
  })
})

describe('checks before a background turn starts', () => {
  it('reports unusable stored settings without starting a turn', async () => {
    inference.catalog = [{ name: 'Other-9B', type: 'llamaCPP' }]
    const store = await readyStore()
    const id = createTaskSession(store)

    const result = await store.sendToSession(id, 'go')

    expect(result).toMatchObject({
      ok: false,
      reason: 'settings-problems',
      problems: [{ field: 'model', value: 'Stored-27B' }],
    })
    expect(startTurn).not.toHaveBeenCalled()
  })

  it('reports a missing folder without starting a turn', async () => {
    const store = await readyStore()
    const id = createTaskSession(store, '/missing')

    const result = await store.sendToSession(id, 'go')

    expect(result).toMatchObject({ ok: false, reason: 'missing-folder' })
    expect(startTurn).not.toHaveBeenCalled()
  })

  it('reports a missing folder of a record outside any Session', async () => {
    const store = await readyStore()
    const id = createTaskSession(store, '/missing')

    expect(await store.sendToSession(id, 'go')).toMatchObject({ reason: 'missing-folder' })
  })

  it('reports an unknown session', async () => {
    const store = await readyStore()
    expect(await store.sendToSession('nope', 'go')).toMatchObject({
      ok: false,
      reason: 'no-session',
    })
  })
})

// A Session's Harness Session stores the Workspace path it was made with; the Workspace is
// renamed after the first turn, starred elsewhere, or moved by the upgrade.
describe('a stored Harness Session of a Session whose Workspace moved', () => {
  function seedSession(hostPath: string, appCreated: boolean) {
    useSessions().$patch({
      sessions: {
        'session-1': {
          id: 'session-1',
          title: 'Trip',
          folderList: {
            workspaceId: 'folder-ws',
            folders: [{ id: 'folder-ws', hostPath, access: 'read-write', slug: 'ws', appCreated }],
          },
        } as never,
      },
    })
  }

  function sessionRecord(store: Awaited<ReturnType<typeof readyStore>>, presetName = 'Agent') {
    return store.createSession({
      sessionRef: 'session-1',
      workspaceDir: '/missing',
      settings: { ...STORED },
      presetName,
      title: 'Run',
    })
  }

  it('sends the turn into the Workspace it was renamed to, and keeps that path', async () => {
    inference.catalog = [{ name: 'Stored-27B', type: 'llamaCPP' }]
    const store = await readyStore()
    seedSession('/work/2026-11-20 Trip', true)
    const id = sessionRecord(store)

    const result = await store.sendToSession(id, 'and now?', {
      followUp: { agentId: 'agent-1', agentName: 'Researcher' },
    })

    expect(result).toMatchObject({ ok: true })
    expect(sentConfig(0).workspaceDir).toBe('/work/2026-11-20 Trip')
    expect(store.sessions[id].workspaceDir).toBe('/work/2026-11-20 Trip')
  })

  it('follows the star to a folder the user chose, though the old one still exists', async () => {
    inference.catalog = [{ name: 'Stored-27B', type: 'llamaCPP' }]
    const store = await readyStore()
    seedSession('/work/project', false)
    const id = store.createSession({
      sessionRef: 'session-1',
      workspaceDir: '/work/old',
      settings: { ...STORED },
      presetName: 'Agent',
      title: 'Run',
    })

    await store.sendToSession(id, 'go')

    expect(sentConfig(0).workspaceDir).toBe('/work/project')
  })

  it('sends an unattended Answer into the current Workspace as well', async () => {
    inference.catalog = [{ name: 'Stored-27B', type: 'llamaCPP' }]
    const store = await readyStore()
    seedSession('/work/2026-11-20 Trip', true)
    const id = sessionRecord(store)

    await store.sendToSession(id, 'yes', {
      useStoredSettings: true,
      answer: { channel: 'telegram', messageId: 'm1' } as never,
    })

    expect(sentConfig(0).workspaceDir).toBe('/work/2026-11-20 Trip')
  })

  it('leaves an unattended run with a missing Agent Workspace to main to fail', async () => {
    inference.catalog = [{ name: 'Stored-27B', type: 'llamaCPP' }]
    const store = await readyStore()
    seedSession('/work/2026-11-20 Trip', true)
    const id = sessionRecord(store)
    const own = { id: 'own', hostPath: '/missing', slug: 'missing' }

    const result = await store.sendToSession(id, 'go', {
      settings: { ...STORED, folderOverrides: { workspace: own } },
      taskRun: { taskName: 'Digest', notifiesResult: true },
    })

    expect(result).toMatchObject({ ok: true })
    expect(sentConfig(0).workspaceDir).toBe('/missing')
  })

  it('names the current Workspace as where its next turn works, for a channel attachment', async () => {
    const store = await readyStore()
    seedSession('/work/2026-11-20 Trip', true)
    const id = sessionRecord(store)
    const outside = createTaskSession(store, '/work/task')

    expect(store.turnWorkspaceOf(id)).toBe('/work/2026-11-20 Trip')
    expect(store.turnWorkspaceOf(outside)).toBe('/work/task')
  })

  it('leaves a games preset in its own game folder', async () => {
    inference.catalog = [{ name: 'Stored-27B', type: 'llamaCPP' }]
    const store = await readyStore()
    seedSession('/work/2026-11-20 Trip', true)
    const id = store.createSession({
      sessionRef: 'session-1',
      workspaceDir: '/games/asteroids',
      settings: { ...STORED },
      presetName: 'Game Agent',
      title: 'Asteroids',
    })

    await store.sendToSession(id, 'faster ships')

    expect(sentConfig(0).workspaceDir).toBe('/games/asteroids')
  })
})

describe('how a turn settled', () => {
  it('reports an error with its message', async () => {
    const store = await readyStore()
    const outcomes = recordOutcomes(store)
    const id = createTaskSession(store)
    await store.sendToSession(id, 'go')
    const turnId = await turnIdOf(0)

    pushEvent({ type: 'agent-chunk', sessionId: id, turnId, chunk: { type: 'start' } })
    pushEvent({
      type: 'agent-chunk',
      sessionId: id,
      turnId,
      chunk: { type: 'error', errorText: 'model refused' },
    })
    pushEvent({ type: 'agent-turn-done', sessionId: id, turnId })

    await vi.waitFor(() =>
      expect(outcomes).toEqual([
        { sessionId: id, outcome: { kind: 'error', message: 'model refused' } },
      ]),
    )
  })

  it('reports a turn the user stopped', async () => {
    const store = await readyStore()
    const outcomes = recordOutcomes(store)
    const id = createTaskSession(store)
    await store.sendToSession(id, 'go')
    const turnId = await turnIdOf(0)

    await store.stopSession(id)

    expect(cancel).toHaveBeenCalledWith(id, turnId)
    await vi.waitFor(() =>
      expect(outcomes).toEqual([{ sessionId: id, outcome: { kind: 'stopped' } }]),
    )
  })

  it('ends reasoning the user stopped, though main closes it after the stream is gone', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(5_000)
    const store = await readyStore()
    const id = createTaskSession(store)
    await store.switchSession(id)
    await store.sendToSession(id, 'go')
    const turnId = await turnIdOf(0)
    for (const chunk of [
      { type: 'start' },
      { type: 'reasoning-start', id: 'r', providerMetadata: { aipg: { reasoningStarted: 1_000 } } },
      { type: 'reasoning-delta', id: 'r', delta: 'thinking' },
    ]) {
      pushEvent({ type: 'agent-chunk', sessionId: id, turnId, chunk })
    }
    const reasoningOf = (messages: unknown) =>
      (messages as Array<{ parts: Array<{ type: string }> }> | undefined)
        ?.at(-1)
        ?.parts.find((part) => part.type === 'reasoning')
    await vi.waitFor(() =>
      expect(reasoningOf(store.messages)).toMatchObject({ state: 'streaming' }),
    )

    await store.stopSession(id)
    const closing = { reasoningStarted: 1_000, reasoningFinished: 9_000 }
    const late = { type: 'reasoning-end', id: 'r', providerMetadata: { aipg: closing } }
    pushEvent({ type: 'agent-chunk', sessionId: id, turnId, chunk: late })

    const settled = {
      state: 'done',
      providerMetadata: { aipg: { reasoningStarted: 1_000, reasoningFinished: 5_000 } },
    }
    expect(reasoningOf(store.messages)).toMatchObject(settled)
    expect(reasoningOf(lastSaved(id)?.messages)).toMatchObject(settled)
  })

  it('reports a start main refused as an error instead of waiting forever', async () => {
    startTurn.mockImplementation(async () => ({
      success: false,
      error: 'This session already has a turn in flight.',
    }))
    const store = await readyStore()
    const outcomes = recordOutcomes(store)
    const id = createTaskSession(store)

    await store.sendToSession(id, 'go')

    await vi.waitFor(() =>
      expect(outcomes).toEqual([
        {
          sessionId: id,
          outcome: { kind: 'error', message: 'This session already has a turn in flight.' },
        },
      ]),
    )
    expect(store.sessionTurns).toEqual({})
  })

  it('stops reporting to a listener that unsubscribed', async () => {
    const store = await readyStore()
    const seen: string[] = []
    const unsubscribe = store.onTurnSettled((sessionId) => seen.push(sessionId))
    unsubscribe()
    const id = createTaskSession(store)
    await store.sendToSession(id, 'go')
    await finishTurn(id, 0)
    await vi.waitFor(() => expect(store.anyTurnOpen).toBe(false))
    expect(seen).toEqual([])
  })
})

// An Enable Request travels main → renderer as the `enableRequest` store tool; the Channel
// question is stubbed at the remote-turn port.
describe('an Enable Request nobody is at the desktop for', () => {
  const DOCUMENTS = { kind: 'capability', name: 'rag', label: 'Documents' } as const
  const NOTIFY = { kind: 'capability', name: 'notify', label: 'Notifications' } as const
  let requests = 0

  function askEnable(sessionId: string, target: Record<string, unknown>) {
    const requestId = `enable-${++requests}`
    void executeTool({
      requestId,
      sessionId,
      toolCallId: 'call-1',
      toolName: 'enableRequest',
      input: target,
    })
    return vi.waitFor(() => {
      const call = submitToolResult.mock.calls.find(([id]) => id === requestId)
      if (!call) throw new Error('not answered yet')
      return call[1]
    })
  }

  function stubChannel() {
    const asked: { summaryMarkdown: string; answer?: unknown }[] = []
    const settled: { answer: boolean; note: string }[] = []
    let tap: (answer: boolean) => void = () => {}
    registerRemoteTurnPort({
      ...remoteTurnPort(),
      askChannelConfirmation: (input) => {
        asked.push(input)
        return {
          answer: new Promise<boolean>((resolve) => (tap = resolve)),
          settle: (answer, note) => settled.push({ answer, note }),
        }
      },
    })
    return { asked, settled, tap: (answer: boolean) => tap(answer) }
  }

  const card = (sessionId: string) =>
    vi.waitFor(() => {
      const pending = useConfirmations().forConversation(sessionId)
      if (!pending) throw new Error('no card yet')
      return pending
    })

  const savedCapabilities = (id: string) =>
    (lastSaved(id)?.settings as AgentSessionSettings | undefined)?.capabilities

  const assistantSession = (store: Awaited<ReturnType<typeof readyStore>>) =>
    store.createSession({
      workspaceDir: '/work/task',
      settings: { ...STORED },
      presetName: 'Assistant',
      title: 'Notes',
    })

  async function answeredFromChannel(store: Awaited<ReturnType<typeof readyStore>>) {
    const id = assistantSession(store)
    await store.sendToSession(id, 'read my notes', {
      answer: { channel: 'telegram', replyTo: '42' },
    })
    await turnIdOf(0)
    return id
  }

  it('asks in the Channel and mirrors the question on the desktop', async () => {
    const channel = stubChannel()
    const store = await readyStore()
    const id = await answeredFromChannel(store)

    const answer = askEnable(id, DOCUMENTS)
    const mirror = await card(id)

    expect(channel.asked).toEqual([
      {
        summaryMarkdown: expect.stringContaining('Documents'),
        answer: { channel: 'telegram', replyTo: '42' },
      },
    ])
    expect(mirror).toMatchObject({ origin: 'remote', channelLabel: 'telegram' })
    channel.tap(true)

    expect(await answer).toEqual({ enabled: true })
    expect(useConfirmations().forConversation(id)).toBeNull()
    expect(savedCapabilities(id)).toEqual(['files', 'web', 'rag'])
  })

  it('settles the Channel copy with an answer given on the desktop', async () => {
    const channel = stubChannel()
    const store = await readyStore()
    const id = await answeredFromChannel(store)

    const answer = askEnable(id, DOCUMENTS)
    useConfirmations().resolve((await card(id)).id, false)

    expect(await answer).toEqual({ enabled: false })
    expect(channel.settled).toEqual([{ answer: false, note: '✖ Declined in AI Playground.' }])
    expect(savedCapabilities(id)).toEqual(['files', 'web'])
  })

  it('counts no answer in time as no, on the desktop and in the Channel', async () => {
    const channel = stubChannel()
    const store = await readyStore()
    const id = await answeredFromChannel(store)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    const answer = askEnable(id, DOCUMENTS)
    await card(id)
    await vi.advanceTimersByTimeAsync(ENABLE_REQUEST_TIMEOUT_MS)

    expect(await answer).toEqual({ enabled: false })
    expect(useConfirmations().forConversation(id)).toBeNull()
    expect(channel.settled).toEqual([
      { answer: false, note: '⌛ No answer in time — counted as no.' },
    ])
  })

  it('lets an Agent Run with no Channel to ask go on without it', async () => {
    const store = await readyStore()
    const id = assistantSession(store)
    await store.sendToSession(id, 'digest', { taskRun: { taskName: 'Digest' } })
    await turnIdOf(0)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    const answer = askEnable(id, DOCUMENTS)
    expect((await card(id)).origin).toBe('desktop')
    await vi.advanceTimersByTimeAsync(ENABLE_REQUEST_TIMEOUT_MS)

    expect(await answer).toEqual({ enabled: false })
    expect(useConfirmations().forConversation(id)).toBeNull()
  })

  it('keeps waiting for the user in a Turn sent on the desktop', async () => {
    const store = await readyStore()
    const id = assistantSession(store)
    await store.sendToSession(id, 'read my notes')
    await turnIdOf(0)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    void askEnable(id, DOCUMENTS)
    const pending = await card(id)
    await vi.advanceTimersByTimeAsync(ENABLE_REQUEST_TIMEOUT_MS)

    expect(useConfirmations().forConversation(id)?.id).toBe(pending.id)
  })

  it('asks a desktop Turn of a Reachable Session only on the desktop, and waits', async () => {
    const channel = stubChannel()
    useSessions().$patch({
      sessions: { 'session-1': { id: 'session-1', title: 'Notes', reachable: true } as never },
    })
    const store = await readyStore()
    const id = store.createSession({
      sessionRef: 'session-1',
      workspaceDir: '/work/task',
      settings: { ...STORED },
      presetName: 'Assistant',
      title: 'Notes',
    })
    await store.sendToSession(id, 'read my notes')
    await turnIdOf(0)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

    void askEnable(id, DOCUMENTS)
    const pending = await card(id)
    await vi.advanceTimersByTimeAsync(ENABLE_REQUEST_TIMEOUT_MS)

    expect(channel.asked).toEqual([])
    expect(pending.origin).toBe('desktop')
    expect(useConfirmations().forConversation(id)?.id).toBe(pending.id)
  })

  it('asks an Agent Run on the active Channels as well as the desktop', async () => {
    const channel = stubChannel()
    const store = await readyStore()
    const id = assistantSession(store)
    await store.sendToSession(id, 'digest', { taskRun: { taskName: 'Digest' } })
    await turnIdOf(0)

    const answer = askEnable(id, DOCUMENTS)
    expect((await card(id)).origin).toBe('remote')
    expect(channel.asked).toEqual([{ summaryMarkdown: expect.stringContaining('Documents') }])
    channel.tap(false)

    expect(await answer).toEqual({ enabled: false })
  })

  it('asks two Enable Requests of one Session one after the other', async () => {
    const store = await readyStore()
    const id = assistantSession(store)
    await store.sendToSession(id, 'read my notes and ping me')
    await turnIdOf(0)

    const documents = askEnable(id, DOCUMENTS)
    const notify = askEnable(id, NOTIFY)
    const first = await card(id)
    expect(first.title).toContain('Documents')
    useConfirmations().resolve(first.id, true)
    expect(await documents).toEqual({ enabled: true })

    const second = await card(id)
    expect(second.title).toContain('Notifications')
    useConfirmations().resolve(second.id, false)

    expect(await notify).toEqual({ enabled: false })
    expect(savedCapabilities(id)).toEqual(['files', 'web', 'rag'])
  })

  it('asks once for the same item asked twice at the same time', async () => {
    const store = await readyStore()
    const id = assistantSession(store)
    await store.sendToSession(id, 'read my notes')
    await turnIdOf(0)

    const one = askEnable(id, DOCUMENTS)
    const two = askEnable(id, DOCUMENTS)
    useConfirmations().resolve((await card(id)).id, true)

    expect(await one).toEqual({ enabled: true })
    expect(await two).toEqual({ enabled: true })
    expect(useConfirmations().forConversation(id)).toBeNull()
  })

  it('drops a queued Enable Request once its Turn has ended', async () => {
    const store = await readyStore()
    const id = assistantSession(store)
    await store.sendToSession(id, 'read my notes and ping me')
    await turnIdOf(0)

    const documents = askEnable(id, DOCUMENTS)
    const notify = askEnable(id, NOTIFY)
    await card(id)
    await finishTurn(id, 0)

    expect(await documents).toEqual({ enabled: false })
    expect(await notify).toEqual({ enabled: false })
    expect(useConfirmations().forConversation(id)).toBeNull()
  })

  it("leaves a yes in an Agent Run on that run's record; its Follow-up asks again", async () => {
    const template: AgentSessionSettings = { ...STORED }
    const store = await readyStore()
    const id = store.createSession({
      workspaceDir: '/work/task',
      settings: { ...template },
      presetName: 'Assistant',
      title: 'Digest',
      taskId: 'agent-1',
      taskRun: { taskId: 'agent-1', taskName: 'Digest', startedAt: 1 },
    })
    await store.sendToSession(id, 'digest', { settings: template, taskRun: { taskName: 'Digest' } })
    await turnIdOf(0)

    const answer = askEnable(id, DOCUMENTS)
    useConfirmations().resolve((await card(id)).id, true)
    expect(await answer).toEqual({ enabled: true })
    await finishTurn(id, 0)
    expect(savedCapabilities(id)).toEqual(['files', 'web', 'rag'])

    await vi.waitFor(async () =>
      expect(
        await store.sendToSession(id, 'and the weather?', {
          settings: template,
          followUp: { agentId: 'agent-1', agentName: 'Digest' },
        }),
      ).toEqual({ ok: true }),
    )
    await turnIdOf(1)

    expect(sentConfig(1).capabilities).toEqual(['files', 'web'])
    expect(template).toEqual(STORED)
  })
})
