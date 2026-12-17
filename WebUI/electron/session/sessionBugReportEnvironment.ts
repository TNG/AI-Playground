import os from 'node:os'
import { app } from 'electron'
import { readAllPreferences } from '../persist/preferencesFile'
import type { BugReportEnvironmentSnapshot } from './sessionBugReport'

function buildCommit(): string {
  return (
    (import.meta.env.VITE_GIT_COMMIT ?? '').trim() || (import.meta.env.VITE_GIT_TAG ?? '').trim()
  )
}

function selectedDevice(services: ApiServiceInformation[]) {
  for (const service of services) {
    const device = service.devices?.find((entry) => entry.selected)
    if (device) return { id: device.id, name: device.name }
  }
  return null
}

function backendVersions(services: ApiServiceInformation[]): Record<string, string> {
  const versions: Record<string, string> = {}
  for (const service of services) {
    const version = service.installedVersion?.version
    if (version) versions[service.serviceName] = version
  }
  return versions
}

export type BugReportEnvironmentInput = {
  hardwareMode: string
  services: ApiServiceInformation[]
  selectedModelIds: string[]
}

/** Only the fields the report declares; a token or home path has no route in. */
export function collectBugReportEnvironment(
  input: BugReportEnvironmentInput,
): BugReportEnvironmentSnapshot {
  return {
    app: { version: app.getVersion(), commit: buildCommit() },
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? '',
    utcOffsetMinutes: -new Date().getTimezoneOffset(),
    hardwareMode: input.hardwareMode,
    device: selectedDevice(input.services),
    backendVersions: backendVersions(input.services),
    selectedModelIds: input.selectedModelIds,
  }
}

type SettingsBag = Record<string, unknown>

function modelIdsInBag(bag: SettingsBag): string[] {
  const ids: string[] = []
  for (const key of ['selectedModels', 'selectedEmbeddingModels']) {
    const value = bag[key]
    if (!value || typeof value !== 'object') continue
    for (const model of Object.values(value as Record<string, unknown>)) {
      if (typeof model === 'string' && model) ids.push(model)
    }
  }
  return ids
}

/** The model ids the per-preset settings currently name, deduplicated. */
export async function selectedModelIdsFromPreferences(): Promise<string[]> {
  const preferences = await readAllPreferences()
  const text = preferences.textInference as { settingsPerPreset?: Record<string, SettingsBag> }
  const ids = new Set<string>()
  for (const bag of Object.values(text?.settingsPerPreset ?? {})) {
    for (const id of modelIdsInBag(bag)) ids.add(id)
  }
  return [...ids].sort()
}
