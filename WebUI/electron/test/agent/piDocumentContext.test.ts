import { describe, expect, it } from 'vitest'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { createDocumentContextExtension } from '../../agent/piDocumentContext.ts'
import type { DocumentContext } from '../../rag/documentContext.ts'
import { phisonKmContextPrefix } from '@/types/phisonKmRag'

type Handler = (event: { payload: unknown }) => unknown

function handlerFor(context: DocumentContext | null): Handler {
  let handler: Handler | undefined
  const pi = { on: (_name: string, fn: Handler) => (handler = fn) } as unknown as ExtensionAPI
  createDocumentContextExtension(() => context)(pi)
  return handler!
}

const context: DocumentContext = {
  pageContents: ['Group one text.'],
  useGroupRetrieval: true,
  sourceText: 'manual.pdf',
}

describe('the document context on an agent request', () => {
  it('leads the system prompt with the KM prefix its warmup cached', () => {
    const body = handlerFor(context)({
      payload: {
        model: 'gpt-oss',
        messages: [
          { role: 'system', content: 'You are a helpful AI assistant.' },
          { role: 'user', content: 'What does it say?' },
        ],
      },
    }) as { model: string; messages: { role: string; content: string }[] }
    expect(body.model).toBe('gpt-oss')
    expect(body.messages[0].content).toBe(
      `${phisonKmContextPrefix('Group one text.')}\n\n---\n\nYou are a helpful AI assistant.`,
    )
    expect(body.messages[1]).toEqual({ role: 'user', content: 'What does it say?' })
  })

  it('adds a system message to a request that has none', () => {
    const body = handlerFor(context)({
      payload: { messages: [{ role: 'user', content: 'Hi' }] },
    }) as { messages: { role: string; content: string }[] }
    expect(body.messages[0].role).toBe('system')
    expect(body.messages[0].content.startsWith(phisonKmContextPrefix('Group one text.'))).toBe(true)
    expect(body.messages).toHaveLength(2)
  })

  it('offers no tools under KM, so the turn renders the prompt its warmup did', () => {
    const tools = [{ type: 'function', function: { name: 'session_history' } }]
    const request = (context: DocumentContext) =>
      handlerFor(context)({
        payload: {
          messages: [{ role: 'user', content: 'Hi' }],
          tools,
          tool_choice: 'auto',
          parallel_tool_calls: true,
        },
      }) as Record<string, unknown>
    const km = request({ ...context, useGroupRetrieval: true })
    expect(km.tools).toBeUndefined()
    expect(km.tool_choice).toBeUndefined()
    expect(km.parallel_tool_calls).toBeUndefined()
    expect(request({ ...context, useGroupRetrieval: false }).tools).toEqual(tools)
  })

  it('leaves the request alone without a context', () => {
    expect(handlerFor(null)({ payload: { messages: [] } })).toBeUndefined()
  })
})
