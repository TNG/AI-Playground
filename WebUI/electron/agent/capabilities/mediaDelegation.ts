import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import {
  executeToolInRenderer,
  jsonSchemaParameters,
  mediaToolResult,
  saveGeneratedMediaToWorkspace,
  workspaceFileToDataUri,
} from '../piCustomTools.ts'
import { loadPi } from '../piRuntime.ts'
import type { AgentToolSpec, CapabilityHost } from './types.ts'
import {
  mediaSpecialistOf,
  replaceMediaSpecialistCatalog,
  withMediaPresetOn,
  withMediaToolOn,
} from './mediaSpecialistCatalog.ts'
import type { AskEnable } from '../../permissions/enableGate.ts'
import {
  ENABLE_REQUEST_TOOL,
  type EnableAnswer,
  type EnableTarget,
} from '@/types/agentCapabilities'
import {
  condenseMediaAgentRun,
  slimCondensedMedia,
  type CondensedMediaAgentResult,
} from '@/lib/mediaAgentResult'

// ── media delegation tool ────────────────────────────────────────────────────
//
// The thin `media` tool: the model describes the desired result in natural
// language and a media specialist (nested AI SDK run in
// electron/chat/mediaAgentRunner.ts) picks workflows and parameters and can
// chain steps. Inner Comfy tools run in-process against the Artifact runner
// (step 12). The catalog is the Session's own for its Turn (mediaSpecialistCatalog.ts);
// screenshot / web-browse stay on the renderer bridge.

/** Asks the Session's window; a yes also switches the item on for the Session's next `media` call. */
function askEnableInSession(sessionId: string, toolCallId: string): AskEnable {
  return async (target: EnableTarget, signal?: AbortSignal) => {
    try {
      const answer = (await executeToolInRenderer(
        sessionId,
        ENABLE_REQUEST_TOOL,
        target,
        toolCallId,
        signal,
      )) as EnableAnswer | null
      if (answer?.enabled !== true) return false
    } catch (error) {
      if (signal?.aborted) throw error
      return false
    }
    const held = mediaSpecialistOf(sessionId)
    if (held) {
      const switchOn = target.kind === 'tool' ? withMediaToolOn : withMediaPresetOn
      replaceMediaSpecialistCatalog(sessionId, switchOn(held.catalog, target.name))
    }
    return true
  }
}

function sourceImageFromInput(value: unknown): string | undefined {
  return typeof value === 'string' && value.startsWith('data:image/') ? value : undefined
}

/** Builds the in-process `media` tool for one shipped spec. */
export async function buildDelegatedMediaTool(
  host: CapabilityHost,
  spec: AgentToolSpec,
): Promise<ToolDefinition> {
  const pi = await loadPi()
  const { workspaceDir } = host
  const declinedWorkflows = new Set<string>()
  return pi.defineTool({
    name: spec.name,
    label: spec.name,
    description: spec.description,
    parameters: jsonSchemaParameters(spec.inputSchema),
    execute: async (toolCallId, params, signal) => {
      const dispatchInput = { ...(params as Record<string, unknown>) }
      for (const key of spec.workspacePathInputs ?? []) {
        const value = dispatchInput[key]
        if (typeof value === 'string' && value !== '') {
          dispatchInput[key] = workspaceFileToDataUri(host, value)
        }
      }
      const specialist = mediaSpecialistOf(host.sessionId)
      if (!specialist) {
        throw new Error('Media specialist is not configured for this turn')
      }
      const request = String(dispatchInput.request ?? '')
      const { runMediaAgentInMain } = await import('../../chat/mediaAgentRunner.ts')
      const raw = await runMediaAgentInMain(
        {
          runKey: toolCallId || `media-run:${crypto.randomUUID()}`,
          // The turn that is awaiting this call occupies the GPU as text; without
          // its key the nested run waits for that occupancy to clear and deadlocks.
          conversationKey: host.sessionId,
          origin: 'agent',
          request,
          sourceImage: sourceImageFromInput(dispatchInput.sourceImagePath),
          system: specialist.catalog.system,
          model: specialist.chatModel,
          toolSpecs: specialist.catalog.toolSpecs,
          repairData: specialist.catalog.repairData,
          keepModelsLoaded: specialist.keepModelsLoaded,
          declinedWorkflows,
          askEnable: askEnableInSession(host.sessionId, toolCallId),
        },
        signal ?? undefined,
      )
      const condensed = condenseMediaAgentRun(raw)
      // The workspace save runs on the FULL record, so the savedFiles and
      // workspace-path annotations land on entries that still carry every
      // generation setting. The slim copy below is for the parent model's
      // context only; the transcript's items come from the full one.
      const saved = (await saveGeneratedMediaToWorkspace(
        condensed,
        workspaceDir,
        host.sessionMedia,
        host.sessionId,
      )) as CondensedMediaAgentResult
      // The model's copy also drops the folder-served URLs — the model would
      // otherwise quote their Session and folder ids to the user; the files it
      // may name by their `savedFiles` paths, the transcript's items keep the URLs.
      const slim = slimCondensedMedia(saved)
      const forModel = {
        ...slim,
        images: (slim.images as Record<string, unknown>[]).map((item) => {
          const { imageUrl: _image, videoUrl: _video, model3dUrl: _model, ...rest } = item
          return rest
        }),
      }
      return mediaToolResult(forModel, condensed.steps, saved)
    },
  }) as ToolDefinition
}
