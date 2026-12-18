import {
  computed,
  effectScope,
  getCurrentScope,
  markRaw,
  ref,
  shallowRef,
  watch,
  type Ref,
} from 'vue'
import { Chat } from '@ai-sdk/vue'
import type { ChatTransport, UIMessage, UIMessageChunk } from 'ai'
import { chatTemplateKwargs } from '@/lib/samplingDefaults'
import { openAiApiBase } from '@/lib/inferenceApiBase'
import { HYBRID_CLOUD_NAME } from '@/lib/cloudModeName'
import type { AgentFolderOverrides } from '@/types/agentSessionIpc'
import { catalogModelToolUse } from '@/lib/modelToolUse'
import type { ReasoningEffort } from '@/types/shared'
import { extractMessage } from '../errors/appError'
import { getAgentToolSpecs, type SpeechReadiness } from '../tools/agentBridge'
import { useDeveloperSettings } from './developerSettings'
import { registerAgentModeIpc } from './agentModeIpc'
import { CLOUD_DEFAULT_MODEL } from './cloudMode'
import type {
  AgentAnswerOrigin,
  AgentModeTurnConfig,
  DocumentContextRequest,
} from '@/types/agentIpc'
import type { OverviewChrome } from '@/types/overviewChrome'
import type { CloudForTurn, InferenceForTurn, ToolsForTurn } from '@/lib/storedSessionInference'
import { turnMediaToolSettings } from '@/lib/mediaToolSettings'
import { hermesContextSize } from '@/lib/agentHarness'
import { SESSION_SHAPING_CAPABILITY_IDS } from '@/types/agentCapabilities'
import type {
  AgentTurnOrigin,
  AgentTurnSnapshot,
  AgentTurnState,
  PauseReason,
} from '@/types/kernelEvents'

type ActiveTurn = {
  sessionId: string
  turnId: string
  controller: ReadableStreamDefaultController<UIMessageChunk>
  closed: boolean
}

/** Start with the LLM only once the file is on disk, so a missing model still opens the download dialog. */
function readinessEmbeddingModel(
  textInference: InferenceForTurn,
  capabilities: readonly string[],
): string | undefined {
  if (!capabilities.includes('rag')) return undefined
  const name = textInference.activeEmbeddingModel
  if (!name) return undefined
  const downloaded = textInference.llmEmbeddingModels?.some(
    (model) =>
      model.name === name && model.type === textInference.embeddingBackend && model.downloaded,
  )
  return downloaded ? name : undefined
}

/** A user message as the agent receives it: its text parts, joined. */
export function userMessagePrompt(message: UIMessage | undefined): string {
  return (
    message?.parts
      ?.filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .map((p) => p.text)
      .join('\n\n') ?? ''
  )
}

/** An edited prompt's text in place of the old one; its attachments stay. */
function withPromptText(parts: UIMessage['parts'], text: string): UIMessage['parts'] {
  const at = parts.findIndex((part) => part.type === 'text')
  const others = parts.filter((part) => part.type !== 'text')
  if (!text) return others
  const textPart = { type: 'text' as const, text }
  if (at < 0) return [...others, textPart]
  return [...parts.slice(0, at), textPart, ...others.slice(at)]
}

export function buildSamplingParams(textInference: InferenceForTurn): Record<string, unknown> {
  const params: Record<string, unknown> = {
    ...textInference.samplingRequestBody,
    temperature: textInference.temperature,
  }
  const kwargs = chatTemplateKwargs({
    supportsThinkingToggle: textInference.modelSupportsThinkingToggle,
    thinkingEnabled: textInference.thinkingEnabled,
    thinkingActive: textInference.thinkingActive,
    reasoningEffort: textInference.effectiveReasoningEffort as ReasoningEffort | undefined,
  })
  if (Object.keys(kwargs).length > 0) params.chat_template_kwargs = kwargs
  return params
}

function embeddingConfigOf(textInference: InferenceForTurn) {
  const embeddingModel = textInference.activeEmbeddingModel ?? undefined
  // Only meaningful with a model; in Cloud Mode `embeddingBackend` already
  // resolves to a local backend that can serve embeddings.
  return embeddingModel ? { embeddingModel, embeddingBackend: textInference.embeddingBackend } : {}
}

function folderOverridesOf(overrides: AgentFolderOverrides | undefined) {
  return overrides ? { folderOverrides: overrides } : {}
}

// A turn on a model nobody marked agentic is allowed (it is offered as
// unverified), but not silently: the store is told once per session + model,
// and it surfaces the warning through the error sink.
const unverifiedAgenticWarned = new Set<string>()

function warnUnverifiedAgentic(options: {
  sessionId: string
  taskRun?: AgentModeTurnConfig['taskRun']
  textInference: InferenceForTurn
  notifyUnverifiedAgentic?: (model: string) => void
}) {
  // Task Runs are unattended: an advisory about the model would only be noise. Without a sink
  // the config is built for something other than a turn, which must not use up the warning.
  if (options.taskRun || !options.notifyUnverifiedAgentic) return
  const model = options.textInference.activeModel
  if (!model || options.textInference.activeLlmModel?.supportsAgentic !== undefined) return
  const key = `${options.sessionId}:${options.textInference.backend}:${model}`
  if (unverifiedAgenticWarned.has(key)) return
  unverifiedAgenticWarned.add(key)
  options.notifyUnverifiedAgentic?.(model)
}

export async function buildTurnConfig(options: {
  sessionId: string
  /** The Session a Harness Session belongs to. */
  sessionRef?: string
  /** A Task Run's Step: main gives it no Session Update and no `session_history`. */
  taskRun?: AgentModeTurnConfig['taskRun']
  workspaceDir: string
  followUp?: AgentModeTurnConfig['followUp']
  followedRun?: AgentModeTurnConfig['followedRun']
  presetName: string
  instructions: string
  /** The preset's `agentOwnsPrompt`. */
  ownsPrompt?: boolean
  harness?: 'pi' | 'hermes'
  capabilities: string[]
  unsandboxed: boolean
  /** An Agent Run's folder overrides; absent inherits the Session's folders. */
  folderOverrides?: AgentFolderOverrides
  planningThinkingOnly: boolean
  textInference: InferenceForTurn
  cloudMode: CloudForTurn
  /** The Session's frozen language, for the reply language instruction. */
  responseLocale?: string
  /** The Overview chrome, resolved for its own locale. */
  overviewChrome?: OverviewChrome
  /** Tool settings stored on the session; the live ones when absent. */
  tools?: ToolsForTurn
  /** Whether the speech engines are set up; absent counts them as set up. */
  speech?: SpeechReadiness
  answer?: AgentAnswerOrigin
  /** The preset shows max tokens and temperature, so they bound every request. */
  userSampling?: boolean
  /** The store's sink for the unverified-agentic warning; absent stays silent. */
  notifyUnverifiedAgentic?: (model: string) => void
  /** False when nobody can answer an Enable Request: only switched-on Tools and Media Presets ship. */
  enableRequests?: boolean
  documentContext?: DocumentContextRequest
}): Promise<AgentModeTurnConfig> {
  const offer = {
    offerSwitchedOff:
      options.enableRequests !== false &&
      !options.capabilities.some((id) => SESSION_SHAPING_CAPABILITY_IDS.includes(id)),
  }
  const toolSpecs = getAgentToolSpecs(options.tools, options.speech, offer)
  const mediaAgent = toolSpecs.some((spec) => spec.name === 'media')
    ? (await import('../agents/mediaAgent')).serializeMediaAgentInner(
        options.tools && turnMediaToolSettings(options.tools),
        offer,
      )
    : undefined
  const { textInference, cloudMode } = options
  const userMaxTokens = Math.floor(textInference.effectiveMaxTokens ?? 0)
  const maxOutputTokens =
    options.userSampling && userMaxTokens > 0 ? { maxOutputTokens: userMaxTokens } : {}
  warnUnverifiedAgentic(options)
  if (textInference.backend === 'cloud') {
    const upstreamBaseUrl = cloudMode.activeProviderBaseUrl
    if (!upstreamBaseUrl) {
      throw new Error(
        `${HYBRID_CLOUD_NAME} has no provider base URL configured. Set one up in its setup screen.`,
      )
    }
    const model = textInference.activeModel ?? CLOUD_DEFAULT_MODEL
    return {
      sessionId: options.sessionId,
      ...(options.sessionRef ? { sessionRef: options.sessionRef } : {}),
      ...(options.taskRun ? { taskRun: options.taskRun } : {}),
      ...(options.followUp ? { followUp: options.followUp } : {}),
      ...(options.followedRun ? { followedRun: options.followedRun } : {}),
      workspaceDir: options.workspaceDir,
      modelConfig: {
        source: 'cloud',
        model,
        upstreamBaseUrl,
        providerId: cloudMode.selectedProviderId,
        authStyle: cloudMode.activeProviderAuthStyle,
        supportsVision: textInference.modelSupportsVision,
        reasoningAdvertised: cloudMode.capabilitiesFor(model).reasoningAdvertised,
        // The user's thinking toggle. Absent (a session stored before the
        // toggle) falls back to the provider's own word in piCloudReasoning.
        reasoningEnabled: textInference.cloudReasoningActive,
        // The strict gate as the renderer resolved it (advertised / GLM id /
        // capability override): a `reasoningEnabled: false` turn on a model this
        // flag still passes has a hybrid reasoner to switch off explicitly.
        reasoningCapable: textInference.modelSupportsCloudReasoning,
        ...(textInference.cloudThinkingOff ? { thinkingOff: textInference.cloudThinkingOff } : {}),
        // The ask direction's learned state (a server that rejected the
        // thinking-on request): never consulted for the off.
        ...(textInference.cloudThinkingAskRejected ? { thinkingAskRejected: true } : {}),
        contextWindow: textInference.maxContextSizeFromModel
          ? textInference.effectiveContextWindow
          : undefined,
        ...(options.userSampling ? { temperature: textInference.temperature } : {}),
        ...maxOutputTokens,
      },
      toolSpecs,
      mediaAgent,
      presetName: options.presetName,
      instructions: options.instructions,
      ...(options.ownsPrompt ? { ownsPrompt: true } : {}),
      ...(options.harness === 'hermes' ? { harness: 'hermes' as const } : {}),
      capabilities: options.capabilities,
      unsandboxed: options.unsandboxed,
      ...folderOverridesOf(options.folderOverrides),
      keepModelsLoaded: useDeveloperSettings().keepModelsLoaded,
      ...(options.responseLocale ? { responseLocale: options.responseLocale } : {}),
      ...(options.overviewChrome ? { overviewChrome: options.overviewChrome } : {}),
      ...(options.answer ? { answer: options.answer } : {}),
      ...embeddingConfigOf(textInference),
      ...(options.documentContext ? { documentContext: options.documentContext } : {}),
    }
  }
  const servedModelId = textInference.activeModel?.split('/').join('---') ?? ''
  const baseUrl = textInference.localBackendUrl
  if (!baseUrl) {
    throw new Error(
      'No local inference backend is available. Pick a local backend and model in the Inferencing tab.',
    )
  }
  const activeModel = textInference.activeModel
  // Only llama.cpp allocates the window it is asked for; OVMS sizes it itself or caps it on NPU.
  const hermesWindow = (size: number) =>
    options.harness === 'hermes' && textInference.backend === 'llamaCPP'
      ? hermesContextSize(
          size,
          typeof textInference.maxContextSizeFromModel === 'number'
            ? textInference.maxContextSizeFromModel
            : undefined,
        )
      : size
  const toolUse = catalogModelToolUse(textInference.backend, textInference.activeLlmModel)
  const embeddingModelName = readinessEmbeddingModel(textInference, options.capabilities)
  const readinessServiceName =
    textInference.backend === 'openVINO' ? 'openvino-backend' : 'llamacpp-backend'
  const readinessDevice = textInference.readinessDeviceChoice(readinessServiceName)
  return {
    sessionId: options.sessionId,
    ...(options.sessionRef ? { sessionRef: options.sessionRef } : {}),
    ...(options.taskRun ? { taskRun: options.taskRun } : {}),
    ...(options.followUp ? { followUp: options.followUp } : {}),
    ...(options.followedRun ? { followedRun: options.followedRun } : {}),
    workspaceDir: options.workspaceDir,
    modelConfig: {
      source: 'local',
      model: servedModelId,
      backend: textInference.backend as 'llamaCPP' | 'openVINO',
      device: textInference.getCurrentDeviceId() ?? undefined,
      deviceName: textInference.getCurrentDeviceName() ?? undefined,
      baseUrl: openAiApiBase(baseUrl),
      contextWindow: hermesWindow(textInference.effectiveContextWindow),
      supportsVision: textInference.modelSupportsVision,
      supportsToolCalling: toolUse.toolCalling,
      supportsAgentic: toolUse.agentic,
      samplingParams: buildSamplingParams(textInference),
      ...maxOutputTokens,
    },
    toolSpecs,
    mediaAgent,
    presetName: options.presetName,
    instructions: options.instructions,
    ...(options.ownsPrompt ? { ownsPrompt: true } : {}),
    ...(options.harness === 'hermes' ? { harness: 'hermes' as const } : {}),
    capabilities: options.capabilities,
    unsandboxed: options.unsandboxed,
    ...folderOverridesOf(options.folderOverrides),
    keepModelsLoaded: useDeveloperSettings().keepModelsLoaded,
    ...(options.responseLocale ? { responseLocale: options.responseLocale } : {}),
    ...(options.overviewChrome ? { overviewChrome: options.overviewChrome } : {}),
    ...(options.answer ? { answer: options.answer } : {}),
    planningThinkingOnly:
      textInference.modelSupportsThinkingToggle &&
      textInference.thinkingEnabled &&
      options.planningThinkingOnly,
    ...embeddingConfigOf(textInference),
    ...(options.documentContext ? { documentContext: options.documentContext } : {}),
    ...(activeModel
      ? {
          readiness: {
            serviceName: readinessServiceName,
            llmModelName: activeModel,
            contextSize:
              textInference.contextSize !== undefined
                ? hermesWindow(textInference.contextSize)
                : undefined,
            modelArgs:
              textInference.backend === 'llamaCPP'
                ? textInference.activeLlmModel?.llamaCppArgs
                : undefined,
            ...(readinessDevice ? { device: readinessDevice } : {}),
            ...(embeddingModelName ? { embeddingModelName } : {}),
          },
        }
      : {}),
  }
}

export type TurnMetadata = {
  usage?: {
    inputTokens?: number
    outputTokens?: number
    cacheReadTokens?: number
    cacheWriteTokens?: number
    costUsd?: number
  }
  contextUsage?: { tokens: number | null; contextWindow: number; percent: number | null }
  lastStep?: { inputTokens: number; outputTokens: number; cacheReadTokens: number }
}

export function latestTurnMetadata<K extends keyof TurnMetadata>(
  messages: UIMessage[],
  key: K,
): TurnMetadata[K] {
  const latest = [...messages]
    .reverse()
    .find((m) => (m.metadata as TurnMetadata | undefined)?.[key])
  return (latest?.metadata as TurnMetadata | undefined)?.[key]
}

/** Sent as `chat.regenerate`'s body: the harness turn main rewinds to just before. */
export type RegenerateBody = { rewindTurnId: string; editedPrompt?: boolean }

type StoreTool = (input: Record<string, unknown>, sessionId: string) => Promise<unknown>

type ErrorSink = { report: (error: unknown, overrides: Record<string, unknown>) => void }

/** The turn machinery of one Agent Session: what Agent Mode renders while that session is open. */
export type AgentSessionRuntime = {
  sessionId: string
  chat: Chat<UIMessage>
  processing: Ref<boolean>
  /** Where the session's turn stands in the Turn Queue; null while it has none. */
  turnState: Ref<AgentTurnState | null>
  /** 1-based place in the Turn Queue while queued; null when unknown or not waiting. */
  queuePosition: Ref<number | null>
  /** What the user is asked while paused; null otherwise. */
  pauseReason: Ref<PauseReason | null>
  toolProgress: Ref<Record<string, string>>
  toolImages: Ref<Record<string, AgentToolImage[]>>
  /** A turn streams into this runtime, or waits to be adopted from the kernel snapshot. */
  hasTurn: () => boolean
  /**
   * Turns a regenerate rewound off the branch: their answers are gone from
   * what the model sees, so a failed re-run leaves the view without them too.
   */
  rewoundTurnIds: ReadonlySet<string>
  /** Cancel the turn this runtime streams, or whatever main holds open for the session. */
  cancel: () => Promise<void>
}

type SessionRuntime = AgentSessionRuntime & {
  onChunk: (turnId: string, chunk: unknown) => void
  onToolProgress: (turnId: string, toolCallId: string, text: string) => void
  onToolImage: (image: AgentToolImage) => void
  onTurnState: (turnId: string, state: AgentTurnState, pauseReason?: PauseReason) => void
  /** Records that the turn with this id left the branch to make room for a regenerate. */
  onTurnRewound: (rewoundTurnId: string) => void
  onTurnDone: (turnId: string) => void
  onQueuePosition: (turnId: string, position: number | undefined) => void
  resume: (turn: AgentTurnSnapshot) => void
  observe: (turnId: string, origin?: AgentTurnOrigin, turn?: AgentTurnSnapshot) => void
  dispose: () => void
}

function createSessionRuntime(options: {
  sessionId: string
  errors: ErrorSink
  describeTurnError?: (message: string) => string | undefined
  initialMessages: UIMessage[]
  finishedTurns: Set<string>
  buildTurnConfig: (sessionId: string) => Promise<AgentModeTurnConfig>
  onTurnSubmitted?: (sessionId: string) => void
  onTurnAdopted?: (sessionId: string) => void
  /** An adopted turn rewound another off the branch; its answers left the chat and the view. */
  onAdoptedRewound?: (sessionId: string, messageIds: string[]) => void
  onTurnSettled?: (sessionId: string) => void
  onAdoptedTurnDone?: (sessionId: string) => void
  onTurnPaused?: (sessionId: string) => void
  quietTurnErrors?: (sessionId: string) => boolean
}): SessionRuntime {
  const { sessionId, finishedTurns } = options
  const scope = effectScope()
  const processing = ref(false)
  const turnState = ref<AgentTurnState | null>(null)
  const queuePosition = ref<number | null>(null)
  const pauseReason = ref<PauseReason | null>(null)
  const toolProgress = ref<Record<string, string>>({})
  const toolImages = ref<Record<string, AgentToolImage[]>>({})
  let activeTurn: ActiveTurn | null = null

  // Resume state: a renderer that (re)connects while main is mid-turn adopts
  // that turn from the kernel snapshot. `pendingResume` holds it between the
  // snapshot install and the transport's reconnectToStream, and buffers any
  // stream chunks that win that race. `adoptedTurnId` marks a turn whose
  // processing flag has no sendMessage finally to clear it; it clears once the
  // resumed stream has been consumed.
  let pendingResume: { turn: AgentTurnSnapshot; chunks: unknown[] } | null = null
  let adoptedTurnId: string | null = null
  // A turn another window started, followed live from its first event. The window that
  // started it saves the transcript, so this one only shows it.
  let observedTurnId: string | null = null
  let observedRewind: { turnId: string; rewindTurnId: string; before: UIMessage[] } | null = null

  const transport: ChatTransport<UIMessage> = {
    sendMessages: async ({ messages, abortSignal, body }) => {
      const lastUserMessage = [...messages].reverse().find((m) => m.role === 'user')
      const prompt = userMessagePrompt(lastUserMessage)

      const turnId = crypto.randomUUID()
      // Frozen here: settings edited after Send apply to the next turn.
      const built = await options.buildTurnConfig(sessionId)
      const rewindBody = body as RegenerateBody | undefined
      const rewindTurnId = rewindBody?.rewindTurnId
      const config = {
        ...built,
        ...(rewindTurnId ? { rewindTurnId } : {}),
        ...(rewindTurnId && rewindBody?.editedPrompt === true ? { editedPrompt: true } : {}),
        ...(lastUserMessage ? { userMessageId: lastUserMessage.id } : {}),
      }

      return new ReadableStream<UIMessageChunk>({
        start: (controller) => {
          activeTurn = { sessionId, turnId, controller, closed: false }
          if (abortSignal?.aborted) {
            activeTurn = null
            controller.close()
            return
          }
          abortSignal?.addEventListener('abort', () => {
            window.electronAPI.agentMode.cancel(sessionId, turnId)
          })
          turnState.value = 'queued'
          options.onTurnSubmitted?.(sessionId)
          const fail = (errorText: string) => {
            if (activeTurn?.turnId !== turnId || activeTurn.closed) return
            activeTurn.closed = true
            try {
              controller.enqueue({ type: 'error', errorText })
              controller.close()
            } catch {
              // Stream already closed.
            }
            activeTurn = null
          }
          window.electronAPI.agentMode
            .startTurn(turnId, prompt, config)
            // A refused start emits no done event, so it would otherwise hang open.
            .then((result) => {
              if (!result.success) fail(result.error ?? 'The agent turn could not start.')
            })
            .catch((error) => fail(extractMessage(error)))
        },
        cancel: () => {
          if (activeTurn?.turnId === turnId) {
            activeTurn.closed = true
            activeTurn = null
          }
          window.electronAPI.agentMode.cancel(sessionId, turnId)
        },
      })
    },
    /**
     * A renderer that (re)connected while main was mid-turn: adopt the turn
     * the kernel snapshot named, replaying its accumulated chunks as this
     * stream's opening content. Fresh events (seq above the snapshot) then
     * append through the normal chunk handler.
     */
    reconnectToStream: async () => {
      const pending = pendingResume
      pendingResume = null
      if (!pending || finishedTurns.has(pending.turn.turnId)) return null
      const { turn } = pending
      options.onTurnAdopted?.(sessionId)
      processing.value = true
      adoptedTurnId = turn.turnId
      turnState.value = turn.state
      queuePosition.value = turn.state === 'queued' ? (turn.queuePosition ?? null) : null
      pauseReason.value = turn.state === 'paused' ? (turn.pauseReason ?? null) : null
      toolProgress.value = { ...turn.toolProgress }
      const restoredImages: Record<string, AgentToolImage[]> = {}
      for (const [toolCallId, images] of Object.entries(turn.toolImages)) {
        restoredImages[toolCallId] = [...images]
      }
      toolImages.value = restoredImages
      // The adopted turn replaced a rewound one: its answers leave this chat before streaming.
      if (turn.rewoundTurnId) {
        rewoundTurnIds.add(turn.rewoundTurnId)
        const rewoundAnswers = chat.messages.filter(
          (message) =>
            (message.metadata as { harnessTurnId?: unknown } | undefined)?.harnessTurnId ===
            turn.rewoundTurnId,
        )
        if (rewoundAnswers.length > 0) {
          chat.messages = chat.messages.filter((message) => !rewoundAnswers.includes(message))
          options.onAdoptedRewound?.(
            sessionId,
            rewoundAnswers.map((message) => message.id),
          )
        }
      }
      return new ReadableStream<UIMessageChunk>({
        start: (controller) => {
          activeTurn = { sessionId, turnId: turn.turnId, controller, closed: false }
          // Snapshot chunks first, then any that raced the adoption.
          for (const chunk of [...turn.chunks, ...pending.chunks]) {
            try {
              controller.enqueue(chunk as UIMessageChunk)
            } catch {
              break
            }
          }
        },
        cancel: () => {
          if (activeTurn?.turnId === turn.turnId) {
            activeTurn.closed = true
            activeTurn = null
          }
          window.electronAPI.agentMode.cancel(sessionId, turn.turnId)
        },
      })
    },
  }

  const chat = markRaw(
    new Chat<UIMessage>({
      transport,
      messages: options.initialMessages,
      onError: (error) => {
        options.errors.report(error, {
          category: 'inference',
          code: 'agent/turn-failed',
          userMessage:
            options.describeTurnError?.(extractMessage(error)) ??
            `Agent turn failed: ${extractMessage(error)}`,
          surface: options.quietTurnErrors?.(sessionId) ? 'silent' : 'toast',
        })
      },
    }),
  )

  scope.run(() => {
    watch(processing, (isProcessing, wasProcessing) => {
      if (isProcessing) return
      turnState.value = null
      queuePosition.value = null
      pauseReason.value = null
      if (wasProcessing) options.onTurnSettled?.(sessionId)
    })
  })

  function onChunk(turnId: string, chunk: unknown): void {
    if (pendingResume && pendingResume.turn.turnId === turnId) {
      pendingResume.chunks.push(chunk)
      return
    }
    if (!activeTurn || activeTurn.turnId !== turnId || activeTurn.closed) return
    try {
      activeTurn.controller.enqueue(chunk as UIMessageChunk)
    } catch {
      // Stream already closed (e.g. user aborted) — drop the chunk.
    }
  }

  function onToolProgress(turnId: string, toolCallId: string, text: string): void {
    if (pendingResume && pendingResume.turn.turnId === turnId) {
      pendingResume.turn.toolProgress = { ...pendingResume.turn.toolProgress, [toolCallId]: text }
      return
    }
    if (!activeTurn || activeTurn.turnId !== turnId) return
    toolProgress.value = { ...toolProgress.value, [toolCallId]: text }
  }

  function onToolImage(image: AgentToolImage): void {
    if (pendingResume && pendingResume.turn.turnId === image.turnId) {
      const pendingShown = pendingResume.turn.toolImages[image.toolCallId] ?? []
      pendingResume.turn.toolImages = {
        ...pendingResume.turn.toolImages,
        [image.toolCallId]: [...pendingShown, { type: 'agent-tool-image', ...image }],
      }
      return
    }
    if (!activeTurn || activeTurn.turnId !== image.turnId) return
    const shown = toolImages.value[image.toolCallId] ?? []
    toolImages.value = { ...toolImages.value, [image.toolCallId]: [...shown, image] }
  }

  function onTurnState(turnId: string, state: AgentTurnState, reason?: PauseReason): void {
    const reasonNow = state === 'paused' ? reason : undefined
    if (pendingResume && pendingResume.turn.turnId === turnId) {
      pendingResume.turn = { ...pendingResume.turn, state, pauseReason: reasonNow }
      return
    }
    if (!activeTurn || activeTurn.turnId !== turnId) return
    const was = turnState.value
    turnState.value = state
    pauseReason.value = reasonNow ?? null
    if (state !== 'queued') queuePosition.value = null
    if (state === 'paused' && was !== 'paused') options.onTurnPaused?.(sessionId)
  }

  function onQueuePosition(turnId: string, position: number | undefined): void {
    if (pendingResume && pendingResume.turn.turnId === turnId) {
      pendingResume.turn = { ...pendingResume.turn, queuePosition: position }
      return
    }
    if (!activeTurn || activeTurn.turnId !== turnId) return
    queuePosition.value = position ?? null
  }

  function onTurnDone(turnId: string): void {
    if (!activeTurn || activeTurn.turnId !== turnId || activeTurn.closed) return
    activeTurn.closed = true
    try {
      activeTurn.controller.close()
    } catch {
      // Already closed.
    }
    activeTurn = null
  }

  // Turn ids are unique per session, so entries just accumulate: a stale one
  // can only mean a turn that really did leave the branch.
  const rewoundTurnIds = new Set<string>()

  function onTurnRewound(rewoundTurnId: string): void {
    rewoundTurnIds.add(rewoundTurnId)
  }

  function resume(turn: AgentTurnSnapshot): void {
    // Only a runtime with no turn of its own resumes — a turn started here
    // since boot must not be displaced by a snapshot that predates it.
    if (activeTurn || pendingResume || finishedTurns.has(turn.turnId)) return
    pendingResume = { turn, chunks: [] }
    chat
      .resumeStream()
      .catch((error: unknown) => {
        if (pendingResume?.turn.turnId === turn.turnId) pendingResume = null
        if (adoptedTurnId === turn.turnId) {
          adoptedTurnId = null
          processing.value = false
        }
        if (observedTurnId === turn.turnId) observedTurnId = null
        settleObservedRewind(turn.turnId)
        options.errors.report(error, {
          category: 'inference',
          code: 'agent/resume-failed',
          userMessage: `Could not resume the interrupted agent turn: ${extractMessage(error)}`,
          surface: 'toast',
        })
      })
      .then(() => {
        // resumeStream resolved: whatever it did, a turn left pending was
        // never adopted (reconnectToStream consumed it or bailed).
        if (pendingResume?.turn.turnId === turn.turnId) pendingResume = null
        if (adoptedTurnId !== turn.turnId) return
        // The stream is fully consumed here, so the transcript is complete; it
        // is saved before the turn counts as settled.
        adoptedTurnId = null
        settleObservedRewind(turn.turnId)
        if (observedTurnId === turn.turnId) observedTurnId = null
        else options.onAdoptedTurnDone?.(sessionId)
        processing.value = false
      })
  }

  /**
   * Follow a turn another window started (the remote kernel's other device): from its first
   * event, ahead of every chunk, or from the kernel snapshot halfway through. The asking
   * message goes in first: a resumed stream otherwise continues whatever assistant message
   * came last.
   */
  function observe(
    turnId: string,
    origin: AgentTurnOrigin | undefined,
    turn: AgentTurnSnapshot = {
      sessionId,
      turnId,
      state: 'queued',
      chunks: [],
      toolProgress: {},
      toolImages: {},
    },
  ): void {
    if (activeTurn || pendingResume || finishedTurns.has(turnId)) return
    if (origin) showAskingMessage(turnId, origin)
    observedTurnId = turnId
    resume(turn)
  }

  /**
   * The asking message as its window sent it. A known one is a regenerate or a resend, which
   * drops what followed it there, and an edit also changed its text.
   */
  function showAskingMessage(turnId: string, origin: AgentTurnOrigin): void {
    const at = chat.messages.findIndex((message) => message.id === origin.userMessageId)
    if (at < 0) {
      chat.messages = [
        ...chat.messages,
        { id: origin.userMessageId, role: 'user', parts: [{ type: 'text', text: origin.prompt }] },
      ]
      return
    }
    const before = chat.messages
    const asked = before[at]
    const dropped = before.slice(at + 1)
    const shown =
      userMessagePrompt(asked) === origin.prompt
        ? asked
        : { ...asked, parts: withPromptText(asked.parts, origin.prompt) }
    if (dropped.length === 0 && shown === asked) return
    chat.messages = [...before.slice(0, at), shown]
    if (origin.rewindTurnId) observedRewind = { turnId, rewindTurnId: origin.rewindTurnId, before }
    if (dropped.length > 0) {
      options.onAdoptedRewound?.(
        sessionId,
        dropped.map((message) => message.id),
      )
    }
  }

  /** Main refused a followed regenerate before its rewind: the view gets its answers back. */
  function settleObservedRewind(turnId: string): void {
    const rewind = observedRewind
    if (rewind?.turnId !== turnId) return
    observedRewind = null
    if (rewoundTurnIds.has(rewind.rewindTurnId)) return
    if (chat.messages.at(-1)?.role === 'assistant') return
    chat.messages = rewind.before
  }

  async function cancel(): Promise<void> {
    if (activeTurn) {
      await window.electronAPI.agentMode.cancel(sessionId, activeTurn.turnId)
    } else if (sessionId) {
      await window.electronAPI.agentMode.cancel(sessionId)
    }
  }

  return markRaw({
    sessionId,
    chat,
    processing,
    turnState,
    queuePosition,
    pauseReason,
    toolProgress,
    toolImages,
    hasTurn: () => processing.value || activeTurn !== null || pendingResume !== null,
    rewoundTurnIds,
    cancel,
    onChunk,
    onToolProgress,
    onToolImage,
    onTurnState,
    onTurnRewound,
    onTurnDone,
    onQueuePosition,
    resume,
    observe,
    dispose: () => scope.stop(),
  })
}

/**
 * One turn runtime per Agent Session, created on demand. Kernel agent events are
 * routed by the session id they carry, so a session's transcript, tool progress
 * and images only ever change for its own turns.
 */
export function createAgentTurnRuntimes(options: {
  errors: ErrorSink
  /** The user's wording for a turn error main sent as a known reason. */
  describeTurnError?: (message: string) => string | undefined
  buildTurnConfig: (sessionId: string) => Promise<AgentModeTurnConfig>
  /** Tools the store implements itself (e.g. offer_game_agent); media tools execute in main. */
  storeTools?: Record<string, StoreTool>
  /** A turn was handed to main; its user message is in the runtime's transcript. */
  onTurnSubmitted?: (sessionId: string) => void
  /** A turn main still holds was adopted from the kernel snapshot. */
  onTurnAdopted?: (sessionId: string) => void
  /** An adopted turn rewound another off the branch; its answers left the chat and the view. */
  onAdoptedRewound?: (sessionId: string, messageIds: string[]) => void
  /** The transcript a newly created runtime starts from (the session record's). */
  initialMessages?: (sessionId: string) => UIMessage[]
  /** A session's turn has ended — completed, failed, stopped or adopted-and-done. */
  onTurnSettled?: (sessionId: string) => void
  /** A turn adopted from the kernel snapshot ended; nothing else saves its transcript. */
  onAdoptedTurnDone?: (sessionId: string) => void
  /** A session's running turn started waiting on the user. */
  onTurnPaused?: (sessionId: string) => void
  /** A failed turn whose caller records the failure itself is not toasted. */
  quietTurnErrors?: (sessionId: string) => boolean
  /** A session record file was written, by this window or another one. */
  onSessionStored?: (sessionId: string) => void
}) {
  const runtimes = shallowRef<Record<string, SessionRuntime>>({})
  const runningTools = new Map<string, { sessionId: string; abort: AbortController }>()
  // Turn ids that finished in this renderer — reconnecting onto one would hang
  // the resumed stream open forever. Bounded by session length, not cleared.
  const finishedTurns = new Set<string>()

  // Runtimes are created lazily, often outside the store's setup, so their
  // watchers are parented to the scope the store was set up in.
  const parentScope = getCurrentScope()

  function ensureRuntime(sessionId: string): SessionRuntime {
    const existing = runtimes.value[sessionId]
    if (existing) return existing
    const create = () =>
      createSessionRuntime({
        sessionId,
        errors: options.errors,
        describeTurnError: options.describeTurnError,
        initialMessages: options.initialMessages?.(sessionId) ?? [],
        finishedTurns,
        buildTurnConfig: options.buildTurnConfig,
        onTurnSubmitted: options.onTurnSubmitted,
        onTurnAdopted: options.onTurnAdopted,
        onAdoptedRewound: options.onAdoptedRewound,
        onTurnSettled: options.onTurnSettled,
        onAdoptedTurnDone: options.onAdoptedTurnDone,
        onTurnPaused: options.onTurnPaused,
        quietTurnErrors: options.quietTurnErrors,
      })
    const created = parentScope ? parentScope.run(create)! : create()
    runtimes.value = { ...runtimes.value, [sessionId]: created }
    return created
  }

  function runtimeFor(sessionId: string): AgentSessionRuntime {
    return ensureRuntime(sessionId)
  }

  function runtimeOf(sessionId: string): AgentSessionRuntime | undefined {
    return runtimes.value[sessionId]
  }

  /** Drop a session's runtime once it holds no turn; its transcript lives on in the record. */
  function release(sessionId: string): void {
    const runtime = runtimes.value[sessionId]
    if (!runtime || runtime.hasTurn()) return
    runtime.dispose()
    const next = { ...runtimes.value }
    delete next[sessionId]
    runtimes.value = next
  }

  const anyTurnOpen = computed(() =>
    Object.values(runtimes.value).some((runtime) => runtime.processing.value),
  )

  registerAgentModeIpc({
    onStreamChunk: ({ sessionId, turnId, chunk }) => {
      runtimes.value[sessionId]?.onChunk(turnId, chunk)
    },
    onToolProgress: ({ sessionId, turnId, toolCallId, text }) => {
      runtimes.value[sessionId]?.onToolProgress(turnId, toolCallId, text)
    },
    onToolImage: (image) => {
      runtimes.value[image.sessionId]?.onToolImage(image)
    },
    onTurnState: ({ sessionId, turnId, state, pauseReason, origin }) => {
      // A turn's first event names what asked it; a window that did not start it follows it.
      if (origin && !finishedTurns.has(turnId)) ensureRuntime(sessionId).observe(turnId, origin)
      runtimes.value[sessionId]?.onTurnState(turnId, state, pauseReason)
    },
    onTurnRewound: ({ sessionId, rewoundTurnId }) => {
      runtimes.value[sessionId]?.onTurnRewound(rewoundTurnId)
    },
    onTurnDone: ({ sessionId, turnId }) => {
      finishedTurns.add(turnId)
      runtimes.value[sessionId]?.onTurnDone(turnId)
    },
    onQueuePosition: ({ sessionId, turnId, position }) => {
      runtimes.value[sessionId]?.onQueuePosition(turnId, position)
    },
    onExecuteTool: async ({ requestId, sessionId, toolName, input }) => {
      const abort = new AbortController()
      runningTools.set(requestId, { sessionId, abort })
      try {
        const storeTool = options.storeTools?.[toolName]
        if (!storeTool) throw new Error(`Unknown agent tool: ${toolName}`)
        const result = await storeTool(input, sessionId)
        const plainResult: unknown = JSON.parse(JSON.stringify(result ?? null))
        await window.electronAPI.agentMode.submitToolResult(requestId, plainResult)
      } catch (error) {
        options.errors.report(error, {
          category: 'inference',
          code: 'agent/tool-failed',
          userMessage: `Agent tool '${toolName}' failed: ${extractMessage(error)}`,
          surface: 'silent',
        })
        await window.electronAPI.agentMode.submitToolResult(
          requestId,
          undefined,
          extractMessage(error),
        )
      } finally {
        runningTools.delete(requestId)
      }
    },
    onSessionStored: (sessionId) => options.onSessionStored?.(sessionId),
    onSnapshot: (snapshot) => {
      for (const turn of snapshot.state.agentTurns) {
        if (finishedTurns.has(turn.turnId)) continue
        const runtime = ensureRuntime(turn.sessionId)
        if (turn.startedElsewhere) runtime.observe(turn.turnId, turn.origin, turn)
        else runtime.resume(turn)
      }
    },
  })

  function abortRunningTools(sessionId: string): void {
    for (const [requestId, tool] of runningTools) {
      if (tool.sessionId !== sessionId) continue
      tool.abort.abort()
      runningTools.delete(requestId)
    }
  }

  return { runtimes, runtimeFor, runtimeOf, release, anyTurnOpen, abortRunningTools }
}
