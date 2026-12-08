import { describe, expect, it } from 'vitest'
import { sessionHarnessOf } from '@/lib/agentHarness'

function assistant(values: Record<string, unknown>, fromDefaults: boolean) {
  return { Assistant: { bags: { Assistant: { values, fromDefaults } } } }
}

describe("a Session's Harness", () => {
  it('is Pi when the Session holds no Assistant settings', () => {
    expect(sessionHarnessOf({})).toEqual({ harness: 'pi', locked: false })
  })

  it('is Hermes, still unlocked, while the Assistant bag chose it and has not been sent', () => {
    expect(sessionHarnessOf(assistant({ harness: 'hermes' }, true))).toEqual({
      harness: 'hermes',
      locked: false,
    })
  })

  it('locks once the Assistant bag has been sent with Hermes', () => {
    expect(sessionHarnessOf(assistant({ harness: 'hermes' }, false))).toEqual({
      harness: 'hermes',
      locked: true,
    })
  })

  it('never locks on Pi, sent or not', () => {
    expect(sessionHarnessOf(assistant({ harness: 'pi' }, false))).toEqual({
      harness: 'pi',
      locked: false,
    })
  })

  it("reads only the Assistant's bag, whatever another agent preset holds", () => {
    const settings = {
      ...assistant({ harness: 'hermes' }, false),
      'Game Agent': { bags: { 'Game Agent': { values: { harness: 'pi' }, fromDefaults: false } } },
    }
    expect(sessionHarnessOf(settings)).toEqual({ harness: 'hermes', locked: true })
  })
})
