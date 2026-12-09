import { directMediaSpecs, directMediaTurnOf, type DirectMediaTurn } from './directMediaTurn.ts'
import {
  mediaSpecialistOf,
  mediaSpecialistSetup,
  type MediaSpecialist,
} from './mediaSpecialistCatalog.ts'
import type { AgentModeTurnConfig } from '@/types/agentIpc'

export type MediaTurnSource = {
  specialist(): MediaSpecialist | null
  directMedia(): DirectMediaTurn | null
}

/** Reads what the Session's running Turn holds at call time, so one toolset serves every Turn. */
export function turnMediaSource(sessionId: string): MediaTurnSource {
  return {
    specialist: () => mediaSpecialistOf(sessionId),
    directMedia: () => directMediaTurnOf(sessionId),
  }
}

/** Fixed state for tools that run outside any Turn; with no gate, nothing switched off is offered. */
export function ownedMediaSource(config: AgentModeTurnConfig): MediaTurnSource {
  const specialist = mediaSpecialistSetup(config)
  const specs = directMediaSpecs(config.toolSpecs)
  const directMedia = specs ? { specs, prompt: '' } : null
  return { specialist: () => specialist, directMedia: () => directMedia }
}

export const noMediaSource: MediaTurnSource = {
  specialist: () => null,
  directMedia: () => null,
}
