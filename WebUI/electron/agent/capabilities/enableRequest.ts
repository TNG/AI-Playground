import { appLoggerInstance } from '../../observability/logger.ts'
import { executeToolInRenderer } from '../piCustomTools.ts'
import type { AskEnable } from '../../permissions/enableGate.ts'
import {
  ENABLE_REQUEST_TOOL,
  type EnableAnswer,
  type EnableTarget,
} from '@/types/agentCapabilities'

/** Asks the Session's window an Enable Request; a yes has already switched the item on there. */
export function askEnableInRenderer(sessionId: string): AskEnable {
  return async (target: EnableTarget, toolCallId: string, signal?: AbortSignal) => {
    try {
      const answer = (await executeToolInRenderer(
        sessionId,
        ENABLE_REQUEST_TOOL,
        target,
        toolCallId,
        signal,
      )) as EnableAnswer | null
      return answer?.enabled === true
    } catch (error) {
      if (signal?.aborted) throw error
      appLoggerInstance.warn(
        `Enable Request for ${target.kind} '${target.name}' got no answer, counted as no: ${error}`,
        'capabilities/enable-request',
      )
      return false
    }
  }
}
