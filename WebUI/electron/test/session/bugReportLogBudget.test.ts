import { describe, expect, it } from 'vitest'
import { cappedLogBudget, createLogBudget } from '../../session/bugReportLogBudget'

describe('cappedLogBudget', () => {
  it('truncates to its own cap and charges what it kept to the shared budget', () => {
    const shared = createLogBudget(100)
    const capped = cappedLogBudget(shared, 30)

    expect(capped.take(50)).toEqual({ kind: 'truncated', kept: 30 })
    expect(capped.take(10)).toEqual({ kind: 'dropped' })
    expect(shared.take(70)).toEqual({ kind: 'included' })
    expect(shared.take(1)).toEqual({ kind: 'dropped' })
  })

  it('is limited by the shared budget when that has less left', () => {
    const shared = createLogBudget(20)
    const capped = cappedLogBudget(shared, 30)

    expect(capped.take(25)).toEqual({ kind: 'truncated', kept: 20 })
    expect(shared.take(1)).toEqual({ kind: 'dropped' })
  })

  it('includes what fits under both', () => {
    const shared = createLogBudget(100)
    const capped = cappedLogBudget(shared, 30)

    expect(capped.take(10)).toEqual({ kind: 'included' })
    expect(shared.take(90)).toEqual({ kind: 'included' })
  })
})
