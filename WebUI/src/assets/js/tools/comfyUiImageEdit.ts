import { z } from 'zod'
import { repairWorkflowToolInput } from '@/lib/comfyToolRepair'
import {
  describeSwitchedOffWorkflows,
  describeWorkflowGuidelines,
  describeWorkflowInputs,
  splitBySwitch,
  dynamicInputsSchema,
  promptSelectableInputs,
  type PromptInputSummary,
} from '@/lib/comfyPromptInputs'
import { tool } from 'ai'
import { usePresets, type Preset, type ComfyUiPreset } from '../store/presets'
import { useTextInference } from '../store/textInference'
import { DEV_PRESET_NAMES, dummyWorkflowsOnly } from '../store/devPresets'
import type { WorkflowSettings } from '@/lib/mediaToolSettings'

const ImageEditImageOutputSchema = z.object({
  id: z.string(),
  type: z.literal('image'),
  imageUrl: z.string(),
  mode: z.literal('imageEdit'),
  settings: z.record(z.string(), z.unknown()),
})

const ImageEditVideoOutputSchema = z.object({
  id: z.string(),
  type: z.literal('video'),
  videoUrl: z.string(),
  mode: z.literal('imageEdit'),
  settings: z.record(z.string(), z.unknown()),
})

const ImageEditModel3DOutputSchema = z.object({
  id: z.string(),
  type: z.literal('model3d'),
  model3dUrl: z.string(),
  mode: z.literal('imageEdit'),
  settings: z.record(z.string(), z.unknown()),
})

// Edit-category workflows can yield images (e.g. "Edit By Prompt") or other
// media (e.g. "Image To 3D Model" → model3d). Mirror the multi-media output
// of the create-images `comfyUI` tool so 3D / video edit workflows can
// actually complete their tool call.
const ImageEditMediaOutputSchema = z.discriminatedUnion('type', [
  ImageEditImageOutputSchema,
  ImageEditVideoOutputSchema,
  ImageEditModel3DOutputSchema,
])

export const ImageEditToolOutputSchema = z
  .object({
    images: z.array(ImageEditMediaOutputSchema),
    success: z.boolean().optional(),
    message: z.string().optional(),
  })
  .passthrough()

export type ImageEditToolOutput = z.infer<typeof ImageEditToolOutputSchema>

/** `isEnabled` defaults to the chat store's per-workflow toggles. */
export function getAvailableEditWorkflows(isEnabled?: (presetName: string) => boolean): Array<{
  name: string
  mediaType?: 'image' | 'video' | 'model3d'
  description?: string
  toolInstructions?: string
  promptInputs?: PromptInputSummary[]
}> {
  const presets = usePresets()
  const textInference = useTextInference()
  return presets.presets
    .filter((p: Preset) => {
      if (!(p.type === 'comfy' && p.backend === 'comfyui')) return false
      if (p.toolCategory !== 'edit-images') return false
      if (presets.isPresetHidden(p)) return false
      // Dev-only override (Settings › Developer): offer only the instant dummy
      // workflows, so a verification run can't wander into a real model.
      if (dummyWorkflowsOnly()) return DEV_PRESET_NAMES.has(p.name)
      // Honour the per-workflow sub-checkboxes (Settings › Built-in tools).
      return (isEnabled ?? textInference.isWorkflowPresetEnabled)(p.name)
    })
    .map((p: Preset) => ({
      name: p.name,
      mediaType: p.mediaType,
      description: p.description,
      toolInstructions: p.toolInstructions,
      promptInputs: promptSelectableInputs(p as ComfyUiPreset),
    }))
}

// User-selectable defaults, resolved per output media type from the enabled edit
// presets. Standalone, explicitly-typed helpers keep the heavy `useTextInference()`
// store type out of `getToolDefinition` (whose inferred shape feeds the ai-SDK
// `tool()` generics), avoiding a type-instantiation blow-up.
function defaultWorkflowOf(settings?: WorkflowSettings): WorkflowSettings['defaultWorkflow'] {
  return settings?.defaultWorkflow ?? useTextInference().getDefaultWorkflow
}

function resolveDefaultEditWorkflow(imageNames: string[], settings?: WorkflowSettings): string {
  return defaultWorkflowOf(settings)('comfyUiImageEdit:image', imageNames) ?? 'Edit By Prompt'
}

/**
 * Repair a malformed comfyUiImageEdit tool call before execution: if the model
 * omitted `workflow` or sent a blank value, coerce it to the default edit
 * workflow. A named-but-unknown workflow is repaired only on a near-match
 * (case/whitespace) to that same name; anything else is left alone so the
 * validation error reaches the model and it retries with a valid name.
 * Returns the repaired args as a JSON string, or null when `workflow` is
 * already valid (nothing to fix) or none exist. Wired into streamText's
 * experimental_repairToolCall so a bad workflow can't surface as an
 * "unknown" tool card / failed edit.
 */
export function repairEditToolInput(rawInput: string): string | null {
  const data = createEditToolRepairData()
  return data ? repairWorkflowToolInput(rawInput, data) : null
}

/**
 * Edit-tool twin of `createToolRepairData` (comfyUi.ts): shipped as the turn
 * request's `repairData.comfyUiImageEdit` for the main-side turn engine.
 */
export function createEditToolRepairData(
  settings?: WorkflowSettings,
): import('@/lib/comfyToolRepair').WorkflowRepairData | null {
  const workflows = getAvailableEditWorkflows(settings?.isWorkflowEnabled)
  if (workflows.length === 0) return null
  const imageNames = workflows
    .filter((w) => (w.mediaType ?? 'image') === 'image')
    .map((w) => w.name)
  return {
    names: workflows.map((w) => w.name),
    defaultWorkflow: resolveDefaultEditWorkflow(imageNames, settings),
  }
}

function resolveDefaultAnimateWorkflow(
  videoNames: string[],
  settings?: WorkflowSettings,
): string | null {
  return defaultWorkflowOf(settings)('comfyUiImageEdit:video', videoNames)
}

function resolveDefaultTo3DWorkflow(
  modelNames: string[],
  settings?: WorkflowSettings,
): string | null {
  return defaultWorkflowOf(settings)('comfyUiImageEdit:model3d', modelNames)
}

/** The workflows this tool reaches for unless a request names another: edit, animate, 3D. */
export function defaultEditWorkflows(settings?: WorkflowSettings): string[] {
  const workflows = getAvailableEditWorkflows(settings?.isWorkflowEnabled)
  if (workflows.length === 0) return []
  const namesOf = (type: string) =>
    workflows.filter((w) => (w.mediaType ?? 'image') === type).map((w) => w.name)
  return [
    resolveDefaultEditWorkflow(namesOf('image'), settings),
    resolveDefaultAnimateWorkflow(namesOf('video'), settings),
    resolveDefaultTo3DWorkflow(namesOf('model3d'), settings),
  ].filter((name): name is string => !!name)
}

function getToolDefinition(settings?: WorkflowSettings) {
  const workflows = getAvailableEditWorkflows(settings?.isWorkflowEnabled)

  const imageNames = workflows
    .filter((w) => (w.mediaType ?? 'image') === 'image')
    .map((w) => w.name)
  const videoNames = workflows.filter((w) => w.mediaType === 'video').map((w) => w.name)
  const modelNames = workflows.filter((w) => w.mediaType === 'model3d').map((w) => w.name)
  const defaultEditWorkflow = resolveDefaultEditWorkflow(imageNames, settings)
  const defaultAnimateWorkflow = resolveDefaultAnimateWorkflow(videoNames, settings)
  const defaultTo3DWorkflow = resolveDefaultTo3DWorkflow(modelNames, settings)

  const workflowOptions = workflows
    .map((w) => {
      const mediaTypeStr = w.mediaType && w.mediaType !== 'image' ? ` (${w.mediaType})` : ''
      let isDefault = ''
      if (w.name === defaultEditWorkflow) isDefault = ' (default)'
      else if (w.name === defaultAnimateWorkflow) isDefault = ' (default animate)'
      else if (w.name === defaultTo3DWorkflow) isDefault = ' (default 3D)'
      return w.name + mediaTypeStr + isDefault
    })
    .join(', ')

  const videoWorkflows = workflows.filter((w) => w.mediaType === 'video')

  let description =
    'Use this tool to transform an existing image from the conversation based on a text prompt. ' +
    'This tool takes the most recent image from the conversation (uploaded or generated) and applies the selected workflow - editing it, converting it to a 3D model, or animating it into a video.\n\n' +
    'IMPORTANT: This tool requires an image to already exist in the conversation.\n\n' +
    'VARIANT SUPPORT: Presets may have variants (e.g., "Fast", "Standard", "Quality"). By default, always prefer "Fast" variants when available as they are least resource intensive.\n\n'

  if (videoWorkflows.length > 0) {
    description += `IMAGE-TO-VIDEO: Workflows (${videoWorkflows
      .map((w) => w.name)
      .join(
        ', ',
      )}) animate the existing image into a short video. Only use them when the user explicitly asks to animate an image or create a video from it. Video generation is resource-intensive.\n\n`
  }

  const { described: describedWorkflows, switchedOff } = splitBySwitch(
    workflows,
    settings?.isWorkflowSwitchedOn,
  )
  description += describeWorkflowGuidelines(describedWorkflows, settings?.guidelinesApart)
  description += describeSwitchedOffWorkflows(switchedOff)

  // Per-output-type defaults: what to reach for unless the user asks otherwise.
  description += `DEFAULTS: If the user names a specific workflow, use exactly that workflow — never substitute a default.`
  description += ` For editing an image, default to "${defaultEditWorkflow}".`
  if (defaultAnimateWorkflow) {
    description += ` To animate an image into a video, default to "${defaultAnimateWorkflow}".`
  }
  if (defaultTo3DWorkflow) {
    description += ` To convert an image into a 3D model, default to "${defaultTo3DWorkflow}".`
  }
  description += '\n\n'

  description += 'SETTINGS: When the user specifies concrete settings (steps, resolution, seed, '
  description += 'negative prompt), pass them in the corresponding parameters — never bake them '
  description += 'into the prompt text. A named workflow input (see WORKFLOW INPUTS) goes in '
  description += 'dynamicInputs, keyed by its label. '
  description += 'Only some edit workflows are size- or step-driven; '
  description +=
    'workflows without those settings ignore the parameters. If the user asks for an exact '
  description +=
    'size (e.g., "600x600"), pass it in the resolution parameter unchanged — never translate it '
  description +=
    'to other parameters. Every completed result reports the size actually used in "size"; when '
  description += 'it differs from what the user asked for, tell them which size was used.\n\n'
  description += describeWorkflowInputs(describedWorkflows)

  description += `Available edit workflows: ${workflowOptions}`

  const workflowNames = workflows.map((w) => w.name) as [string, ...string[]]

  let workflowDescription = `Edit workflow to use. Available: ${workflowOptions}. If the user names a specific workflow, use exactly that one. Use "${defaultEditWorkflow}" for image edits unless the user requests a different workflow.`
  if (defaultAnimateWorkflow) {
    workflowDescription += ` Use "${defaultAnimateWorkflow}" when animating an image into a video.`
  }
  if (defaultTo3DWorkflow) {
    workflowDescription += ` Use "${defaultTo3DWorkflow}" when converting an image into a 3D model.`
  }

  return {
    description,
    inputSchema: z.object({
      workflow: z
        .enum(workflowNames)
        .optional()
        .describe(
          workflowDescription +
            ' Omit it when the user does not name a workflow; the default is then used.',
        ),
      variant: z
        .string()
        .optional()
        .describe(
          'Optional variant name (e.g., "Fast", "Standard", "Quality"). If not specified, "Fast" variant will be used by default when available.',
        ),
      prompt: z.string().describe('Description of the edit to apply to the image.'),
      negativePrompt: z.string().optional().describe('Things to avoid in the edit'),
      aspectRatio: z
        .string()
        .optional()
        .describe(
          'Aspect ratio for the output, when the workflow supports resizing. Options: "1/1" (square), "16/9" (widescreen/landscape), "9/16" (portrait/vertical), "3/2", "2/3", "4/3", "3/4", "21/9" (ultra-wide), "9/21". Use with megapixels parameter.',
        ),
      megapixels: z
        .string()
        .optional()
        .describe(
          'Megapixel tier for output quality/size (e.g. "0.25", "0.5", "1.0", "1.5"). Use with aspectRatio parameter.',
        ),
      resolution: z
        .string()
        .optional()
        .describe(
          'Direct resolution in WxH format (alternative to aspectRatio+megapixels). The closest valid resolution will be selected when the workflow constrains sizes; when it differs from the request, the tool result notes the size actually used in "sizeNotice".',
        ),
      inferenceSteps: z
        .number()
        .optional()
        .describe(
          'Number of inference steps. Only specify when the user explicitly asks for a specific number of steps.',
        ),
      seed: z
        .number()
        .optional()
        .describe(
          'Random seed for reproducible generation. Use -1 for random seed. Only specify if user wants to reproduce a specific result.',
        ),
      dynamicInputs: dynamicInputsSchema,
    }),
  }
}

export function comfyUiImageEditFor(settings?: WorkflowSettings) {
  return tool({
    get description() {
      return getToolDefinition(settings).description
    },
    get inputSchema() {
      return getToolDefinition(settings).inputSchema
    },
    outputSchema: ImageEditToolOutputSchema,
  })
}

export const comfyUiImageEdit = comfyUiImageEditFor()
