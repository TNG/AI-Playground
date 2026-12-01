import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import type { GhostToolSpec } from '@/lib/toolAvailabilityPrompt'
import { loadPi } from './piRuntime.ts'
import { executeToolInRenderer, jsonResult, jsonSchemaParameters } from './piCustomTools.ts'
import { ENABLE_TOOL_TOOL } from '@/types/agentCapabilities'

// The ghost of a one-click-disabled tool (the ids enableToolTargets owns):
// registered under the name the model would reach for, so its natural tool
// pick lands on the Enable card instead of an improvisation — a model selects
// by name/schema match, and an absent tool gets picked *around* (the
// transcript evidence: "let me use the media tool" → five `web_search`
// calls). The executor is the enable flow; the tool never runs anything.

const GHOST_SCHEMA = {
  type: 'object',
  properties: {
    request: {
      type: 'string',
      description:
        'What the user asked for, in one sentence and in their terms. Shown on the Enable offer.',
    },
  },
}

type GhostParams = { request?: string }

export async function buildGhostTool(
  sessionId: string,
  ghost: GhostToolSpec,
): Promise<ToolDefinition> {
  const pi = await loadPi()
  return pi.defineTool({
    name: ghost.name,
    label: ghost.label,
    description: ghost.description,
    parameters: jsonSchemaParameters(GHOST_SCHEMA),
    execute: async (toolCallId, params, signal) => {
      const { request } = params as GhostParams
      const result = await executeToolInRenderer(
        sessionId,
        ENABLE_TOOL_TOOL,
        {
          tool: ghost.enableId,
          reason: request || `The model called the disabled ${ghost.label} tool`,
        },
        toolCallId,
        signal ?? undefined,
      )
      return jsonResult(result)
    },
  }) as ToolDefinition
}
