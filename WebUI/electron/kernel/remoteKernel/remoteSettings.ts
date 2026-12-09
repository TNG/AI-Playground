import type { LocalSettings } from '../localSettings'

/** Never handed to a paired device. */
const SECRET_SETTINGS = ['demoModePasscode'] as const satisfies (keyof LocalSettings)[]

/**
 * What a paired device may change on the workstation: the inference knobs its Settings edit and
 * what its Setup Wizard sets (backends, hardware mode). Endpoints, Demo Mode, storage security
 * and the remote kernel's own mode stay with whoever sits at the workstation.
 */
const REMOTE_UPDATABLE_SETTINGS = new Set<keyof LocalSettings>([
  'disabledBackends',
  'productMode',
  'preferredDevice',
  'versionOverrides',
  'comfyUiParameters',
  'llamaCppParameters',
  'llamaCppBuildVariant',
  'openvinoKvCacheU4',
  'openvinoImageGenDevices',
  'mcpAutoDetectionDismissed',
])

export function withoutRemoteSecrets(settings: LocalSettings): LocalSettings {
  const copy = { ...settings }
  for (const key of SECRET_SETTINGS) delete copy[key]
  return copy
}

/**
 * Keys a paired device asked to change but may not. A key sent back unchanged is not a change:
 * the backend launch section is written whole, the offload drive included.
 */
export function refusedRemoteSettingKeys(
  updates: Partial<LocalSettings>,
  current: LocalSettings,
): string[] {
  return Object.entries(updates)
    .filter(([key]) => !REMOTE_UPDATABLE_SETTINGS.has(key as keyof LocalSettings))
    .filter(
      ([key, value]) =>
        JSON.stringify(value) !== JSON.stringify(current[key as keyof LocalSettings]),
    )
    .map(([key]) => key)
}
