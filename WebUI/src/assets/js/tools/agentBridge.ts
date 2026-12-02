import { asSchema } from 'ai'
import { z } from 'zod'
import {
  comfyUIFor,
  getAvailableWorkflows,
  resolveDefaultImageWorkflow,
  type WorkflowSettings,
} from './comfyUi'
import {
  comfyUiImageEditFor,
  createEditToolRepairData,
  getAvailableEditWorkflows,
} from './comfyUiImageEdit'
import { synthesizeTextToSpeech } from './synthesizeTextToSpeech'
import { transcribeAudio } from './transcribeAudio'
import { captureScreenshot } from './captureScreenshot'
import { mediaAgentHasTools } from '../agents/mediaAgent'
import { useTextInference } from '../store/textInference'
import type { AgentToolSpec } from '@/types/agentIpc'
import type { ToolsForTurn } from '@/lib/storedSessionInference'
import {
  storeMediaToolSettings,
  turnMediaToolSettings,
  type MediaToolSettings,
} from '@/lib/mediaToolSettings'

// ── Agent Mode tool specs (renderer side) ────────────────────────────────────
//
// Pi runs in the Electron main process. Media / generateImage / editImage and
// the speech tools execute there. This module only serializes the live catalog
// (name, description, JSON schema, workspacePathInputs) onto the turn config.
// Renderer execute for Agent Mode is storeTools in agentModeTurn
// (offer_game_agent), not this file.

const GENERATED_FILES_NOTE =
  '\n\nFILES: Generated media is automatically saved into your workspace. The tool result' +
  ' lists the workspace-relative paths in "savedFiles". The ' +
  'generator names those files, so a path exists only once a call has reported it — never ' +
  'guess one, and never create the image file yourself. In your reply, name an image, video ' +
  'or audio result by its path, never by a URL.'

const SOURCE_IMAGE_NOTE =
  '\n\nAGENT MODE: There is no conversation image history here. You MUST pass the image to ' +
  'edit via the required "sourceImagePath" parameter — a workspace-relative path an earlier ' +
  'call reported under "savedFiles", or a file the user attached under "attachments/".'

function editImageInputSchema(editInputSchema: unknown): z.ZodTypeAny {
  // The edit tool's zod schema is preset-dependent (workflow enum), so extend
  // it lazily at spec-build time.
  const base = editInputSchema as z.ZodObject
  return base.extend({
    sourceImagePath: z
      .string()
      .describe(
        'Workspace-relative path of the source image file to edit: one an earlier call ' +
          'reported under "savedFiles", or a file under "attachments/".',
      ),
  })
}

const MEDIA_SPEC_DESCRIPTION =
  'Create or transform media (images, videos, 3D models) via a media specialist. Describe the ' +
  'desired result in natural language; the specialist picks the workflow and parameters and ' +
  'can chain steps in one call (e.g. "generate an image of a castle and turn it into a 3D ' +
  'model"). If the user names a specific workflow or preset, include its exact name in the ' +
  'request — it must be used as asked. Forward every concrete setting the user names verbatim: ' +
  'quality variant, exact resolution or aspect ratio + megapixels, inference steps, seed, ' +
  'negative prompt, number of images, and any named workflow input (e.g. guidance scale, ' +
  'sampler, model choice) — the specialist maps them to generation parameters. The inference ' +
  'device cannot be requested. To transform an existing image, pass its ' +
  'workspace-relative path in "sourceImagePath".' +
  GENERATED_FILES_NOTE

function mediaSpecInputSchema(): z.ZodTypeAny {
  return z.object({
    request: z
      .string()
      .describe(
        'The media request in natural language. Include everything relevant: subject, style, ' +
          'aspect ratio or size wishes, quality level, and any follow-up transformation ' +
          '(edit / animate / convert to 3D). If the user names a specific workflow or preset, ' +
          'include its exact name — the specialist must use it as asked. Forward every concrete ' +
          'setting the user names verbatim — quality variant, exact resolution or aspect ratio + ' +
          'megapixels, inference steps, seed, negative prompt, number of images, and any named ' +
          'workflow input (e.g. guidance scale, sampler, model choice) — never drop or normalize ' +
          'them; the specialist maps them to generation parameters. The inference device cannot ' +
          'be requested.',
      ),
    sourceImagePath: z
      .string()
      .optional()
      .describe(
        'Workspace-relative path of a source image to transform: one an earlier call ' +
          'reported under "savedFiles", or a file under "attachments/". Omit for pure ' +
          'text-to-media generation.',
      ),
  })
}

const TTS_FILES_NOTE =
  '\n\nFILES: The clip is written into the "generated/" folder of your workspace; the result ' +
  'gives its workspace-relative path in "savedFilePath". Reference that path in files you write ' +
  '(e.g. an <audio src="generated/....wav"> on an HTML page). In your reply, name the clip by ' +
  'that path, never by a URL.'

const STT_SOURCE_NOTE =
  '\n\nAGENT MODE: There is no conversation audio history here. Name the file to transcribe with ' +
  'the required "sourceAudioPath" parameter — a workspace-relative path (e.g. ' +
  '"attachments/voice-note.m4a").'

function transcribeInputSchema(): z.ZodTypeAny {
  return z.object({
    sourceAudioPath: z
      .string()
      .describe(
        'Workspace-relative path of the audio file to transcribe (e.g. "attachments/note.m4a").',
      ),
  })
}

/** Whether the app's speech engines are set up, which no Session switch can change. */
export type SpeechReadiness = { synthesize: boolean; transcribe: boolean }

const NO_TTS_ENGINE =
  'No Text To Speech engine is set up; the user can set one up in the app’s speech settings.'
const NO_STT_ENGINE =
  'No Speech To Text engine is set up; the user can set one up in the app’s speech settings.'

/** A Tool the assistant calls directly, shipped even when switched off so main can register it hidden. */
function parentToolSpec(
  spec: AgentToolSpec,
  on: boolean,
  unavailableReason: string | undefined,
): AgentToolSpec {
  return {
    ...spec,
    ...(on ? {} : { switchedOffTool: spec.name }),
    ...(unavailableReason ? { unavailableReason } : {}),
  }
}

/** The speech tools, per the same per-preset toggles Chat reads. */
function speechToolSpecs(
  enabled: (name: string) => boolean,
  readiness: SpeechReadiness | undefined,
): AgentToolSpec[] {
  return [
    parentToolSpec(
      {
        name: 'synthesizeTextToSpeech',
        description: (synthesizeTextToSpeech.description ?? '') + TTS_FILES_NOTE,
        inputSchema: asSchema(synthesizeTextToSpeech.inputSchema).jsonSchema as Record<
          string,
          unknown
        >,
      },
      enabled('synthesizeTextToSpeech'),
      readiness && !readiness.synthesize ? NO_TTS_ENGINE : undefined,
    ),
    parentToolSpec(
      {
        name: 'transcribeAudio',
        description: (transcribeAudio.description ?? '') + STT_SOURCE_NOTE,
        inputSchema: asSchema(transcribeInputSchema()).jsonSchema as Record<string, unknown>,
      },
      enabled('transcribeAudio'),
      readiness && !readiness.transcribe ? NO_STT_ENGINE : undefined,
    ),
  ]
}

/** Opt-in like Chat's; main names it unavailable for a model without vision. */
function screenshotToolSpecs(enabled: (name: string) => boolean): AgentToolSpec[] {
  return [
    parentToolSpec(
      {
        name: 'captureScreenshot',
        description:
          typeof captureScreenshot.description === 'string' ? captureScreenshot.description : '',
        inputSchema: asSchema(captureScreenshot.inputSchema).jsonSchema as Record<string, unknown>,
      },
      enabled('captureScreenshot'),
      undefined,
    ),
  ]
}

/** Whether switched-off Tools and Media Presets ship too, for main to offer Enable Requests. */
export type SwitchedOffOffer = { offerSwitchedOff: boolean }

/**
 * `tools` are the settings stored on a session; the live ones are read when absent. Without
 * `speech` the speech engines count as set up.
 */
export function getAgentToolSpecs(
  tools: ToolsForTurn | undefined,
  speech: SpeechReadiness | undefined,
  offer: SwitchedOffOffer,
): AgentToolSpec[] {
  return agentToolSpecsFor(
    tools ? turnMediaToolSettings(tools) : storeMediaToolSettings(useTextInference()),
    speech,
    offer,
  )
}

/** The tool specs a set of media tool settings yields: a turn's, or a draft Settings Template's. */
export function agentToolSpecsFor(
  settings: MediaToolSettings,
  speech: SpeechReadiness | undefined,
  { offerSwitchedOff }: SwitchedOffOffer,
): AgentToolSpec[] {
  const specs = [
    ...mediaToolSpecs(settings, offerSwitchedOff),
    ...speechToolSpecs(settings.isToolEnabled, speech),
    ...screenshotToolSpecs(settings.isToolEnabled),
  ]
  return offerSwitchedOff ? specs : specs.filter((spec) => !spec.switchedOffTool)
}

/** Lists every Media Preset while defaults still resolve among the switched-on ones. */
function everyPresetListed(settings: MediaToolSettings): WorkflowSettings {
  return {
    isWorkflowEnabled: () => true,
    defaultWorkflow: (slot, available) =>
      settings.defaultWorkflow(
        slot,
        available.filter((name) => settings.isWorkflowEnabled(name)),
      ),
  }
}

function presetSwitches(
  workflows: Array<{ name: string }>,
  settings: MediaToolSettings,
): Pick<AgentToolSpec, 'allowedWorkflows' | 'switchedOffWorkflows'> {
  const names = workflows.map((w) => w.name)
  const off = names.filter((name) => !settings.isWorkflowEnabled(name))
  return {
    allowedWorkflows: names.filter((name) => settings.isWorkflowEnabled(name)),
    ...(off.length > 0 ? { switchedOffWorkflows: off } : {}),
  }
}

function toolSwitch(
  toolName: string,
  settings: MediaToolSettings,
): Pick<AgentToolSpec, 'switchedOffTool'> {
  return settings.isToolEnabled(toolName) ? {} : { switchedOffTool: toolName }
}

function mediaToolSpecs(settings: MediaToolSettings, offerSwitchedOff: boolean): AgentToolSpec[] {
  // With tool delegation on (the default), the agent sees a single thin
  // `media` tool backed by the nested media agent (agents/mediaAgent.ts).
  // NOTE: the tool set is part of the Pi session's configKey, so flipping the
  // toggle starts a new Pi session on the next turn.
  if (settings.delegationEnabled()) {
    if (!mediaAgentHasTools(settings, { offerSwitchedOff })) return []
    return [
      {
        name: 'media',
        description: MEDIA_SPEC_DESCRIPTION,
        inputSchema: asSchema(mediaSpecInputSchema()).jsonSchema as Record<string, unknown>,
        workspacePathInputs: ['sourceImagePath'],
      },
    ]
  }
  // Every Media Preset and both Tools are listed whatever their switches, so a yes to an Enable
  // Request changes only `allowedWorkflows` / `switchedOffWorkflows` / `switchedOffTool`.
  const listed = offerSwitchedOff ? everyPresetListed(settings) : settings
  const specs: AgentToolSpec[] = []
  const workflows = getAvailableWorkflows(listed.isWorkflowEnabled)
  const enabled = workflows.filter((w) => settings.isWorkflowEnabled(w.name))
  if (enabled.length > 0) {
    const imageNames = enabled.filter((w) => w.mediaType !== 'video').map((w) => w.name)
    const generate = comfyUIFor(listed)
    specs.push({
      name: 'generateImage',
      description: generate.description + GENERATED_FILES_NOTE,
      inputSchema: asSchema(generate.inputSchema).jsonSchema as Record<string, unknown>,
      // Main executes this in-process and can't see the enabled-workflow list;
      // the default is what the description already tells the model to use.
      defaultWorkflow: resolveDefaultImageWorkflow(imageNames, settings),
      ...presetSwitches(workflows, settings),
      ...toolSwitch('comfyUI', settings),
    })
  }
  const editWorkflows = getAvailableEditWorkflows(listed.isWorkflowEnabled)
  if (editWorkflows.some((w) => settings.isWorkflowEnabled(w.name))) {
    const edit = comfyUiImageEditFor(listed)
    specs.push({
      name: 'editImage',
      description: (edit.description ?? '') + SOURCE_IMAGE_NOTE + GENERATED_FILES_NOTE,
      inputSchema: asSchema(editImageInputSchema(edit.inputSchema)).jsonSchema as Record<
        string,
        unknown
      >,
      workspacePathInputs: ['sourceImagePath'],
      defaultWorkflow: createEditToolRepairData(settings)?.defaultWorkflow,
      ...presetSwitches(editWorkflows, settings),
      ...toolSwitch('comfyUiImageEdit', settings),
    })
  }
  return specs
}
