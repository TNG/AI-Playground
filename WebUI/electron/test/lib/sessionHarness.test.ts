import { describe, expect, it } from 'vitest'
import { harnessRecorded, sessionHarnessOf } from '@/lib/agentHarness'

function assistant(values: Record<string, unknown>, fromDefaults: boolean) {
  return { Assistant: { bags: { Assistant: { values, fromDefaults } } } }
}

const fresh = { presetsUsed: [], assistantHarness: 'none' as const }

describe("a Session's Harness", () => {
  it('is Pi, unlocked, when the Session holds no Assistant settings', () => {
    expect(sessionHarnessOf({}, fresh)).toEqual({
      harness: 'pi',
      locked: false,
      harnessLocked: false,
    })
  })

  it('is Hermes, still unlocked, while the Session has run no Assistant turn', () => {
    expect(sessionHarnessOf(assistant({ harness: 'hermes' }, true), fresh)).toEqual({
      harness: 'hermes',
      locked: false,
      harnessLocked: false,
    })
  })

  it('stays unlocked with settings copied as sent from a Session that has run', () => {
    expect(sessionHarnessOf(assistant({ harness: 'hermes' }, false), fresh)).toEqual({
      harness: 'hermes',
      locked: false,
      harnessLocked: false,
    })
  })

  it('locks the Harness and the Workspace once its own Assistant turn ran on Hermes', () => {
    expect(
      sessionHarnessOf(assistant({ harness: 'hermes' }, false), {
        presetsUsed: ['Assistant'],
        assistantHarness: 'hermes',
      }),
    ).toEqual({ harness: 'hermes', locked: true, harnessLocked: true })
  })

  it('names the Harness the turns ran on, whatever the settings say now', () => {
    expect(
      sessionHarnessOf(assistant({ harness: 'pi' }, false), {
        presetsUsed: ['Assistant'],
        assistantHarness: 'hermes',
      }),
    ).toEqual({ harness: 'hermes', locked: true, harnessLocked: true })
  })

  it('locks only the Harness after a turn on Pi', () => {
    expect(
      sessionHarnessOf(assistant({ harness: 'pi' }, false), {
        presetsUsed: ['Assistant'],
        assistantHarness: 'pi',
      }),
    ).toEqual({ harness: 'pi', locked: false, harnessLocked: true })
  })

  it('stays unlocked after an Agent Run, which runs in a Harness Session of its own', () => {
    expect(
      sessionHarnessOf(assistant({ harness: 'hermes' }, false), {
        presetsUsed: ['Assistant'],
        assistantHarness: 'none',
      }),
    ).toEqual({ harness: 'hermes', locked: false, harnessLocked: false })
  })

  it('falls back to a sent Assistant bag for a Session from before the turns were marked', () => {
    expect(
      sessionHarnessOf(assistant({ harness: 'hermes' }, false), { presetsUsed: ['Assistant'] }),
    ).toEqual({ harness: 'hermes', locked: true, harnessLocked: true })
  })

  it("reads only the Assistant's bag, whatever another agent preset holds", () => {
    const settings = {
      ...assistant({ harness: 'hermes' }, true),
      'Game Agent': { bags: { 'Game Agent': { values: { harness: 'pi' }, fromDefaults: false } } },
    }
    expect(sessionHarnessOf(settings, fresh)).toEqual({
      harness: 'hermes',
      locked: false,
      harnessLocked: false,
    })
  })
})

describe("whether a Session's Harness is recorded", () => {
  it('is, once its own Assistant turn ran', () => {
    expect(harnessRecorded({ presetsUsed: ['Assistant'], assistantHarness: 'hermes' })).toBe(true)
  })

  it('is not before its first turn, nor on a Session from before turns were marked', () => {
    expect(harnessRecorded(fresh)).toBe(false)
    expect(harnessRecorded({ presetsUsed: ['Assistant'] })).toBe(false)
  })
})
