import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Pins the mode.json files the wizard and the preset catalog read: which
// presets each mode ships, and which mode cards exist at all. A mode that
// quietly lost its exclude list would ship the Overview Agent to Studio, and
// a missing Agent Box folder would take the whole mode card with it.

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const modesDir = path.resolve(__dirname, '../../../../modes')

type ModeConfig = {
  mode: string
  displayOrder: number
  requiresNvidiaGpu: boolean
  experimental: boolean
  recommendForNvidia: boolean
  recommendForIntelDeviceIds?: string[]
  includePresets?: string[]
  excludePresets?: string[]
  ui?: { i18n?: Record<string, string> }
}

function modeConfig(mode: string): ModeConfig {
  return JSON.parse(readFileSync(path.join(modesDir, mode, 'mode.json'), 'utf-8'))
}

const basePresets = readdirSync(path.join(modesDir, 'base', 'presets'))
  .filter((file) => file.endsWith('.json'))
  .map((file) => path.basename(file, '.json'))

describe('shipped product mode configs', () => {
  it('ships the four modes, each with its own folder and demo profile', () => {
    for (const mode of ['essentials', 'studio', 'agent-box', 'nvidia']) {
      expect(modeConfig(mode).mode).toBe(mode)
      expect(existsSync(path.join(modesDir, mode, 'demo', '_profile.json')), mode).toBe(true)
    }
  })

  it('gives every mode a complete i18n set', () => {
    for (const mode of ['essentials', 'studio', 'agent-box', 'nvidia']) {
      const i18n = modeConfig(mode).ui?.i18n ?? {}
      for (const key of ['titleOne', 'titleTwo', 'description', 'supportedHardware']) {
        expect(i18n[key], `${mode}: ${key}`).toBeTruthy()
      }
    }
  })

  it('Agent Box ships everything: no preset include or exclude list', () => {
    const config = modeConfig('agent-box')
    expect(config.includePresets).toBeUndefined()
    expect(config.excludePresets).toBeUndefined()
  })

  it('Studio keeps Game Agent and Quick Coder and drops the Overview Agent', () => {
    const config = modeConfig('studio')
    expect(config.excludePresets).toContain('overview-agent')
    // The same filter `applyPresetFilter` runs: excluded names drop out.
    const kept = basePresets.filter((preset) => !(config.excludePresets ?? []).includes(preset))
    expect(kept).toContain('assistant')
    expect(kept).toContain('game-agent')
    expect(kept).toContain('quick-coder')
    expect(kept).not.toContain('overview-agent')
  })

  it('Essentials keeps its focused list, without the agent presets', () => {
    const config = modeConfig('essentials')
    expect(config.includePresets).toContain('assistant')
    for (const preset of ['game-agent', 'quick-coder', 'overview-agent']) {
      expect(config.includePresets, preset).not.toContain(preset)
    }
  })

  it('hides the NVIDIA mode behind detected NVIDIA hardware', () => {
    expect(modeConfig('nvidia').requiresNvidiaGpu).toBe(true)
    expect(modeConfig('essentials').requiresNvidiaGpu).toBe(false)
    expect(modeConfig('studio').requiresNvidiaGpu).toBe(false)
    expect(modeConfig('agent-box').requiresNvidiaGpu).toBe(false)
  })

  it('never recommends Agent Box', () => {
    const config = modeConfig('agent-box')
    expect(config.recommendForIntelDeviceIds ?? []).toEqual([])
    expect(config.recommendForNvidia).toBe(false)
  })

  it('orders the cards: Essentials, Studio, Agent Box, then NVIDIA', () => {
    const order = ['essentials', 'studio', 'agent-box', 'nvidia'].map(
      (mode) => modeConfig(mode).displayOrder,
    )
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })
})
