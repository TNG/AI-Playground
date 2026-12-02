import type { ExtensionAPI, ExtensionFactory } from '@earendil-works/pi-coding-agent'
import { appLoggerInstance } from '../../observability/logger.ts'
import { agentTurns } from '../piAgentState.ts'
import { jsonSchemaParameters, textResult } from '../piCustomTools.ts'
import { createEnableGate, type EnableGate } from '../../permissions/enableGate.ts'
import type { EnableTarget } from '@/types/agentCapabilities'
import { askEnableInRenderer } from './enableRequest.ts'
import { toolSpecIsOn } from '@/types/agentIpc'
import type {
  AgentCapability,
  AgentToolSpec,
  CapabilityAvailability,
  ToolAvailability,
} from './types.ts'

// ── The capabilities meta-tool ───────────────────────────────────────────────
//
// Lists every Capability of the session and loads the hidden ones: held back for a
// small context window (loaded on request), or switched off in Session Settings
// (loaded after the user says yes to an Enable Request). Loading is sticky, since
// `setActiveTools` makes Pi rebuild the system prompt and so costs one cache miss.
// The instructions' note on all this is its own prompt section, set at each Turn's
// start, so a reused session patches that section instead of being rebuilt.

const logger = appLoggerInstance
const LOG_SOURCE = 'capabilities/core'

export const CAPABILITIES_TOOL_NAME = 'capabilities'

const CAPABILITIES_INPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      enum: ['list', 'activate'],
      description:
        'list: show every capability in this session and whether its tools are loaded; ' +
        'activate: load a capability’s tools so you can call them (a switched-off one ' +
        'asks the user first).',
    },
    id: {
      type: 'string',
      description: 'Capability id or tool name to activate (required for action=activate).',
    },
  },
  required: ['action'],
}

const PROMPT_SECTION = 'capabilities'

/** What a reused session's tools can be switched with. */
export type ToolLoadout = {
  getActiveToolNames(): string[]
  setActiveToolsByName(names: string[]): void
}

export type CoreCapabilityExtension = {
  factory: ExtensionFactory
  /** Brings a reused session in line with Session Settings; false when only a rebuild can. */
  followSettings: (
    session: ToolLoadout,
    wantedIds: ReadonlySet<string>,
    toolSpecs?: readonly AgentToolSpec[],
  ) => boolean
  /** Whether the Capability's tools are in this session, loaded or not. */
  isOn: (id: string) => boolean
}

const switchedOffToolsOf = (id: string, tools: Iterable<ToolAvailability>) =>
  [...tools].filter((tool) => tool.capabilityId === id && tool.state === 'switched-off')

/** A switched-off Capability a yes gives tools: its own, or switched-off Tools asked next. */
const requestable = (item: CapabilityAvailability, tools: Iterable<ToolAvailability>) =>
  item.state === 'switched-off' &&
  (item.tools.length > 0 || switchedOffToolsOf(item.capability.id, tools).length > 0)

const targetOf = (capability: AgentCapability): EnableTarget => ({
  kind: 'capability',
  name: capability.id,
  label: capability.label,
})

const toolTargetOf = (tool: ToolAvailability): EnableTarget => ({
  kind: 'tool',
  name: tool.settingsName ?? tool.name,
})

const capabilityLine = (capability: AgentCapability, text: string) =>
  `  <capability id="${capability.id}">${text}</capability>`

const toolLine = (tool: ToolAvailability, text: string) =>
  `  <tool id="${tool.name}">${text}</tool>`

/**
 * The instructions' note on what is hidden, switched off or unavailable in this session: one
 * line each, '' when everything is on. `loadedSince` are the ones switched on or loaded after
 * the session was built, whose skills the instructions never announced.
 */
export function capabilitiesPromptSection(
  availability: CapabilityAvailability[],
  loadedSince: { capability: AgentCapability; skills: string[] }[] = [],
  tools: ToolAvailability[] = [],
): string {
  const of = (state: CapabilityAvailability['state']) =>
    availability.filter((item) => item.state === state)
  const heldBack = of('held-back')
  const switchedOff = of('switched-off')
  const unavailable = of('unavailable')
  const switchedOffTools = tools.filter((tool) => tool.state === 'switched-off')
  const unavailableTools = tools.filter((tool) => tool.state === 'unavailable')
  const sections: string[] = []
  if (loadedSince.length > 0) {
    sections.push(
      [
        'Loaded since this Session started; read their skills before using them.',
        '<loaded_since>',
        ...loadedSince.map(({ capability, skills }) =>
          capabilityLine(capability, skills.join(', ')),
        ),
        '</loaded_since>',
      ].join('\n'),
    )
  }
  if (heldBack.length > 0) {
    sections.push(
      [
        'Additional capabilities exist in this session but their tools are not loaded yet, to keep',
        'the context small. Load one with the `capabilities` tool',
        '({"action":"activate","id":"<id>"}) before using it; it stays loaded afterwards.',
        '',
        '<dormant_capabilities>',
        ...heldBack.map(({ capability }) => capabilityLine(capability, capability.summary)),
        '</dormant_capabilities>',
      ].join('\n'),
    )
  }
  if (switchedOff.length + switchedOffTools.length > 0) {
    sections.push(
      [
        'Switched off in this Session. When the user’s request needs one, call the',
        '`capabilities` tool with {"action":"activate","id":"<id>"}: the user is asked to switch',
        'it on, and on a yes its tools are callable straight away. Do not substitute other tools.',
        '<switched_off>',
        ...switchedOff.map((item) =>
          capabilityLine(
            item.capability,
            requestable(item, tools)
              ? item.capability.label
              : `${item.capability.label} — only the user can switch it on, in Session Settings`,
          ),
        ),
        ...switchedOffTools.map((tool) => toolLine(tool, tool.label)),
        '</switched_off>',
      ].join('\n'),
    )
  }
  if (unavailable.length + unavailableTools.length > 0) {
    sections.push(
      [
        'Unavailable in this Session; no switch fixes these. If the request needs one, tell the',
        'user what is missing.',
        '<unavailable>',
        ...unavailable.map(({ capability, reason }) =>
          capabilityLine(capability, `${capability.label}: ${reason}`),
        ),
        ...unavailableTools.map((tool) => toolLine(tool, `${tool.label}: ${tool.reason}`)),
        '</unavailable>',
      ].join('\n'),
    )
  }
  return sections.join('\n\n')
}

/**
 * The extension that owns the `capabilities` tool. `availability` is every Capability of the
 * session; `skillLocations` says where the model reads a hidden one's skills.
 */
export function createCapabilitiesExtension(options: {
  sessionId: string
  availability: CapabilityAvailability[]
  tools?: ToolAvailability[]
  skillLocations: Record<string, string[]>
  /** False for a session whose Capability owns the whole prompt. */
  promptSection: boolean
}): CoreCapabilityExtension {
  const { sessionId, availability, skillLocations } = options
  const byId = new Map(availability.map((item) => [item.capability.id, { ...item }]))
  const builtState = new Map(availability.map((item) => [item.capability.id, item.state]))
  const toolsByName = new Map((options.tools ?? []).map((tool) => [tool.name, { ...tool }]))
  const hasHidden =
    availability.some(
      (item) => item.state === 'held-back' || requestable(item, toolsByName.values()),
    ) || [...toolsByName.values()].some((tool) => tool.state === 'switched-off')
  const targets: EnableTarget[] = [
    ...availability
      .filter((item) => requestable(item, toolsByName.values()))
      .map(({ capability }) => targetOf(capability)),
    ...[...toolsByName.values()].filter((tool) => tool.state === 'switched-off').map(toolTargetOf),
  ]
  // One gate per Turn: it asks each item once, and its answer holds until the Turn ends.
  let turnGate: { turnId: string | undefined; gate: EnableGate } | undefined
  const gateFor = (toolCallId: string): EnableGate => {
    const turnId = agentTurns.get(sessionId)?.turnId
    if (!turnGate || turnGate.turnId !== turnId) {
      turnGate = {
        turnId,
        gate: createEnableGate(targets, askEnableInRenderer(sessionId, toolCallId)),
      }
    }
    return turnGate.gate
  }

  const describe = (): string => {
    const lines = [...byId.values()].map((item) => {
      const { capability, state, tools, reason } = item
      const toolList = tools.length > 0 ? ` tools: ${tools.map((t) => t.name).join(', ')};` : ''
      const status =
        state === 'active'
          ? 'loaded'
          : state === 'held-back'
            ? 'not loaded'
            : state === 'unavailable'
              ? `unavailable: ${reason}`
              : requestable(item, toolsByName.values())
                ? 'switched off; activate asks the user to switch it on'
                : 'switched off; only the user can switch it on, in Session Settings'
      return `- ${capability.id} (${status}):${toolList} ${capability.summary}`
    })
    const toolLines = [...toolsByName.values()].map(({ name, label, state, reason }) => {
      const status =
        state === 'active'
          ? 'on'
          : state === 'unavailable'
            ? `unavailable: ${reason}`
            : 'switched off; activate asks the user to switch it on'
      return `- ${name} (tool "${label}", ${status})`
    })
    const all = [...lines, ...toolLines]
    return all.length > 0 ? all.join('\n') : 'No capabilities are enabled in this session.'
  }

  const activateTool = async (
    pi: ExtensionAPI,
    tool: ToolAvailability,
    toolCallId: string,
    signal: AbortSignal | undefined,
  ): Promise<string> => {
    const { name, label } = tool
    if (tool.state === 'active') return `"${name}" is already on; call it directly.`
    if (tool.state === 'unavailable') {
      return `"${label}" is unavailable in this Session: ${tool.reason} Tell the user what is missing.`
    }
    const owner = byId.get(tool.capabilityId)
    if (owner?.state === 'switched-off') {
      const ownerResult = await activate(pi, owner.capability.id, toolCallId, signal)
      if (byId.get(owner.capability.id)?.state !== 'active') return ownerResult
    }
    const accepted = await gateFor(toolCallId).grant(toolTargetOf(tool), signal)
    if (toolsByName.get(name)?.state === 'active')
      return `"${name}" is already on; call it directly.`
    if (!accepted) {
      return (
        `The user declined to switch on "${label}" in this Turn. Do not ask again; answer as ` +
        'well as you can without it.'
      )
    }
    toolsByName.get(name)!.state = 'active'
    pi.setActiveTools([...new Set([...pi.getActiveTools(), name])])
    logger.info(`switched on tool '${name}'`, LOG_SOURCE)
    return `Switched on "${label}". Its tool is now callable: ${name}.`
  }

  const load = (pi: ExtensionAPI, id: string, verb: string): string => {
    const item = byId.get(id)!
    item.state = 'active'
    const toolNames = item.tools.map((tool) => tool.name)
    pi.setActiveTools([...new Set([...pi.getActiveTools(), ...toolNames])])
    logger.info(`${verb} capability '${id}' (${toolNames.join(', ') || 'no tools'})`, LOG_SOURCE)
    const skills = skillLocations[id] ?? []
    const offTools = switchedOffToolsOf(id, toolsByName.values()).map(({ name }) => name)
    return [
      `${verb === 'activated' ? 'Activated' : 'Switched on'} "${id}". ${item.capability.summary}`,
      toolNames.length > 0
        ? `Its tools are now callable: ${toolNames.join(', ')}.`
        : offTools.length > 0
          ? 'Its tools are switched off.'
          : 'It contributes instructions only, no tools.',
      ...(offTools.length > 0
        ? [`Activate the one the request needs to ask the user for it: ${offTools.join(', ')}.`]
        : []),
      ...(skills.length > 0 ? [`Read ${skills.join(' and ')} for how to use it.`] : []),
    ].join(' ')
  }

  const switchOn = async (
    pi: ExtensionAPI,
    item: CapabilityAvailability,
    toolCallId: string,
    signal: AbortSignal | undefined,
  ): Promise<string> => {
    const { id, label } = item.capability
    const accepted = await gateFor(toolCallId).grant(targetOf(item.capability), signal)
    if (byId.get(id)?.state === 'active')
      return `"${id}" is already loaded; call its tools directly.`
    if (!accepted) {
      return (
        `The user declined to switch on "${label}" in this Turn. Do not ask again; answer as ` +
        'well as you can without it.'
      )
    }
    return load(pi, id, 'switched on')
  }

  const activate = async (
    pi: ExtensionAPI,
    id: string,
    toolCallId: string,
    signal: AbortSignal | undefined,
  ): Promise<string> => {
    const item = byId.get(id)
    const tool = toolsByName.get(id)
    if (!item && tool) return activateTool(pi, tool, toolCallId, signal)
    if (!item) {
      const known = [...byId.keys(), ...toolsByName.keys()].join(', ')
      return `No capability with id "${id}". Capabilities in this session: ${known || 'none'}.`
    }
    const { label } = item.capability
    if (item.state === 'active') {
      return `"${id}" is already loaded; call its tools directly.`
    }
    if (item.state === 'held-back') return load(pi, id, 'activated')
    if (item.state === 'unavailable') {
      return `"${label}" is unavailable in this Session: ${item.reason} Tell the user what is missing.`
    }
    if (!requestable(item, toolsByName.values())) {
      return (
        `"${label}" is switched off, and only the user can switch it on, in Session Settings. ` +
        'Tell them so if their request needs it.'
      )
    }
    return switchOn(pi, item, toolCallId, signal)
  }

  const promptSection = () => {
    const loadedSince = [...byId.values()]
      .filter(({ capability, state }) => {
        const built = builtState.get(capability.id)
        return state === 'active' && built !== 'active'
      })
      .map(({ capability }) => ({ capability, skills: skillLocations[capability.id] ?? [] }))
      .filter(({ skills }) => skills.length > 0)
    return capabilitiesPromptSection([...byId.values()], loadedSince, [...toolsByName.values()])
  }

  const isOn = (id: string) => {
    const state = byId.get(id)?.state
    return state === 'active' || state === 'held-back'
  }

  /** The Tools a Turn's specs switch on since the session was built; undefined when one went off. */
  const toolsSwitchedOn = (
    toolSpecs: readonly AgentToolSpec[],
    wantedIds: ReadonlySet<string>,
  ): ToolAvailability[] | undefined => {
    const on = new Set(toolSpecs.filter(toolSpecIsOn).map(({ name }) => name))
    const tools = [...toolsByName.values()].filter((tool) => tool.state !== 'unavailable')
    if (tools.some((tool) => tool.state === 'active' && !on.has(tool.name))) return undefined
    const switchedOn = tools.filter((tool) => tool.state === 'switched-off' && on.has(tool.name))
    return switchedOn.every((tool) => wantedIds.has(tool.capabilityId)) ? switchedOn : undefined
  }

  const followSettings = (
    session: ToolLoadout,
    wantedIds: ReadonlySet<string>,
    toolSpecs?: readonly AgentToolSpec[],
  ): boolean => {
    const switchable = [...byId.values()].filter(({ capability }) => capability.requestable)
    if (switchable.some(({ capability }) => isOn(capability.id) && !wantedIds.has(capability.id)))
      return false
    const toolsOn = toolSpecs ? toolsSwitchedOn(toolSpecs, wantedIds) : []
    if (!toolsOn) return false
    const switchedOn = switchable.filter(
      (item) => requestable(item, toolsByName.values()) && wantedIds.has(item.capability.id),
    )
    if (switchedOn.length === 0 && toolsOn.length === 0) return true
    for (const item of switchedOn) item.state = 'active'
    for (const tool of toolsOn) tool.state = 'active'
    const toolNames = [
      ...switchedOn.flatMap(({ tools }) => tools.map((tool) => tool.name)),
      ...toolsOn.map(({ name }) => name),
    ]
    session.setActiveToolsByName([...new Set([...session.getActiveToolNames(), ...toolNames])])
    logger.info(
      `switched on in Session Settings: ${[...switchedOn.map(({ capability }) => capability.id), ...toolsOn.map(({ name }) => name)].join(', ')}`,
      LOG_SOURCE,
    )
    return true
  }

  const factory: ExtensionFactory = (pi) => {
    if (options.promptSection) {
      pi.on('before_agent_start', (event) => {
        const text = promptSection()
        if (text) event.systemPromptOptions.sections[PROMPT_SECTION] = text
      })
    }
    if (!hasHidden) return
    pi.registerTool({
      name: CAPABILITIES_TOOL_NAME,
      label: CAPABILITIES_TOOL_NAME,
      description:
        'List the capabilities of this session and load one that is not loaded or switched ' +
        'off, so its tools become callable. Use it before attempting a task one of them covers.',
      parameters: jsonSchemaParameters(CAPABILITIES_INPUT_SCHEMA),
      execute: async (toolCallId, params, signal) => {
        const { action, id } = params as { action?: string; id?: string }
        if (action === 'activate') {
          if (!id) return textResult('activate needs an "id". Call {"action":"list"} first.')
          return textResult(await activate(pi, id, toolCallId, signal ?? undefined))
        }
        return textResult(describe())
      },
    })
  }

  return { factory, followSettings, isOn }
}
