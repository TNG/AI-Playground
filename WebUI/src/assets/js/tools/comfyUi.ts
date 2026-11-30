import { z } from 'zod'
import { repairWorkflowToolInput } from '@/lib/comfyToolRepair'
import {
  describeWorkflowInputs,
  dynamicInputsSchema,
  promptSelectableInputs,
  type PromptInputSummary,
} from '@/lib/comfyPromptInputs'
import type { MediaToolSettings } from '@/lib/mediaToolSettings'
import { usePresets, type Preset, type ComfyUiPreset } from '../store/presets'
import { useTextInference } from '../store/textInference'
import { DEV_PRESET_NAMES, dummyWorkflowsOnly } from '../store/devPresets'
import { DEFAULT_RESOLUTION_CONFIG, getResolutionsFromConfig } from '../store/imageGenerationUtils'
import { tool } from 'ai'

/** The workflow toggles and defaults a tool definition is built from; the live store when absent. */
export type WorkflowSettings = Pick<MediaToolSettings, 'isWorkflowEnabled' | 'defaultWorkflow'>

/** `isEnabled` defaults to the chat store's per-workflow toggles. */
export function getAvailableWorkflows(isEnabled?: (presetName: string) => boolean): Array<{
  name: string
  mediaType?: 'image' | 'video' | 'model3d'
  description?: string
  toolInstructions?: string
  promptInputs?: PromptInputSummary[]
  resolutions?: Array<{
    width: number
    height: number
    aspectRatio: string
    megapixels: string
    totalPixels: number
  }>
}> {
  const presets = usePresets()
  const textInference = useTextInference()

  return presets.presets
    .filter((preset: Preset) => {
      // Only ComfyUI presets
      if (preset.type !== 'comfy' || preset.backend !== 'comfyui') {
        return false
      }
      // Presets the create tool can drive from a prompt alone: images and
      // text-to-video. Image-to-video presets live behind the edit tool.
      if (preset.toolCategory !== 'create-images' && preset.toolCategory !== 'create-videos') {
        return false
      }
      // Dev-only override (Settings › Developer): offer only the instant dummy
      // workflows, so a verification run can't wander into a real model.
      if (dummyWorkflowsOnly()) return DEV_PRESET_NAMES.has(preset.name)
      // Honour the per-workflow sub-checkboxes (Settings › Built-in tools).
      return (isEnabled ?? textInference.isWorkflowPresetEnabled)(preset.name)
    })
    .map((preset: Preset) => {
      const comfyPreset = preset as ComfyUiPreset
      const config = comfyPreset.resolutionConfig ?? DEFAULT_RESOLUTION_CONFIG
      const resolutions = getResolutionsFromConfig(config)

      return {
        name: preset.name,
        mediaType: preset.mediaType,
        description: preset.description,
        toolInstructions: preset.toolInstructions,
        promptInputs: promptSelectableInputs(comfyPreset),
        resolutions,
      }
    })
}

export const MEDIA_WORKFLOW_CATEGORIES = ['create-images', 'create-videos', 'edit-images'] as const
export type MediaWorkflowCategory = (typeof MEDIA_WORKFLOW_CATEGORIES)[number]

/**
 * Every ComfyUI media preset — enabled or not — across the three media
 * categories, so callers can list the disabled ones for the model (a user
 * can ask for a preset by name; the availability block then offers enabling
 * it instead of letting another substitute). Same dev-only dummy filter as
 * getAvailableWorkflows, so a verification run cannot offer real models.
 */
export function getAllMediaWorkflows(): Array<{
  name: string
  toolCategory: MediaWorkflowCategory
}> {
  const presets = usePresets()
  return presets.presets.flatMap((preset: Preset) => {
    if (preset.type !== 'comfy' || preset.backend !== 'comfyui') return []
    const toolCategory = MEDIA_WORKFLOW_CATEGORIES.find((entry) => entry === preset.toolCategory)
    if (!toolCategory) return []
    if (dummyWorkflowsOnly() && !DEV_PRESET_NAMES.has(preset.name)) return []
    return [{ name: preset.name, toolCategory }]
  })
}

// Helper function to get resolution examples for tool description
function getResolutionExamplesForWorkflow(
  workflowName: string,
  settings?: WorkflowSettings,
): string {
  const workflows = getAvailableWorkflows(settings?.isWorkflowEnabled)
  const workflow = workflows.find((w) => w.name === workflowName)
  if (!workflow?.resolutions || workflow.resolutions.length === 0) {
    return '512x512, 1024x1024'
  }

  // Get unique aspect ratios and pick one example from each major megapixel tier
  const examples: string[] = []
  const seenAspectRatios = new Set<string>()

  // Prioritize common aspect ratios: 1/1 (square), 16/9 (wide), 9/16 (tall)
  const priorityRatios = ['1/1', '16/9', '9/16']

  for (const ratio of priorityRatios) {
    // Find highest MP resolution for this ratio
    const resForRatio = workflow.resolutions
      .filter((r) => r.aspectRatio === ratio)
      .sort((a, b) => b.totalPixels - a.totalPixels)[0]

    if (resForRatio && !seenAspectRatios.has(ratio)) {
      examples.push(`${resForRatio.width}x${resForRatio.height}`)
      seenAspectRatios.add(ratio)
    }
  }

  return examples.slice(0, 5).join(', ')
}

const ImageOutputSchema = z.object({
  id: z.string(),
  type: z.literal('image'),
  imageUrl: z.string(),
  mode: z.literal('imageGen'),
  settings: z.record(z.string(), z.unknown()),
})

const VideoOutputSchema = z.object({
  id: z.string(),
  type: z.literal('video'),
  videoUrl: z.string(),
  mode: z.literal('imageGen'),
  settings: z.record(z.string(), z.unknown()),
})

const Model3DOutputSchema = z.object({
  id: z.string(),
  type: z.literal('model3d'),
  model3dUrl: z.string(),
  mode: z.literal('imageGen'),
  settings: z.record(z.string(), z.unknown()),
})

const MediaOutputSchema = z.discriminatedUnion('type', [
  ImageOutputSchema,
  VideoOutputSchema,
  Model3DOutputSchema,
])

export const ComfyUiToolOutputSchema = z
  .object({
    images: z.array(MediaOutputSchema),
    // Optional fields for error handling
    success: z.boolean().optional(),
    message: z.string().optional(),
  })
  .passthrough()

export type ComfyUiToolOutput = z.infer<typeof ComfyUiToolOutputSchema>

// Helper function to find Fast variant in a preset
function findFastVariant(preset: Preset): string | null {
  if (!preset.variants || preset.variants.length === 0) return null
  const fastVariant = preset.variants.find((v) => v.name.toLowerCase().includes('fast'))
  return fastVariant ? fastVariant.name : null
}

// Tool definition for AI SDK
// Generate the tool description and schema dynamically based on available workflows
// User-selectable defaults, resolved per output media type from the enabled
// presets. These are standalone, explicitly-typed helpers on purpose: keeping the
// heavy `useTextInference()` store type out of `getToolDefinition` (whose inferred
// shape feeds the ai-SDK `tool()` generics) avoids a type-instantiation blow-up.
export function resolveDefaultImageWorkflow(
  imageNames: string[],
  settings?: Pick<MediaToolSettings, 'defaultWorkflow'>,
): string {
  const defaultWorkflow = settings?.defaultWorkflow ?? useTextInference().getDefaultWorkflow
  return defaultWorkflow('comfyUI:image', imageNames) ?? 'Draft Image'
}

/**
 * Repair a malformed comfyUI (create-image) tool call before execution: if the
 * model omitted `workflow` or sent a blank value, coerce it to the default
 * image workflow. A named-but-unknown workflow is repaired only on a
 * near-match (case/whitespace) to that same name; anything else is left alone
 * so the validation error reaches the model and it retries with a valid name.
 * Returns the repaired args as a JSON string, or null when `workflow` is
 * already valid (nothing to fix) or none exist.
 * Wired into streamText's experimental_repairToolCall so a bad workflow can't
 * surface as an "unknown" tool card / failed generation.
 */
export function repairCreateToolInput(rawInput: string): string | null {
  const data = createToolRepairData()
  return data ? repairWorkflowToolInput(rawInput, data) : null
}

/**
 * The repair data the main-side turn engine needs: shipped with the turn
 * request (chatIpc `repairData.comfyUI`) so the engine can validate the
 * model's `workflow` pick and coerce an unknown one to the default before
 * executing in-process. Null when no workflow is available (no repair
 * possible — the call fails visibly).
 */
export function createToolRepairData(
  settings?: WorkflowSettings,
): import('@/lib/comfyToolRepair').WorkflowRepairData | null {
  const workflows = getAvailableWorkflows(settings?.isWorkflowEnabled)
  if (workflows.length === 0) return null
  const imageNames = workflows.filter((w) => w.mediaType !== 'video').map((w) => w.name)
  return {
    names: workflows.map((w) => w.name),
    defaultWorkflow: resolveDefaultImageWorkflow(imageNames, settings),
  }
}

function resolveDefaultVideoWorkflow(
  videoNames: string[],
  settings?: WorkflowSettings,
): string | null {
  const defaultWorkflow = settings?.defaultWorkflow ?? useTextInference().getDefaultWorkflow
  return defaultWorkflow('comfyUI:video', videoNames)
}

// Human-readable "<preset> - <Fast variant>" hint for the default image workflow,
// so the description keeps recommending the least-costly variant.
function resolveWorkflowVariantHint(workflowName: string): string {
  const preset = usePresets().presets.find((p) => p.name === workflowName)
  const fast = preset ? findFastVariant(preset) : null
  return fast ? `${workflowName} - ${fast}` : workflowName
}

function getToolDefinition(settings?: WorkflowSettings) {
  const availableWorkflows = getAvailableWorkflows(settings?.isWorkflowEnabled)

  const imageNames = availableWorkflows.filter((w) => w.mediaType !== 'video').map((w) => w.name)
  const videoNames = availableWorkflows.filter((w) => w.mediaType === 'video').map((w) => w.name)
  const defaultWorkflow = resolveDefaultImageWorkflow(imageNames, settings)
  const defaultVideoWorkflow = resolveDefaultVideoWorkflow(videoNames, settings)
  const defaultWorkflowWithVariant = resolveWorkflowVariantHint(defaultWorkflow)

  // Get resolution examples for the default workflow
  const defaultResolutionExamples = getResolutionExamplesForWorkflow(defaultWorkflow, settings)

  // Fallback if no workflows are available yet (presets not loaded)
  if (availableWorkflows.length === 0) {
    return {
      description:
        'Use this tool to create, edit, or enhance media content (images, videos, or 3D models) based on text prompts. Only use this tool if the user explicitly asks to create media content.\n\n' +
        'IMPORTANT: Always generate a detailed, descriptive prompt even if the user provides a simple request. Expand simple requests into full prompts with subject details, composition, style, lighting, colors, mood, and quality tags.\n\n' +
        'VARIANT SUPPORT: Presets may have variants (e.g., "Fast", "Standard", "Quality"). By default, always prefer "Fast" variants when available as they are least resource intensive.\n\n' +
        'RESOLUTION: Specify image size using EITHER:\n' +
        '  - aspectRatio + megapixels (e.g., aspectRatio="16/9", megapixels="1.0")\n' +
        '  - OR resolution directly (e.g., resolution="1376x768")\n' +
        'If the user asks for an exact size (e.g., "600x600"), pass it in resolution unchanged — never translate it to other parameters. The closest supported size is used and reported back in "size"/"sizeNotice".\n' +
        'Available aspect ratios: 1/1 (square), 16/9 (widescreen), 9/16 (portrait), 3/2, 2/3, 4/3, 3/4, 21/9, 9/21\n' +
        'Available megapixels: 0.25 (small), 0.5 (medium), 0.8, 1.0 (HD), 1.2, 1.5 (high-res)\n\n' +
        'CRITICAL: Do NOT include resolution, aspect ratio, dimensions, or size information in the prompt text itself. These should ONLY be passed as separate parameters (aspectRatio, megapixels, or resolution).',
      inputSchema: z.object({
        workflow: z
          .enum([defaultWorkflow] as [string, ...string[]])
          .describe(
            `Workflow name to use for generation. Use ${defaultWorkflow} (default, will automatically use "Fast" variant if available, least resource intensive) unless the user names a specific workflow.`,
          ),
        variant: z
          .string()
          .optional()
          .describe(
            'Optional variant name to use (e.g., "Fast", "Standard", "Quality"). If not specified, "Fast" variant will be used by default when available. Only specify if user explicitly requests a specific quality level.',
          ),
        prompt: z
          .string()
          .describe(
            'Detailed text prompt describing the media to generate. Always expand simple requests into full, descriptive prompts with subject details, composition, style, lighting, colors, mood, and quality tags. Do NOT include resolution or size information in the prompt.',
          ),
        negativePrompt: z.string().optional().describe('Negative prompt for things to avoid'),
        aspectRatio: z
          .string()
          .optional()
          .describe(
            'Aspect ratio for the image. Options: "1/1" (square), "16/9" (widescreen/landscape), "9/16" (portrait/vertical), "3/2", "2/3", "4/3", "3/4", "21/9" (ultra-wide), "9/21". Use with megapixels parameter.',
          ),
        megapixels: z
          .string()
          .optional()
          .describe(
            'Megapixel tier for image quality/size. Options: "0.25" (small), "0.5" (medium), "0.8", "1.0" (HD), "1.2", "1.5" (high-res). Use with aspectRatio parameter. Higher = better quality but slower.',
          ),
        resolution: z
          .string()
          .optional()
          .describe(
            `Direct resolution in WxH format (alternative to aspectRatio+megapixels). Examples: ${defaultResolutionExamples}. The closest valid resolution will be selected; when it differs from the request, the tool result notes the size actually used in "sizeNotice".`,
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
        batchSize: z
          .number()
          .describe('Number of images to generate. Use 1 if not explicitly specified by the user.'),
        dynamicInputs: dynamicInputsSchema,
      }),
    }
  }

  // Separate workflows by media type
  const videoWorkflows = availableWorkflows.filter((w) => w.mediaType === 'video')
  const imageWorkflows = availableWorkflows.filter((w) => w.mediaType === 'image' || !w.mediaType)

  // Build workflow description with available options
  const workflowOptions = availableWorkflows
    .map((w) => {
      const mediaTypeStr = w.mediaType ? ` (${w.mediaType})` : ''
      let isDefault = ''
      if (w.name === defaultWorkflow) isDefault = ' (default, least resource intensive)'
      else if (w.name === defaultVideoWorkflow) isDefault = ' (default video)'
      return `${w.name}${mediaTypeStr}${isDefault}`
    })
    .join(', ')

  // Add preset-specific instructions with clear preset -> instruction mapping
  const presetsWithInstructions = availableWorkflows.filter((w) => w.toolInstructions)

  // Base description with prompt generation instructions
  let description =
    'Use this tool to create, edit, or enhance media content (images, videos, or 3D models) based on text prompts. Only use this tool if the user explicitly asks to create media content.\n\n'
  description +=
    'IMPORTANT: Always generate a detailed, descriptive prompt even if the user provides a simple request. Expand simple requests into full prompts with subject details, composition, style, lighting, colors, mood, and quality tags. For example, if the user asks for "an elephant", expand it to something like "a majestic African elephant standing in golden hour sunlight, detailed wrinkles on skin, photorealistic, 8k, highly detailed, professional photography".\n\n'
  description += `VARIANT SUPPORT: Presets may have variants (e.g., "Fast", "Standard", "Quality"). By default, always prefer "Fast" variants when available as they are least resource intensive. The default preset is "${defaultWorkflow}" (equivalent to "${defaultWorkflowWithVariant}"). The tool will automatically select the "Fast" variant when available. You can optionally specify a variant name in the variant parameter if the user requests a specific quality level.\n\n`

  // Add resolution guidance
  const megapixelTiers = [
    ...new Set(availableWorkflows.flatMap((w) => w.resolutions ?? []).map((r) => r.megapixels)),
  ].sort((a, b) => parseFloat(a) - parseFloat(b))
  const megapixelsList =
    megapixelTiers.length > 0 ? megapixelTiers.join(', ') : '0.25, 0.5, 0.8, 1.0'
  description += 'RESOLUTION: Specify image size using EITHER:\n'
  description +=
    '  - aspectRatio + megapixels parameters: e.g., aspectRatio="16/9", megapixels="1.0"\n'
  description += '  - OR resolution parameter directly: e.g., resolution="1376x768"\n'
  description +=
    'If the user asks for an exact size (e.g., "600x600"), pass it in the resolution parameter unchanged — never translate it to other parameters. The closest supported size is used and reported back in "size"/"sizeNotice".\n\n'
  description +=
    'Available aspect ratios: 1/1 (square), 16/9 (widescreen/landscape), 9/16 (portrait/vertical), 3/2, 2/3, 4/3, 3/4, 21/9 (ultra-wide), 9/21\n'
  description += `Available megapixels: ${megapixelsList}\n`
  description +=
    'Each workflow supports a fixed set of resolutions; the closest supported one is selected and every completed result reports the size actually used in "size" — when it differs from what the user asked for, tell them which size was used.\n\n'
  description +=
    'When user asks for "high resolution", "HD", or "large" image, use megapixels="1.0" or higher.\n'
  description +=
    'When user asks for specific aspect ratio (e.g., "16:9", "widescreen", "landscape"), set aspectRatio accordingly.\n\n'
  description +=
    'CRITICAL: Do NOT include resolution, aspect ratio, dimensions, or size information in the prompt text itself. These should ONLY be passed as separate parameters (aspectRatio, megapixels, or resolution).\n\n'
  description +=
    'SETTINGS: When the user specifies concrete settings (steps, resolution, seed, negative prompt, batch size), pass them in the corresponding parameters — never bake them into the prompt text. A named workflow input (see WORKFLOW INPUTS) goes in dynamicInputs, keyed by its label.\n\n'
  description += describeWorkflowInputs(availableWorkflows)

  // Add preset-specific instructions if available
  if (presetsWithInstructions.length > 0) {
    description += 'Preset-specific prompt guidelines:\n'
    for (const preset of presetsWithInstructions) {
      description += `- ${preset.name}: ${preset.toolInstructions}\n`
    }
    description += '\n'
  }

  description += `Available workflows: ${workflowOptions}. `
  description += `WORKFLOW CHOICE: If the user names a specific workflow, you MUST use exactly that workflow — never substitute the default. Otherwise use '${defaultWorkflow}' (which will automatically use the "Fast" variant, equivalent to '${defaultWorkflowWithVariant}') unless the user explicitly requests higher quality, a different model, or a different media type.\n\n`

  // Add explicit warnings for video workflows
  if (videoWorkflows.length > 0) {
    description += `IMPORTANT: Video workflows (${videoWorkflows.map((w) => w.name).join(', ')}) should ONLY be used when the user explicitly requests video generation. Never use video workflows for image requests. Video generation is resource-intensive and should only be used when specifically asked for.`
    if (defaultVideoWorkflow) {
      description += ` When the user asks for a video, prefer '${defaultVideoWorkflow}' unless they request a different video workflow.`
    }
  }

  // Build workflow enum. Fail closed when the catalog is empty: the bootstrap
  // fallback names only the default, never a free-form string.
  const workflowNames = availableWorkflows.map((w) => w.name)
  const workflowEnum = z.enum(
    (workflowNames.length > 0 ? workflowNames : [defaultWorkflow]) as [string, ...string[]],
  )

  let workflowDescription = `Workflow name to use for generation. Available options: ${workflowOptions}. `
  workflowDescription += `If the user names a specific workflow, use exactly that one. Otherwise use ${defaultWorkflow} (will automatically use "Fast" variant if available, equivalent to '${defaultWorkflowWithVariant}') unless user specifically requests higher quality or different model. `
  if (videoWorkflows.length > 0) {
    workflowDescription += `IMPORTANT: Only use video workflows (${videoWorkflows.map((w) => w.name).join(', ')}) when the user explicitly asks for video generation. Never use video workflows for image requests.`
  }

  // Build resolution description with examples from available workflows
  const resolutionExamples =
    imageWorkflows.length > 0
      ? getResolutionExamplesForWorkflow(imageWorkflows[0].name, settings)
      : defaultResolutionExamples

  const resolutionDescription = `Direct resolution in WxH format (alternative to aspectRatio+megapixels). Examples: ${resolutionExamples}. The closest valid resolution will be selected; when it differs from the request, the tool result notes the size actually used in "sizeNotice".`

  return {
    description,
    inputSchema: z.object({
      workflow: workflowEnum.describe(workflowDescription),
      variant: z
        .string()
        .optional()
        .describe(
          'Optional variant name to use (e.g., "Fast", "Standard", "Quality"). If not specified, "Fast" variant will be used by default when available. Only specify if user explicitly requests a specific quality level.',
        ),
      prompt: z
        .string()
        .describe(
          'Detailed text prompt describing the media to generate. Always expand simple requests into full, descriptive prompts with subject details, composition, style, lighting, colors, mood, and quality tags. Do NOT include resolution or size information in the prompt.',
        ),
      negativePrompt: z.string().optional().describe('Negative prompt for things to avoid'),
      aspectRatio: z
        .string()
        .optional()
        .describe(
          'Aspect ratio for the image. Options: "1/1" (square), "16/9" (widescreen/landscape), "9/16" (portrait/vertical), "3/2", "2/3", "4/3", "3/4", "21/9" (ultra-wide), "9/21". Use with megapixels parameter.',
        ),
      megapixels: z
        .string()
        .optional()
        .describe(
          `Megapixel tier for image quality/size. Options: ${megapixelsList}. Use with aspectRatio parameter.`,
        ),
      resolution: z.string().optional().describe(resolutionDescription),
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
      batchSize: z
        .number()
        .describe('Number of images to generate. Use 1 if not explicitly specified by the user.'),
      dynamicInputs: dynamicInputsSchema,
    }),
  }
}

// Use getters so the tool definition is computed when accessed (after presets are loaded)
export function comfyUIFor(settings?: WorkflowSettings) {
  return tool({
    get description() {
      return getToolDefinition(settings).description
    },
    get inputSchema() {
      return getToolDefinition(settings).inputSchema
    },
    outputSchema: ComfyUiToolOutputSchema,
  })
}

export const comfyUI = comfyUIFor()
