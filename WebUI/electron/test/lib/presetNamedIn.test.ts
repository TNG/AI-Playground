import { describe, expect, it } from 'vitest'
import { presetNamedIn } from '@/lib/comfyToolRepair'

describe('presetNamedIn', () => {
  const names = ['Draft Image', 'Pro Image', 'Image']

  it('finds a preset named in any case', () => {
    expect(presetNamedIn('Generate a draft image of a dog', names)).toBe('Draft Image')
  })

  it('prefers the longest name', () => {
    expect(presetNamedIn('use Pro Image please', names)).toBe('Pro Image')
  })

  it('matches whole phrases only', () => {
    expect(presetNamedIn('some imagery', names)).toBeUndefined()
  })

  it('finds nothing when no preset is named', () => {
    expect(presetNamedIn('a dog on a beach', names)).toBeUndefined()
  })
})
