import { describe, expect, it } from 'vitest'
import {
  applyEnableToSettings,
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

  it('resolves unknown ids, gone MCP servers and chat-only tools as unknown', () => {
    expect(resolveEnableTool('browseWeb', serverName)).toEqual({ kind: 'unknown' })
    expect(resolveEnableTool('mcp:gone', serverName)).toEqual({ kind: 'unknown' })
    expect(resolveEnableTool('mcp:', serverName)).toEqual({ kind: 'unknown' })
    expect(resolveEnableTool('', serverName)).toEqual({ kind: 'unknown' })
    expect(resolveEnableTool('vision', serverName)).toEqual({ kind: 'unknown' })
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
      }),
    ).toBe(true)
    expect(
      enablePlanIsNoop(plan.plan, {
        capabilities: ['media'],
        isToolEnabled: (tool) => tool !== 'comfyUI',
      }),
    ).toBe(false)
    expect(
      enablePlanIsNoop(plan.plan, {
        capabilities: [],
        isToolEnabled: () => true,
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
})
