import { describe, expect, it } from 'vitest'
import {
  agentMakerAvailable,
  hermesHarnessAvailable,
  overviewsAvailable,
} from '@/lib/productModeFeatures'
import { isComponentAvailableInMode, isComponentListedInMode } from '@/lib/productModeAvailability'

// The reduced modes (Essentials, Studio) ship Game Agent and Quick Coder only;
// Agent Maker (the Agent Library), Overviews and the Hermes harness belong to
// the full modes (Agent Box, NVIDIA). These tests pin that split.

describe('product mode feature gates', () => {
  it('offers the full agent toolset in the full modes, and before a mode is chosen', () => {
    for (const mode of ['agent-box', 'nvidia', null] as const) {
      expect(agentMakerAvailable(mode), String(mode)).toBe(true)
      expect(overviewsAvailable(mode), String(mode)).toBe(true)
      expect(hermesHarnessAvailable(mode), String(mode)).toBe(true)
    }
  })

  it('reduces Essentials and Studio to Game Agent and Quick Coder', () => {
    for (const mode of ['essentials', 'studio'] as const) {
      expect(agentMakerAvailable(mode), String(mode)).toBe(false)
      expect(overviewsAvailable(mode), String(mode)).toBe(false)
      expect(hermesHarnessAvailable(mode), String(mode)).toBe(false)
    }
  })
})

describe('isComponentAvailableInMode', () => {
  it('offers the Hermes backend only in the full modes', () => {
    expect(isComponentAvailableInMode('essentials', 'hermes-backend')).toBe(false)
    expect(isComponentAvailableInMode('studio', 'hermes-backend')).toBe(false)
    expect(isComponentAvailableInMode('agent-box', 'hermes-backend')).toBe(true)
    expect(isComponentAvailableInMode('nvidia', 'hermes-backend')).toBe(true)
    expect(isComponentAvailableInMode(null, 'hermes-backend')).toBe(true)
  })

  it('keeps OpenVINO out of the NVIDIA mode', () => {
    expect(isComponentAvailableInMode('nvidia', 'openvino-backend')).toBe(false)
    expect(isComponentAvailableInMode('studio', 'openvino-backend')).toBe(true)
    expect(isComponentAvailableInMode('agent-box', 'openvino-backend')).toBe(true)
  })
})

describe('isComponentListedInMode', () => {
  it('leaves the Hermes row out of the reduced modes but keeps OpenVINO dimmed on NVIDIA', () => {
    expect(isComponentListedInMode('essentials', 'hermes-backend')).toBe(false)
    expect(isComponentListedInMode('studio', 'hermes-backend')).toBe(false)
    expect(isComponentListedInMode('agent-box', 'hermes-backend')).toBe(true)
    expect(isComponentListedInMode('nvidia', 'openvino-backend')).toBe(true)
  })
})
