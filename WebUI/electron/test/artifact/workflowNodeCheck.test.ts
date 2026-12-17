import { describe, expect, it } from 'vitest'
import { missingNodeTypes, missingNodesMessage } from '../../artifact/workflowNodeCheck'
import type { ComfyUIApiWorkflow } from '@/lib/presetSchemas'

const workflow = {
  '1': { class_type: 'UNETLoader', inputs: {} },
  '2': { class_type: 'UNETLoader', inputs: {} },
  '5': { class_type: 'MiniMaxH3ImageConditioning', inputs: {} },
  '9': { class_type: 'CM_FloatBinaryOperation', inputs: {} },
} as unknown as ComfyUIApiWorkflow

describe('missingNodeTypes', () => {
  it('lists each unregistered node type once, sorted', () => {
    expect(missingNodeTypes(workflow, new Set(['UNETLoader']))).toEqual([
      'CM_FloatBinaryOperation',
      'MiniMaxH3ImageConditioning',
    ])
  })

  it('is empty when every node type is registered', () => {
    const all = new Set(['UNETLoader', 'MiniMaxH3ImageConditioning', 'CM_FloatBinaryOperation'])
    expect(missingNodeTypes(workflow, all)).toEqual([])
  })
})

describe('missingNodesMessage', () => {
  it('names the ComfyUI update when the installed version is not the target', () => {
    expect(
      missingNodesMessage('Pro 3 Image', ['MiniMaxH3ImageConditioning'], {
        installed: 'v0.34.0',
        target: 'v0.46.1',
      }),
    ).toContain('Update ComfyUI to v0.46.1 (installed: v0.34.0)')
  })

  it('points at the ComfyUI log when the version already matches', () => {
    const message = missingNodesMessage('Pro 3 Image', ['GLSLShader'], {
      installed: 'v0.46.1',
      target: 'v0.46.1',
    })
    expect(message).not.toContain('Update ComfyUI')
    expect(message).toContain('check the ComfyUI log')
  })
})
