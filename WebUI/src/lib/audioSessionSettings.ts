/** The speech presets' only Session Settings are the device picks, which "Save as
 *  default" never persists — so their near-vacuous session actions row is hidden (ADR-0004). */
export function audioOffersSessionActions(
  preset: { type: string; ttsPreset?: boolean; sttPreset?: boolean } | null | undefined,
): boolean {
  return preset?.type !== 'chat' || (preset.ttsPreset !== true && preset.sttPreset !== true)
}
