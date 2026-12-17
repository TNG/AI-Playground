import { appLoggerInstance } from '../observability/logger.ts'
import { LOG_SOURCE } from './piAgentLog.ts'

export type AgentTurnOutcome = 'completed' | 'failed' | 'cancelled'

/**
 * `error` is the text the app shows for the failure; `reply` is the turn's last assistant text;
 * `createdFiles` are the absolute paths of the files the turn created in its writable roots.
 */
export type AgentTurnEnd = { sessionId: string; turnId: string } & (
  | { outcome: 'completed'; reply?: string; createdFiles?: string[] }
  | { outcome: 'cancelled' }
  | { outcome: 'failed'; error: string; missingWorkspace?: true }
)

type AgentTurnEndListener = (end: AgentTurnEnd) => void

const listeners = new Set<AgentTurnEndListener>()

export function onAgentTurnEnd(listener: AgentTurnEndListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function reportAgentTurnEnd(end: AgentTurnEnd): void {
  for (const listener of listeners) {
    try {
      listener(end)
    } catch (error) {
      appLoggerInstance.warn(`agent turn end listener failed: ${error}`, LOG_SOURCE)
    }
  }
}
