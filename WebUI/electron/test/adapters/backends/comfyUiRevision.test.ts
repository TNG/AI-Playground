import { describe, expect, it } from 'vitest'
import {
  expectedComfyUiRef,
  normalizeComfyUiRef,
  useLockedComfyUiDeps,
} from '../../../adapters/backends/comfyUiRevision'

describe('normalizeComfyUiRef', () => {
  it('trims and lowercases version tags', () => {
    expect(normalizeComfyUiRef('  V0.17.0  ')).toBe('v0.17.0')
  })

  it('lowercases hex commit hashes', () => {
    expect(normalizeComfyUiRef('ABCD1234')).toBe('abcd1234')
  })
})

describe('useLockedComfyUiDeps', () => {
  it('is true when requested ref matches bundled ref (case-insensitive tag)', () => {
    expect(useLockedComfyUiDeps('v0.10.0', 'v0.10.0')).toBe(true)
    expect(useLockedComfyUiDeps('V0.10.0', 'v0.10.0')).toBe(true)
  })

  it('is false when refs differ', () => {
    expect(useLockedComfyUiDeps('v0.17.0', 'v0.10.0')).toBe(false)
  })
})

describe('expectedComfyUiRef', () => {
  it('is the bundled ref when nothing else asks for one', () => {
    expect(expectedComfyUiRef({ requested: null, override: undefined, bundled: 'v0.46.1' })).toBe(
      'v0.46.1',
    )
  })

  it("keeps the user's pinned version", () => {
    expect(expectedComfyUiRef({ requested: null, override: 'v0.40.0', bundled: 'v0.46.1' })).toBe(
      'v0.40.0',
    )
  })

  it('prefers a version requested this session over the saved pin', () => {
    expect(
      expectedComfyUiRef({ requested: 'abc1234', override: 'v0.40.0', bundled: 'v0.46.1' }),
    ).toBe('abc1234')
  })
})
