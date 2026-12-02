import { isDevicePreferenceSection } from '@/types/ipcRouting'
import type {
  PreferencesInvokeName,
  PreferencesSendName,
  InvokeHandlerMap,
  SendHandlerMap,
} from '../ipcRegistries'
import { remoteCallerOf } from '../remoteKernel/dispatch'
import { ipcFail } from '../typedIpc'
import type {
  migratePreferenceSection,
  readAllPreferences,
  writePreferenceSection,
} from '../../persist/preferencesFile'

/** The kernel-owned preferences-file seams the three preferences handlers close over. */
export type PreferencesDeps = {
  readAllPreferences: typeof readAllPreferences
  migratePreferenceSection: typeof migratePreferenceSection
  writePreferenceSection: typeof writePreferenceSection
}

/** A paired device keeps its own device sections; it never changes the workstation's. */
function refuseDeviceSection(event: unknown, section: unknown): void {
  if (remoteCallerOf(event) && isDevicePreferenceSection(section)) {
    throw new Error(`The '${String(section)}' preferences belong to each device`)
  }
}

/** Settles a shutdown-time flush ask once the window has flushed (see persist/preferencesFlush.ts). */
export type PreferencesSendDeps = {
  preferencesFlushed: (payload: { requestId: string }) => void
}

export function buildPreferencesSendRegistry(deps: PreferencesSendDeps) {
  return {
    'preferences:flushDone': (_event, payload) => {
      deps.preferencesFlushed(payload)
    },
  } satisfies SendHandlerMap<PreferencesSendName>
}

export function buildPreferencesRegistry(deps: PreferencesDeps) {
  // User preferences (step 8, §6.1): one file, one section per store. The
  // one-shot migrate writes only when the section is absent, so a retry can
  // never overwrite what the files already own.
  return {
    'preferences:read': async () => {
      try {
        return { success: true as const, sections: await deps.readAllPreferences() }
      } catch (e) {
        return ipcFail(e)
      }
    },

    'preferences:migrate': async (event, section, payload) => {
      try {
        if (typeof section !== 'string') throw new Error('preference section must be a string')
        refuseDeviceSection(event, section)
        await deps.migratePreferenceSection(section, payload)
        return { success: true as const }
      } catch (e) {
        return ipcFail(e)
      }
    },

    'preferences:write': async (event, section, value) => {
      try {
        if (typeof section !== 'string') throw new Error('preference section must be a string')
        refuseDeviceSection(event, section)
        await deps.writePreferenceSection(section, value)
        return { success: true as const }
      } catch (e) {
        return ipcFail(e)
      }
    },
  } satisfies InvokeHandlerMap<PreferencesInvokeName>
}
