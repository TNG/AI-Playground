import type { SettingsBag } from '@/lib/agentSessionSettings'
import { type DeviceChoice, coerceDeviceMap, resolveSessionDevice } from '@/lib/deviceChoice'
import {
  isAdoptable,
  recommendedReasoningEffort,
  resolveSampling,
  toRequestBody,
} from '@/lib/samplingDefaults'
import {
  cloudReasoningCapable,
  type CloudThinkingOffSelection,
  type CloudThinkingOffToggles,
} from '@/lib/cloudReasoning'
import { ovmsMtpRequestFields } from '@/lib/ovmsMtp'
import { boundMaxOutputTokens } from '@/lib/maxOutputTokens'
import {
  llmBackendTypes,
  npuPromptLen,
  reasoningEfforts,
  type InferenceDefaults,
  type ReasoningEffort,
} from '@/types/shared'

type Backend = (typeof llmBackendTypes)[number]
type LocalBackend = Exclude<Backend, 'cloud'>

/** The inference inputs an agent turn config is built from. */
export type InferenceForTurn = {
  samplingRequestBody: Record<string, unknown>
  temperature: number
  maxTokens?: number
  /** `maxTokens` bounded by the window; what a turn may generate. */
  effectiveMaxTokens?: number
  modelSupportsThinkingToggle: boolean
  thinkingEnabled: boolean
  thinkingActive: boolean
  /** Cloud rows: the model passes the strict reasoning gate (advertised / GLM / override). */
  modelSupportsCloudReasoning: boolean
  /** Whether a cloud turn asks the model to think: the gate and the toggle. */
  cloudReasoningActive: boolean
  /** Cloud rows: the resolved off-selection (model word → model/provider bundle → auto). */
  cloudThinkingOff?: CloudThinkingOffSelection
  /** Cloud rows: the server rejected this model's thinking-on request (learned). */
  cloudThinkingAskRejected?: boolean
  effectiveReasoningEffort?: string
  backend: string
  activeModel?: string | null
  localBackendUrl?: string | null
  modelSupportsVision: boolean
  effectiveContextWindow: number
  maxContextSizeFromModel?: unknown
  getCurrentDeviceId: () => string | null | undefined
  getCurrentDeviceName: () => string | null | undefined
  /** The Session device a turn's readiness ships, if it picked a live one. */
  readinessDeviceChoice: (serviceName: string) => DeviceChoice | undefined
  contextSize?: number
  /** Required so a source without it fails to compile instead of silently granting no tools. */
  activeLlmModel:
    | {
        llamaCppArgs?: string
        supportsToolCalling?: boolean
        supportsAgentic?: boolean
      }
    | null
    | undefined
  /** Downloaded embedding model + the local backend that serves it (rag capability). */
  embeddingBackend: 'llamaCPP' | 'openVINO'
  activeEmbeddingModel?: string | null
  llmEmbeddingModels?: readonly { name: string; type: string; downloaded: boolean }[]
}

/** The cloud provider an agent turn config is built against. */
export type CloudForTurn = {
  activeProviderBaseUrl?: string | null
  selectedProviderId: string
  activeProviderAuthStyle: string
  capabilitiesFor: (name: string) => { reasoningAdvertised: boolean }
}

/** The tool toggles that shape an agent turn's tool catalog. */
export type ToolsForTurn = {
  toolDelegationEnabled: boolean
  builtinToolEnablement: Record<string, boolean>
  /** Per-workflow toggles; a workflow left out is enabled. */
  builtinToolPresetEnablement: Record<string, boolean>
  /** The chosen default workflow per "<toolName>:<mediaType>" slot. */
  builtinToolDefaultPresets: Record<string, string>
  /** Speech tools are opt-in on NPU. */
  onNpu?: boolean
}

type CatalogLlm = {
  name: string
  type: string
  supportsVision?: boolean
  supportsThinkingToggle?: boolean
  supportsReasoning?: boolean
  supportsToolCalling?: boolean
  supportsAgentic?: boolean
  maxContextSize?: number
  inferenceDefaults?: InferenceDefaults
  llamaCppArgs?: string
}

type CatalogDevice = { id: string; name?: string; uuid?: string | null; selected?: boolean }

export type StoredCloudProvider = {
  id: string
  baseUrl: string
  authStyle?: string
  /** The provider's checkbox bundle (absent shape = on); a model word wins. */
  thinkingOffToggles?: CloudThinkingOffToggles
  models: readonly string[]
  capabilitiesFor: (name: string) => {
    supportsVision: boolean
    reasoningAdvertised: boolean
    contextLength?: number
    /** The user's Edit-Capabilities override: ask this model to think anyway. */
    overrideReasoning?: boolean
    /** The resolved off-selection: the model's word, or a checkbox bundle. */
    thinkingOff?: CloudThinkingOffSelection
    /** The ask direction's learned state: the server rejected the ask. */
    thinkingAskRejected?: boolean
  }
}

/** Everything the stored settings are resolved against. */
export type StoredInferenceCatalog = {
  models: readonly CatalogLlm[]
  embeddingModels: readonly { name: string; type: string; downloaded: boolean }[]
  services: readonly {
    backend: LocalBackend
    baseUrl?: string
    devices: readonly CatalogDevice[]
    ovmsMtpArmed?: boolean
  }[]
  cloudProviders: readonly StoredCloudProvider[]
  selectedCloudProviderId: string
  /** The local backend document search runs on while the chat backend is cloud. */
  cloudEmbeddingBackend: LocalBackend
  presetTemperature?: number
  presetContextSize?: number
  presetMaxTokens?: number
}

export type StoredSessionInference = {
  inference: InferenceForTurn
  /** The user's own system prompt; empty or absent means the preset's. */
  systemPrompt?: string
  cloud: CloudForTurn
  tools: ToolsForTurn
}

const DEFAULT_TEMPERATURE = 0.7
const DEFAULT_CONTEXT_SIZE = 8192
const DEFAULT_MAX_TOKENS = 1024

/** Bag device keys per chat backend — the backendServices store names them by service. */
const SERVICE_OF: Record<string, string> = {
  llamaCPP: 'llamacpp-backend',
  openVINO: 'openvino-backend',
}

const asRecord = <T>(value: unknown): Record<string, T> =>
  value && typeof value === 'object' ? { ...(value as Record<string, T>) } : {}

const numberOr = (value: unknown, fallback: number | undefined): number | undefined =>
  typeof value === 'number' ? value : fallback

const knownEffort = (value: unknown): ReasoningEffort | undefined =>
  reasoningEfforts.includes(value as ReasoningEffort) ? (value as ReasoningEffort) : undefined

/** The selected entry if it is still offered, else the first — how the live pickers resolve. */
function pick<T extends { name: string }>(entries: readonly T[], selected: unknown): T | undefined {
  return entries.find((entry) => entry.name === selected) ?? entries[0]
}

/**
 * A chat-preset settings bag (Default Settings with a session's settings laid over it)
 * resolved into turn inputs, without touching the live controls.
 */
export function storedSessionInference(
  bag: SettingsBag,
  catalog: StoredInferenceCatalog,
): StoredSessionInference {
  const backend: Backend = (llmBackendTypes as readonly unknown[]).includes(bag.backend)
    ? (bag.backend as Backend)
    : 'llamaCPP'
  const selectedModels = asRecord<string | null>(bag.selectedModels)

  const providerId =
    typeof bag.cloudProviderId === 'string' ? bag.cloudProviderId : catalog.selectedCloudProviderId
  const provider = catalog.cloudProviders.find((entry) => entry.id === providerId)

  const local = backend === 'cloud' ? undefined : backend
  const service = local ? catalog.services.find((entry) => entry.backend === local) : undefined
  const model =
    backend === 'cloud'
      ? undefined
      : pick(
          catalog.models.filter((entry) => entry.type === backend),
          selectedModels[backend],
        )
  const cloudModel =
    backend === 'cloud' && provider
      ? pick(
          provider.models.map((name) => ({ name })),
          selectedModels.cloud,
        )?.name
      : undefined
  const cloudCaps = cloudModel && provider ? provider.capabilitiesFor(cloudModel) : undefined

  // A Session that picked its own device runs on it; the machine selection is
  // the fallback (and what a Session without a pick inherits).
  const bagDevices = coerceDeviceMap(bag.devices)
  const sessionDevice = local ? bagDevices[SERVICE_OF[local]] : undefined
  const device = service ? resolveSessionDevice(service.devices, sessionDevice) : undefined
  const onNpu = backend === 'openVINO' && !!device?.id.includes('NPU')

  const maxContextSize = backend === 'cloud' ? cloudCaps?.contextLength : model?.maxContextSize
  const requested =
    numberOr(bag.requestedContextSize, numberOr(bag.contextSize, catalog.presetContextSize)) ??
    DEFAULT_CONTEXT_SIZE
  const contextSize =
    backend !== 'cloud' && maxContextSize !== undefined
      ? Math.min(requested, maxContextSize)
      : requested
  const effectiveContextWindow =
    backend === 'openVINO' && !onNpu
      ? (maxContextSize ?? 0)
      : backend === 'cloud'
        ? (maxContextSize ?? contextSize)
        : onNpu
          ? npuPromptLen(contextSize)
          : contextSize

  const thinkingEnabled = typeof bag.thinkingEnabled === 'boolean' ? bag.thinkingEnabled : true
  const supportsThinkingToggle = model?.supportsThinkingToggle === true
  const thinkingActive = supportsThinkingToggle
    ? thinkingEnabled
    : model?.supportsReasoning === true
  // The strict gate mirrors the live store's cloud rows: the provider's word,
  // a GLM id, or the user's capability override — never the assumed
  // `supportsReasoning` a silent provider falls back to.
  const modelSupportsCloudReasoning =
    backend === 'cloud' &&
    !!cloudModel &&
    cloudReasoningCapable({
      model: cloudModel,
      reasoningAdvertised: cloudCaps?.reasoningAdvertised,
      overrideReasoning: cloudCaps?.overrideReasoning,
    })
  const cloudReasoningActive = modelSupportsCloudReasoning && thinkingEnabled
  const cloudThinkingOff = cloudCaps?.thinkingOff
  const cloudThinkingAskRejected = cloudCaps?.thinkingAskRejected === true || undefined
  const sampling = resolveSampling(model?.inferenceDefaults, thinkingActive)

  let temperature = numberOr(bag.temperature, catalog.presetTemperature) ?? DEFAULT_TEMPERATURE
  if (
    sampling.temperature !== undefined &&
    catalog.presetTemperature === undefined &&
    isAdoptable(temperature, numberOr(bag.temperatureFromModel, undefined), DEFAULT_TEMPERATURE)
  ) {
    temperature = sampling.temperature
  }

  const modelEffort = recommendedReasoningEffort(model?.inferenceDefaults)
  let effort = knownEffort(bag.reasoningEffort)
  if (modelEffort !== undefined && isAdoptable(effort, knownEffort(bag.reasoningEffortFromModel))) {
    effort = modelEffort
  }

  const samplingRequestBody: Record<string, unknown> =
    backend === 'cloud'
      ? {}
      : {
          ...toRequestBody(sampling, backend),
          ...(backend === 'openVINO'
            ? ovmsMtpRequestFields(
                service?.ovmsMtpArmed === true,
                numberOr(bag.numAssistantTokens, undefined),
              )
            : {}),
        }

  const embeddingBackend = local ?? catalog.cloudEmbeddingBackend
  const embeddingModel = pick(
    catalog.embeddingModels.filter((entry) => entry.type === embeddingBackend),
    asRecord<string | null>(bag.selectedEmbeddingModels)[embeddingBackend],
  )

  const maxTokens = numberOr(bag.maxTokens, catalog.presetMaxTokens) ?? DEFAULT_MAX_TOKENS
  const inference: InferenceForTurn = {
    samplingRequestBody,
    temperature,
    maxTokens,
    effectiveMaxTokens: boundMaxOutputTokens(maxTokens, effectiveContextWindow),
    modelSupportsThinkingToggle: supportsThinkingToggle,
    thinkingEnabled,
    thinkingActive,
    modelSupportsCloudReasoning,
    cloudReasoningActive,
    cloudThinkingOff,
    ...(cloudThinkingAskRejected ? { cloudThinkingAskRejected } : {}),
    effectiveReasoningEffort: modelEffort !== undefined ? (effort ?? modelEffort) : undefined,
    backend,
    activeModel: backend === 'cloud' ? cloudModel : model?.name,
    localBackendUrl: service?.baseUrl,
    modelSupportsVision:
      backend === 'cloud' ? cloudCaps?.supportsVision === true : model?.supportsVision === true,
    effectiveContextWindow,
    maxContextSizeFromModel: maxContextSize,
    getCurrentDeviceId: () => device?.id ?? null,
    getCurrentDeviceName: () => device?.name ?? null,
    readinessDeviceChoice: (_serviceName: string) =>
      sessionDevice &&
      device &&
      (device.id === sessionDevice.id || device.uuid === sessionDevice.uuid)
        ? { id: device.id, uuid: device.uuid }
        : undefined,
    contextSize,
    activeLlmModel: model ?? null,
    embeddingBackend,
    activeEmbeddingModel: embeddingModel?.name,
    llmEmbeddingModels: catalog.embeddingModels,
  }

  return {
    inference,
    ...(typeof bag.systemPrompt === 'string' ? { systemPrompt: bag.systemPrompt } : {}),
    cloud: {
      selectedProviderId: providerId,
      activeProviderBaseUrl:
        provider?.baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, '') || undefined,
      activeProviderAuthStyle: provider?.authStyle ?? 'bearer',
      capabilitiesFor: (name) => provider?.capabilitiesFor(name) ?? { reasoningAdvertised: false },
    },
    tools: {
      toolDelegationEnabled:
        typeof bag.toolDelegationEnabled === 'boolean' ? bag.toolDelegationEnabled : true,
      builtinToolEnablement: asRecord<boolean>(bag.builtinToolEnablement),
      builtinToolPresetEnablement: asRecord<boolean>(bag.builtinToolPresetEnablement),
      builtinToolDefaultPresets: asRecord<string>(bag.builtinToolDefaultPresets),
      onNpu,
    },
  }
}
