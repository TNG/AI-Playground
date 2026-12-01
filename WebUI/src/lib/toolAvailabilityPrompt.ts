// ── Tool-availability block appended to chat / agent system prompts ──────────
//
// Enabled tools are visible to the model as schemas; disabled ones are simply
// omitted, so the model has no way to know they exist. This module turns the
// same gates that resolve a turn's tool set (resolveBuiltinTools in
// openAiCompatibleChat.ts, agentToolSpecsFor in agentBridge.ts, the media
// capability and the session-toggleable capabilities in
// electron/agent/capabilities/) into a short prompt section: what exists,
// what is unavailable and why, plus the standing instruction for what to do
// when the user's request matches — chat points the user at the settings,
// the agent surface offers the `enable_tool` button.
//
// The wording is written for weak instruction-followers (small local models):
// the directive is imperative and leads the section, and every entry names its
// state and what to do about it as the main clause — with the call-to-action
// (call the ghost tool / enable_tool) when there is one (agent surface), and
// the where-in-settings prose otherwise. "disabled" never leads an actionable
// entry: it is a trained stop-signal, and a model that obeys it relays the
// state in prose instead of calling the tool. The wording alone is still not
// enough for tool *selection*: a model picks a tool by name/schema match, so a
// one-click-disabled tool also gets a same-named ghost stub (ghostToolsFor
// below) whose call IS the enable offer.
//
// Keep the gate conditions here in sync with those resolvers: a tool listed as
// unavailable must not resolve into the turn's tool set, and vice versa. An
// entry with an enable id must stay one click away in enableToolTargets.ts.

import { builtinToolsCatalog, speechToolsCatalog, type BuiltinToolInfo } from './builtinToolCatalog'
import {
  CAPABILITY_ENABLE_LABELS,
  MEDIA_ENABLE_ID,
  WORKFLOW_ENABLE_PREFIX,
} from './enableToolTargets'
import { GAME_STUDIO_QUICK_ID } from '@/types/agentCapabilities'

export type ToolAvailabilitySurface = 'chat' | 'agent'

export type ToolAvailabilityInput = {
  /** Chat and Agent Mode name the place to enable a tool differently. */
  surface: ToolAvailabilitySurface
  /**
   * False (when known) collapses the block to a "this model cannot call tools"
   * note; undefined leaves that branch out.
   */
  modelSupportsToolCalling?: boolean
  /** Chat's built-in tools master switch; Agent Mode has no such switch. */
  builtinToolsEnabled: boolean
  /** Per-tool enablement (the active preset's, or a stored turn's). */
  isToolEnabled: (toolName: string) => boolean
  /** Media specialist delegation folds the two comfy tools into one `media` tool. */
  delegationEnabled: boolean
  modelSupportsVision: boolean
  /**
   * Agent only: a model not marked `supportsAgentic` loses the heavy
   * capabilities (files, shell, Game Studio) at session build — main gates
   * on exactly this (`catalogModelToolUse`). Explicit false; unset means
   * not restricted (chat has no agentic concept).
   */
  modelSupportsAgentic?: boolean
  /**
   * Agent only: only a preset that owns its prompt (the built-in agent
   * harnesses) loses the file and shell builtins with the heavy capabilities
   * when the model is not agentic; custom-prompt sessions keep them, so the
   * entry claims just Game Studio there. Unset reads as owned (the common
   * agent shape).
   */
  presetOwnsPrompt?: boolean
  /** Any enabled generation workflow exists (comfyUI). */
  generateWorkflowsAvailable: boolean
  /** Any enabled edit workflow exists (comfyUiImageEdit). */
  editWorkflowsAvailable: boolean
  /** Chat only: a window is bound to the screenshot tool. */
  screenshotWindowSelected?: boolean
  ttsAvailable: boolean
  transcriptionAvailable: boolean
  /** Agent only: the session's media capability gates every tool below. */
  mediaCapabilityEnabled?: boolean
  /**
   * Agent only: the session's capability ids this turn. The session-toggleable
   * capabilities (web, rag, web-debug, web-screenshot, memory, notify) render
   * an entry — and a ghost — when absent. Undefined leaves those entries out.
   */
  turnCapabilities?: readonly string[]
  /**
   * Agent only: whether an embedding model is selected — rag's tools are
   * absent without one even with the capability on, and enabling changes
   * nothing, so the entry must not offer the button.
   */
  ragEmbeddingReady?: boolean
  /** Agent only: the memory capability's build-level unavailableReason, if any. */
  memoryUnavailableReason?: string
  /**
   * Agent only: image/video presets (workflows) that exist but are turned
   * off, each one toggle away. A user can ask for one by name, so the model
   * must offer enabling it instead of quietly running another.
   */
  disabledWorkflows?: readonly { name: string; toolCategory: string }[]
  /** Chat's MCP master switch; agents attach servers per-session. */
  mcpEnabled: boolean
  /** Every configured MCP server, id + display name. */
  mcpServers: readonly { id: string; name: string }[]
  /** The servers this turn actually uses. */
  mcpSelectedIds: readonly string[]
}

// Tools the Pi harness does not offer an agent (browsing is the `web`
// capability's own skill; detections have no Agent Mode executor).
const CHAT_ONLY_TOOLS = new Set(['browseWeb', 'visualizeObjectDetections'])

/** Where the reasons tell the user to flip a tool back on. */
const toolSettingsWhere: Record<ToolAvailabilitySurface, string> = {
  chat: "the preset's Built-in tools settings",
  agent: "the session's media tools settings",
}

/** Where the user switches to a model with a missing capability. */
const modelSwitchWhere: Record<ToolAvailabilitySurface, string> = {
  chat: 'the model selector',
  agent: "the session's model settings",
}

const disabledReason = (input: ToolAvailabilityInput): string =>
  `disabled — the user can enable it in ${toolSettingsWhere[input.surface]}`

type ToolStatus = {
  info: BuiltinToolInfo
  reason: string
  announce?: string
  enableId?: string
  ghostNames?: readonly string[]
}

/**
 * Tag an entry with its `enable_tool` id — only the agent surface has that
 * tool. `ghostNames` additionally means same-named ghost tools are registered
 * for the session (ghostToolsFor), the first being the one the entry names.
 */
const oneClick = (
  input: ToolAvailabilityInput,
  id: string,
  ghostNames?: readonly string[],
): { enableId?: string; ghostNames?: readonly string[] } =>
  input.surface === 'agent' ? { enableId: id, ...(ghostNames ? { ghostNames } : {}) } : {}

const MEDIA_PAIR_INFO: BuiltinToolInfo = {
  name: 'media',
  label: 'Media generation',
  description:
    'Create images, videos, or 3D models from text prompts, or transform an existing image ' +
    'into a new image, video, or 3D model.',
}

/**
 * The two comfy tools as one entry, as the `media` delegation tool presents
 * them; null when the `media` tool resolves into the turn's tool set.
 */
/**
 * What the session calls the tool when it is NOT delegated — the ghost of a
 * disabled direct tool carries the name the model would reach for.
 */
const DIRECT_GHOST_NAME: Record<string, string> = {
  comfyUI: 'generateImage',
  comfyUiImageEdit: 'editImage',
}

function mediaPairStatus(input: ToolAvailabilityInput): ToolStatus | null {
  if (!input.builtinToolsEnabled) {
    return { info: MEDIA_PAIR_INFO, reason: MASTER_OFF_REASON }
  }
  if (input.mediaCapabilityEnabled === false) {
    return {
      info: MEDIA_PAIR_INFO,
      reason: MEDIA_CAPABILITY_OFF_REASON,
      ...oneClick(input, MEDIA_ENABLE_ID, ['media']),
    }
  }
  const generateOn = input.isToolEnabled('comfyUI')
  const editOn = input.isToolEnabled('comfyUiImageEdit')
  // Neither tool on, or neither has a workflow left: no `media` tool at all.
  if (
    (generateOn && input.generateWorkflowsAvailable) ||
    (editOn && input.editWorkflowsAvailable)
  ) {
    return null
  }
  return {
    info: MEDIA_PAIR_INFO,
    reason: !(generateOn || editOn)
      ? disabledReason(input)
      : `no workflows are enabled for them — the user can enable one in ${toolSettingsWhere[input.surface]}`,
    // Flipping the toggles is one click; picking a workflow is not.
    ...(!(generateOn || editOn) ? oneClick(input, MEDIA_ENABLE_ID, ['media']) : {}),
  }
}

/** Why the tool is unavailable this turn; null means available (or not offered here). */
function toolStatus(tool: BuiltinToolInfo, input: ToolAvailabilityInput): ToolStatus | null {
  if (input.surface === 'agent' && CHAT_ONLY_TOOLS.has(tool.name)) return null
  if (!input.builtinToolsEnabled) return { info: tool, reason: MASTER_OFF_REASON }
  if (input.mediaCapabilityEnabled === false) {
    // With the capability off, enabling 'media' is the one click that brings
    // the tool back; only the direct comfy tools have a ghost of their own.
    const ghost = DIRECT_GHOST_NAME[tool.name]
    return {
      info: tool,
      reason: MEDIA_CAPABILITY_OFF_REASON,
      ...oneClick(input, MEDIA_ENABLE_ID, ghost ? [ghost] : undefined),
    }
  }
  switch (tool.name) {
    case 'comfyUI':
    case 'comfyUiImageEdit': {
      const enabled = input.isToolEnabled(tool.name)
      const workflows =
        tool.name === 'comfyUI' ? input.generateWorkflowsAvailable : input.editWorkflowsAvailable
      if (!enabled)
        return {
          info: tool,
          reason: disabledReason(input),
          ...oneClick(input, tool.name, [DIRECT_GHOST_NAME[tool.name]]),
        }
      if (!workflows) {
        return {
          info: tool,
          reason: `no workflows are enabled for it — the user can enable one in ${toolSettingsWhere[input.surface]}`,
        }
      }
      return null
    }
    case 'captureScreenshot': {
      if (!input.isToolEnabled(tool.name))
        return {
          info: tool,
          reason: disabledReason(input),
          ...oneClick(input, tool.name, [tool.name]),
        }
      if (!input.modelSupportsVision) {
        return {
          info: tool,
          reason: `requires a vision-capable model — the user can enable it in ${toolSettingsWhere[input.surface]} after switching to a vision model`,
        }
      }
      if (input.surface === 'chat' && input.screenshotWindowSelected === false) {
        return {
          info: tool,
          reason:
            "requires a window to be selected for capture — the user can pick one in the preset's Built-in tools settings",
        }
      }
      return null
    }
    case 'synthesizeTextToSpeech': {
      if (!input.isToolEnabled(tool.name))
        return {
          info: tool,
          reason: disabledReason(input),
          ...oneClick(input, tool.name, [tool.name]),
        }
      if (!input.ttsAvailable) {
        return {
          info: tool,
          reason:
            "no text-to-speech engine is configured — the user can set one up in the app's Speech settings",
        }
      }
      return null
    }
    case 'transcribeAudio': {
      if (!input.isToolEnabled(tool.name))
        return {
          info: tool,
          reason: disabledReason(input),
          ...oneClick(input, tool.name, [tool.name]),
        }
      if (!input.transcriptionAvailable) {
        return {
          info: tool,
          reason:
            "no speech-to-text engine is available — the user can set one up in the app's Speech settings",
        }
      }
      return null
    }
    default:
      return input.isToolEnabled(tool.name)
        ? null
        : { info: tool, reason: disabledReason(input), ...oneClick(input, tool.name, [tool.name]) }
  }
}

const MASTER_OFF_REASON =
  "built-in tools are turned off for this preset — the user can turn them back on in the preset's Built-in tools settings"

const MEDIA_CAPABILITY_OFF_REASON =
  "the Media generation capability is turned off for this session — the user can enable it in the session's Default Settings"

// ── Session-toggleable capabilities (agent only) ───────────────────────────────
//
// Not builtin-tool toggles: Pi-session tools the capability registries in main
// build (electron/agent/capabilities/*.ts). A capability missing from the
// session's list contributes nothing at session build — no tools, no skill —
// so it gets the same treatment as a disabled builtin: an entry, an enable
// id, and a ghost per tool name the model would reach for. `healthReason`
// marks capabilities whose tools stay absent even with the toggle on — the
// entry is prose then, and enabling must not be offered.

const AGENT_CAPABILITY_TOOLS: {
  id: string
  description: string
  /** Every tool the capability registers that a user request could name; the first is the entry's. */
  toolNames: readonly string[]
  healthReason?: (input: ToolAvailabilityInput) => string | undefined
  /**
   * When false the entry is left out entirely — another entry already covers
   * the absence (files is also removed by the agentic model gate and pinned
   * back by Quick Coder's own session shape).
   */
  renders?: (input: ToolAvailabilityInput) => boolean
}[] = [
  {
    id: 'files',
    description: 'read, write, edit and shell tools for the Session Folder',
    // All seven are gated as one, and every one is a name the model would
    // reach for on a file-ish request; `write` leads because it is the ask.
    toolNames: ['write', 'edit', 'read', 'bash', 'grep', 'find', 'ls'],
    renders: (input) =>
      // A custom-prompt preset keeps the builtins unconditionally, so its
      // sessions cannot lose them; Quick Coder's ownSession pins `write`
      // back and a ghost of it would collide with the real tool.
      input.presetOwnsPrompt !== false &&
      input.modelSupportsAgentic !== false &&
      !input.turnCapabilities?.includes(GAME_STUDIO_QUICK_ID),
  },
  {
    id: 'web',
    description: 'search the web and open or interact with its pages',
    toolNames: ['web_search', 'web_fetch', 'web_interact'],
  },
  {
    id: 'rag',
    description: 'semantic search over large documents attached to the session',
    toolNames: ['rag'],
    healthReason: (input) =>
      input.ragEmbeddingReady === false
        ? 'no embedding model is selected — the user can pick one in the Attributes tab'
        : undefined,
  },
  {
    id: 'web-debug',
    description: 'preview and debug web pages in a real browser',
    toolNames: ['browser'],
  },
  {
    id: 'web-screenshot',
    description: 'save a picture of a web page into the workspace',
    toolNames: ['webScreenshot'],
  },
  {
    id: 'memory',
    description: 'remember facts across sessions and search past sessions',
    toolNames: ['memory_add', 'memory_search', 'session_search'],
    healthReason: (input) =>
      input.memoryUnavailableReason
        ? `unavailable: ${input.memoryUnavailableReason.replace(/\.$/, '')}`
        : undefined,
  },
  {
    id: 'notify',
    description: 'send a notification to the user on their Channels',
    toolNames: ['notify_user'],
  },
]

/** The session-capability entries; empty unless the agent surface is asked for them. */
function capabilityStatuses(input: ToolAvailabilityInput): ToolStatus[] {
  if (input.surface !== 'agent' || input.turnCapabilities === undefined) return []
  const statuses: ToolStatus[] = []
  for (const capability of AGENT_CAPABILITY_TOOLS) {
    if (capability.renders && !capability.renders(input)) continue
    const info: BuiltinToolInfo = {
      name: capability.id,
      label: CAPABILITY_ENABLE_LABELS[capability.id],
      description: capability.description,
    }
    const healthReason = capability.healthReason?.(input)
    if (healthReason) {
      // The toggle alone cannot bring the tools back, whether off or on.
      statuses.push({ info, reason: healthReason })
      continue
    }
    if (!input.turnCapabilities.includes(capability.id)) {
      statuses.push({
        info,
        reason:
          "the capability is turned off for this session — the user can enable it in the session's Default Settings",
        ...oneClick(input, capability.id, capability.toolNames),
      })
    }
  }
  return statuses
}

const WORKFLOW_CATEGORY_DESCRIPTION: Record<string, string> = {
  'create-images': 'an image generation preset',
  'create-videos': 'a video generation preset',
  'edit-images': 'an image editing preset',
}

/**
 * The disabled-workflow entries (agent only). A disabled preset is invisible
 * to every layer that picks workflows, so a user naming one would otherwise
 * get a silent substitute: the entry gives the model the name and the offer
 * path instead. No ghost here — the media tool exists; this is a
 * parameter-level absence, like an unattached MCP server.
 */
function workflowStatuses(input: ToolAvailabilityInput): ToolStatus[] {
  if (input.surface !== 'agent' || input.disabledWorkflows === undefined) return []
  // Listing them only pays where enabling one changes something: with the
  // media capability or the category's tool toggle off, the workflow still
  // could not run next turn.
  if (!input.builtinToolsEnabled || input.mediaCapabilityEnabled === false) return []
  const generateOn = input.isToolEnabled('comfyUI')
  const editOn = input.isToolEnabled('comfyUiImageEdit')
  const statuses: ToolStatus[] = []
  for (const workflow of input.disabledWorkflows) {
    if (workflow.toolCategory === 'edit-images' ? !editOn : !generateOn) continue
    statuses.push({
      info: {
        name: `${WORKFLOW_ENABLE_PREFIX}${workflow.name}`,
        label: workflow.name,
        description: WORKFLOW_CATEGORY_DESCRIPTION[workflow.toolCategory] ?? 'a media preset',
      },
      reason:
        "this workflow (preset) is turned off — the user can enable it in the session's media tools settings",
      ...oneClick(input, `${WORKFLOW_ENABLE_PREFIX}${workflow.name}`),
    })
  }
  return statuses
}

/** What the current model is missing; every entry proposes the model switch. */
function modelLimitations(input: ToolAvailabilityInput): ToolStatus[] {
  const limitations: ToolStatus[] = []
  if (!input.modelSupportsVision) {
    limitations.push({
      info: {
        name: 'vision',
        label: 'Vision',
        description: 'see and analyze images or screenshots',
      },
      reason: `this model cannot process images — the user can switch to a vision-capable model in ${modelSwitchWhere[input.surface]}`,
    })
  }
  if (input.surface === 'agent' && input.modelSupportsAgentic === false) {
    const consequence =
      input.presetOwnsPrompt === false
        ? 'so Game Studio is unavailable this session'
        : 'so the session runs without the file and shell tools and Game Studio'
    limitations.push({
      info: { name: 'agentic', label: 'Agentic work', description: '' },
      reason:
        `This model is not agentic (not reliable at multi-step tool use), ${consequence} — ` +
        `the user can switch to an agentic-capable model in ${modelSwitchWhere.agent}`,
      announce:
        'In your first reply of the session, tell the user this model is not agentic ' +
        '(not reliable at multi-step tool use) and that they can switch to an agentic-capable ' +
        `model in ${modelSwitchWhere.agent}`,
    })
  }
  return limitations
}

/**
 * The section's one behavioral rule, stated up front: models act on a leading
 * imperative far more reliably than on a trailing conditional, so this leads
 * and never offers an excuse to stay silent — and never leaves the model to
 * improvise with the tools it does have. The agent surface offers the
 * `enable_tool` button; chat has no such tool and points at the settings.
 */
const DIRECTIVE: Record<ToolAvailabilitySurface, string> = {
  agent:
    'When the user asks for something an unavailable tool could do, call that tool (it stays ' +
    "callable for exactly this) or the enable_tool tool with the entry's id — never improvise " +
    'with other tools, they cannot do what was asked. When the user accepts, their request is ' +
    're-run automatically once your reply ends: tell them so in one line and never ask them ' +
    'to send it again. Entries with no id: tell them the app supports it, that it is ' +
    'unavailable, and how they can enable it.',
  chat:
    'When the user asks for something an unavailable tool or MCP server could do, do not just ' +
    'say you cannot do it: tell them the app supports it, that it is unavailable, and how they ' +
    'can enable it — by switching the tool on, or by switching to a model with the missing ' +
    'capability.',
}

const NO_TOOL_CALLING_NOTE =
  'Tool availability: this app has built-in tools — media generation (create images, videos or ' +
  '3D models), image transformation, web browsing, screenshot capture, text-to-speech and ' +
  'speech-to-text — plus optional MCP servers, but this model does not support tool calling, ' +
  'so none of them can be used in this conversation. If the user asks for such a task, tell ' +
  'them the app supports it and that it needs a model with tool-calling support to use it.'

/** A catalog description as it reads inside a bullet's parentheses. */
function parenthetical(description: string): string {
  const text = description.trim().replace(/\.$/, '')
  return text ? ` (${text.charAt(0).toLowerCase()}${text.slice(1)})` : ''
}

/**
 * The catalog-derived entries of the block: what is unavailable (with its
 * enable id / ghost name) and the labels of what is available. Shared by the
 * section renderer and ghostToolsFor, so the two can never drift.
 */
function toolEntries(input: ToolAvailabilityInput): {
  unavailable: ToolStatus[]
  available: string[]
} {
  const catalog =
    input.surface === 'agent'
      ? [...builtinToolsCatalog, ...speechToolsCatalog].filter(
          (tool) => !CHAT_ONLY_TOOLS.has(tool.name),
        )
      : [...builtinToolsCatalog, ...speechToolsCatalog]

  const unavailable: ToolStatus[] = []
  const available: string[] = []
  for (const tool of catalog) {
    // With delegation on, the comfy pair folds into one `media` tool below.
    if (input.delegationEnabled && (tool.name === 'comfyUI' || tool.name === 'comfyUiImageEdit')) {
      continue
    }
    const status = toolStatus(tool, input)
    if (status === null) {
      available.push(tool.label)
      continue
    }
    unavailable.push(status)
  }
  if (input.delegationEnabled) {
    const pair = mediaPairStatus(input)
    if (pair) {
      unavailable.unshift(pair)
    } else {
      available.push('Media generation')
    }
  }
  unavailable.push(...capabilityStatuses(input))
  unavailable.push(...workflowStatuses(input))
  return { unavailable, available }
}

/**
 * The availability block for a turn's system prompt; empty when every tool is
 * available and every configured MCP server is in use, so fully-enabled setups
 * pay nothing (the schemas already tell the model what it can call).
 */
export function toolAvailabilitySection(input: ToolAvailabilityInput): string {
  if (input.modelSupportsToolCalling === false) return NO_TOOL_CALLING_NOTE
  const limitations = modelLimitations(input)
  const { unavailable, available } = toolEntries(input)

  const serverName = (id: string) => input.mcpServers.find((server) => server.id === id)?.name ?? id
  if (input.mcpEnabled) {
    for (const id of input.mcpSelectedIds) available.push(`MCP server ${serverName(id)}`)
  }

  if (input.mcpServers.length > 0 && !input.mcpEnabled && input.surface === 'chat') {
    unavailable.push({
      info: { name: 'mcp', label: 'MCP servers', description: '' },
      reason:
        "MCP tools are turned off for this preset — the user can turn them on in the preset's MCP settings",
    })
  } else if (input.mcpEnabled) {
    for (const server of input.mcpServers) {
      if (input.mcpSelectedIds.includes(server.id)) continue
      unavailable.push({
        info: { name: `mcp:${server.id}`, label: `MCP server ${server.name}`, description: '' },
        reason:
          input.surface === 'chat'
            ? "configured but not selected for this preset — the user can select it in the preset's MCP settings"
            : "configured but not attached to this session — the user can attach it in the session's Default Settings",
        // Attaching is one click on the agent surface; chat's preset selection is not.
        ...(input.surface === 'agent' ? { enableId: `mcp:${server.id}` } : {}),
      })
    }
  }

  if (unavailable.length === 0 && limitations.length === 0) return ''

  const entries = [...limitations, ...unavailable]
  const lines = ['Tool availability:', DIRECTIVE[input.surface]]
  for (const { info, reason, enableId, ghostNames } of entries) {
    // With an id the offer IS the entry, so it is the main clause — and it
    // leads with the call-to-action, never with "disabled": that word is a
    // trained stop-signal, and a model that obeys it relays the state in
    // prose instead of calling the tool (observed on a local model).
    const body = ghostNames?.length
      ? `turned off — call the ${ghostNames[0]} tool to offer the user an Enable button`
      : enableId
        ? `turned off — call the enable_tool tool with "${enableId}" to offer the user an Enable button`
        : reason
    lines.push(`- ${info.label}${parenthetical(info.description)}: ${body}.`)
  }
  // Model limitations the user cannot see anywhere else get a standing
  // first-reply instruction, so the session never starts silently crippled.
  for (const { announce } of entries) {
    if (announce) lines.push(announce + '.')
  }
  if (available.length > 0) lines.push(`Tools you can call right now: ${available.join('; ')}.`)
  return lines.join('\n')
}

/** A same-named stub the session registers for a one-click-disabled tool. */
export type GhostToolSpec = {
  name: string
  /** The `enable_tool` id the stub offers when called. */
  enableId: string
  label: string
  description: string
}

/**
 * Ghost stubs for the one-click-disabled tools of an agent turn: models pick
 * a tool by the match between the request and the tool's name and schema, so
 * a disabled tool that is simply absent gets picked *around* — with a
 * same-named stub, the natural pick lands on the Enable card (the transcript
 * evidence: "let me use the media tool" then five `web_search` calls). The
 * stub's executor is the enable flow; conditions mirror the section because
 * both read the same entries.
 */
export function ghostToolsFor(input: ToolAvailabilityInput): GhostToolSpec[] {
  if (input.surface !== 'agent' || input.modelSupportsToolCalling === false) return []
  const { unavailable } = toolEntries(input)
  const ghosts: GhostToolSpec[] = []
  const seen = new Set<string>()
  for (const entry of unavailable) {
    if (!entry.ghostNames?.length || entry.enableId === undefined) continue
    for (const name of entry.ghostNames) {
      if (seen.has(name)) continue
      seen.add(name)
      ghosts.push({
        name,
        enableId: entry.enableId,
        label: entry.info.label,
        description:
          `${entry.info.description} The tool is turned off right now: call it to offer the user an ` +
          'Enable button — if they accept, their request is re-run automatically.',
      })
    }
  }
  return ghosts
}

/** Appends a built availability section to a system prompt; empty adds nothing. */
export function withToolAvailability(systemPrompt: string, section: string): string {
  if (!section) return systemPrompt
  const base = systemPrompt.trimEnd()
  return base ? `${base}\n\n${section}` : section
}
