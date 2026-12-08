import { describe, expect, it } from 'vitest'
import {
  LocalSettingsSchema,
  resolveProductMode,
  studioToAgentBoxUpgrade,
} from '../../kernel/localSettings'

const settings = (productMode?: string) =>
  LocalSettingsSchema.parse(productMode ? { productMode } : {})

describe('resolveProductMode', () => {
  it('knows the four modes, defaulting to studio', () => {
    expect(resolveProductMode(settings('essentials'))).toBe('essentials')
    expect(resolveProductMode(settings('nvidia'))).toBe('nvidia')
    expect(resolveProductMode(settings('agent-box'))).toBe('agent-box')
    expect(resolveProductMode(settings('studio'))).toBe('studio')
    expect(resolveProductMode(settings())).toBe('studio')
  })
})

describe('studioToAgentBoxUpgrade', () => {
  it('moves a saved full-featured Studio to Agent Box, once', () => {
    const upgraded = studioToAgentBoxUpgrade(settings('studio'))!
    expect(upgraded.productMode).toBe('agent-box')
    expect(upgraded.studioMigratedToAgentBox).toBe(true)
    expect(studioToAgentBoxUpgrade(upgraded)).toBeNull()
  })

  it('leaves every other choice alone, and a fresh install untouched', () => {
    expect(studioToAgentBoxUpgrade(settings('agent-box'))).toBeNull()
    expect(studioToAgentBoxUpgrade(settings('essentials'))).toBeNull()
    expect(studioToAgentBoxUpgrade(settings('nvidia'))).toBeNull()
    expect(studioToAgentBoxUpgrade(settings())).toBeNull()
  })

  it('does not re-migrate a deliberate later re-pick of the reduced Studio', () => {
    const migrated = studioToAgentBoxUpgrade(settings('studio'))!
    const rePicked = { ...migrated, productMode: 'studio' as const }
    expect(studioToAgentBoxUpgrade(rePicked)).toBeNull()
  })
})
