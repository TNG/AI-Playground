import { z } from 'zod'
import type { UIMessageChunk } from 'ai'
import { ConversationThreadMetaSchema } from './conversationIpc'
import {
  CLOUD_THINKING_OFF_MECHANISMS,
  CLOUD_THINKING_OFF_SHAPES,
  type CloudThinkingOffSelection,
} from '@/lib/cloudReasoning'

// The chat-turn IPC contract (docs/architecture-target.md §7, step 6): the
// renderer's Chat keeps message state and tool cards, but the AI SDK call
// (`streamText`) lives in main. A turn is submitted as resolved data — model
// config, system prompt, serialized tool specs — and streams back as kernel
// `chat-chunk` events (coalesced at the bus). Tool bodies run in main too; the
// ones that need a human answer or the window itself ask for that one answer
// over `chat:ask` (see `chatRequests.ts`) rather than handing the body back.

/** `textInference.backend` — which inference surface the turn runs on. */
export const ChatBackendSchema = z.enum(['llamaCPP', 'openVINO', 'cloud'])
export type ChatBackend = z.infer<typeof ChatBackendSchema>

export const ChatEmbeddingServiceSchema = z.enum(['llamacpp-backend', 'openvino-backend'])

/**
 * A device a Session's turn runs on: the selector id plus the stable vendor
 * uuid for re-resolving across driver/enumeration changes. Absent means the
 * machine-level selection applies.
 */
export const DeviceChoiceSchema = z.object({
  id: z.string(),
  uuid: z.string().nullable().optional(),
})
export type DeviceChoice = z.infer<typeof DeviceChoiceSchema>

/**
 * Document ids + query for kernel RAG retrieval after GPU admit (step 9).
 * The renderer does not precompute context; main reads the kernel-owned
 * document file, embeds, and augments the system prompt.
 */
export const ChatRagRequestSchema = z.object({
  query: z.string(),
  documentHashes: z.array(z.string()).min(1),
  useGroupRetrieval: z.boolean(),
  embeddingServiceName: ChatEmbeddingServiceSchema,
  embeddingModel: z.string().min(1),
  maxResults: z.number().int().positive(),
  perDocResults: z.number().int().positive(),
})
export type ChatRagRequest = z.infer<typeof ChatRagRequestSchema>

/**
 * How a cloud turn switches a model's thinking off (lib/cloudReasoning): the
 * model's own word — one mechanism — or the provider's checkbox bundle, where
 * an absent shape key means ON. Validated on the wire for both chat
 * (`cloudThinkingOff`) and agent (`agentIpc.ts`) turns.
 */
export const CloudThinkingOffSelectionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('mechanism'),
    mechanism: z.enum(CLOUD_THINKING_OFF_MECHANISMS),
  }),
  z.object({
    kind: z.literal('toggles'),
    toggles: z.partialRecord(z.enum(CLOUD_THINKING_OFF_SHAPES), z.boolean()),
  }),
]) satisfies z.ZodType<CloudThinkingOffSelection>

/**
 * Everything the main-side model factory needs, resolved by the renderer at
 * submit time. Backend selection, sampling and thinking kwargs are renderer
 * state; main re-roots the endpoint per request (the llama-server port moves
 * across mid-turn relaunches) and attaches proxy headers itself.
 */
export const ChatModelConfigSchema = z.object({
  backend: ChatBackendSchema,
  /** Model id as the backend expects it on the wire. */
  modelId: z.string(),
  /** The renderer's live backend base URL (main re-resolves per request). */
  baseUrl: z.string().optional(),
  /** Cloud "default" placeholder: omit `model` from the request body. */
  omitModelInBody: z.boolean().optional(),
  /** Cloud provider the turn calls. Main fetches this base and attaches the stored key. */
  cloud: z
    .object({
      providerId: z.string(),
      upstreamBaseUrl: z.string().optional(),
      authStyle: z.string(),
    })
    .optional(),
  /**
   * Local backend load facts: `runChatTurn` admits the turn as a text request,
   * then loads before streaming. Absent for cloud turns, which are never
   * restarted mid-turn.
   */
  readiness: z
    .object({
      serviceName: z.string(),
      llmModelName: z.string(),
      embeddingModelName: z.string().optional(),
      contextSize: z.number().optional(),
      modelArgs: z.string().optional(),
      /** The Session's device: a launch-time override of the machine selection. */
      device: DeviceChoiceSchema.optional(),
    })
    .optional(),
  /** Sampling the publisher recommends + user settings (`textInference.samplingRequestBody`). */
  samplingRequestBody: z.record(z.string(), z.unknown()).optional(),
  /** Thinking toggles / reasoning effort, merged into `chat_template_kwargs`. */
  chatTemplateKwargs: z.record(z.string(), z.unknown()).optional(),
  temperature: z.number().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  /** Vision-capable model: keep image parts (and cap replayed history images). */
  supportsVision: z.boolean().optional(),
  /** Cloud providers inline reasoning; extract it into reasoning parts. */
  extractReasoning: z.boolean().optional(),
  /**
   * Cloud turns only: ask the provider's model to think, in the dialect its
   * base URL (or, for a resold GLM, its id) implies — see lib/cloudReasoning.
   * Absent or false sends no reasoning parameter at all.
   */
  cloudReasoning: z.boolean().optional(),
  /**
   * Cloud turns only, with `cloudReasoning` present: how thinking is switched
   * off — the model's own Edit-Capabilities word as one mechanism, or a
   * checkbox bundle where an absent shape means ON. Absent on a known
   * provider (nothing stored) falls back to the auto dialect's single shape.
   * See lib/cloudReasoning. Shared with the agent turn contract
   * (`agentIpc.ts` imports the schema below).
   */
  cloudThinkingOff: CloudThinkingOffSelectionSchema.optional(),
  /**
   * Cloud turns only: the ask direction's learned state — this provider
   * already rejected the model's thinking-on request, so an on-turn sends no
   * ask parameter rather than fail. Never affects the off direction.
   */
  cloudThinkingAskRejected: z.boolean().optional(),
  /** Trace context for the turn (no-op unless the developer opted into tracing). */
  trace: z.record(z.string(), z.unknown()).optional(),
  /** Ask llama.cpp for per-token timings in raw chunks (`timings_per_token`). */
  timingsPerToken: z.boolean().optional(),
})
export type ChatModelConfig = z.infer<typeof ChatModelConfigSchema>

/**
 * A chat tool as it crosses to main: name, description and JSON Schema only.
 * The body runs in main unless the tool is on the engine's bridged allowlist.
 */
export const ChatToolSpecSchema = z.object({
  name: z.string().min(1),
  description: z.string(),
  inputSchema: z.record(z.string(), z.unknown()),
})
export type ChatToolSpec = z.infer<typeof ChatToolSpecSchema>

/** Repair data for a comfy tool's malformed workflow field (src/lib/comfyToolRepair). */
export const WorkflowRepairDataSchema = z.object({
  names: z.array(z.string()),
  defaultWorkflow: z.string(),
  /** Media Presets switched off in the Session; the Media Specialist may ask to switch one on. */
  switchedOff: z.array(z.string()).optional(),
  /** The Tool itself is switched off in the Session; the Media Specialist may ask to switch it on. */
  toolSwitchedOff: z.boolean().optional(),
})
export type WorkflowRepairData = z.infer<typeof WorkflowRepairDataSchema>

/** Inner specialist catalog, frozen at submit time (Chat and Agent Mode). */
export const MediaAgentCatalogSchema = z.object({
  system: z.string(),
  toolSpecs: z.array(ChatToolSpecSchema),
  /** Per-workflow prompt guidelines kept out of toolSpecs; main adds the ones a request needs. */
  guidelines: z
    .array(z.object({ workflow: z.string(), text: z.string(), isDefault: z.boolean() }))
    .optional(),
  repairData: z
    .object({
      comfyUI: WorkflowRepairDataSchema.optional(),
      comfyUiImageEdit: WorkflowRepairDataSchema.optional(),
    })
    .optional(),
})
export type MediaAgentCatalog = z.infer<typeof MediaAgentCatalogSchema>

/** UI messages cross as-is; the engine trusts the app's own Chat shapes. */
export const ChatMessageSchema = z.object({ id: z.string(), role: z.string() }).passthrough()

/**
 * Thread fields the engine writes with the messages (step 11). The renderer
 * still holds the live meta; this snapshot is what makes the file durable.
 */
export const ChatTurnPersistSchema = z.object({
  meta: ConversationThreadMetaSchema.nullable(),
  ragHashes: z.array(z.string()),
  lastMainKey: z.string().nullable().optional(),
})
export type ChatTurnPersist = z.infer<typeof ChatTurnPersistSchema>

export const ChatTurnRequestSchema = z.object({
  conversationKey: z.string().min(1),
  trigger: z.enum(['submit-message', 'regenerate-message']),
  /** Regenerate: the message id to redo; submit: absent. */
  messageId: z.string().optional(),
  messages: z.array(ChatMessageSchema),
  /** Base system prompt. RAG augmentation happens in main when `rag` is set. */
  systemPrompt: z.string().nullable(),
  model: ChatModelConfigSchema,
  tools: z.array(ChatToolSpecSchema),
  /** Engine-owned transcript write (step 11). Absent in tests that do not persist. */
  persist: ChatTurnPersistSchema.optional(),
  /** Present when the preset has RAG on and documents are checked. */
  rag: ChatRagRequestSchema.optional(),
  repairData: z
    .object({
      comfyUI: WorkflowRepairDataSchema.optional(),
      comfyUiImageEdit: WorkflowRepairDataSchema.optional(),
    })
    .optional(),
  /** MCP tools are exposed: append running servers' instructions to the prompt. */
  includeMcpInstructions: z.boolean().optional(),
  /** The session's selected MCP servers; instructions follow the selection when set. */
  mcpServerIds: z.array(z.string()).optional(),
  /**
   * Inner specialist catalog, shipped when the turn has the NL `media` tool.
   * Main runs that tool in-process; the renderer only resolves enabled workflows.
   */
  mediaAgent: MediaAgentCatalogSchema.optional(),
  /** Developer setting: skip the GPU swap around in-process media calls. */
  keepModelsLoaded: z.boolean().optional(),
  /** The window `captureScreenshot` is bound to; the tool takes no arguments. */
  screenshotWindow: z.object({ id: z.string(), name: z.string() }).optional(),
  /** Thread title for the TTS file name — the title lives in the renderer's thread list. */
  conversationLabel: z.string().optional(),
  /** The Session whose chat transcript this is; its file replaces the conversation file. */
  sessionRef: z.string().optional(),
  /** The chat preset (and variant) the turn ran with, for its History Entry. */
  presetName: z.string().optional(),
  variant: z.string().optional(),
  /** The reply language the turn was held with, for its Overview Summary update. */
  responseLocale: z.string().optional(),
})
export type ChatTurnRequest = z.infer<typeof ChatTurnRequestSchema>

export const ChatTurnSubmitResultSchema = z.object({
  turnId: z.string(),
})
export type ChatTurnSubmitResult = z.infer<typeof ChatTurnSubmitResultSchema>

/**
 * A running turn's coalesced chunk log at a bus sequence — the resume
 * handshake's replay data. Null when the conversation has no live turn.
 */
export const ChatTurnResumeSchema = z.object({
  turnId: z.string(),
  chunks: z.array(z.record(z.string(), z.unknown())),
  /** Bus sequence the chunks were captured at; apply only events above it. */
  sequence: z.number(),
})
// Chunks cross IPC as records (a full UIMessageChunk zod mirror would dwarf
// the contract); the engine produces them via toUIMessageStream, so the TS
// side states the real element type.
export type ChatTurnResume = Omit<z.infer<typeof ChatTurnResumeSchema>, 'chunks'> & {
  chunks: UIMessageChunk[]
}

/** `chat:resumeTurn` reply: the replay data when a turn is live, else a no-op. */
export const ChatTurnResumeResultSchema = z.object({
  success: z.literal(true),
  active: z.boolean(),
  turnId: z.string().optional(),
  chunks: z.array(z.record(z.string(), z.unknown())).optional(),
  sequence: z.number().optional(),
})
export type ChatTurnResumeResult = Omit<z.infer<typeof ChatTurnResumeResultSchema>, 'chunks'> & {
  chunks?: UIMessageChunk[]
}

export const ChatCancelTurnRequestSchema = z.object({
  conversationKey: z.string().min(1),
  turnId: z.string().min(1),
})
export type ChatCancelTurnRequest = z.infer<typeof ChatCancelTurnRequestSchema>

// ── Nested media specialist run (in-process) ─────────────────────────────────

/**
 * The GPU the session's chat/agent turn runs on, for the media-device consent
 * gate: names don't cross stacks as ids, so the gate matches by name (uuid when
 * both sides have one). Absent for a cloud turn — nothing to compare then.
 */
export const SessionDeviceChoiceSchema = z.object({
  id: z.string().optional(),
  name: z.string(),
  uuid: z.string().nullable().optional(),
})
export type SessionDeviceChoice = z.infer<typeof SessionDeviceChoiceSchema>

export const MediaAgentRunRequestSchema = z.object({
  runKey: z.string().min(1),
  /** Nesting key for the GPU window: the parent chat conversation or agent session. */
  conversationKey: z.string().optional(),
  /** Who owns the resulting media — a chat turn's gallery, or the agent workspace. */
  origin: z.enum(['renderer', 'agent']).optional(),
  request: z.string(),
  /** Parent-provided source image, already a data URI. */
  sourceImage: z.string().optional(),
  ...MediaAgentCatalogSchema.shape,
  /** Developer setting: skip the GPU swap around in-process media calls. */
  keepModelsLoaded: z.boolean().optional(),
  model: ChatModelConfigSchema,
  /** The parent turn's device; absent falls back to `model.trace` (chat turns). */
  sessionDevice: SessionDeviceChoiceSchema.optional(),
})
export type MediaAgentRunRequest = z.infer<typeof MediaAgentRunRequestSchema>

/** The raw tool-agent result; main condenses it into CondensedMediaAgentResult. */
export const MediaAgentRunResultSchema = z.object({
  text: z.string(),
  steps: z.array(
    z.object({
      toolName: z.string(),
      input: z.unknown(),
      output: z.unknown(),
    }),
  ),
})
export type MediaAgentRunResult = z.infer<typeof MediaAgentRunResultSchema>
