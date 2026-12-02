import { z } from 'zod'

export const SHARED_USE_TEMPLATES = ['tradeShow', 'classroom', 'custom'] as const
export type SharedUseTemplate = (typeof SHARED_USE_TEMPLATES)[number]

export const DEFAULT_SAFETY_STRENGTH = 0.93

/** The ComfyUI node every preset must carry to run while the safety checker is locked. */
export const SAFETY_NODE_TITLE = 'SafetyCheckerStrength'

/** The presets the old curated demo folder shipped; a Trade-show setup without its own list shows these. */
export const TRADE_SHOW_PRESETS: readonly string[] = [
  'Assistant',
  'Draft Image',
  'HD Image',
  'Pro Image',
  'Pro 2 Image',
  'Edit by Prompt 2',
  'Sketch to Photo',
  'Inpaint',
  'Outpaint',
  'Upscale',
]

/**
 * Shared Use options beyond on/off, passcode and reset timeout. The keys are the
 * settings.json keys and the HKLM value names; every default is what Shared Use did
 * before these options existed, so an old settings file or policy keeps its behavior.
 */
export const SharedUseOptionsSchema = z.object({
  demoModeTemplate: z.enum(SHARED_USE_TEMPLATES).default('tradeShow'),
  demoModePromptDisabled: z.boolean().default(false),
  demoModeKiosk: z.boolean().default(true),
  demoModeLockSettings: z.boolean().default(true),
  demoModeAllowAttachments: z.boolean().default(false),
  demoModeSafetyLocked: z.boolean().default(true),
  demoModeSafetyStrength: z.number().min(0).max(1).default(DEFAULT_SAFETY_STRENGTH),
  demoModePreviewDisabled: z.boolean().default(true),
  demoModeToolCallingDisabled: z.boolean().default(true),
  /** null: the template's own default (the curated list for Trade-show, none otherwise). */
  demoModeDisabledPresets: z.array(z.string()).nullable().default(null),
  demoModeGuidance: z.boolean().default(true),
  demoModeSamplePrompts: z.boolean().default(true),
  demoModeEphemeral: z.boolean().default(true),
})
export type SharedUseOptions = z.infer<typeof SharedUseOptionsSchema>
export type SharedUseOptionKey = keyof SharedUseOptions

export const SHARED_USE_OPTION_KEYS = Object.keys(
  SharedUseOptionsSchema.shape,
) as SharedUseOptionKey[]

export function pickSharedUseOptions(source: SharedUseOptions): SharedUseOptions {
  return Object.fromEntries(
    SHARED_USE_OPTION_KEYS.map((key) => [key, source[key]]),
  ) as SharedUseOptions
}

export const TRADE_SHOW_OPTIONS: SharedUseOptions = SharedUseOptionsSchema.parse({})

export const CLASSROOM_OPTIONS: SharedUseOptions = {
  ...TRADE_SHOW_OPTIONS,
  demoModeTemplate: 'classroom',
  demoModeKiosk: false,
  demoModeAllowAttachments: true,
  demoModeDisabledPresets: [],
  demoModeGuidance: false,
  demoModeSamplePrompts: false,
}

/** The toggles a template fills in; Custom starts from whatever is set now. */
export function templateOptions(
  template: SharedUseTemplate,
  current: SharedUseOptions,
): SharedUseOptions {
  if (template === 'tradeShow') return { ...TRADE_SHOW_OPTIONS }
  if (template === 'classroom') return { ...CLASSROOM_OPTIONS }
  return { ...current, demoModeTemplate: 'custom' }
}

/** Disable Prompt only leaves the sample prompts to submit, so it implies them. */
export function normalizeSharedUseOptions(options: SharedUseOptions): SharedUseOptions {
  return options.demoModePromptDisabled ? { ...options, demoModeSamplePrompts: true } : options
}

export function isPresetDisabledByList(options: SharedUseOptions, presetName: string): boolean {
  if (options.demoModeDisabledPresets !== null) {
    return options.demoModeDisabledPresets.includes(presetName)
  }
  return options.demoModeTemplate === 'tradeShow' && !TRADE_SHOW_PRESETS.includes(presetName)
}

/** The explicit disabled list the setup page edits, resolving the template default. */
export function resolvedDisabledPresets(
  options: SharedUseOptions,
  presetNames: readonly string[],
): string[] {
  return presetNames.filter((name) => isPresetDisabledByList(options, name))
}

/** What main enforces on the preset catalog and on every ComfyUI run while Shared Use is on. */
export type SharedUseContentPolicy = {
  /** null: the safety checker is not locked. */
  safetyStrength: number | null
  previewDisabled: boolean
  options: SharedUseOptions
}

export function contentPolicyOf(
  settings: { isDemoModeEnabled: boolean } & SharedUseOptions,
): SharedUseContentPolicy | null {
  if (!settings.isDemoModeEnabled) return null
  return {
    safetyStrength: settings.demoModeSafetyLocked ? settings.demoModeSafetyStrength : null,
    previewDisabled: settings.demoModePreviewDisabled,
    options: settings,
  }
}

export type PresetRefusal = 'disabled' | 'no-safety-checker'

export function presetRefusal(
  policy: SharedUseContentPolicy,
  preset: { name: string; type: string; hasSafetyNode: boolean },
): PresetRefusal | null {
  if (isPresetDisabledByList(policy.options, preset.name)) return 'disabled'
  if (policy.safetyStrength !== null && preset.type === 'comfy' && !preset.hasSafetyNode) {
    return 'no-safety-checker'
  }
  return null
}
