import type { AgentSessionSettings } from '@/types/agentSessionIpc'
import { MCP_CAPABILITY_PREFIX } from '@/types/agentCapabilities'
import { choiceResolves } from '@/lib/deviceChoice'

type LocalBackend = 'llamaCPP' | 'openVINO'

/** The bag's device map is keyed by backend service name. */
const SERVICE_OF: Record<LocalBackend, string> = {
  llamaCPP: 'llamacpp-backend',
  openVINO: 'openvino-backend',
}

export type SessionSettingsProblemField =
  | 'backend'
  | 'model'
  | 'cloudProvider'
  | 'mcpServer'
  | 'embeddingModel'
  | 'device'
  | 'variant'
  | 'harness'

export type SessionSettingsProblem = { field: SessionSettingsProblemField; value: string }

/** The i18n key naming each field in the prompt-bar message and the settings panel. */
export const PROBLEM_FIELD_LABEL_KEYS: Record<SessionSettingsProblemField, string> = {
  backend: 'AGENT_SETTING_BACKEND',
  model: 'AGENT_SETTING_MODEL',
  cloudProvider: 'AGENT_SETTING_PROVIDER',
  mcpServer: 'AGENT_SETTING_MCP_SERVER',
  embeddingModel: 'AGENT_SETTING_EMBEDDING_MODEL',
  device: 'DEVICE',
  variant: 'AGENT_SETTING_VARIANT',
  harness: 'AGENT_SETTING_HARNESS',
}

/** One problem as the user reads it, e.g. Model “Qwen3-9B” is not installed on this machine. */
export function describeSettingsProblem(
  problem: SessionSettingsProblem,
  labels: Record<string, string | undefined>,
): string {
  // The harness problem is the product-mode gate, so the remedy is a mode
  // switch in the Setup Wizard, not a settings fix.
  if (problem.field === 'harness') {
    return (
      labels.AGENT_SETTINGS_HARNESS_UNUSABLE_DETAIL ??
      'The Hermes Agent harness is only available in agent box mode. Switch modes in the Component Manager to use it.'
    )
  }
  // A model is more often missing than uninstalled, and "no longer available" would
  // mislead about one that was never on this machine.
  const template =
    problem.field === 'model'
      ? (labels.AGENT_SETTINGS_MODEL_UNUSABLE_DETAIL ??
        'Model “{value}” is not installed on this machine.')
      : (labels.AGENT_SETTINGS_UNUSABLE_DETAIL ?? '{setting} “{value}” is no longer available.')
  return template
    .replace('{setting}', labels[PROBLEM_FIELD_LABEL_KEYS[problem.field]] ?? problem.field)
    .replace('{value}', problem.value)
}

/**
 * True when every problem is the Hermes harness's product-mode gate: the only
 * remedy is switching modes, so the prompt-bar note points there instead of
 * at a settings panel.
 */
export function harnessModeProblemOnly(problems: readonly SessionSettingsProblem[]): boolean {
  return problems.length > 0 && problems.every((problem) => problem.field === 'harness')
}

/** Several problems as one sentence per problem. */
export function describeSettingsProblems(
  problems: readonly SessionSettingsProblem[],
  labels: Record<string, string | undefined>,
): string {
  return problems.map((problem) => describeSettingsProblem(problem, labels)).join(' ')
}

/**
 * What the app can serve right now. An empty list (or null) means "not loaded yet".
 * `harnessAvailable` is only assessed for Agent Sessions (the Hermes harness's
 * product-mode gate); absent means "not assessed" and raises no problem.
 */
export type SessionSettingsAvailability = {
  models: readonly { name: string; type: string }[]
  embeddingModels: readonly { name: string; type: string }[]
  services: readonly {
    backend: LocalBackend
    isSetUp: boolean
    devices: readonly { id: string; uuid?: string | null }[]
  }[]
  cloudEnabled: boolean
  cloudProviderIds: readonly string[]
  mcpServerIds: readonly string[] | null
  embeddingBackend: LocalBackend
  harnessAvailable?: boolean
}

/** The stored settings of a sent Agent Session that can no longer be used, one per field. */
export function sessionSettingsProblems(
  settings: AgentSessionSettings,
  available: SessionSettingsAvailability,
): SessionSettingsProblem[] {
  const problems: SessionSettingsProblem[] = []
  const { backend } = settings

  if (backend === 'cloud') {
    if (!available.cloudEnabled) problems.push({ field: 'backend', value: backend })
    else if (
      settings.cloudProviderId !== undefined &&
      !available.cloudProviderIds.includes(settings.cloudProviderId)
    ) {
      problems.push({ field: 'cloudProvider', value: settings.cloudProviderId })
    }
  } else if (backend) {
    const service = available.services.find((s) => s.backend === backend)
    if (service && !service.isSetUp) problems.push({ field: 'backend', value: backend })
    const catalog = available.models.filter((m) => m.type === backend)
    if (settings.model && catalog.length > 0 && !catalog.some((m) => m.name === settings.model)) {
      problems.push({ field: 'model', value: settings.model })
    }
    const device = settings.devices?.[SERVICE_OF[backend]]
    if (
      service?.isSetUp &&
      service.devices.length > 0 &&
      !choiceResolves(service.devices, device)
    ) {
      problems.push({ field: 'device', value: device?.id ?? '' })
    }
  }

  const capabilities = settings.capabilities ?? []
  if (settings.harness === 'hermes' && available.harnessAvailable === false) {
    problems.push({ field: 'harness', value: 'Hermes Agent' })
  }
  if (available.mcpServerIds) {
    for (const id of capabilities) {
      if (!id.startsWith(MCP_CAPABILITY_PREFIX)) continue
      const serverId = id.slice(MCP_CAPABILITY_PREFIX.length)
      if (!available.mcpServerIds.includes(serverId)) {
        problems.push({ field: 'mcpServer', value: serverId })
      }
    }
  }

  const embeddings = available.embeddingModels.filter((m) => m.type === available.embeddingBackend)
  if (
    capabilities.includes('rag') &&
    settings.embeddingModel &&
    embeddings.length > 0 &&
    !embeddings.some((m) => m.name === settings.embeddingModel)
  ) {
    problems.push({ field: 'embeddingModel', value: settings.embeddingModel })
  }
  return problems
}
