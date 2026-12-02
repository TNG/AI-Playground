import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import {
  jsonSchemaParameters,
  mediaToolResult,
  saveGeneratedMediaToWorkspace,
  workspaceFileToDataUri,
} from '../piCustomTools.ts'
import { loadPi } from '../piRuntime.ts'
import type { AgentToolSpec, CapabilityHost } from './types.ts'
import { directMediaTurnOf } from './directMediaTurn.ts'
import { SWITCHED_OFF_MEDIA_PRESET_NOTE } from '@/types/agentCapabilities'
import {
  runInProcessComfyTool,
  toolDeclinedOutput,
  setMediaCatalogProvider,
  resetMediaCatalogProviderForTest,
  type InProcessComfyArgs,
} from '../../artifact/inProcessComfy.ts'

export { setMediaCatalogProvider, resetMediaCatalogProviderForTest }

// ── direct media tools, in-process ────────────────────────────────────────────
//
// `generateImage` / `editImage` executed beside the artifact runner in main
// (architecture-target §8 step 5): workflow resolution and the GPU queue live
// in `inProcessComfy.ts`, shared with the NL media specialist's inner Comfy
// tools (step 12). Only the specs are still shipped by the renderer.

type DirectArgs = InProcessComfyArgs & { sourceImagePath?: unknown }

async function runDirectTool(
  host: CapabilityHost,
  spec: AgentToolSpec,
  rawArgs: DirectArgs,
  toolCallId: string,
  declinedWorkflows: Set<string>,
  signal?: AbortSignal,
): Promise<unknown> {
  const isEdit = spec.name === 'editImage'
  const turn = directMediaTurnOf(host.sessionId)
  const current = turn?.specs.get(spec.name) ?? spec
  if (current.switchedOffTool) {
    const target = { kind: 'tool', name: current.switchedOffTool } as const
    if (!(await turn?.gate.grant(target, signal))) return toolDeclinedOutput(spec.name)
  }
  return await runInProcessComfyTool({
    kind: isEdit ? 'edit' : 'create',
    toolName: spec.name,
    declinedWorkflows,
    ...(current.allowedWorkflows ? { allowedWorkflows: current.allowedWorkflows } : {}),
    ...(turn ? { enableGate: turn.gate } : {}),
    args: { ...rawArgs, defaultWorkflow: current.defaultWorkflow },
    source: isEdit ? (rawArgs.sourceImagePath as string | undefined) : undefined,
    origin: 'agent',
    ...(toolCallId ? { owner: { kind: 'tool' as const, toolCallId } } : {}),
    // The turn that is awaiting this call occupies the GPU as text; without its
    // key the nested run waits for that occupancy to clear and deadlocks.
    conversationKey: host.sessionId,
    keepModelsLoaded: host.keepModelsLoaded,
    signal,
  })
}

const SWITCHED_OFF_TOOL_NOTE =
  '\n\nSwitched off in this Session: calling this tool asks the user to switch it on.'

function switchedOffSection(spec: AgentToolSpec): string {
  const tool = spec.switchedOffTool ? SWITCHED_OFF_TOOL_NOTE : ''
  const off = spec.switchedOffWorkflows ?? []
  if (off.length === 0) return tool
  return (
    tool +
    '\n\nMedia Presets switched off in this Session. Calling this tool with one asks the user ' +
    `to switch it on:\n${off.map((name) => `- ${name} (${SWITCHED_OFF_MEDIA_PRESET_NOTE})`).join('\n')}`
  )
}

/** Builds the in-process `generateImage` / `editImage` tools for the shipped specs. */
export async function buildDirectMediaTools(
  host: CapabilityHost,
  specs: AgentToolSpec[],
): Promise<ToolDefinition[]> {
  const pi = await loadPi()
  const { workspaceDir } = host
  const declinedWorkflows = new Set<string>()
  return Promise.all(
    specs.map(
      (spec) =>
        pi.defineTool({
          name: spec.name,
          label: spec.name,
          description: spec.description + switchedOffSection(spec),
          parameters: jsonSchemaParameters(spec.inputSchema),
          execute: async (toolCallId, params, signal) => {
            const args = { ...(params as DirectArgs) }
            for (const key of spec.workspacePathInputs ?? []) {
              const value = args[key as keyof DirectArgs]
              if (typeof value === 'string' && value !== '') {
                ;(args as Record<string, unknown>)[key] = workspaceFileToDataUri(host, value)
              }
            }
            const result = await runDirectTool(
              host,
              spec,
              args,
              toolCallId,
              declinedWorkflows,
              signal ?? undefined,
            )
            return mediaToolResult(
              await saveGeneratedMediaToWorkspace(
                result,
                workspaceDir,
                host.sessionMedia,
                host.sessionId,
              ),
            )
          },
        }) as ToolDefinition,
    ),
  )
}
