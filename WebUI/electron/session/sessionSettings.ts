import { serializeSession } from '../persist/sessionFiles'
import { mutateSession, readSession } from './sessions'
import {
  parseSelectedPreset,
  parseSessionSettings,
  PresetSessionSettingsSchema,
  SELECTED_PRESET_KEY,
  SelectedPresetSchema,
  type PresetSessionSettings,
  type SelectedPreset,
  type SessionSettingsBag,
  type SessionSettingsMap,
} from '@/types/sessionSettings'

/**
 * Session Settings (ADR-0004). The Default Settings stay in the renderer's
 * preference stores, so they are passed in; "Save as default" writes those stores
 * and needs nothing here, and "Reset to default" drops the bag so the next read
 * copies the defaults again.
 */

export async function readSessionSettings(id: string): Promise<SessionSettingsMap> {
  // Read behind the session's writes so a read can never overtake one in flight.
  const file = await serializeSession(id, () => readSession(id))
  return parseSessionSettings(file.settings)
}

export async function writePresetSettings(
  id: string,
  presetName: string,
  entry: PresetSessionSettings,
): Promise<void> {
  const parsed = PresetSessionSettingsSchema.parse(entry)
  await mutateSession(id, (file) => ({
    ...file,
    settings: { ...file.settings, [presetName]: parsed },
  }))
}

/** The preset the Session's prompt bar last sat on; null until it has had one. */
export async function readSelectedPreset(id: string): Promise<SelectedPreset | null> {
  const file = await serializeSession(id, () => readSession(id))
  return parseSelectedPreset(file.settings)
}

export async function writeSelectedPreset(
  id: string,
  selection: SelectedPreset | null,
): Promise<void> {
  const parsed = selection === null ? null : SelectedPresetSchema.parse(selection)
  await mutateSession(id, (file) => {
    if (parsed === null) {
      if (!(SELECTED_PRESET_KEY in file.settings)) return file
      const settings = { ...file.settings }
      delete settings[SELECTED_PRESET_KEY]
      return { ...file, settings }
    }
    if (parseSelectedPreset(file.settings) && file.settings[SELECTED_PRESET_KEY] === parsed) {
      return file
    }
    return { ...file, settings: { ...file.settings, [SELECTED_PRESET_KEY]: parsed } }
  })
}

/** A preset's bag in this Session; the first read copies the Default Settings in. */
export async function presetSettingsFor(
  id: string,
  presetName: string,
  settingsKey: string,
  defaults: Record<string, unknown>,
): Promise<SessionSettingsBag> {
  let bag: SessionSettingsBag | undefined
  await mutateSession(id, (file) => {
    const entry = parseSessionSettings(file.settings)[presetName] ?? { bags: {} }
    bag = entry.bags[settingsKey]
    if (bag) return file
    bag = { values: structuredClone(defaults), fromDefaults: true }
    const next = { ...entry, bags: { ...entry.bags, [settingsKey]: bag } }
    return { ...file, settings: { ...file.settings, [presetName]: next } }
  })
  return bag!
}
