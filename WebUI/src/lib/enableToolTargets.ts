// ── What the agent `enable_tool` can turn on, and how ─────────────────────────
//
// The tool-availability block (toolAvailabilityPrompt.ts) tags every disabled
// entry that is one setting flip away with an enable id. This module owns that
// id space: which ids exist, what each one writes, and how the write lands in a
// stored session's settings. Pure, so the store stays wiring and this is
// unit-testable.

import { allBuiltinToolsCatalog } from './builtinToolCatalog'
import { MCP_CAPABILITY_PREFIX } from '@/types/agentCapabilities'
import type { AgentSessionSettings } from '@/types/agentSessionIpc'

/** The folded id that turns the whole media pipeline on (capability + both toggles). */
export const MEDIA_ENABLE_ID = 'media'

/** The id prefix for a disabled image/video preset (workflow) the user can name. */
export const WORKFLOW_ENABLE_PREFIX = 'workflow:'

/**
 * The one-click session capabilities, with the label the offer card shows —
 * the same labels as the Default Settings checkboxes. Enabling one just adds
 * the id to the session's capabilities.
 */
export const CAPABILITY_ENABLE_LABELS: Record<string, string> = {
  files: 'Files and shell',
  web: 'Web access',
  rag: 'Document search',
  'web-debug': 'Web debugging',
  'web-screenshot': 'Website screenshots',
  memory: 'Persistent memory',
  notify: 'Channel notifications',
}

/**
 * Ghost tool name → enable id. The availability section tells the model to
 * call the ghost, and weak models instead pass that name to enable_tool
 * (observed: `enable_tool {"tool":"web_search"}` for the entry whose id is
 * "web") — resolve both, so either path lands on the offer card.
 */
const TOOL_NAME_ENABLE_ALIASES: Record<string, string> = {
  read: 'files',
  write: 'files',
  edit: 'files',
  bash: 'files',
  grep: 'files',
  find: 'files',
  ls: 'files',
  web_search: 'web',
  web_fetch: 'web',
  web_interact: 'web',
  browser: 'web-debug',
  webScreenshot: 'web-screenshot',
  memory_add: 'memory',
  memory_search: 'memory',
  session_search: 'memory',
  notify_user: 'notify',
  generateImage: 'comfyUI',
  editImage: 'comfyUiImageEdit',
}

/** The built-in toggles a one-click enable may flip — the agent surface's catalog. */
const ONE_CLICK_TOOLS = new Set([
  'comfyUI',
  'comfyUiImageEdit',
  'captureScreenshot',
  'synthesizeTextToSpeech',
  'transcribeAudio',
])

export type EnableToolPlan = {
  /** For the offer card, as the availability block names the entry. */
  label: string
  /** Capability ids to add to the session ('media', 'mcp:<id>'). */
  capabilities: string[]
  /** Built-in tool toggles to set true. */
  tools: string[]
  /** Workflow (image preset) names to set enabled. */
  workflows?: string[]
}

export type EnableToolState = {
  capabilities: readonly string[]
  isToolEnabled: (toolName: string) => boolean
  isWorkflowEnabled: (workflowName: string) => boolean
}

export type EnableToolResolution = { kind: 'plan'; plan: EnableToolPlan } | { kind: 'unknown' }

/**
 * Resolve an enable id from the availability block into what enabling it
 * writes. `mcpServerName` maps a server id to its display name; an id whose
 * server is gone resolves as unknown, and so does a `workflow:<name>` whose
 * preset does not exist (`workflowExists` defaults to refusing everything).
 * A ghost tool name resolves as its entry's id — weak models pass the name
 * the section's call-to-action used.
 */
export function resolveEnableTool(
  id: string,
  mcpServerName: (serverId: string) => string | undefined,
  workflowExists: (workflowName: string) => boolean = () => false,
): EnableToolResolution {
  const trimmed = id.trim()
  const resolved =
    resolveEnableId(trimmed, mcpServerName, workflowExists) ??
    // A ghost tool name stands for the entry that offers it.
    resolveEnableId(TOOL_NAME_ENABLE_ALIASES[trimmed] ?? '', mcpServerName, workflowExists)
  return resolved ?? { kind: 'unknown' }
}

function resolveEnableId(
  trimmed: string,
  mcpServerName: (serverId: string) => string | undefined,
  workflowExists: (workflowName: string) => boolean,
): EnableToolResolution | undefined {
  if (trimmed === '') return undefined
  if (trimmed === MEDIA_ENABLE_ID) {
    return {
      kind: 'plan',
      plan: {
        label: 'Media generation',
        capabilities: [MEDIA_ENABLE_ID],
        tools: ['comfyUI', 'comfyUiImageEdit'],
      },
    }
  }
  if (trimmed in CAPABILITY_ENABLE_LABELS) {
    return {
      kind: 'plan',
      plan: { label: CAPABILITY_ENABLE_LABELS[trimmed], capabilities: [trimmed], tools: [] },
    }
  }
  if (ONE_CLICK_TOOLS.has(trimmed)) {
    const info = allBuiltinToolsCatalog.find((tool) => tool.name === trimmed)
    return {
      kind: 'plan',
      plan: { label: info?.label ?? trimmed, capabilities: [], tools: [trimmed] },
    }
  }
  if (trimmed.startsWith(MCP_CAPABILITY_PREFIX)) {
    const serverId = trimmed.slice(MCP_CAPABILITY_PREFIX.length)
    const name = serverId ? mcpServerName(serverId) : undefined
    if (name === undefined) return undefined
    return {
      kind: 'plan',
      plan: { label: `MCP server ${name}`, capabilities: [trimmed], tools: [] },
    }
  }
  if (trimmed.startsWith(WORKFLOW_ENABLE_PREFIX)) {
    const name = trimmed.slice(WORKFLOW_ENABLE_PREFIX.length)
    if (!name || !workflowExists(name)) return undefined
    return {
      kind: 'plan',
      plan: { label: `Workflow ${name}`, capabilities: [], tools: [], workflows: [name] },
    }
  }
  return undefined
}

/** Whether the plan would change nothing — everything it writes is already on. */
export function enablePlanIsNoop(plan: EnableToolPlan, state: EnableToolState): boolean {
  return (
    plan.capabilities.every((id) => state.capabilities.includes(id)) &&
    plan.tools.every((tool) => state.isToolEnabled(tool)) &&
    (plan.workflows ?? []).every((workflow) => state.isWorkflowEnabled(workflow))
  )
}

/**
 * Land a plan in a stored session's settings. `baseCapabilities` is what the
 * session's next turn would resolve today (settings, else record, else
 * defaults), so the written list is complete on its own.
 */
export function applyEnableToSettings(
  settings: AgentSessionSettings,
  plan: EnableToolPlan,
  baseCapabilities: readonly string[],
): AgentSessionSettings {
  return {
    ...settings,
    capabilities: [...new Set([...baseCapabilities, ...plan.capabilities])],
    builtinToolEnablement: {
      ...(settings.builtinToolEnablement ?? {}),
      ...Object.fromEntries(plan.tools.map((tool) => [tool, true])),
    },
    ...(plan.workflows?.length
      ? {
          builtinToolPresetEnablement: {
            ...(settings.builtinToolPresetEnablement ?? {}),
            ...Object.fromEntries(plan.workflows.map((workflow) => [workflow, true])),
          },
        }
      : {}),
  }
}
