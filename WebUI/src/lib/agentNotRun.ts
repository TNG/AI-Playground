import type { UIMessage } from 'ai'

/**
 * The prompt a turn that failed before producing any answer leaves dangling at
 * the end of its transcript — the message a "not run" marker points at.
 */
export function failedTurnNotRunMessageId(messages: readonly UIMessage[]): string | undefined {
  const last = messages.at(-1)
  return last?.role === 'user' ? last.id : undefined
}
