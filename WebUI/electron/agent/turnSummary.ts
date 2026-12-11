import { z } from 'zod'
import { appLoggerInstance } from '../observability/logger.ts'
import { enabledCapabilityIds } from '@/types/agentCapabilities'
import { hermesFileTools } from '@/lib/agentHarness'
import type { AgentModeTurnConfig } from '@/types/agentIpc'
import type { AgentTurnEnd } from './agentTurnOutcome.ts'
import { parseHermesModelId } from './hermes/hermesModelId.ts'

export const TURN_SUMMARY_SOURCE = 'turn-summary'

export const TurnSummarySchema = z.object({
  sessionRef: z.string().optional(),
  harnessSessionId: z.string(),
  turnId: z.string(),
  harness: z.enum(['pi', 'hermes']),
  origin: z.enum(['app', 'dashboard', 'channel', 'task-run']),
  preset: z.string().optional(),
  modelSource: z.enum(['local', 'cloud']).optional(),
  backend: z.string().optional(),
  cloudProvider: z.string().optional(),
  model: z.string().optional(),
  device: z.string().optional(),
  deviceName: z.string().optional(),
  contextWindow: z.number().optional(),
  thinking: z.boolean().optional(),
  reasoningEffort: z.string().optional(),
  capabilities: z.array(z.string()).optional(),
  toolNames: z.array(z.string()),
  harnessToolNames: z.array(z.string()).optional(),
  fileTools: z.boolean().optional(),
  toolSearch: z.boolean().optional(),
  startedAt: z.string().optional(),
  endedAt: z.string(),
  outcome: z.enum(['completed', 'failed', 'cancelled']),
  error: z.string().optional(),
})

export type TurnSummary = z.infer<typeof TurnSummarySchema>

export type AgentTurnSummaryInput = {
  config: AgentModeTurnConfig
  turnId: string
  harness: TurnSummary['harness']
  contextWindow: number
  /** What the harness actually carried; for Hermes `aipgToolsFor`'s result, unknown before it ran. */
  capabilities?: string[]
  toolNames: string[]
  /** The harness's own tools, active or not; those in `toolNames` are recorded apart. */
  builtinToolNames?: string[]
  startedAt: Date
  endedAt: Date
  end: AgentTurnEnd
}

const PATH_PLACEHOLDER = '<path>'
const PATH_TOKEN = /(^|[\s"'`([{=:])((?:[A-Za-z]:)?[\\/]|~[\\/])[^\s"'`)\]}]*/g

function withoutPaths(text: string): string {
  return text.replace(PATH_TOKEN, (match, lead: string, root: string, offset: number) =>
    // `://` in a URL is not a path.
    lead === ':' && text.slice(offset + 1, offset + 3) === '//' && root === '/'
      ? match
      : `${lead}${PATH_PLACEHOLDER}`,
  )
}

function originOf(config: AgentModeTurnConfig): TurnSummary['origin'] {
  if (config.taskRun) return 'task-run'
  if (config.answer) return 'channel'
  return 'app'
}

function thinkingAsSent(
  config: AgentModeTurnConfig,
): Pick<TurnSummary, 'thinking' | 'reasoningEffort'> {
  const model = config.modelConfig
  if (model.source === 'cloud') {
    return typeof model.reasoningEnabled === 'boolean' ? { thinking: model.reasoningEnabled } : {}
  }
  const kwargs = (model.samplingParams?.chat_template_kwargs ?? {}) as Record<string, unknown>
  return {
    ...(typeof kwargs.enable_thinking === 'boolean' ? { thinking: kwargs.enable_thinking } : {}),
    ...(typeof kwargs.reasoning_effort === 'string'
      ? { reasoningEffort: kwargs.reasoning_effort }
      : {}),
  }
}

function modelFacts(config: AgentModeTurnConfig): Partial<TurnSummary> {
  const model = config.modelConfig
  const id = config.readiness?.llmModelName ?? model.model
  if (model.source === 'cloud') {
    return { modelSource: 'cloud', backend: 'cloud', cloudProvider: model.providerId, model: id }
  }
  return {
    modelSource: 'local',
    ...(model.backend ? { backend: model.backend } : {}),
    model: id,
    ...(model.device ? { device: model.device } : {}),
    ...(model.deviceName ? { deviceName: model.deviceName } : {}),
  }
}

function endFacts(end: AgentTurnEnd): Pick<TurnSummary, 'outcome' | 'error'> {
  return end.outcome === 'failed'
    ? { outcome: 'failed', error: withoutPaths(end.error) }
    : { outcome: end.outcome }
}

const uniqueSorted = (values: string[]) => [...new Set(values)].sort()

function toolSplit(
  offered: string[],
  builtin: string[] = [],
): Pick<TurnSummary, 'toolNames' | 'harnessToolNames'> {
  const own = new Set(builtin)
  const harnessToolNames = offered.filter((name) => own.has(name))
  return {
    toolNames: uniqueSorted(offered.filter((name) => !own.has(name))),
    ...(harnessToolNames.length > 0 ? { harnessToolNames: uniqueSorted(harnessToolNames) } : {}),
  }
}

export function agentTurnSummary(input: AgentTurnSummaryInput): TurnSummary {
  const { config, harness } = input
  const capabilities = harness === 'pi' ? enabledCapabilityIds(config) : input.capabilities
  return {
    ...(config.sessionRef ? { sessionRef: config.sessionRef } : {}),
    harnessSessionId: config.sessionId,
    turnId: input.turnId,
    harness,
    origin: originOf(config),
    ...(config.presetName ? { preset: config.presetName } : {}),
    ...modelFacts(config),
    contextWindow: input.contextWindow,
    ...thinkingAsSent(config),
    ...(capabilities ? { capabilities: uniqueSorted(capabilities) } : {}),
    ...toolSplit(input.toolNames, input.builtinToolNames),
    ...(harness === 'hermes'
      ? { fileTools: hermesFileTools(config), toolSearch: config.modelConfig.source === 'cloud' }
      : {}),
    startedAt: input.startedAt.toISOString(),
    endedAt: input.endedAt.toISOString(),
    ...endFacts(input.end),
  }
}

export type DashboardTurnSummaryInput = {
  sessionRef?: string
  harnessSessionId: string
  turnId: string
  preset?: string
  toolNames: string[]
  endedAt: Date
  hermesModel?: string
}

function hermesModelFacts(id: string | undefined): Partial<TurnSummary> {
  const choice = id ? parseHermesModelId(id) : null
  if (!choice) return {}
  return choice.backend === 'cloud'
    ? {
        modelSource: 'cloud',
        backend: 'cloud',
        cloudProvider: choice.providerId,
        model: choice.model,
      }
    : { modelSource: 'local', backend: choice.backend, model: choice.model }
}

/** The mirror does not know when a dashboard turn started; Hermes' own log does. */
export function dashboardTurnSummary(input: DashboardTurnSummaryInput): TurnSummary {
  return {
    ...(input.sessionRef ? { sessionRef: input.sessionRef } : {}),
    harnessSessionId: input.harnessSessionId,
    turnId: input.turnId,
    harness: 'hermes',
    origin: 'dashboard',
    ...(input.preset ? { preset: input.preset } : {}),
    ...hermesModelFacts(input.hermesModel),
    toolNames: uniqueSorted(input.toolNames),
    endedAt: input.endedAt.toISOString(),
    outcome: 'completed',
  }
}

export function writeTurnSummary(summary: TurnSummary): void {
  appLoggerInstance.info(JSON.stringify(summary), TURN_SUMMARY_SOURCE, true)
}

export function parseTurnSummary(message: string): TurnSummary | null {
  try {
    const parsed = TurnSummarySchema.safeParse(JSON.parse(message))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** A line of the app log file (`<iso>|<source>|<message>`), or null when it is not a summary. */
export function parseTurnSummaryLine(line: string): TurnSummary | null {
  const prefix = `|${TURN_SUMMARY_SOURCE}|`
  const at = line.indexOf(prefix)
  if (at < 0 || line.lastIndexOf('|', at - 1) >= 0) return null
  return parseTurnSummary(line.slice(at + prefix.length).trimEnd())
}
