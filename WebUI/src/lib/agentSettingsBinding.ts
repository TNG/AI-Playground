import type { LlmBackend, LlmModel } from '@/assets/js/store/textInference'
import type { AgentHarness } from '@/lib/agentHarness'
import type { AgentSettingsSections } from '@/lib/agentSettingsSections'
import type { MediaToolSettings } from '@/lib/mediaToolSettings'
import type { SessionSettingsProblem } from '@/lib/sessionSettingsProblems'
import type { AgentFolderOverrides } from '@/types/agentSessionIpc'
import type { DeviceChoice } from '@/types/chatIpc'

export type AgentSettingsChoice = { label: string; value: string; active: boolean }

/** What the Agent Preset settings tabs read and write. */
export type AgentSettingsBinding = {
  sections: AgentSettingsSections
  backend: LlmBackend
  backendItems: AgentSettingsChoice[]
  setBackend: (backend: string) => void
  currentModel: LlmModel | undefined
  contextSizeSupported: boolean
  contextSize: number
  setContextSize: (contextSize: number) => void
  thinkingToggleSupported: boolean
  thinkingEnabled: boolean
  setThinkingEnabled: (enabled: boolean) => void
  /** Only a session with a capability that ends a planning phase can drop thinking after it. */
  planningPhaseSupported: boolean
  planningThinkingOnly: boolean
  setPlanningThinkingOnly: (enabled: boolean) => void
  maxTokens: number
  /** `maxTokens` bounded by the window, when that is less. */
  effectiveMaxTokens: number
  setMaxTokens: (maxTokens: number) => void
  temperature: number
  setTemperature: (temperature: number) => void
  /** The model reads a reasoning effort, and thinks this turn. */
  reasoningEffortSupported: boolean
  reasoningEffort: string | undefined
  setReasoningEffort: (effort: string) => void
  mtpSupported: boolean
  mtpDraftTokens: number
  setMtpDraftTokens: (tokens: number) => void
  metricsEnabled: boolean
  setMetricsEnabled: (enabled: boolean) => void
  /** The device the dropdown shows for a service (the pick resolved, else the machine selection). */
  sessionDeviceDisplayId: (serviceName: string) => string | undefined
  /** The stored device pick itself; undefined means none (the "same as the session" state). */
  sessionDeviceChoice: (serviceName: string) => DeviceChoice | undefined
  setSessionDevice: (serviceName: string, choice: DeviceChoice) => void
  /**
   * Clears the device pick, returning to "same as the session". Present only on a
   * Settings Template binding — a Session's own device row is the pick to clear.
   */
  clearSessionDevice?: (serviceName: string) => void
  /** The user's own prompt; empty means `presetSystemPrompt`. */
  systemPrompt: string
  presetSystemPrompt: string
  setSystemPrompt: (prompt: string) => void
  /** Hermes is installed and this preset lets its Sessions choose. */
  harnessSupported: boolean
  harness: AgentHarness
  /** The Session has run a turn on `harness`, so the choice is fixed. */
  harnessLocked: boolean
  setHarness: (harness: AgentHarness) => void
  capabilities: string[]
  setCapabilities: (ids: string[]) => void
  capabilityCatalog: AgentCapabilityInfo[]
  /** A Settings Template's folder overrides; a Session's folders are the Session's list. */
  folderOverrides?: AgentFolderOverrides
  setFolderOverrides?: (overrides: AgentFolderOverrides) => void
  embeddingModelName: string
  embeddingModelItems: AgentSettingsChoice[]
  setEmbeddingModel: (modelName: string) => void
  mediaTools: MediaToolSettings
  problems: readonly SessionSettingsProblem[]
  /** Game Agent and Quick Coder keep their model settings in Chat's, so a change there shows here. */
  sharedWithChat: boolean
  /** Set when bound to an Agent's Settings Template: the model pickers write here, not to Chat. */
  template?: AgentTemplateChoices
}

/** The model and provider picks of a Settings Template, which the live controls keep in Chat. */
export type AgentTemplateChoices = {
  model: string
  setModel: (model: string) => void
  cloudProviderId: string
  setCloudProviderId: (providerId: string) => void
}
