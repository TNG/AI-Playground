import { describe, expect, it } from 'vitest'
import {
  agentRunModelGap,
  agentRunModelGapAnswer,
  agentRunModelGapMessage,
  agentSessionNeedsTools,
  catalogModelToolUse,
  gateCapabilityCatalog,
} from '@/lib/modelToolUse'

const catalog = ['files', 'media', 'rag', 'web', 'memory'].map((id) => ({
  id,
  label: id,
  summary: '',
  requires: [],
  commands: [],
}))

const text = (key: string) => `<${key}>`

const reasons = (entries: { id: string; unavailableReason?: string }[]) =>
  Object.fromEntries(entries.map((entry) => [entry.id, entry.unavailableReason]))

describe('gateCapabilityCatalog', () => {
  it('leaves every capability on offer for a tool-calling model, local or cloud', () => {
    const use = catalogModelToolUse('llamaCPP', { supportsToolCalling: true })
    expect(Object.values(reasons(gateCapabilityCatalog(catalog, use, text)))).toEqual(
      catalog.map(() => undefined),
    )
    const cloud = catalogModelToolUse('cloud', undefined)
    expect(Object.values(reasons(gateCapabilityCatalog(catalog, cloud, text)))).toEqual(
      catalog.map(() => undefined),
    )
  })

  it('disables every capability for an untagged user-added model, which gets no tools', () => {
    const use = catalogModelToolUse('llamaCPP', {})
    for (const reason of Object.values(reasons(gateCapabilityCatalog(catalog, use, text)))) {
      expect(reason).toBe('<AGENT_CAPABILITY_NO_TOOL_CALLING>')
    }
  })

  it("keeps main's own reason when it has one", () => {
    const withReason = [{ ...catalog[0], unavailableReason: 'Not here.' }]
    const use = catalogModelToolUse('llamaCPP', { supportsToolCalling: true })
    expect(gateCapabilityCatalog(withReason, use, text)[0].unavailableReason).toBe('Not here.')
  })
})

describe('agentRunModelGap', () => {
  const capable = { supportsToolCalling: true }
  const toolsy = { capabilities: ['media', 'web'], presetOwnsPrompt: true }

  it('passes a capable model, and an Assistant turn on any model', () => {
    expect(agentRunModelGap({ backend: 'llamaCPP', activeLlmModel: capable, ...toolsy })).toBeNull()
    // Assistant is chat with tools on the harness: it degrades, never refuses.
    expect(
      agentRunModelGap({
        backend: 'llamaCPP',
        activeLlmModel: { supportsToolCalling: false },
        ...toolsy,
        assistantTurn: true,
      }),
    ).toBeNull()
    expect(
      agentRunModelGap({
        backend: 'cloud',
        activeLlmModel: null,
        ...toolsy,
        assistantTurn: true,
      }),
    ).toBeNull()
  })

  it('keeps cloud assumed capable until a flag explicitly rules the model out', () => {
    expect(agentRunModelGap({ backend: 'cloud', activeLlmModel: null, ...toolsy })).toBeNull()
    expect(agentRunModelGap({ backend: 'cloud', activeLlmModel: {}, ...toolsy })).toBeNull()
    expect(
      agentRunModelGap({
        backend: 'cloud',
        activeLlmModel: { supportsToolCalling: false },
        ...toolsy,
      }),
    ).toBe('toolCalling')
  })

  it('refuses a model without tool calling only when the session would have tools', () => {
    expect(agentRunModelGap({ backend: 'llamaCPP', activeLlmModel: {}, ...toolsy })).toBe(
      'toolCalling',
    )
    // An unset flag is not granted, like the picker's requiresToolCalling gate.
    expect(agentRunModelGap({ backend: 'llamaCPP', activeLlmModel: null, ...toolsy })).toBe(
      'toolCalling',
    )
    // Toolless owned-prompt session (memory only): tool calling stops mattering.
    expect(
      agentRunModelGap({
        backend: 'llamaCPP',
        activeLlmModel: {},
        capabilities: ['memory'],
        presetOwnsPrompt: true,
      }),
    ).toBeNull()
  })

  it('treats every attached MCP server as tools', () => {
    expect(
      agentRunModelGap({
        backend: 'llamaCPP',
        activeLlmModel: {},
        capabilities: ['mcp:blender'],
        presetOwnsPrompt: true,
      }),
    ).toBe('toolCalling')
  })
})

describe('catalogModelToolUse', () => {
  it('keeps cloud assumed capable until a flag explicitly rules the model out', () => {
    expect(catalogModelToolUse('cloud', undefined)).toEqual({ toolCalling: true })
    expect(catalogModelToolUse('cloud', {})).toEqual({ toolCalling: true })
    expect(catalogModelToolUse('cloud', { supportsToolCalling: false })).toEqual({
      toolCalling: false,
    })
  })

  it('keeps a local backend strict: nothing is granted but an explicit true', () => {
    expect(catalogModelToolUse('llamaCPP', undefined)).toEqual({ toolCalling: false })
    expect(catalogModelToolUse('llamaCPP', {})).toEqual({ toolCalling: false })
    expect(catalogModelToolUse('llamaCPP', { supportsToolCalling: true })).toEqual({
      toolCalling: true,
    })
  })
})

describe('agentSessionNeedsTools', () => {
  it('is true for every custom-prompt session, which keeps the core builtins', () => {
    expect(agentSessionNeedsTools([], false)).toBe(true)
  })

  it('is false for an owned-prompt session with nothing tool-carrying enabled', () => {
    expect(agentSessionNeedsTools(['memory'], true)).toBe(false)
    expect(agentSessionNeedsTools([], true)).toBe(false)
  })

  it('counts the tool-carrying capabilities and attached MCP servers', () => {
    for (const id of [
      'files',
      'media',
      'rag',
      'web',
      'web-screenshot',
      'web-debug',
      'notify',
      'overview',
      'game-studio',
      'game-studio-quick',
    ]) {
      expect(agentSessionNeedsTools([id], true)).toBe(true)
    }
    expect(agentSessionNeedsTools(['mcp:anything'], true)).toBe(true)
  })
})

describe('agentRunModelGapMessage', () => {
  it('fills the model into the active locale message, with a fallback', () => {
    const message = agentRunModelGapMessage('Qwen3-9B', {})
    expect(message).toContain('Qwen3-9B')
    expect(message).toContain('cannot call tools')
    const localized = agentRunModelGapMessage('Qwen3-9B', {
      AGENT_RUN_MODEL_NOT_TOOL_CALLING: 'Not started: {model} cannot call tools here.',
    })
    expect(localized).toBe('Not started: Qwen3-9B cannot call tools here.')
  })
})

describe('agentRunModelGapAnswer', () => {
  it('answers with the switch-model sentence, without the "Not started:" lead', () => {
    const answer = agentRunModelGapAnswer('Qwen3-9B', {})
    expect(answer).toContain('Qwen3-9B')
    expect(answer).toContain('cannot call tools')
    expect(answer).not.toContain('Not started')
    const localized = agentRunModelGapAnswer('Qwen3-9B', {
      AGENT_RUN_MODEL_NOT_TOOL_CALLING_ANSWER: '{model} cannot call tools here.',
    })
    expect(localized).toBe('Qwen3-9B cannot call tools here.')
  })
})
