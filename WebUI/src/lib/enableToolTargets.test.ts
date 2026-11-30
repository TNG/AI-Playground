import { describe, expect, it } from 'vitest'
import {
  applyEnableToSettings,
  CAPABILITY_ENABLE_LABELS,
  enablePlanIsNoop,
  MEDIA_ENABLE_ID,
  resolveEnableTool,
} from './enableToolTargets'
import type { AgentSessionSettings } from '@/types/agentSessionIpc'

const serverName = (serverId: string) =>
  ({ abc: 'Weather', gone: undefined })[serverId as 'abc' | 'gone']

describe('resolveEnableTool', () => {
  it('maps the folded media id to the capability plus both comfy toggles', () => {
    const resolution = resolveEnableTool(MEDIA_ENABLE_ID, serverName)
    expect(resolution).toEqual({
      kind: 'plan',
      plan: {
        label: 'Media generation',
        capabilities: ['media'],
        tools: ['comfyUI', 'comfyUiImageEdit'],
      },
    })
  })

  it('maps a built-in toggle to itself with its catalog label', () => {
    const resolution = resolveEnableTool('captureScreenshot', serverName)
    expect(resolution).toEqual({
      kind: 'plan',
      plan: { label: 'Capture screenshot', capabilities: [], tools: ['captureScreenshot'] },
    })
  })

  it('maps an attached MCP server id to its capability', () => {
    const resolution = resolveEnableTool('mcp:abc', serverName)
    expect(resolution).toEqual({
      kind: 'plan',
      plan: { label: 'MCP server Weather', capabilities: ['mcp:abc'], tools: [] },
    })
  })

  it('maps every one-click session capability id to just that capability', () => {
    for (const [id, label] of Object.entries(CAPABILITY_ENABLE_LABELS)) {
      expect(resolveEnableTool(id, serverName)).toEqual({
        kind: 'plan',
        plan: { label, capabilities: [id], tools: [] },
      })
    }
  })

  it('resolves a ghost tool name as its entry enable id', () => {
    expect(resolveEnableTool('web_search', serverName)).toEqual(
      resolveEnableTool('web', serverName),
    )
    expect(resolveEnableTool('write', serverName)).toEqual(resolveEnableTool('files', serverName))
    expect(resolveEnableTool('bash', serverName)).toEqual(resolveEnableTool('files', serverName))
    expect(resolveEnableTool('browser', serverName)).toEqual(
      resolveEnableTool('web-debug', serverName),
    )
    expect(resolveEnableTool('memory_search', serverName)).toEqual(
      resolveEnableTool('memory', serverName),
    )
    expect(resolveEnableTool('notify_user', serverName)).toEqual(
      resolveEnableTool('notify', serverName),
    )
    expect(resolveEnableTool('generateImage', serverName)).toEqual({
      kind: 'plan',
      plan: {
        label: 'Generate media',
        capabilities: [],
        tools: ['comfyUI'],
      },
    })
  })

  it('maps a workflow id to a one-workflow plan when the preset exists', () => {
    const resolution = resolveEnableTool('workflow:Flux', serverName, (name) => name === 'Flux')
    expect(resolution).toEqual({
      kind: 'plan',
      plan: { label: 'Workflow Flux', capabilities: [], tools: [], workflows: ['Flux'] },
    })
  })

  it('resolves unknown ids, gone MCP servers and chat-only tools as unknown', () => {
    expect(resolveEnableTool('browseWeb', serverName)).toEqual({ kind: 'unknown' })
    expect(resolveEnableTool('mcp:gone', serverName)).toEqual({ kind: 'unknown' })
    expect(resolveEnableTool('mcp:', serverName)).toEqual({ kind: 'unknown' })
    expect(resolveEnableTool('', serverName)).toEqual({ kind: 'unknown' })
    expect(resolveEnableTool('vision', serverName)).toEqual({ kind: 'unknown' })
    // A workflow id without a validator, or one that denies the name.
    expect(resolveEnableTool('workflow:Flux', serverName)).toEqual({ kind: 'unknown' })
    expect(resolveEnableTool('workflow:Nope', serverName, () => false)).toEqual({
      kind: 'unknown',
    })
    expect(resolveEnableTool('workflow:', serverName, () => true)).toEqual({ kind: 'unknown' })
  })
})

describe('enablePlanIsNoop', () => {
  it('is a noop only when every capability and toggle is already on', () => {
    const plan = resolveEnableTool(MEDIA_ENABLE_ID, serverName)
    if (plan.kind !== 'plan') throw new Error('unreachable')
    expect(
      enablePlanIsNoop(plan.plan, {
        capabilities: ['media'],
        isToolEnabled: () => true,
        isWorkflowEnabled: () => true,
      }),
    ).toBe(true)
    expect(
      enablePlanIsNoop(plan.plan, {
        capabilities: ['media'],
        isToolEnabled: (tool) => tool !== 'comfyUI',
        isWorkflowEnabled: () => true,
      }),
    ).toBe(false)
    expect(
      enablePlanIsNoop(plan.plan, {
        capabilities: [],
        isToolEnabled: () => true,
        isWorkflowEnabled: () => true,
      }),
    ).toBe(false)
  })
})

describe('applyEnableToSettings', () => {
  it('merges capabilities over the base and flips the toggles, keeping the rest', () => {
    const settings: AgentSessionSettings = {
      builtinToolEnablement: { comfyUI: false, captureScreenshot: true },
      model: 'test-llm',
    }
    const next = applyEnableToSettings(
      settings,
      {
        label: 'Media generation',
        capabilities: ['media'],
        tools: ['comfyUI', 'comfyUiImageEdit'],
      },
      ['rag', 'media'],
    )
    expect(next).toEqual({
      builtinToolEnablement: {
        comfyUI: true,
        comfyUiImageEdit: true,
        captureScreenshot: true,
      },
      model: 'test-llm',
      capabilities: ['rag', 'media'],
    })
  })

  it('adds a capability the base lacks without duplicating the rest', () => {
    const next = applyEnableToSettings(
      {},
      { label: 'MCP server Weather', capabilities: ['mcp:abc'], tools: [] },
      ['rag'],
    )
    expect(next.capabilities).toEqual(['rag', 'mcp:abc'])
  })

  it('enables a session capability into a stored session without touching tools', () => {
    const ragPlan = resolveEnableTool('rag', serverName)
    if (ragPlan.kind !== 'plan') throw new Error('unreachable')
    expect(
      enablePlanIsNoop(ragPlan.plan, {
        capabilities: [],
        isToolEnabled: () => false,
        isWorkflowEnabled: () => false,
      }),
    ).toBe(false)
    expect(
      enablePlanIsNoop(ragPlan.plan, {
        capabilities: ['rag'],
        isToolEnabled: () => false,
        isWorkflowEnabled: () => false,
      }),
    ).toBe(true)
    const next = applyEnableToSettings({}, ragPlan.plan, ['web'])
    expect(next.capabilities).toEqual(['web', 'rag'])
    expect(next.builtinToolEnablement).toEqual({})
  })

  it('treats a workflow plan as a noop only when the workflow is already enabled', () => {
    const fluxPlan = resolveEnableTool('workflow:Flux', serverName, (name) => name === 'Flux')
    if (fluxPlan.kind !== 'plan') throw new Error('unreachable')
    expect(
      enablePlanIsNoop(fluxPlan.plan, {
        capabilities: [],
        isToolEnabled: () => false,
        isWorkflowEnabled: () => true,
      }),
    ).toBe(true)
    expect(
      enablePlanIsNoop(fluxPlan.plan, {
        capabilities: [],
        isToolEnabled: () => false,
        isWorkflowEnabled: () => false,
      }),
    ).toBe(false)
    const next = applyEnableToSettings({}, fluxPlan.plan, [])
    expect(next.builtinToolPresetEnablement).toEqual({ Flux: true })
  })
})
