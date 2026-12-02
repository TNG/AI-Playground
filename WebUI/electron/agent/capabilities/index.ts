import type { ExtensionFactory } from '@earendil-works/pi-coding-agent'
import { appLoggerInstance } from '../../observability/logger.ts'
import type { SkillSource } from '../piCustomTools.ts'
import { createCapabilitiesExtension, type ToolLoadout } from './core.ts'
import { filesCapability } from './files.ts'
import { gameStudioCapability, gameStudioQuickCapability } from './gameStudio.ts'
import { mediaCapability } from './media.ts'
import { mcpCapability, mcpCapabilityId, mcpServerIdOf } from './mcp.ts'
import { memoryCapability } from './memory.ts'
import { notifyCapability } from './notify.ts'
import { overviewCapability } from './overview.ts'
import { ragCapability } from './rag.ts'
import { webDebugCapability } from './webDebug.ts'
import { webCapability } from './web.ts'
import { webScreenshotCapability } from './webScreenshot.ts'
import type { PlanningEnd } from '../planningPhase.ts'
import { capabilityModelGateReason, type ModelGateReason } from '@/lib/modelToolUse'
import { FILES_CAPABILITY_ID } from '@/types/agentCapabilities'
import {
  estimateToolTokens,
  expandCapabilityIds,
  shouldDeferCapabilityTools,
  shapesSession,
  type AgentCapability,
  type AgentToolSpec,
  type CapabilityAvailability,
  type CapabilityCommand,
  type CapabilityHost,
  type ResolvedCapability,
  type ToolAvailability,
} from './types.ts'

// ── Capability registry ──────────────────────────────────────────────────────
//
// Turns the capability ids the user enabled for a session into everything the Pi
// session needs: inline extension factories (our own tools), extension paths
// (bundled Pi packages), skills to materialise, and the set of tools that is
// active from the first request.
//
// Everything a capability contributes goes through Pi's extension system rather
// than `customTools`, so capabilities also get lifecycle hooks and slash
// commands. The file/shell builtins stay outside this (piToolOperations.ts):
// they are not optional and not user-facing.

const logger = appLoggerInstance
const LOG_SOURCE = 'capabilities'

/** Capabilities that are enabled for a new session unless the user says otherwise. */
export { DEFAULT_CAPABILITY_IDS } from '@/types/agentCapabilities'

/** Built-in capabilities, in the order their tools are registered. */
const BUILT_IN_CAPABILITIES: AgentCapability[] = [
  filesCapability,
  webDebugCapability,
  webCapability,
  webScreenshotCapability,
  mediaCapability,
  memoryCapability,
  ragCapability,
  overviewCapability,
  notifyCapability,
  gameStudioCapability,
  gameStudioQuickCapability,
]

/**
 * The capabilities on offer for this session. MCP servers are dynamic — one
 * capability per configured server — so requested `mcp:<id>` ids are folded in.
 */
export function capabilityCatalog(requestedIds: readonly string[] = []): AgentCapability[] {
  const mcpIds = requestedIds
    .map((id) => mcpServerIdOf(id))
    .filter((serverId): serverId is string => !!serverId)
  // MCP first: a later registration wins on a name clash, so an MCP server
  // cannot shadow a built-in tool like `media`.
  return [...new Set(mcpIds)]
    .map((serverId) => mcpCapability(serverId))
    .concat(BUILT_IN_CAPABILITIES)
}

export type CapabilityResolution = {
  /** Capabilities contributing to this session, requirements included. */
  resolved: ResolvedCapability[]
  /** Every Capability on offer: active, held back, switched off or unavailable. */
  availability: CapabilityAvailability[]
  extensionFactories: ExtensionFactory[]
  extensionPaths: string[]
  /** Skills to materialise: every built capability's, hidden ones included. */
  skillSources: SkillSource[]
  /** Skill names to announce in the system prompt (hidden ones stay quiet). */
  announcedSkillNames: string[]
  /** Tool names to hide until the `capabilities` tool loads them. */
  hiddenToolNames: string[]
  /** Capability ids whose tools wait for the `capabilities` tool to load them. */
  dormantIds: string[]
  /** Brings a reused session in line with Session Settings; false when only a rebuild can. */
  followSettings: (
    session: ToolLoadout,
    enabledIds: readonly string[],
    toolSpecs?: readonly AgentToolSpec[],
  ) => boolean
  /** Whether the Capability's tools are in the session, loaded or not. */
  isOn: (id: string) => boolean
  /**
   * Set when one of the capabilities owns the session: the preset's instructions
   * are the whole system prompt and the builtin toolbox is cut to these tools
   * (see `AgentCapability.ownSession`).
   */
  ownSession?: { baseTools: string[]; writableFiles?: string[] }
  /** How this session's planning phase ends, when a capability defines one. */
  planningEnd?: PlanningEnd
  /** The build request sent after the plan, for a session that plans first. */
  planHandoff?: string
}

const MODEL_GATE_TEXT: Record<ModelGateReason, string> = {
  AGENT_CAPABILITY_NO_TOOL_CALLING: 'This model cannot call tools; choose another model.',
  AGENT_CAPABILITY_NOT_AGENTIC: 'Needs a model suited to agent work; choose another model.',
}

// A switched-off Capability no Enable Request can ask for is judged on the model alone: only
// the user can switch it on, so whatever else it lacks is theirs to see in Session Settings.
function unavailableReasonOf(capability: AgentCapability, host: CapabilityHost, wanted: boolean) {
  const gate = host.modelToolUse && capabilityModelGateReason(capability.id, host.modelToolUse)
  if (gate) return MODEL_GATE_TEXT[gate]
  return wanted || capability.requestable ? capability.unavailableReason?.(host) : undefined
}

/** Whether a Capability not enabled in this session counts as switched off in it. */
function offeredWhenOff(capability: AgentCapability, host: CapabilityHost): boolean {
  if (shapesSession(capability) || capability.presetOwned || mcpServerIdOf(capability.id)) {
    return false
  }
  return capability.id !== FILES_CAPABILITY_ID || host.ownsPrompt === true
}

/** Takes a Capability's switched-off Tools out of what it loads, to be registered hidden on their own. */
function splitOffTools(
  built: ResolvedCapability,
  host: CapabilityHost,
  into: ToolAvailability[],
): ResolvedCapability {
  const capabilityId = built.capability.id
  const states = built.capability.toolStates?.(host) ?? []
  const byName = new Map(built.tools.map((tool) => [tool.name, tool]))
  const off = new Set(
    states
      .filter((state) => state.state === 'switched-off' && byName.has(state.name))
      .map(({ name }) => name),
  )
  for (const state of states) {
    if (state.state !== 'switched-off') into.push({ ...state, capabilityId })
    else if (off.has(state.name))
      into.push({ ...state, capabilityId, tool: byName.get(state.name)! })
  }
  return { ...built, tools: built.tools.filter((tool) => !off.has(tool.name)) }
}

async function buildCapability(
  capability: AgentCapability,
  host: CapabilityHost,
): Promise<ResolvedCapability | undefined> {
  try {
    const tools = (await capability.buildTools?.(host)) ?? []
    const builtSkills = (await capability.buildSkills?.(host)) ?? []
    return { capability, tools, skills: [...(capability.skills ?? []), ...builtSkills] }
  } catch (error) {
    // One broken capability must not cost the user the whole turn.
    logger.warn(`capability '${capability.id}' failed to build: ${error}`, LOG_SOURCE)
    return undefined
  }
}

/**
 * Build the session's capabilities. Tools are built up front (they are needed to
 * size the tool set against the context window), then handed to a per-capability
 * extension factory that registers them with Pi. Switched-off capabilities an Enable
 * Request can ask for are built too, and registered hidden.
 */
export async function resolveCapabilities(
  host: CapabilityHost,
  enabledIds: readonly string[],
): Promise<CapabilityResolution> {
  const catalog = capabilityCatalog(enabledIds)
  const wantedIds = new Set(expandCapabilityIds(catalog, enabledIds))
  const shaped = catalog.some(
    (capability) => wantedIds.has(capability.id) && shapesSession(capability),
  )

  const resolved: ResolvedCapability[] = []
  const switchedOff: ResolvedCapability[] = []
  const availability: CapabilityAvailability[] = []
  const toolAvailability: ToolAvailability[] = []
  for (const capability of catalog) {
    const wanted = wantedIds.has(capability.id)
    if (!wanted && (shaped || !offeredWhenOff(capability, host))) continue
    const reason = unavailableReasonOf(capability, host, wanted)
    if (reason) {
      logger.info(`capability '${capability.id}' unavailable: ${reason}`, LOG_SOURCE)
      availability.push({ capability, state: 'unavailable', tools: [], reason })
      continue
    }
    if (!wanted && !capability.requestable) {
      availability.push({ capability, state: 'switched-off', tools: [] })
      continue
    }
    const built = await buildCapability(capability, host)
    if (!built) continue
    // A Capability-shaped session asks nothing: its switched-off Tools are dropped, not hidden.
    const split = splitOffTools(built, host, shaped ? [] : toolAvailability)
    if (wanted) resolved.push(split)
    else switchedOff.push(split)
  }

  const capabilityToolTokens = estimateToolTokens(resolved.flatMap((entry) => entry.tools))
  const defer = shouldDeferCapabilityTools({
    contextWindow: host.contextWindow,
    capabilityToolTokens,
  })
  const dormant = defer
    ? resolved.filter((entry) => entry.capability.lazyEligible && entry.tools.length > 0)
    : []
  const dormantIds = new Set(dormant.map((entry) => entry.capability.id))
  const takenNames = new Set(resolved.flatMap(({ tools }) => tools.map((tool) => tool.name)))
  const requestable = switchedOff
    .map((entry) => ({ ...entry, tools: entry.tools.filter((tool) => !takenNames.has(tool.name)) }))
    .filter(
      (entry) =>
        entry.tools.length > 0 ||
        toolAvailability.some(
          (tool) => tool.capabilityId === entry.capability.id && tool.state === 'switched-off',
        ),
    )
  availability.push(
    ...resolved.map(({ capability, tools }) => ({
      capability,
      state: dormantIds.has(capability.id) ? ('held-back' as const) : ('active' as const),
      tools,
    })),
    ...requestable.map(({ capability, tools }) => ({
      capability,
      state: 'switched-off' as const,
      tools,
    })),
  )
  const order = new Map(catalog.map((capability, index) => [capability.id, index]))
  availability.sort((a, b) => order.get(a.capability.id)! - order.get(b.capability.id)!)

  const requestableTools = toolAvailability.filter((item) => item.state === 'switched-off')
  const extensionFactories: ExtensionFactory[] = [
    ...resolved.map(({ capability, tools }): ExtensionFactory => {
      return (pi) => {
        for (const tool of tools) pi.registerTool(tool)
        capability.extend?.(pi, host)
      }
    }),
    ...requestable.map(({ tools }): ExtensionFactory => {
      return (pi) => {
        for (const tool of tools) pi.registerTool(tool)
      }
    }),
    ...(requestableTools.length > 0
      ? [
          ((pi) => {
            for (const { tool } of requestableTools) pi.registerTool(tool!)
          }) satisfies ExtensionFactory,
        ]
      : []),
  ]
  const extensionPaths = resolved.flatMap(
    ({ capability }) => capability.extensionPaths?.(host) ?? [],
  )

  const hidden = [...dormant, ...requestable]
  const hiddenToolNames = [
    ...new Set([
      ...hidden.flatMap(({ tools }) => tools.map((tool) => tool.name)),
      ...requestableTools.map(({ name }) => name),
    ]),
  ]

  // A session has one shape. Two capabilities that each define one used to
  // silently first-wins; fail the build instead so a mixed preset is visible.
  const shapers = resolved.filter(({ capability }) => shapesSession(capability))
  if (shapers.length > 1) {
    throw new Error(
      `Capabilities ${shapers.map(({ capability }) => capability.id).join(', ')} all shape the session; enable only one of them.`,
    )
  }
  const ownSession = shapers[0]?.capability.ownSession
  const planningEnd = shapers[0]?.capability.planningEnd
  const planHandoff = shapers[0]?.capability.planHandoff

  const skillLocations = Object.fromEntries(
    hidden.map(({ capability, skills }) => [
      capability.id,
      skills.map((skill) => `${skill.name}/SKILL.md`),
    ]),
  )
  const core = createCapabilitiesExtension({
    sessionId: host.sessionId,
    availability,
    tools: toolAvailability,
    skillLocations,
    promptSection: !ownSession,
  })
  extensionFactories.push(core.factory)
  if (dormant.length > 0) {
    logger.info(
      `capability tools (~${capabilityToolTokens} tokens) exceed the context budget; ` +
        `keeping ${[...dormantIds].join(', ')} dormant`,
      LOG_SOURCE,
    )
  }

  return {
    resolved,
    availability,
    extensionFactories,
    extensionPaths,
    ...(ownSession ? { ownSession } : {}),
    ...(planningEnd ? { planningEnd } : {}),
    ...(planHandoff ? { planHandoff } : {}),
    skillSources: [...resolved, ...requestable].flatMap(({ skills }) => skills),
    announcedSkillNames: resolved
      .filter(({ capability }) => !dormantIds.has(capability.id))
      .flatMap(({ skills }) => skills.map((skill) => skill.name)),
    hiddenToolNames,
    dormantIds: [...dormantIds],
    followSettings: (session, ids, toolSpecs) =>
      core.followSettings(session, new Set(expandCapabilityIds(catalog, ids)), toolSpecs),
    isOn: core.isOn,
  }
}

/**
 * The enabled ids that decide what a session registers, which is what identifies it. A
 * requestable Capability is registered whether it is on or off, so switching it does not count,
 * unless a Capability shapes the session and nothing switched off is registered at all.
 */
export function capabilityRegistrationKey(enabledIds: readonly string[]): string[] {
  const catalog = capabilityCatalog(enabledIds)
  const wanted = new Set(expandCapabilityIds(catalog, enabledIds))
  if (catalog.some((capability) => wanted.has(capability.id) && shapesSession(capability))) {
    return [...enabledIds]
  }
  const requestable = new Set(
    catalog.filter((capability) => capability.requestable).map(({ id }) => id),
  )
  return enabledIds.filter((id) => !requestable.has(id))
}

export { CAPABILITIES_TOOL_NAME } from './core.ts'
export { mcpCapabilityId, mcpServerIdOf, MCP_CAPABILITY_PREFIX } from './mcp.ts'

/**
 * Capability metadata for the settings UI: what exists, what it does, and why
 * something cannot be used right now. Same catalog the session build uses, so
 * the checkbox list can never drift from what the agent actually gets — minus
 * the capabilities that shape the session (`ownSession`, `planningEnd`,
 * `planHandoff`), which belong to their preset rather than to a checkbox next
 * to another preset's agent.
 */
export type CapabilityInfo = {
  id: string
  label: string
  summary: string
  requires: string[]
  /** Slash commands the capability answers, runnable straight from settings. */
  commands: CapabilityCommand[]
  /** Set when only a preset naming the capability offers it (see `AgentCapability.presetOwned`). */
  presetOwned?: boolean
  unavailableReason?: string
}

export function listCapabilities(
  host: CapabilityHost,
  mcpServerIds: string[] = [],
): CapabilityInfo[] {
  return capabilityCatalog(mcpServerIds.map((id) => mcpCapabilityId(id)))
    .filter((capability) => !shapesSession(capability))
    .map((capability) => {
      const reason = capability.unavailableReason?.(host)
      return {
        id: capability.id,
        label: capability.label,
        summary: capability.summary,
        requires: capability.requires ?? [],
        commands: capability.commands ?? [],
        ...(capability.presetOwned ? { presetOwned: true } : {}),
        ...(reason ? { unavailableReason: reason } : {}),
      }
    })
}

export type {
  AgentCapability,
  CapabilityCommand,
  CapabilityHost,
  ResolvedCapability,
} from './types.ts'
export { shapesSession } from './types.ts'
