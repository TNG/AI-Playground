/** One value per Session, held for the Session's running Turn. */
export type TurnHold<T> = {
  hold(sessionId: string, turnId: string, value: T): void
  of(sessionId: string): T | null
  /** False when no Turn of the Session holds a value. */
  replace(sessionId: string, value: T): boolean
  /** With a `turnId`, only that Turn's value goes: a newer Turn of the Session keeps its own. */
  release(sessionId: string, turnId?: string): void
}

export function createTurnHold<T>(): TurnHold<T> {
  const bySession = new Map<string, { turnId: string; value: T }>()
  return {
    hold: (sessionId, turnId, value) => void bySession.set(sessionId, { turnId, value }),
    of: (sessionId) => bySession.get(sessionId)?.value ?? null,
    replace: (sessionId, value) => {
      const held = bySession.get(sessionId)
      if (!held) return false
      bySession.set(sessionId, { ...held, value })
      return true
    },
    release: (sessionId, turnId) => {
      const held = bySession.get(sessionId)
      if (held && (turnId === undefined || held.turnId === turnId)) bySession.delete(sessionId)
    },
  }
}
