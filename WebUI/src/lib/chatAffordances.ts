import type { Preset } from '@/lib/presetSchemas'
import { currentPresetName } from '@/lib/presetRenames'

/** Purpose-built agents keep the agent UI; every other conversational preset is a chat. */
const AGENT_UI_PRESETS = new Set(['Game Agent', 'Quick Coder', 'Overview Agent'])

/** Mic, camera, audio clips, Speak and speak-replies; the games presets keep the agent UI. */
export function hasChatAffordances(preset: Preset | null | undefined): boolean {
  if (preset?.type !== 'chat' || preset.ttsPreset || preset.sttPreset) return false
  return agentTurnHasChatAffordances(preset.name)
}

/** The same question for a turn the agent harness ran, which knows only its preset's name. */
export function agentTurnHasChatAffordances(presetName: string | undefined): boolean {
  return !!presetName && !AGENT_UI_PRESETS.has(currentPresetName(presetName))
}
