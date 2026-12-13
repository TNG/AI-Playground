import type { IpcMutationResult } from '@/types/ipcChannels'
import {
  runElevatedRegistryChanges,
  type ElevatedRegistryRunner,
  type RegistryValueChange,
} from '../adapters/elevatedRegistry'
import { INSTALL_CONFIG_KEY, parseRegistryValues, readInstallRegistryStdout } from './installConfig'
import { LocalSettingsSchema, type LocalSettings } from './localSettings'
import { ipcFail } from './typedIpc'

/**
 * The admin's Setup Wizard choices on an all-users install, kept in HKLM beside the Administrative
 * Control policy: each account's settings.json is private, so a second account would otherwise
 * start with no product mode (Studio).
 */
export const MACHINE_SETTING_KEYS = [
  'productMode',
  'disabledBackends',
  'preferredDevice',
  'llamaCppBuildVariant',
] as const

type MachineSettingKey = (typeof MACHINE_SETTING_KEYS)[number]
export type MachineSettings = Partial<Pick<LocalSettings, MachineSettingKey>>

export type PolicyProbe = {
  /** `reg query` output of the install key; null when the key does not exist. */
  registryStdout: string | null
}

export const readPolicyProbe = (): PolicyProbe => ({
  registryStdout: process.platform === 'win32' ? readInstallRegistryStdout() : null,
})

// productMode stays plain text so IT can set it by hand. The elevated writer passes only
// [A-Za-z0-9+/=$.], so the rest is base64 JSON; a hand-written value may use plain JSON.
const ENCODING: Record<MachineSettingKey, 'text' | 'json'> = {
  productMode: 'text',
  disabledBackends: 'json',
  preferredDevice: 'json',
  llamaCppBuildVariant: 'json',
}

function decode(key: MachineSettingKey, raw: string | number | undefined): unknown {
  if (typeof raw !== 'string') return undefined
  if (ENCODING[key] === 'text') return raw
  try {
    const plain = /^[[{"]/.test(raw) || raw === 'null'
    return JSON.parse(plain ? raw : Buffer.from(raw, 'base64').toString('utf8'))
  } catch {
    return undefined
  }
}

function encode(key: MachineSettingKey, value: unknown): string {
  return ENCODING[key] === 'text'
    ? String(value)
    : Buffer.from(JSON.stringify(value), 'utf8').toString('base64')
}

const canonical = (key: MachineSettingKey, value: unknown) =>
  JSON.stringify(LocalSettingsSchema.shape[key].parse(value))

/** A missing or malformed value is left out, one key at a time. */
export function parseMachinePolicy(registryStdout: string | null): MachineSettings {
  if (registryStdout === null) return {}
  const values = parseRegistryValues(registryStdout)
  const policy: MachineSettings = {}
  for (const key of MACHINE_SETTING_KEYS) {
    const decoded = decode(key, values.get(key))
    if (decoded === undefined) continue
    const parsed = LocalSettingsSchema.shape[key].safeParse(decoded)
    if (parsed.success && parsed.data !== undefined) Object.assign(policy, { [key]: parsed.data })
  }
  return policy
}

export function pickMachineSettings(settings: LocalSettings): MachineSettings {
  const picked: MachineSettings = {}
  for (const key of MACHINE_SETTING_KEYS) {
    if (settings[key] !== undefined) Object.assign(picked, { [key]: settings[key] })
  }
  return picked
}

export type PolicyWrite = { changes: RegistryValueChange[]; rollback: RegistryValueChange[] }

/** Writes for the keys `next` changes, and the writes that put `current` back. */
export function machinePolicyWrite(current: MachineSettings, next: MachineSettings): PolicyWrite {
  const write: PolicyWrite = { changes: [], rollback: [] }
  for (const key of MACHINE_SETTING_KEYS) {
    const value = next[key]
    if (value === undefined) continue
    const previous = current[key]
    if (previous !== undefined && canonical(key, previous) === canonical(key, value)) continue
    write.changes.push({ action: 'set', name: key, type: 'REG_SZ', data: encode(key, value) })
    write.rollback.push(
      previous === undefined
        ? { action: 'delete', name: key }
        : { action: 'set', name: key, type: 'REG_SZ', data: encode(key, previous) },
    )
  }
  return write
}

export type MachineSettingsPolicyDeps = {
  /** The live in-memory settings; the module mutates it, never replaces it. */
  settings: () => LocalSettings
  readProbe?: () => PolicyProbe
  runElevated?: ElevatedRegistryRunner
}

export function createMachineSettingsPolicy(deps: MachineSettingsPolicyDeps) {
  const readProbe = deps.readProbe ?? readPolicyProbe
  const runElevated =
    deps.runElevated ??
    ((changes: RegistryValueChange[], rollback: RegistryValueChange[]) =>
      runElevatedRegistryChanges(INSTALL_CONFIG_KEY, changes, rollback))

  /** Wins over the account's own settings.json, so the admin's later changes reach everyone. */
  function apply(probe: PolicyProbe = readProbe()): MachineSettings {
    const policy = parseMachinePolicy(probe.registryStdout)
    Object.assign(deps.settings(), policy)
    return policy
  }

  /** What it takes to make the live setup the machine's; nothing outside an all-users install. */
  function pendingWrite(): PolicyWrite {
    const probe = readProbe()
    if (probe.registryStdout === null) return { changes: [], rollback: [] }
    return machinePolicyWrite(
      parseMachinePolicy(probe.registryStdout),
      pickMachineSettings(deps.settings()),
    )
  }

  async function publish(): Promise<IpcMutationResult> {
    const { changes, rollback } = pendingWrite()
    if (changes.length === 0) return { success: true }
    const result = await runElevated(changes, rollback)
    if (result.ok) return { success: true }
    return ipcFail(
      result.cancelled
        ? 'Administrator approval was cancelled; other accounts keep the previous setup'
        : result.error,
    )
  }

  return { apply, pendingWrite, publish }
}

export type MachineSettingsPolicy = ReturnType<typeof createMachineSettingsPolicy>
