export type Allotment =
  { kind: 'included' } | { kind: 'truncated'; kept: number } | { kind: 'dropped' }

export type LogBudget = {
  take: (size: number, options?: { truncate?: boolean }) => Allotment
}

export function createLogBudget(bytes: number): LogBudget {
  let remaining = bytes
  let exhausted = bytes <= 0
  return {
    take(size, { truncate = true } = {}) {
      if (exhausted) return { kind: 'dropped' }
      if (size <= remaining) {
        remaining -= size
        exhausted = remaining === 0
        return { kind: 'included' }
      }
      exhausted = true
      if (!truncate || remaining === 0) return { kind: 'dropped' }
      const kept = remaining
      remaining = 0
      return { kind: 'truncated', kept }
    },
  }
}

export function tailOf(data: Buffer, allotment: Allotment): Buffer | null {
  if (allotment.kind === 'dropped') return null
  return allotment.kind === 'truncated' ? data.subarray(data.length - allotment.kept) : data
}

/** A share of `shared` that never spends more than `cap` bytes. */
export function cappedLogBudget(shared: LogBudget, cap: number): LogBudget {
  const own = createLogBudget(cap)
  return {
    take(size, options) {
      const mine = own.take(size, options)
      if (mine.kind === 'dropped') return mine
      const wanted = mine.kind === 'truncated' ? mine.kept : size
      const theirs = shared.take(wanted, options)
      if (theirs.kind === 'included') return mine
      return theirs
    },
  }
}
