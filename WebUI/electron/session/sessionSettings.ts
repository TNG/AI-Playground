import { listSessionFolders, serializeSession } from '../persist/sessionFiles'
import { appLoggerInstance } from '../observability/logger'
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
import type { DeviceChoice } from '@/types/chatIpc'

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

function plainRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

/** A bag's device map with the named services' picks replaced; undefined when the map
 *  holds none of them. Chat and agent bags keep theirs in `values.devices`, ComfyUI
 *  bags in `values.settings.devices`. */
function rewrittenDevices(
  devices: unknown,
  picks: Record<string, DeviceChoice>,
): Record<string, unknown> | undefined {
  const map = plainRecord(devices)
  if (!map) return undefined
  if (!Object.keys(picks).some((service) => service in map)) return undefined
  const next: Record<string, unknown> = { ...map }
  for (const [service, choice] of Object.entries(picks)) {
    if (service in next) next[service] = choice
  }
  return next
}

function bagWithRewrittenPicks(
  bag: SessionSettingsBag,
  picks: Record<string, DeviceChoice>,
): SessionSettingsBag {
  const devices = rewrittenDevices(bag.values.devices, picks)
  const settings = plainRecord(bag.values.settings)
  const comfyDevices = settings ? rewrittenDevices(settings.devices, picks) : undefined
  if (!devices && !comfyDevices) return bag
  const values: Record<string, unknown> = { ...bag.values }
  if (devices) values.devices = devices
  if (comfyDevices) values.settings = { ...settings, devices: comfyDevices }
  return { ...bag, values }
}

/**
 * The default-GPU override: replace the named services' picks in every Session's
 * stored bags, keeping every other pick and every bag without one untouched.
 * A Session whose file cannot be read or written is skipped, not fatal.
 */
export async function rewriteSessionDevicePicks(
  picks: Record<string, DeviceChoice>,
): Promise<void> {
  if (Object.keys(picks).length === 0) return
  for (const { id } of await listSessionFolders()) {
    try {
      await mutateSession(id, (file) => {
        const settings = { ...file.settings }
        let changed = false
        for (const [presetName, entry] of Object.entries(parseSessionSettings(file.settings))) {
          let entryChanged = false
          const bags = { ...entry.bags }
          for (const [key, bag] of Object.entries(entry.bags)) {
            const next = bagWithRewrittenPicks(bag, picks)
            if (next === bag) continue
            bags[key] = next
            entryChanged = true
          }
          if (!entryChanged) continue
          settings[presetName] = PresetSessionSettingsSchema.parse({ ...entry, bags })
          changed = true
        }
        if (!changed) return file
        return { ...file, settings }
      })
    } catch (error) {
      appLoggerInstance.warn(
        `default-GPU override skipped session ${id}: ${String(error)}`,
        'sessions',
      )
    }
  }
}
