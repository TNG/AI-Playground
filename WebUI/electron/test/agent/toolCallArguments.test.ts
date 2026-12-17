import { describe, expect, it } from 'vitest'
import { createToolCallArgumentMemory } from '../../agent/hermes/toolCallArguments'

const encode = (text: string) => new TextEncoder().encode(text)

function toolReply(id: string, args: string): string {
  const call = { index: 0, id, function: { name: 'write_file', arguments: args } }
  return [
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [call] } }] })}`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}`,
    'data: [DONE]',
    '',
  ].join('\n\n')
}

function resent(id: string, args: string) {
  return {
    model: 'local',
    messages: [
      { role: 'user', content: 'Build a webpage' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [{ id, type: 'function', function: { name: 'write_file', arguments: args } }],
      },
      { role: 'tool', tool_call_id: id, content: 'written' },
    ],
  }
}

const argsOf = (body: Record<string, unknown>) =>
  (body.messages as { tool_calls?: { function: { arguments: string } }[] }[])[1].tool_calls![0]
    .function.arguments

const GENERATED = '{"path":"a.html","content":"<p>{\\"x\\": 1}</p>"}'
const SORTED = '{"content":"<p>{\\"x\\": 1}</p>","path":"a.html"}'

function memoryAfter(reply: string, maxBytes?: number) {
  const memory = createToolCallArgumentMemory(maxBytes)
  const watch = memory.watch(true)
  watch.write(encode(reply.slice(0, 40)))
  watch.write(encode(reply.slice(40)))
  watch.end()
  return memory
}

describe('createToolCallArgumentMemory', () => {
  it('swaps re-sorted arguments back for the ones the model generated', () => {
    const memory = memoryAfter(toolReply('call_1', GENERATED))
    expect(argsOf(memory.restore(resent('call_1', SORTED)))).toBe(GENERATED)
  })

  it('reads the arguments of a reply that is one JSON object', () => {
    const memory = createToolCallArgumentMemory()
    const watch = memory.watch(false)
    const call = {
      id: 'call_1',
      type: 'function',
      function: { name: 'write_file', arguments: GENERATED },
    }
    watch.write(encode(JSON.stringify({ choices: [{ message: { tool_calls: [call] } }] })))
    watch.end()
    expect(argsOf(memory.restore(resent('call_1', SORTED)))).toBe(GENERATED)
  })

  it('leaves arguments whose content changed, and unknown calls, as sent', () => {
    const memory = memoryAfter(toolReply('call_1', GENERATED))
    const repaired = '{"content":"","path":"a.html"}'
    const unchanged = resent('call_1', repaired)
    expect(memory.restore(unchanged)).toBe(unchanged)
    const unknown = resent('call_2', SORTED)
    expect(memory.restore(unknown)).toBe(unknown)
  })

  it('forgets the least recently resent calls beyond its byte cap', () => {
    const memory = memoryAfter(toolReply('call_1', GENERATED), GENERATED.length)
    const second = memory.watch(true)
    second.write(encode(toolReply('call_2', '{"path":"b.html","content":""}')))
    second.end()
    expect(argsOf(memory.restore(resent('call_1', SORTED)))).toBe(SORTED)
  })
})
