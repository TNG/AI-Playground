import { describe, expect, it } from 'vitest'
import { expectedBackendVersion } from '../../../adapters/backends/devBackendVersion'

describe('expectedBackendVersion', () => {
  it('is the bundled version when nothing else asks for one', () => {
    expect(
      expectedBackendVersion({ requested: null, override: undefined, bundled: 'v0.46.1' }),
    ).toBe('v0.46.1')
  })

  it("keeps the user's pinned version", () => {
    expect(
      expectedBackendVersion({ requested: null, override: '2026.3.0', bundled: '2026.4.0' }),
    ).toBe('2026.3.0')
  })

  it('prefers a version requested this session over the saved pin', () => {
    expect(
      expectedBackendVersion({ requested: 'abc1234', override: 'v0.40.0', bundled: 'v0.46.1' }),
    ).toBe('abc1234')
  })

  it('has nothing to expect when no version is known', () => {
    expect(
      expectedBackendVersion({ requested: null, override: undefined, bundled: undefined }),
    ).toBeUndefined()
  })
})
