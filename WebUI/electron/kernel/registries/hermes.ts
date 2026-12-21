import {
  hermesDashboardProblemOf,
  type HermesBackendService,
} from '../../adapters/backends/hermesBackendService'
import type { HermesIdleTargetRequest } from '@/types/agentIpc'
import {
  showHermesDashboard,
  type HermesDashboardTarget,
} from '../../agent/hermes/hermesDashboardWindow'
import { redactHermesSecrets } from '../../agent/hermes/hermesOpenLog'
import type { HermesInvokeName, InvokeHandlerMap } from '../ipcRegistries'
import { ipcErrorText, ipcFail } from '../typedIpc'

export type HermesDeps = {
  hermesService: () => HermesBackendService | null
  setIdleTarget: (request: HermesIdleTargetRequest | null) => Promise<void>
  openDashboard: (
    harnessSessionId: string | undefined,
    open: (target: HermesDashboardTarget, step: (message: string) => void) => Promise<void>,
  ) => Promise<void>
}

export function buildHermesRegistry(deps: HermesDeps) {
  return {
    'hermes:openDashboard': async (_event, harnessSessionId) => {
      if (!deps.hermesService()) {
        return { success: false as const, error: 'Hermes Agent is not available' }
      }
      try {
        await deps.openDashboard(harnessSessionId, showHermesDashboard)
        return { success: true as const }
      } catch (e) {
        const problem = hermesDashboardProblemOf(e)
        // The renderer's error sink logs it, and a failed load names the launch link.
        return { ...ipcFail(redactHermesSecrets(ipcErrorText(e))), ...(problem ? { problem } : {}) }
      }
    },
    'hermes:setIdleTarget': async (_event, request) => {
      await deps.setIdleTarget(request)
      return { success: true as const }
    },
  } satisfies InvokeHandlerMap<HermesInvokeName>
}
