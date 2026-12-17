import { describe, expect, it } from 'vitest'
import { generationFailure } from './turnArtifacts'

describe('generationFailure', () => {
  it('keeps a multi-line error intact', () => {
    const error = 'Traceback (most recent call last):\n  File "main.py", line 3\nCUDA error'

    expect(generationFailure({ state: 'failed', error })).toEqual({
      state: 'failed',
      reason: error,
    })
  })

  it('trims outer whitespace but preserves inner newlines', () => {
    expect(generationFailure({ state: 'failed', error: '  first\nsecond  \n\n' })).toEqual({
      state: 'failed',
      reason: 'first\nsecond',
    })
  })

  it('omits the reason for a blank error', () => {
    expect(generationFailure({ state: 'failed', error: '   ' })).toEqual({ state: 'failed' })
    expect(generationFailure({ state: 'failed' })).toEqual({ state: 'failed' })
  })

  it('omits the reason for a cancelled run', () => {
    expect(generationFailure({ state: 'cancelled', error: 'irrelevant' })).toEqual({
      state: 'cancelled',
    })
  })
})
