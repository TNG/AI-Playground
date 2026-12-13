import type { DemoModeInvokeName, InvokeHandlerMap } from '../ipcRegistries'
import type { DemoModeConfig } from '../demoModeConfig'
import type { MachineSettingsPolicy } from '../machineSettingsPolicy'
import type { SharedUsePresetEntry } from '@/lib/sharedUsePolicy'

export type DemoModeDeps = {
  demoModeConfig: DemoModeConfig
  machineSettings: Pick<MachineSettingsPolicy, 'publish'>
  relaunchApp: () => void
  listPresets: () => Promise<SharedUsePresetEntry[]>
}

export function buildDemoModeRegistry(deps: DemoModeDeps) {
  return {
    'demoMode:leave': () => deps.demoModeConfig.leaveDemoMode(),
    'demoMode:enter': () => deps.demoModeConfig.enterDemoMode(),
    'demoMode:save': (_event, update) => deps.demoModeConfig.saveDemoConfig(update),
    'demoMode:publishMachineSettings': () => deps.machineSettings.publish(),
    'demoMode:restart': () => deps.relaunchApp(),
    'demoMode:listPresets': () => deps.listPresets(),
  } satisfies InvokeHandlerMap<DemoModeInvokeName>
}
