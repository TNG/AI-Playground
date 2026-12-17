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
    expect(upgraded.migrated).toBe(true)
    expect(upgraded.settings.productMode).toBe('agent-box')
    expect(upgraded.settings.studioMigratedToAgentBox).toBe(true)
    expect(studioToAgentBoxUpgrade(upgraded.settings)).toBeNull()
  })

  it('stamps the marker on a boot with nothing to migrate, changing no mode', () => {
    for (const input of [
      settings(),
      settings('agent-box'),
      settings('essentials'),
      settings('nvidia'),
    ]) {
      const stamped = studioToAgentBoxUpgrade(input)!
      expect(stamped.migrated).toBe(false)
      expect(stamped.settings.productMode).toBe(input.productMode)
      expect(stamped.settings.studioMigratedToAgentBox).toBe(true)
      expect(studioToAgentBoxUpgrade(stamped.settings)).toBeNull()
    }
  })

  it('does not migrate a Studio picked after a fresh first boot', () => {
    const firstBoot = studioToAgentBoxUpgrade(settings())!
    expect(firstBoot.migrated).toBe(false)
    const afterWizardPick = { ...firstBoot.settings, productMode: 'studio' as const }
    expect(studioToAgentBoxUpgrade(afterWizardPick)).toBeNull()
  })

  it('does not re-migrate a deliberate later re-pick of the reduced Studio', () => {
    const migrated = studioToAgentBoxUpgrade(settings('studio'))!
    const rePicked = { ...migrated.settings, productMode: 'studio' as const }
    expect(studioToAgentBoxUpgrade(rePicked)).toBeNull()
  })
})
