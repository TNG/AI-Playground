import { appLoggerInstance } from '../../observability/logger.ts'
import { forgetHermesTurnRows } from '../../persist/hermesMirrorFile.ts'
import { HARNESS_TURN_REFUSALS } from '@/types/agentIpc'
import { hermesService } from './hermesIntegration.ts'
import { rewindHermesSession } from './hermesRewind.ts'
import { hermesTurnRow } from './hermesSessionMirror.ts'

const LOG_SOURCE = 'hermes-agent'

/**
 * Takes an AIPG turn out of what its Hermes session sees next: its prompt and everything after.
 * A turn from before prompt rows were recorded rewinds the session's newest prompt, which is
 * its own while it is the newest turn — the only one Delete and Regenerate offer.
 */
export async function rewindHermesTurn(sessionId: string, turnId: string): Promise<void> {
  const service = hermesService()
  if (!service || !(await service.serviceIsSetUp())) {
    throw new Error('Hermes Agent is not installed. Install it from the setup wizard.')
  }
  // Deleting before any turn of this app run: the gateway owns the store, so it starts first.
  if (!service.gatewayAccess() && (await service.start()) !== 'running') {
    throw new Error('Hermes Agent failed to start.')
  }
  const rowId = await hermesTurnRow(sessionId, turnId)
  const result = await rewindHermesSession(service.python(), sessionId, rowId)
  if ('later' in result) throw new Error(HARNESS_TURN_REFUSALS.notLatest)
  if ('missing' in result) {
    appLoggerInstance.warn(
      `Hermes session ${sessionId} no longer holds the prompt of turn ${turnId}`,
      LOG_SOURCE,
    )
  } else {
    appLoggerInstance.info(
      `rewound turn ${turnId} of Hermes session ${sessionId} (${result.rewound} rows)`,
      LOG_SOURCE,
    )
  }
  await forgetHermesTurnRows(sessionId, [turnId])
}
