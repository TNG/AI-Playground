import { describe, expect, it } from 'vitest'
import { CYCLIC_VALUE, mapStrings } from '../../session/bugReportText'

const upper = (text: string) => text.toUpperCase()

describe('mapStrings', () => {
  it('maps every string in nested values, keys included', () => {
    expect(mapStrings({ a: ['b', { c: 'd' }], n: 1, f: true, z: null }, upper)).toEqual({
      A: ['B', { C: 'D' }],
      N: 1,
      F: true,
      Z: null,
    })
  })

  it('maps a value shared by two branches in both places', () => {
    const shared = { url: 'x' }
    expect(mapStrings({ one: shared, two: [shared] }, upper)).toEqual({
      ONE: { URL: 'X' },
      TWO: [{ URL: 'X' }],
    })
  })

  it('throws a recognisable error on a value that contains itself', () => {
    const looped: Record<string, unknown> = { name: 'a' }
    looped.self = { back: looped }
    expect(() => mapStrings(looped, upper)).toThrow(CYCLIC_VALUE)
  })
})
