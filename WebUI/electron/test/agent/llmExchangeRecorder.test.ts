import { describe, expect, it } from 'vitest'
import {
  canonicalJson,
  createExchangeRecorder,
  echoCheck,
  responseAssembler,
  tokenDivergence,
  type AssembledResponse,
} from '../../agent/hermes/llmExchangeRecorder'

const encode = (text: string) => new TextEncoder().encode(text)

function sse(...events: unknown[]): string {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n'
}

const TOOL_REPLY = sse(
  { choices: [{ delta: { reasoning_content: 'Let me ' } }] },
  { choices: [{ delta: { reasoning_content: 'write it.' } }] },
  {
    choices: [
      {
        delta: {
          tool_calls: [
            { index: 0, id: 'call_1', function: { name: 'write_file', arguments: '{"path":' } },
          ],
        },
      },
    ],
  },
  { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"a.html"}' } }] } }] },
  { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  { choices: [], timings: { cache_n: 46667, prompt_n: 6758, predicted_n: 120 } },
)

function assembled(text: string, streaming = true): AssembledResponse {
  const assembler = responseAssembler(streaming)
  // split mid-event, as a real stream can be
  assembler.write(encode(text.slice(0, 37)))
  assembler.write(encode(text.slice(37)))
  return assembler.end()
}

const SYSTEM = { role: 'system', content: 'You are Hermes.' }
const USER = { role: 'user', content: 'Build a webpage' }
const ECHO = {
  role: 'assistant',
  content: '',
  reasoning_content: 'Let me write it.',
  tool_calls: [
    {
      id: 'call_1',
      type: 'function',
      function: { name: 'write_file', arguments: '{"path":"a.html"}' },
    },
  ],
}
const TOOL = { role: 'tool', tool_call_id: 'call_1', content: 'written' }

describe('responseAssembler', () => {
  it("assembles a streamed reply's reasoning, tool calls, finish reason and timings", () => {
    expect(assembled(TOOL_REPLY)).toEqual({
      content: '',
      reasoning: 'Let me write it.',
      toolCalls: [{ id: 'call_1', name: 'write_file', arguments: '{"path":"a.html"}' }],
      finishReason: 'tool_calls',
      timings: { cache_n: 46667, prompt_n: 6758, predicted_n: 120 },
    })
  })

  it('reads a JSON reply whole', () => {
    const body = JSON.stringify({
      choices: [{ message: { content: 'A title' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 900 },
    })
    expect(assembled(body, false)).toMatchObject({
      content: 'A title',
      finishReason: 'stop',
      usage: { prompt_tokens: 900 },
    })
  })
})

describe('echoCheck', () => {
  const reply = assembled(TOOL_REPLY)

  it('finds an echo that matches the reply', () => {
    expect(echoCheck(reply, ECHO)).toBe('content=same reasoning=same tool_calls=same')
  })

  it('names what the echo dropped or changed', () => {
    const changed = {
      ...ECHO,
      reasoning_content: undefined,
      tool_calls: [{ function: { name: 'write_file', arguments: '{"path": "a.html"}' } }],
    }
    expect(echoCheck(reply, changed)).toBe('content=same reasoning=absent tool_calls=differs')
  })
})

describe('createExchangeRecorder', () => {
  it('logs what each request shares with the closest earlier one and how its cache went', async () => {
    const lines: string[] = []
    const documents: Record<string, unknown>[] = []
    let clock = Date.UTC(2026, 11, 16, 8, 0, 0)
    const recorder = createExchangeRecorder({
      log: (line) => lines.push(line),
      now: () => new Date((clock += 1000)),
      dump: {
        write: (_name, document) => documents.push(document),
        renderPrompt: async (_root, body) =>
          (body.messages as { content?: string }[]).map((m) => `<${m.content ?? ''}>`).join(''),
      },
    })

    const first = recorder.begin({ messages: [SYSTEM, USER], tools: [] }, 'http://llm', true)
    first.write(encode(TOOL_REPLY))
    await first.end(200)
    const second = recorder.begin(
      { messages: [SYSTEM, USER, ECHO, TOOL], tools: [] },
      'http://llm',
      true,
    )
    second.write(encode(sse({ choices: [{ delta: { content: 'Done' }, finish_reason: 'stop' }] })))
    await second.end(200)
    const review = recorder.begin(
      { messages: [SYSTEM, USER, { role: 'user', content: 'Review the conversation above' }] },
      'http://llm',
      true,
    )
    await review.end(200)

    expect(lines[0]).toMatch(/^#1 start msgs=2 last=user lastUser="Build a webpage" .* vs none$/)
    expect(lines[1]).toBe(
      '#1 done status=200 prompt_n=6758 cache_n=46667 gen=120 finish=tool_calls 1.0s',
    )
    expect(lines[2]).toMatch(
      /vs #1: shares 2\/2 msgs; echo content=same reasoning=same tool_calls=same$/,
    )
    expect(lines[4]).toMatch(/vs #2: shares 2\/4 msgs; history differs from msg 2 \(user\)$/)
    expect(documents[1]).toMatchObject({
      comparedTo: 1,
      sharedMessages: 2,
      request: { messageCount: 4, newMessages: [ECHO, TOOL] },
      renderedPrompt: { sharedChars: 34, divergesBeforePreviousEnd: false },
    })
  })

  it('treats a resent message whose keys were reordered as the same message', async () => {
    const lines: string[] = []
    const recorder = createExchangeRecorder({ log: (line) => lines.push(line) })
    const first = recorder.begin({ messages: [SYSTEM, USER] }, 'http://llm', true)
    first.write(encode(TOOL_REPLY))
    await first.end(200)
    const reordered = { content: USER.content, role: USER.role }
    recorder.begin({ messages: [SYSTEM, reordered, ECHO] }, 'http://llm', true)

    expect(lines[2]).toMatch(/vs #1: shares 2\/2 msgs; echo /)
  })
})

describe('canonicalJson', () => {
  it('sorts object keys at every level and keeps array order', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }, 0] })).toBe('{"a":[{"c":3,"d":2},0],"b":1}')
  })
})

const tok = (...pieces: string[]) => pieces.map((piece, id) => ({ id: id + 100, piece }))

describe('tokenDivergence', () => {
  it('finds the first token where the resent prompt leaves what the server holds', () => {
    const held = [
      { id: 1, piece: 'a' },
      { id: 2, piece: '.' },
      { id: 3, piece: '\n\n' },
    ]
    const resent = [
      { id: 1, piece: 'a' },
      { id: 4, piece: '.\n\n' },
    ]
    expect(tokenDivergence(held, resent, 1)).toMatchObject({
      index: 1,
      inGeneration: 0,
      generatedTokens: 2,
      generated: ['a', '.', '\n\n'],
      retokenized: ['a', '.\n\n'],
    })
  })
})

describe('token comparison', () => {
  it('asks for logprobs and logs where the resent generation tokenizes differently', async () => {
    const lines: string[] = []
    const recorder = createExchangeRecorder({
      log: (line) => lines.push(line),
      dump: {
        write: () => {},
        renderPrompt: async (_root, body) =>
          (body.messages as { content?: string }[]).map((m) => m.content ?? '').join('|'),
        tokenize: async (_root, text) =>
          text.includes('written') ? tok('S', 'U', 'x', 'y', 'w') : tok('S', 'U'),
      },
    })
    expect(recorder.prepare?.({ messages: [] })).toEqual({ messages: [], logprobs: true })

    const first = recorder.begin({ messages: [SYSTEM, USER] }, 'http://llm', true)
    first.write(
      encode(
        sse(
          {
            choices: [
              {
                delta: { content: 'xz' },
                logprobs: {
                  content: [
                    { id: 102, token: 'x' },
                    { id: 999, token: 'z' },
                  ],
                },
                finish_reason: 'stop',
              },
            ],
          },
          { choices: [], timings: { predicted_n: 2 } },
        ),
      ),
    )
    await first.end(200)
    const echo = { role: 'assistant', content: 'xz' }
    const second = recorder.begin(
      { messages: [SYSTEM, USER, echo, { role: 'user', content: 'written' }] },
      'http://llm',
      true,
    )
    await second.end(200)

    expect(lines).toContain(
      '#2 tokens vs #1: diverge at 3 (generated token 1 of 2): held "S" "U" "x" "z" | resent "S" "U" "x" "y" "w"',
    )
  })
})
