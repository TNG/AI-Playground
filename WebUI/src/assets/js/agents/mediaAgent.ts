import { type ToolSet } from 'ai'
import { z } from 'zod'
import {
  comfyUIFor,
  createToolRepairData,
  defaultCreateWorkflows,
  getAvailableWorkflows,
} from '../tools/comfyUi'
import {
  comfyUiImageEditFor,
  createEditToolRepairData,
  defaultEditWorkflows,
  getAvailableEditWorkflows,
} from '../tools/comfyUiImageEdit'
import { useTextInference } from '../store/textInference'
import { serializeToolSet } from '@/lib/chatToolRegistry'
import type { ChatToolSpec, MediaAgentCatalog, WorkflowRepairData } from '@/types/chatIpc'
import {
  everyPresetListed,
  storeMediaToolSettings,
  type MediaToolSettings,
  type WorkflowSettings,
} from '@/lib/mediaToolSettings'

// ── Media agent ───────────────────────────────────────────────────────────────
//
// The nested "media specialist": it owns the two heavy ComfyUI tools (whose
// descriptions carry the live workflow catalog, preset guidance and resolution
// rules — 1-2k tokens) and runs a short tool loop on the SAME model/endpoint
// as the parent conversation. The parent only sees the thin `media` tool and
// this agent's condensed result, so the catalog, tool schemas and intermediate
// tool payloads never enter (or pollute) the parent context.
//
// Inner Comfy executions run in main (step 12). This module ships the live
// catalog as tool specs.
//
// Chaining (e.g. "generate a castle image, then turn it into a 3D model")
// works through the nested conversation itself: comfyUiImageEdit discovers its
// source image from the message history, where the previous comfyUI tool
// result (with its aipg-media:// URL) already lives. A parent-provided source
// image (chat conversation image, or an Agent Mode workspace file) is injected
// as a leading user message carrying the image, so it acts as the fallback
// source when this run has not produced anything yet.

/** Comfy-shaped media entry (same wire shape the comfy tools return). */
export const MediaAgentMediaSchema = z
  .object({
    id: z.string(),
    type: z.enum(['image', 'video', 'model3d']),
    imageUrl: z.string().optional(),
    videoUrl: z.string().optional(),
    model3dUrl: z.string().optional(),
    mode: z.string().default('imageGen'),
    settings: z.record(z.string(), z.unknown()).default({}),
  })
  .passthrough()

export type MediaAgentMedia = z.infer<typeof MediaAgentMediaSchema>

const MEDIA_AGENT_SYSTEM = [
  'You are the media specialist of AI Playground. You receive one delegated media request,',
  'fulfill it with your tools, and report back. Do not ask questions — make sensible choices.',
  '',
  '- Use comfyUI to create images or videos from a text prompt.',
  '- Use comfyUiImageEdit to transform the most recent image: edit it, animate it into a video,',
  '  or convert it into a 3D model. The most recent image (generated earlier in this',
  '  conversation, or provided with the request) is picked up as the source automatically.',
  '- Chain tools when the request needs it, e.g. first generate an image with comfyUI, then',
  '  convert that image with comfyUiImageEdit.',
  '- If the request names a specific workflow, use that exact workflow — never substitute',
  '  the default or a cheaper one. If the named workflow is not available, stop and report',
  '  that instead of picking another. A workflow listed as switched off is available: call it',
  '  and the user is asked to switch it on.',
  '- Expand terse prompts into detailed, high-quality generation prompts (subject, composition,',
  '  style, lighting, mood, quality tags).',
  '- Pass any concrete settings the request mentions (steps, resolution, seed, negative prompt,',
  '  batch size) in the corresponding tool parameters, never inside the prompt text. If the',
  '  request names an exact size, forward it in the resolution parameter unchanged.',
  '- A named workflow input the request mentions (e.g. guidance scale, sampler, model choice)',
  '  goes in dynamicInputs, keyed by the label the tool description lists for that workflow;',
  '  the inference device cannot be requested. When a result carries an "inputsNotice", tell',
  '  the user which of their requested settings were not applied.',
  '- Every completed tool result reports the size actually used in "size" (and a "sizeNotice"',
  '  when the requested size was not supported). State that size in your report; never claim',
  '  the size the request asked for if the tool result says a different one was used.',
  '- If a tool call fails with an actionable error, correct the parameters and retry once;',
  '  otherwise stop and report the failure.',
  '- If the user declined a model download, never call that workflow again: use another',
  '  workflow if one fits, otherwise stop and report that the download was declined.',
  '- When done, reply with a short plain-text report of what you created and which workflows',
  '  you used. Do not include URLs, file paths or markdown images — they are delivered',
  '  separately.',
].join('\n')

/**
 * Inner tool set. Reuses the real chat tools under their original names —
 * comfyUiImageEdit's source-image discovery keys off those names in the
 * nested message history (main ships that history into in-process edit).
 * Respects the same user gating as chat (per-tool toggles + per-workflow
 * sub-checkboxes). Schema only; main runs the tools in-process.
 */
function buildMediaAgentTools(
  settings?: MediaToolSettings,
  isToolEnabled = settings?.isToolEnabled ?? useTextInference().isBuiltinToolEnabled,
  describeEveryPreset = false,
): ToolSet {
  const described = specialistSettings(settings, describeEveryPreset)
  const tools: ToolSet = {}
  if (isToolEnabled('comfyUI') && getAvailableWorkflows(settings?.isWorkflowEnabled).length > 0) {
    tools.comfyUI = comfyUIFor(described)
  }
  if (
    isToolEnabled('comfyUiImageEdit') &&
    getAvailableEditWorkflows(settings?.isWorkflowEnabled).length > 0
  ) {
    tools.comfyUiImageEdit = comfyUiImageEditFor(described)
  }
  return tools
}

function specialistSettings(
  settings: MediaToolSettings | undefined,
  describeEveryPreset: boolean,
): WorkflowSettings {
  const own = settings ?? storeMediaToolSettings(useTextInference())
  // Every specialist call builds a fresh prompt, so unlike the direct tools a switched-off preset
  // can be named by its purpose alone: full entries for every preset outgrew an 8k window.
  const listed = describeEveryPreset
    ? { ...everyPresetListed(own), isWorkflowSwitchedOn: own.isWorkflowEnabled }
    : own
  return { ...listed, guidelinesApart: true }
}

function workflowGuidelines(
  settings: WorkflowSettings,
  tools: ToolSet,
): NonNullable<MediaAgentInnerTools['guidelines']> {
  const isOn = settings.isWorkflowSwitchedOn ?? (() => true)
  const workflows = [
    ...(tools.comfyUI ? getAvailableWorkflows(settings.isWorkflowEnabled) : []),
    ...(tools.comfyUiImageEdit ? getAvailableEditWorkflows(settings.isWorkflowEnabled) : []),
  ]
  const defaults = new Set([
    ...(tools.comfyUI ? defaultCreateWorkflows(settings) : []),
    ...(tools.comfyUiImageEdit ? defaultEditWorkflows(settings) : []),
  ])
  return workflows
    .filter((w) => isOn(w.name) && w.toolInstructions)
    .map((w) => ({
      workflow: w.name,
      text: w.toolInstructions!,
      isDefault: defaults.has(w.name),
    }))
}

export type MediaAgentInnerTools = {
  system: string
  toolSpecs: ChatToolSpec[]
  guidelines?: MediaAgentCatalog['guidelines']
  repairData: {
    comfyUI?: WorkflowRepairData
    comfyUiImageEdit?: WorkflowRepairData
  }
}

function withSwitchedOff(
  data: WorkflowRepairData | null,
  all: Array<{ name: string }>,
  toolSwitchedOff: boolean,
): WorkflowRepairData | undefined {
  if (!data) return undefined
  const switchedOff = all.map((w) => w.name).filter((name) => !data.names.includes(name))
  return {
    ...data,
    ...(switchedOff.length > 0 ? { switchedOff } : {}),
    ...(toolSwitchedOff ? { toolSwitchedOff } : {}),
  }
}

/**
 * Inner catalog the specialist needs, frozen at the moment the parent asks.
 * `settings` defaults to the chat store's live media tool settings.
 * `offerSwitchedOff` adds the switched-off Media Presets and Tools, for Enable Requests.
 */
export function serializeMediaAgentInner(
  settings?: MediaToolSettings,
  options: { offerSwitchedOff?: boolean } = {},
): MediaAgentInnerTools | undefined {
  const isToolEnabled = settings?.isToolEnabled ?? useTextInference().isBuiltinToolEnabled
  const offer = options.offerSwitchedOff === true
  const tools = buildMediaAgentTools(settings, offer ? () => true : isToolEnabled, offer)
  if (Object.keys(tools).length === 0) return undefined
  const guidelines = workflowGuidelines(specialistSettings(settings, offer), tools)
  const create = createToolRepairData(settings)
  const edit = createEditToolRepairData(settings)
  return {
    system: MEDIA_AGENT_SYSTEM,
    toolSpecs: serializeToolSet(tools),
    ...(guidelines.length > 0 ? { guidelines } : {}),
    repairData: {
      ...(tools.comfyUI
        ? {
            comfyUI: offer
              ? withSwitchedOff(
                  create,
                  getAvailableWorkflows(() => true),
                  !isToolEnabled('comfyUI'),
                )
              : (create ?? undefined),
          }
        : {}),
      ...(tools.comfyUiImageEdit
        ? {
            comfyUiImageEdit: offer
              ? withSwitchedOff(
                  edit,
                  getAvailableEditWorkflows(() => true),
                  !isToolEnabled('comfyUiImageEdit'),
                )
              : (edit ?? undefined),
          }
        : {}),
    },
  }
}

// Re-exported so callers (agent bridge) can pre-flight without running a turn.
// `settings` defaults to the chat store's live media tool settings.
// `offerSwitchedOff` counts a switched-off media Tool too.
export function mediaAgentHasTools(
  settings?: Pick<MediaToolSettings, 'isToolEnabled' | 'isWorkflowEnabled'>,
  options: { offerSwitchedOff?: boolean } = {},
): boolean {
  const textInference = useTextInference()
  const isToolEnabled = options.offerSwitchedOff
    ? () => true
    : (settings?.isToolEnabled ?? textInference.isBuiltinToolEnabled)
  const isWorkflowEnabled = settings?.isWorkflowEnabled
  return (
    (isToolEnabled('comfyUI') && getAvailableWorkflows(isWorkflowEnabled).length > 0) ||
    (isToolEnabled('comfyUiImageEdit') && getAvailableEditWorkflows(isWorkflowEnabled).length > 0)
  )
}
