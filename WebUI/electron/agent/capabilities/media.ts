import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import type { AgentCapability, AgentToolSpec, CapabilityHost, ToolState } from './types.ts'
import type { SkillSource } from '../piCustomTools.ts'
import { buildDelegatedMediaTool } from './mediaDelegation.ts'
import { buildDirectMediaTools } from './mediaDirect.ts'
import { DIRECT_MEDIA_TOOL_NAMES } from './directMediaTurn.ts'
import { buildSpeechTools, SPEECH_TOOL_NAMES } from './mediaSpeech.ts'
import { buildScreenshotTools, SCREENSHOT_TOOL_NAME } from './mediaScreenshot.ts'
import { toolSpecIsOn } from '@/types/agentIpc'
import { toolSettingsLabel } from '@/assets/js/tools/toolLabels'

// ── media capability ─────────────────────────────────────────────────────────
//
// The AIPG media tools (image/video/3D generation and editing, plus speech).
// Which tools exist is decided by the renderer and shipped with the turn as
// `toolSpecs`: one thin `media` delegation tool when tool delegation is on, else
// generateImage + editImage, and the speech tools the preset has enabled. Direct
// tools and the NL specialist's inner Comfy tools both execute in-process
// against the Artifact runner (steps 5 and 12); speech calls the engine through
// the window (mediaSpeech.ts).

// Every path in here is described, never shown: a concrete `generated/<file>`
// example reads like a result the model already has, and it passes that example
// on — to `set_icon`, to an <img src> — instead of calling the tool. When the
// file then turns out not to exist, the shell looks like the way to fix it.
/** Where media lands: `generated/` in a game folder, the workspace root in a Session. */
type MediaFolder = { where: string; example: string }

const GENERATED_FOLDER: MediaFolder = { where: '"generated/"', example: 'generated/...png' }
const SESSION_FOLDER: MediaFolder = { where: 'the workspace folder', example: '...png' }

const pathsAreReported = (folder: MediaFolder) => [
  `The generator names the files, so a path in ${folder.where} exists only once a call has`,
  'reported it. Never guess one, and never produce an image file yourself with `write` or the',
  'shell — a file you compose by hand is not a picture.',
  '',
  'In your reply, name an image, video or audio result by its workspace-relative path, never',
  "by a URL — neither the preview server's address nor an `aipg-media://` one: the app",
  'already shows the media itself.',
  '',
  'Media generation takes minutes — call the tool once, then wait for its result. Do not',
  'retry while a call is running.',
]

const delegatedBody = (folder: MediaFolder) => [
  'The `media` tool hands your request to a media specialist that picks the right generation',
  'workflow and parameters. Use it like this:',
  '',
  '1. Describe the desired result in ONE natural-language request: subject, style, aspect',
  '   ratio / size wishes, and quality level. Terse prompts are expanded automatically.',
  '2. Forward every concrete setting the user names verbatim: quality variant, exact resolution',
  '   or aspect ratio + megapixels, inference steps, seed, negative prompt, number of images, and',
  '   any named workflow input (e.g. guidance scale, sampler, model choice). Never drop or',
  '   normalize them — the specialist maps them to generation parameters. The inference device',
  '   cannot be requested.',
  '3. Multi-step requests belong in a single call — e.g. "generate an image of a castle and',
  '   turn it into a 3D model" or "animate this photo into a short video". Do not split them',
  '   into separate calls; the specialist chains the steps itself.',
  '4. To transform an image that already exists in the workspace, pass its workspace-relative',
  '   path as sourceImagePath: one an earlier call reported, or a file the user attached',
  '   under "attachments/".',
  '5. The result lists what was created plus "savedFiles": the workspace-relative paths of the',
  `   generated media in ${folder.where}. Reference those paths in your reply or in files you`,
  `   write (e.g. an <img src="${folder.example}"> in an HTML page).`,
  '',
]

const directBody = (folder: MediaFolder) => [
  '`generateImage` creates an image from a prompt. `editImage` transforms one that already',
  'exists, named by its workspace-relative `sourceImagePath` — a path an earlier call reported,',
  'or a file the user attached under "attachments/". Chaining is yours to do: generate first,',
  'then edit the path that came back.',
  '',
  'Describe the desired result in the prompt: subject, style, aspect ratio / size wishes and',
  'quality level. Each result lists what it produced under "savedFiles", saved into',
  `${folder.where}. Reference those paths in your reply or in files you write (e.g. an`,
  `<img src="${folder.example}"> in an HTML page).`,
  '',
]

// The skill names these tools, so it must say when one is hidden, or the model uses the other.
function switchedOffNote(switchedOff: readonly string[]): string {
  if (switchedOff.length === 0) return ''
  const names = switchedOff.map((name) => `\`${name}\``).join(' and ')
  return (
    ` ${names} ${switchedOff.length > 1 ? 'are' : 'is'} switched off in this Session: before ` +
    'using one, call `capabilities` with {"action":"activate","id":"<its name>"}, which asks ' +
    'the user to switch it on.' +
    (switchedOff.includes('generateImage') ? ' Never use `editImage` to create a new image.' : '')
  )
}

function mediaGenerationSkill(
  delegated: boolean,
  folder: MediaFolder,
  switchedOff: readonly string[] = [],
): SkillSource {
  const tools = delegated ? 'the `media` tool' : '`generateImage` / `editImage`'
  const note = switchedOffNote(switchedOff)
  return {
    name: 'media-generation',
    description:
      `Create or transform images, videos and 3D models with ${tools}; results are ` +
      `saved into the workspace.${note}`,
    body: [
      ...(note ? [note.trim(), ''] : []),
      ...(delegated ? delegatedBody(folder) : directBody(folder)),
      ...pathsAreReported(folder),
    ].join('\n'),
  }
}

// Speech is not a ComfyUI workflow, so the specialist cannot pick it up: the
// tools are the agent's own, and saying so here is what keeps a model from
// hunting for espeak/piper on the shell when asked for audio.
const SPEECH_SKILL = {
  name: 'speech-audio',
  description:
    'Speak text aloud into an audio file with `synthesizeTextToSpeech`, and turn an audio ' +
    "file into text with `transcribeAudio`, using the app's local speech engines.",
  body: [
    'Audio does NOT go through the `media` tool or a ComfyUI workflow, and there is no speech',
    'binary on the shell. The two speech tools are the only way to produce or read audio.',
    '',
    '- `synthesizeTextToSpeech` speaks `text` and writes the clip into "generated/"; its',
    '  workspace-relative path comes back as "savedFilePath". Pass the whole passage in one',
    '  call rather than chunking it, and pick a voice with `speaker` (or `instruct` for a',
    '  described one, or `voiceName` for one the user has saved).',
    '- `transcribeAudio` needs `sourceAudioPath`, a workspace-relative path (wav, mp3, m4a,',
    '  ogg, flac, webm).',
    '',
    'The app plays a synthesized clip back itself: in your reply, name it by its',
    'workspace-relative "savedFilePath", never by a URL.',
    '',
    'The first call of a session may load a voice model, which takes a while — call the tool',
    'once and wait for its result.',
  ].join('\n'),
} as const

const DELEGATION_TOOL_NAME = 'media'

/** How this turn generates media: the delegation tool, the direct pair, or neither. */
export function mediaToolNames(host: CapabilityHost): string[] {
  return host.toolSpecs
    .map((spec) => spec.name)
    .filter((name) => name === DELEGATION_TOOL_NAME || DIRECT_MEDIA_TOOL_NAMES.has(name))
}

/** The Tools the assistant calls directly, by the name Session Settings switches them under. */
const PARENT_TOOL_SETTINGS_NAMES: Record<string, string> = {
  synthesizeTextToSpeech: 'synthesizeTextToSpeech',
  transcribeAudio: 'transcribeAudio',
  [SCREENSHOT_TOOL_NAME]: SCREENSHOT_TOOL_NAME,
  generateImage: 'comfyUI',
  editImage: 'comfyUiImageEdit',
}

const PARENT_TOOL_SUMMARIES: Record<string, string> = {
  generateImage: 'creates a new image or video from a text prompt',
  editImage: 'changes an existing image, animates it or turns it into a 3D model',
  synthesizeTextToSpeech: 'speaks text aloud into an audio file',
  transcribeAudio: 'turns an audio file into text',
  [SCREENSHOT_TOOL_NAME]: 'captures the one application window the user chose in Settings',
}

const NO_VISION = 'This model cannot see images; choose a model with vision in Session Settings.'

function unavailableReasonOf(host: CapabilityHost, spec: AgentToolSpec): string | undefined {
  if (spec.unavailableReason) return spec.unavailableReason
  return spec.name === SCREENSHOT_TOOL_NAME && !host.supportsVision ? NO_VISION : undefined
}

/** The shipped specs this session can build: on, or switched off for an Enable Request. */
function buildableSpecs(host: CapabilityHost): AgentToolSpec[] {
  return host.toolSpecs.filter((spec) => !unavailableReasonOf(host, spec))
}

function parentToolStates(host: CapabilityHost): ToolState[] {
  return host.toolSpecs.flatMap((spec): ToolState[] => {
    const switchName = PARENT_TOOL_SETTINGS_NAMES[spec.name]
    if (!switchName) return []
    const label = toolSettingsLabel(switchName)
    const reason = unavailableReasonOf(host, spec)
    if (reason) return [{ name: spec.name, label, state: 'unavailable', reason }]
    if (!spec.switchedOffTool) return [{ name: spec.name, label, state: 'active' }]
    const settingsName = spec.switchedOffTool !== spec.name ? spec.switchedOffTool : undefined
    const summary = PARENT_TOOL_SUMMARIES[spec.name]
    return [
      {
        name: spec.name,
        label,
        state: 'switched-off',
        ...(settingsName && { settingsName }),
        ...(summary && { summary }),
      },
    ]
  })
}

/** Routes each shipped spec to its executor: delegation proxy, in-process run, speech or capture. */
async function buildMediaTools(host: CapabilityHost): Promise<ToolDefinition[]> {
  const specs = buildableSpecs(host)
  const delegationSpecs = specs.filter((spec) => spec.name === DELEGATION_TOOL_NAME)
  const directSpecs = specs.filter((spec) => DIRECT_MEDIA_TOOL_NAMES.has(spec.name))
  const speechSpecs = specs.filter((spec) => SPEECH_TOOL_NAMES.has(spec.name))
  return [
    ...(await buildDirectMediaTools(host, directSpecs)),
    ...(await Promise.all(delegationSpecs.map((spec) => buildDelegatedMediaTool(host, spec)))),
    ...(await buildSpeechTools(host, speechSpecs)),
    ...(await buildScreenshotTools(
      host,
      specs.filter((spec) => spec.name === SCREENSHOT_TOOL_NAME),
    )),
  ]
}

export const mediaCapability: AgentCapability = {
  id: 'media',
  label: 'Media generation',
  summary:
    'Generate and transform images, videos and 3D models, and speak or transcribe audio; ' +
    'results are saved into the workspace.',
  // Built per turn: the skill has to name the tools this turn registered, which
  // the tool-delegation setting decides.
  buildSkills: (host) => {
    const generation = mediaToolNames(host)
    return [
      ...(generation.length > 0
        ? [
            mediaGenerationSkill(
              generation.includes(DELEGATION_TOOL_NAME),
              host.sessionMedia?.workspace === 'files' ? SESSION_FOLDER : GENERATED_FOLDER,
              host.toolSpecs
                .filter((spec) => DIRECT_MEDIA_TOOL_NAMES.has(spec.name) && spec.switchedOffTool)
                .map((spec) => spec.name),
            ),
          ]
        : []),
      ...(host.toolSpecs.some((spec) => SPEECH_TOOL_NAMES.has(spec.name) && toolSpecIsOn(spec))
        ? [SPEECH_SKILL]
        : []),
    ]
  },
  buildTools: buildMediaTools,
  toolStates: parentToolStates,
  unavailableReason: (host) =>
    buildableSpecs(host).length === 0
      ? 'No media tools are enabled — install or enable a ComfyUI workflow, or switch on a speech tool.'
      : undefined,
  lazyEligible: true,
  requestable: true,
}
