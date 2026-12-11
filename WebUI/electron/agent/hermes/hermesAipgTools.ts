import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { appLoggerInstance } from '../../observability/logger.ts'
import { sessionMediaOf } from '../piSessionLifecycle.ts'
import { SANDBOX_ATTACHMENTS_DIR, type AttachmentsFolder } from '../workspaceAttachments.ts'
import { piAgentDir } from '../piSessionStore.ts'
import { resolveCapabilities } from '../capabilities/index.ts'
import type { CapabilityHost } from '../capabilities/types.ts'
import type { MediaTurnSource } from '../capabilities/mediaTurnSource.ts'
import type { SkillSource } from '../piCustomTools.ts'
import type { AgentModeTurnConfig } from '@/types/agentIpc'
import { enabledCapabilityIds } from '@/types/agentCapabilities'
import { hermesSupportsCapability } from '@/lib/agentHarness'
import { turnModelToolUse } from '@/lib/modelToolUse'

const LOG_SOURCE = 'hermes-agent'

export type AipgTurnTools = {
  tools: ToolDefinition[]
  skills: SkillSource[]
  catalog: string
  documentSearch: boolean
  capabilityIds: string[]
}

/** Leaves out what only an Enable Request could switch on: the dashboard has nobody to ask. */
export function withoutSwitchedOffMedia(config: AgentModeTurnConfig): AgentModeTurnConfig {
  if (!config.toolSpecs) return config
  return {
    ...config,
    toolSpecs: config.toolSpecs
      .filter((spec) => !spec.switchedOffTool)
      .map(({ switchedOffWorkflows: _off, ...spec }) => spec),
  }
}

/** The enabled capabilities Hermes can carry, built as the Pi definitions an agent session would get. */
export async function aipgToolsFor(
  config: AgentModeTurnConfig,
  workspaceDir: string,
  attachments: AttachmentsFolder,
  media: MediaTurnSource,
): Promise<AipgTurnTools> {
  const local = config.modelConfig.source === 'local' ? config.modelConfig : {}
  const host: CapabilityHost = {
    sessionId: config.sessionId,
    modelToolUse: turnModelToolUse(local),
    workspaceDir,
    ...(attachments.reference === SANDBOX_ATTACHMENTS_DIR
      ? { attachmentsDir: attachments.dir }
      : {}),
    toolSpecs: config.toolSpecs ?? [],
    agentDir: piAgentDir(),
    contextWindow: config.modelConfig.contextWindow,
    supportsVision: config.modelConfig.supportsVision === true,
    keepModelsLoaded: config.keepModelsLoaded ?? false,
    media,
    sessionMedia: sessionMediaOf(config.sessionRef, workspaceDir),
    ...(config.modelConfig.source === 'local' && config.modelConfig.deviceName
      ? {
          sessionDevice: {
            ...(config.modelConfig.device ? { id: config.modelConfig.device } : {}),
            name: config.modelConfig.deviceName,
          },
        }
      : {}),
    ...(config.embeddingModel
      ? {
          embeddingModel: config.embeddingModel,
          embeddingBackend: config.embeddingBackend ?? 'llamaCPP',
        }
      : {}),
  }
  const ids = enabledCapabilityIds(config).filter(hermesSupportsCapability)
  const { resolved } = await resolveCapabilities(host, ids)
  const carried = resolved.filter(({ capability }) => hermesSupportsCapability(capability.id))
  const tools = carried.flatMap((entry) => entry.tools)
  const skills = carried.flatMap((entry) => entry.skills)
  const catalog = JSON.stringify(
    tools
      .map((tool) => [tool.name, tool.description, tool.parameters] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  )
  const capabilityIds = carried.map(({ capability }) => capability.id)
  appLoggerInstance.info(`hermes capabilities: ${capabilityIds.join(', ') || 'none'}`, LOG_SOURCE)
  const documentSearch = capabilityIds.includes('rag')
  return { tools, skills, catalog, documentSearch, capabilityIds }
}
