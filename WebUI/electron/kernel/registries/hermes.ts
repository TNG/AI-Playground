import { shell } from 'electron'
import type { HermesBackendService } from '../../adapters/backends/hermesBackendService'
import type { HermesIdleTargetRequest } from '@/types/agentIpc'
import type { HermesInvokeName, InvokeHandlerMap } from '../ipcRegistries'
import { ipcFail } from '../typedIpc'

export type HermesDeps = {
  hermesService: () => HermesBackendService | null
  setIdleTarget: (request: HermesIdleTargetRequest | null) => Promise<void>
  dashboardUrl: (harnessSessionId?: string) => Promise<string>
}

export function buildHermesRegistry(deps: HermesDeps) {
  return {
    'hermes:openDashboard': async (_event, harnessSessionId) => {
      const service = deps.hermesService()
      if (!service) return { success: false as const, error: 'Hermes Agent is not available' }
      try {
        await shell.openExternal(await deps.dashboardUrl(harnessSessionId))
        return { success: true as const }
      } catch (e) {
        return ipcFail(e)
      }
    },
    'hermes:setIdleTarget': async (_event, request) => {
      await deps.setIdleTarget(request)
      return { success: true as const }
    },
  } satisfies InvokeHandlerMap<HermesInvokeName>
}
