import { describe, expect, it } from 'vitest'
import { toolCallResultFailure } from '@/lib/turnArtifacts'

describe('toolCallResultFailure', () => {
  it('reports a genuinely failed media run', () => {
    const part = {
      type: 'dynamic-tool',
      toolName: 'media',
      state: 'output-available',
      output: { success: false, message: 'out of memory', images: [] },
    }
    expect(toolCallResultFailure(part)).toEqual({ state: 'failed', reason: 'out of memory' })
  })

  it('shows no failure for a deliberate stop — its report relays as ordinary text', () => {
    const record = {
      success: false,
      stopped: true,
      message: 'The "Flux" workflow is turned off and the user can enable it.',
      images: [],
    }
    const chatPart = {
      type: 'dynamic-tool',
      toolName: 'media',
      state: 'output-available',
      output: record,
    }
    expect(toolCallResultFailure(chatPart)).toBeNull()

    const piPart = {
      type: 'dynamic-tool',
      toolName: 'media',
      state: 'output-available',
      output: { content: [{ type: 'text', text: JSON.stringify(record) }] },
    }
    expect(toolCallResultFailure(piPart)).toBeNull()
  })

  it('classifies a declined download as cancelled, not failed', () => {
    const part = {
      type: 'dynamic-tool',
      toolName: 'media',
      state: 'output-available',
      output: {
        success: false,
        declined: true,
        message: 'The user declined the model download.',
        images: [],
      },
    }
    expect(toolCallResultFailure(part)).toEqual({ state: 'cancelled' })
  })
})
