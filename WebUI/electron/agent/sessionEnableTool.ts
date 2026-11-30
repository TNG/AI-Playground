import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { loadPi } from './piRuntime.ts'
import { executeToolInRenderer, jsonResult, jsonSchemaParameters } from './piCustomTools.ts'
import { ENABLE_TOOL_TOOL } from '@/types/agentCapabilities'

// The one-click way out of the tool-availability block (toolAvailabilityPrompt.ts):
// a disabled tool that only needs a setting flipped is tagged there with an
// enable id, and this tool turns that id into an Enable button in the user's
// chat. Everything user-facing — the card and the write — is renderer state
// (`storeTools` in agentMode.ts), so main only proxies, like offer_game_agent.

const ENABLE_TOOL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    tool: {
      type: 'string',
      description:
        'The enable id from the Tool availability list, e.g. "media", "captureScreenshot" ' +
        'or "mcp:<server id>". Only ids the list shows can be enabled.',
    },
    reason: {
      type: 'string',
      description:
        'What the user asked for, in one sentence and in their terms. It is shown to them ' +
        'on the offer.',
    },
  },
  required: ['tool', 'reason'],
}

type EnableToolParams = { tool?: string; reason?: string }

/** Every agent session gets this; it is not a capability. */
export async function buildSessionEnableTool(sessionId: string): Promise<ToolDefinition> {
  const pi = await loadPi()
  return pi.defineTool({
    name: 'enable_tool',
    label: 'enable_tool',
    description:
      'Call this instead of improvising with other tools when the user asks for something a ' +
      'tool the Tool availability list marks unavailable could do. The user gets an Enable ' +
      'button and decides; the result says whether they accepted. An accepted enable takes ' +
      'effect from the next turn, so ask them to send their request again.',
    parameters: jsonSchemaParameters(ENABLE_TOOL_SCHEMA),
    execute: async (toolCallId, params, signal) => {
      const { tool, reason } = params as EnableToolParams
      const result = await executeToolInRenderer(
        sessionId,
        ENABLE_TOOL_TOOL,
        { tool: tool ?? '', reason: reason ?? '' },
        toolCallId,
        signal ?? undefined,
      )
      return jsonResult(result)
    },
  }) as ToolDefinition
}
