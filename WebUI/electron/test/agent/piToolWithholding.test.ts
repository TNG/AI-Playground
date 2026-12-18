import { describe, expect, it } from 'vitest'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { createToolWithholdingExtension } from '../../agent/piToolWithholding.ts'

type Handler = (event: { payload: unknown }) => unknown

function handlerFor(withheld: boolean): Handler {
  let handler: Handler | undefined
  const pi = { on: (_name: string, fn: Handler) => (handler = fn) } as unknown as ExtensionAPI
  createToolWithholdingExtension(() => withheld)(pi)
  return handler!
}

const request = {
  model: 'qwen',
  messages: [{ role: 'user', content: 'hi' }],
  tools: [{ type: 'function', function: { name: 'read' } }],
  tool_choice: 'auto',
  parallel_tool_calls: true,
}

describe('withholding the tools of a turn', () => {
  it('sends a withheld turn its request without tools', () => {
    expect(handlerFor(true)({ payload: request })).toEqual({
      model: 'qwen',
      messages: [{ role: 'user', content: 'hi' }],
    })
  })

  it('leaves every other request alone', () => {
    expect(handlerFor(false)({ payload: request })).toBeUndefined()
  })
})
