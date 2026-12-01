import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { ref } from 'vue'
import type { ChatPreset } from '@/assets/js/store/presets'

// An accepted Enable card re-runs the user's request automatically: the tool
// cannot run in the turn that accepted the offer (the session's tool set is
// frozen), so the turn's settlement sends the continuation note as a fresh
// turn. A declined offer never re-runs anything, and neither does an enable
// accepted during a turn that is itself a retry.

const GAME_AGENT: ChatPreset = {
  type: 'chat',
  category: 'chat',
  name: 'Game Agent',
  backends: ['llamaCPP'],
  agentPreset: true,
  agentWorkspace: 'games',
  agentCapabilities: ['media', 'web-debug', 'game-studio'],
} as ChatPreset

const PRESETS = [GAME_AGENT]
const activePreset = ref<ChatPreset>(GAME_AGENT)

vi.mock('@/assets/js/store/presets', () => ({
  usePresets: () => ({
    presets: PRESETS,
    get activePresetWithVariant() {
      return activePreset.value
    },
  }),
}))

vi.mock('@/assets/js/store/presetSwitching', () => ({
  usePresetSwitching: () => ({ switchPreset: vi.fn(async () => ({ success: true })) }),
}))

// The live enablement the store reads; `enabledTools` is what each test drives.
const enabledTools = new Set<string>()
const setBuiltinToolEnabled = vi.fn((tool: string, enabled: boolean) => {
  if (enabled) enabledTools.add(tool)
  else enabledTools.delete(tool)
})

vi.mock('@/assets/js/store/textInference', () => ({
  useTextInference: () => ({
    backend: 'llamaCPP',
    activeModel: 'Live-9B',
    activeLlmModel: { supportsVision: true, supportsToolCalling: true, supportsAgentic: true },
    toolDelegationEnabled: true,
    isBuiltinToolEnabled: (toolName: string) => enabledTools.has(toolName),
    setBuiltinToolEnabled,
    isWorkflowPresetEnabled: () => true,
    setWorkflowPresetEnabled: vi.fn(),
    getDefaultWorkflow: () => null,
    setDefaultWorkflow: vi.fn(),
    speakReplies: false,
    ensureReadyForInference: vi.fn(),
    bindSessionSettings: vi.fn(),
    loadSettingsForActivePreset: vi.fn(),
  }),
}))

vi.mock('@/assets/js/store/models', () => ({
  useModels: () => ({ checkModelAlreadyLoaded: vi.fn().mockResolvedValue([]) }),
}))

vi.mock('@/assets/js/store/cloudMode', () => ({
  useCloudMode: () => ({}),
  CLOUD_DEFAULT_MODEL: 'test-model',
}))

const report = vi.fn()
vi.mock('@/assets/js/store/errors', () => ({ useErrors: () => ({ report }) }))

vi.mock('@/assets/js/store/i18n', () => ({
  useI18N: () => ({
    langName: 'en-US',
    state: {
      AGENT_ENABLE_TOOL_TITLE: 'Enable {tool}?',
      AGENT_ENABLE_TOOL_SUMMARY: 'Turn it on and your request continues right away.',
    },
  }),
}))

vi.mock('@/assets/js/tools/agentBridge', () => ({
  getAgentToolSpecs: () => [],
}))

// Every prompt the store sent, in order, with the metadata it carried. While
// `openSendGate` is set, a send waits on it — and replaces it with its own
// resolver, so the test can release.
const sentTexts: string[] = []
const sentMetadata: Array<Record<string, unknown> | undefined> = []
let openSendGate: (() => void) | undefined
vi.mock('@ai-sdk/vue', () => ({
  Chat: class {
    messages: Array<Record<string, unknown>> = []
    error = undefined
    status = 'ready'
    sendMessage = vi.fn(
      async ({ text, metadata }: { text: string; metadata?: Record<string, unknown> }) => {
        sentTexts.push(text)
        sentMetadata.push(metadata)
        if (openSendGate) await new Promise<void>((resolve) => (openSendGate = resolve))
        this.messages = [
          ...this.messages,
          { id: `u-${this.messages.length}`, role: 'user', parts: [{ type: 'text', text }] },
          {
            id: `a-${this.messages.length}`,
            role: 'assistant',
            parts: [{ type: 'text', text: 'done' }],
          },
        ]
      },
    )
    stop = vi.fn()
  },
}))

let dispatchTool: ((request: Record<string, unknown>) => void | Promise<void>) | undefined
const submitToolResult = vi.fn(async (_requestId: string, _result?: unknown) => {})

globalThis.window = {
  electronAPI: {
    agentMode: {
      sessionDocuments: vi.fn(async () => []),
      cancel: vi.fn(async () => {}),
      deleteSession: vi.fn(async () => ({ success: true })),
      saveSession: vi.fn(async () => ({ success: true })),
      saveActiveSessionId: vi.fn(async () => ({ success: true })),
      submitToolResult,
      onExecuteTool: vi.fn((handler) => {
        dispatchTool = handler
        return () => {}
      }),
    },
    sessions: {
      harnessSession: vi.fn(async (sessionId: string, presetName: string) => ({
        success: true,
        harness: {
          harnessSessionId: `aipg-agent-${sessionId}-${presetName}`,
          workspaceDir: `/sessions/${sessionId}/files`,
        },
      })),
      saveTimelineMessages: vi.fn(async () => ({ success: true })),
    },
    games: {
      read: vi.fn(async () => null),
      list: vi.fn(async () => []),
      create: vi.fn(async (prompt: string) => ({ dir: `/games/${prompt}`, name: prompt })),
    },
    existsPath: vi.fn(async () => true),
    isFolderPath: vi.fn(async () => true),
  },
} as unknown as Window & typeof globalThis

const { useAgentMode } = await import('@/assets/js/store/agentMode')
const { useSessions } = await import('@/assets/js/store/sessions')
const { useConfirmations } = await import('@/assets/js/store/confirmations')

type Store = ReturnType<typeof useAgentMode>
type EnableResult = { enabled: boolean; message: string }

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const settleTurn = async () => {
  await settle()
  await settle()
}

let store: Store

function startEnable(input: Record<string, unknown>) {
  return dispatchTool?.({
    requestId: `req-${Math.random()}`,
    sessionId: store.openSessionId,
    toolCallId: 'call-1',
    toolName: 'enableTool',
    input,
  })
}

/** The result the last enable returned to the model. */
function enableResult(): EnableResult {
  const call = submitToolResult.mock.calls.at(-1)
  return call?.[1] as EnableResult
}

async function openSessionWithTurn(): Promise<void> {
  useSessions().openSessionId = 's1'
  await settleTurn()
  await store.generate('read this reply aloud')
  sentTexts.length = 0
  sentMetadata.length = 0
}

beforeAll(() => {
  setActivePinia(createPinia())
  store = useAgentMode()
  store.sessionsHydrated = true
})

beforeEach(async () => {
  enabledTools.clear()
  setBuiltinToolEnabled.mockClear()
  submitToolResult.mockClear()
  report.mockClear()
  sentTexts.length = 0
  sentMetadata.length = 0
  openSendGate = undefined
  useSessions().openSessionId = null
  const confirmations = useConfirmations()
  for (const item of [...confirmations.items]) confirmations.resolve(item.id, false)
  await settleTurn()
})

describe('an accepted Enable card re-runs the request', () => {
  it('sends the continuation note once the enabling turn ends', async () => {
    await openSessionWithTurn()

    store.processing = true
    const dispatched = startEnable({ tool: 'synthesizeTextToSpeech', reason: 'speak the reply' })
    const confirmations = useConfirmations()
    await vi.waitFor(() => expect(confirmations.items).toHaveLength(1))
    confirmations.resolve(confirmations.items[0].id, true)
    await dispatched
    const result = enableResult()
    expect(result.enabled).toBe(true)
    expect(result.message).toContain('re-run automatically')
    expect(setBuiltinToolEnabled).toHaveBeenCalledWith('synthesizeTextToSpeech', true)

    store.processing = false
    await vi.waitFor(() => expect(sentTexts).toHaveLength(1))
    expect(sentTexts[0]).toContain('"read this reply aloud"')
    expect(sentTexts[0]).toContain('Text To Speech')
    expect(sentTexts[0]).toContain('re-runs their earlier request automatically')
    // The carrier is flagged so the timeline hides it and its answers keep
    // writing in this turn.
    expect(sentMetadata[0]?.enableRetry).toBe(true)
  })

  it('does not re-run anything when the card is declined', async () => {
    await openSessionWithTurn()

    store.processing = true
    const dispatched = startEnable({ tool: 'synthesizeTextToSpeech', reason: 'speak the reply' })
    const confirmations = useConfirmations()
    await vi.waitFor(() => expect(confirmations.items).toHaveLength(1))
    confirmations.resolve(confirmations.items[0].id, false)
    await dispatched
    expect(enableResult().enabled).toBe(false)
    expect(setBuiltinToolEnabled).not.toHaveBeenCalled()

    store.processing = false
    await settleTurn()
    expect(sentTexts).toEqual([])
  })

  it('re-runs without a card when the tool is already enabled but was not in the session', async () => {
    enabledTools.add('synthesizeTextToSpeech')
    await openSessionWithTurn()

    store.processing = true
    const dispatched = startEnable({ tool: 'synthesizeTextToSpeech', reason: 'speak the reply' })
    await dispatched
    const result = enableResult()
    expect(result.enabled).toBe(true)
    expect(result.message).toContain('re-run automatically')
    expect(useConfirmations().items).toHaveLength(0)

    store.processing = false
    await vi.waitFor(() => expect(sentTexts).toHaveLength(1))
    expect(sentTexts[0]).toContain('"read this reply aloud"')
  })

  it('never chains: an enable accepted during the retry turn does not schedule another', async () => {
    await openSessionWithTurn()

    store.processing = true
    const dispatched = startEnable({ tool: 'synthesizeTextToSpeech', reason: 'speak the reply' })
    const confirmations = useConfirmations()
    await vi.waitFor(() => expect(confirmations.items).toHaveLength(1))
    confirmations.resolve(confirmations.items[0].id, true)
    await dispatched

    // Hold the retry turn open, so the next enable lands inside it.
    openSendGate = () => {}
    store.processing = false
    await vi.waitFor(() => expect(sentTexts).toHaveLength(1))

    enabledTools.add('synthesizeTextToSpeech')
    const duringRetry = startEnable({ tool: 'synthesizeTextToSpeech', reason: 'speak the reply' })
    await duringRetry
    const result = enableResult()
    expect(result.enabled).toBe(true)
    expect(result.message).toContain('ask them to send their request again')

    openSendGate?.()
    await settleTurn()
    expect(sentTexts).toHaveLength(1)
  })
})
