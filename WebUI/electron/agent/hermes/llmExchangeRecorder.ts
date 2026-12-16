import { createHash } from 'node:crypto'

type Json = Record<string, unknown>

export type AssembledToolCall = { id?: string; name: string; arguments: string }

/** One token as llama-server reports it: its id, when given, and its text. */
export type Token = { id?: number; piece: string }

export type AssembledResponse = {
  content: string
  reasoning: string
  toolCalls: AssembledToolCall[]
  finishReason?: string
  timings?: Json
  usage?: Json
  /** The generated tokens, when the request asked for `logprobs`. */
  tokens?: Token[]
}

export type ExchangeRecord = {
  write(chunk: Uint8Array): void
  end(status: number): Promise<void>
}

export type ExchangeRecorder = {
  /** One completion request as sent upstream; `serverRoot` is the live llama-server root. */
  begin(body: Json, serverRoot: string, streaming: boolean): ExchangeRecord
  /** The completion body to send instead, e.g. one asking for the generated tokens. */
  prepare?(body: Json): Json
}

export type ExchangeDump = {
  /** Writes one exchange's JSON document under a name that sorts by time. */
  write: (name: string, document: Json) => void
  /** The prompt llama-server renders for a body, or undefined when it cannot say. */
  renderPrompt: (serverRoot: string, body: Json) => Promise<string | undefined>
  /** How llama-server tokenizes a rendered prompt; enables the token comparison. */
  tokenize?: (serverRoot: string, text: string) => Promise<Token[] | undefined>
}

export type ExchangeRecorderDeps = {
  log: (line: string) => void
  dump?: ExchangeDump
  now?: () => Date
}

type Finished = {
  seq: number
  hashes: string[]
  response: AssembledResponse
  prompt?: string
  promptTokens?: Token[]
}

const COMPARE_WINDOW = 8
const PROMPT_CONTEXT_CHARS = 400
const PROMPT_EXCERPT_CHARS = 6_000
const TOKEN_CONTEXT = 8
// Token lists of a long conversation run to hundreds of thousands of objects; only the latest
// requests are ever compared against.
const KEEP_TOKENS_FOR = 2

/** JSON text with object keys sorted at every level, so key order never tells two values apart. */
export function canonicalJson(value: unknown): string {
  return (
    JSON.stringify(value, (_key, v: unknown) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : v,
    ) ?? ''
  )
}

export function shortHash(value: unknown): string {
  return createHash('sha1').update(canonicalJson(value)).digest('hex').slice(0, 8)
}

export function sharedPrefixLength<T>(a: readonly T[], b: readonly T[]): number {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return i
}

export function sharedCharLength(a: string, b: string): number {
  let i = 0
  while (i < a.length && i < b.length && a.charCodeAt(i) === b.charCodeAt(i)) i++
  return i
}

const messagesOf = (body: Json): Json[] =>
  Array.isArray(body.messages) ? (body.messages as Json[]) : []

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part?.text === 'string' ? (part.text as string) : ''))
      .join('')
  }
  return ''
}

function preview(text: string, max = 48): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return JSON.stringify(flat.length > max ? `${flat.slice(0, max)}…` : flat)
}

/** Assembles a chat completion's reply from its SSE stream or single JSON body. */
export function responseAssembler(streaming: boolean) {
  const decoder = new TextDecoder()
  const response: AssembledResponse = { content: '', reasoning: '', toolCalls: [] }
  let pending = ''
  let sawEvent = false

  const applyChoice = (choice: Json) => {
    const delta = (choice.delta ?? choice.message ?? {}) as Json
    if (typeof delta.content === 'string') response.content += delta.content
    const reasoning = delta.reasoning_content ?? delta.reasoning
    if (typeof reasoning === 'string') response.reasoning += reasoning
    for (const call of (delta.tool_calls as Json[] | undefined) ?? []) {
      const index = typeof call.index === 'number' ? call.index : response.toolCalls.length
      const slot = (response.toolCalls[index] ??= { name: '', arguments: '' })
      const fn = (call.function ?? {}) as Json
      if (typeof call.id === 'string') slot.id = call.id
      if (typeof fn.name === 'string') slot.name += fn.name
      if (typeof fn.arguments === 'string') slot.arguments += fn.arguments
    }
    if (typeof choice.finish_reason === 'string') response.finishReason = choice.finish_reason
    const logprobs = (choice.logprobs as Json | undefined)?.content
    if (Array.isArray(logprobs)) {
      for (const entry of logprobs as Json[]) {
        ;(response.tokens ??= []).push({
          ...(typeof entry.id === 'number' ? { id: entry.id } : {}),
          piece: typeof entry.token === 'string' ? entry.token : '',
        })
      }
    }
  }

  const applyEvent = (text: string) => {
    let event: Json
    try {
      event = JSON.parse(text) as Json
    } catch {
      return
    }
    sawEvent = true
    for (const choice of (event.choices as Json[] | undefined) ?? []) applyChoice(choice)
    if (event.timings && typeof event.timings === 'object') response.timings = event.timings as Json
    if (event.usage && typeof event.usage === 'object') response.usage = event.usage as Json
  }

  const scanLines = (final: boolean) => {
    const lines = pending.split(/\r?\n/)
    pending = final ? '' : (lines.pop() ?? '')
    for (const line of lines) {
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data && data !== '[DONE]') applyEvent(data)
    }
  }

  return {
    write(chunk: Uint8Array) {
      pending += decoder.decode(chunk, { stream: true })
      if (streaming) scanLines(false)
    },
    end(): AssembledResponse {
      if (streaming) scanLines(true)
      else if (pending.trim()) applyEvent(pending)
      return sawEvent ? response : { ...response, finishReason: response.finishReason ?? 'none' }
    },
  }
}

/** How the assistant message a request sends back compares with the reply it stands for. */
export function echoCheck(reply: AssembledResponse, sent: Json | undefined): string {
  if (!sent || sent.role !== 'assistant') return 'no assistant echo'
  const sentReasoning = sent.reasoning_content ?? sent.reasoning
  const sentCalls = (sent.tool_calls as Json[] | undefined) ?? []
  const field = (generated: string, echoed: unknown) => {
    if (typeof echoed !== 'string' || echoed === '') return generated === '' ? 'same' : 'absent'
    return echoed === generated ? 'same' : 'differs'
  }
  const calls =
    sentCalls.length !== reply.toolCalls.length
      ? `count ${sentCalls.length}/${reply.toolCalls.length}`
      : reply.toolCalls.every((call, i) => {
            const fn = (sentCalls[i]?.function ?? {}) as Json
            return fn.name === call.name && fn.arguments === call.arguments
          })
        ? 'same'
        : 'differs'
  return [
    `content=${field(reply.content, textOf(sent.content))}`,
    `reasoning=${field(reply.reasoning, sentReasoning)}`,
    `tool_calls=${calls}`,
  ].join(' ')
}

function closest(history: Finished[], hashes: string[]): { prev: Finished; shared: number } | null {
  let best: { prev: Finished; shared: number } | null = null
  for (const prev of history) {
    const shared = sharedPrefixLength(prev.hashes, hashes)
    if (shared > 0 && (!best || shared >= best.shared)) best = { prev, shared }
  }
  return best
}

function promptComparison(prompt: string, prev: Finished | undefined): Json {
  if (!prev?.prompt) return { length: prompt.length, head: prompt.slice(0, PROMPT_EXCERPT_CHARS) }
  const shared = sharedCharLength(prev.prompt, prompt)
  const from = Math.max(0, shared - PROMPT_CONTEXT_CHARS)
  return {
    length: prompt.length,
    comparedTo: prev.seq,
    previousLength: prev.prompt.length,
    sharedChars: shared,
    divergesBeforePreviousEnd: shared < prev.prompt.length,
    contextBefore: prompt.slice(from, shared),
    thisAfter: prompt.slice(shared, shared + PROMPT_EXCERPT_CHARS),
    previousAfter: prev.prompt.slice(shared, shared + PROMPT_EXCERPT_CHARS),
  }
}

const sameToken = (a: Token, b: Token) =>
  a.id !== undefined && b.id !== undefined ? a.id === b.id : a.piece === b.piece

const pieces = (tokens: Token[], from: number, to: number) =>
  tokens.slice(Math.max(0, from), to).map((token) => token.piece)

export type TokenDivergence = {
  /** First position where the new prompt's tokens leave the previous prompt plus its generation. */
  index: number
  /** That position counted from the start of the generation; negative inside the old prompt. */
  inGeneration: number
  generatedTokens: number
  /** Pieces around `index`: what the server holds, and how the resent text tokenizes. */
  generated: string[]
  retokenized: string[]
}

/** Where the resent prompt's tokens first differ from the tokens the server already holds. */
export function tokenDivergence(
  held: Token[],
  resent: Token[],
  generationStart: number,
): TokenDivergence {
  let index = 0
  while (index < held.length && index < resent.length && sameToken(held[index], resent[index])) {
    index++
  }
  return {
    index,
    inGeneration: index - generationStart,
    generatedTokens: held.length - generationStart,
    generated: pieces(held, index - TOKEN_CONTEXT, index + TOKEN_CONTEXT),
    retokenized: pieces(resent, index - TOKEN_CONTEXT, index + TOKEN_CONTEXT),
  }
}

function divergenceSummary(d: TokenDivergence): string {
  if (d.inGeneration >= d.generatedTokens) {
    return `all ${d.generatedTokens} generated tokens match (diverge at ${d.index})`
  }
  const where =
    d.inGeneration < 0
      ? `${-d.inGeneration} tokens before the generation`
      : `generated token ${d.inGeneration} of ${d.generatedTokens}`
  const show = (list: string[]) => list.map((piece) => JSON.stringify(piece)).join(' ')
  return `diverge at ${d.index} (${where}): held ${show(d.generated)} | resent ${show(d.retokenized)}`
}

function timingSummary(response: AssembledResponse): string {
  const t = response.timings ?? {}
  const u = response.usage ?? {}
  const cached =
    t.cache_n ?? (u.prompt_tokens_details as Json | undefined)?.cached_tokens ?? undefined
  const prompt = t.prompt_n ?? u.prompt_tokens
  const generated = t.predicted_n ?? u.completion_tokens
  return `prompt_n=${prompt ?? '?'} cache_n=${cached ?? '?'} gen=${generated ?? '?'} finish=${response.finishReason ?? '?'}`
}

/**
 * Describes every completion the Hermes proxy forwards: what it shares with the closest earlier
 * request, whether the assistant message it sends back matches the reply it stands for, and how
 * much of its prompt llama-server took from cache.
 */
export function createExchangeRecorder(deps: ExchangeRecorderDeps): ExchangeRecorder {
  const now = deps.now ?? (() => new Date())
  const history: Finished[] = []
  let seq = 0

  return {
    prepare: (body) => (deps.dump?.tokenize ? { ...body, logprobs: true } : body),
    begin(body, serverRoot, streaming) {
      const id = ++seq
      const startedAt = now()
      const messages = messagesOf(body)
      const hashes = messages.map(shortHash)
      const match = closest(history, hashes)
      const lastUser = [...messages].reverse().find((m) => m.role === 'user')
      const side = (body.chat_template_kwargs as Json | undefined)?.enable_thinking === false
      const extendsPrev = match !== null && match.shared === match.prev.hashes.length
      const echo = extendsPrev
        ? `echo ${echoCheck(match.prev.response, messages[match.shared])}`
        : match
          ? `history differs from msg ${match.shared} (${messages[match.shared]?.role ?? 'end'})`
          : ''
      deps.log(
        [
          `#${id} start msgs=${messages.length}`,
          `last=${messages.at(-1)?.role ?? '?'}`,
          `lastUser=${lastUser ? preview(textOf(lastUser.content)) : '-'}`,
          `sys=${shortHash(messages[0])} tools=${shortHash(body.tools)}(${Array.isArray(body.tools) ? body.tools.length : 0})`,
          side ? 'thinking=off' : '',
          match
            ? `vs #${match.prev.seq}: shares ${match.shared}/${match.prev.hashes.length} msgs; ${echo}`
            : 'vs none',
        ]
          .filter(Boolean)
          .join(' '),
      )
      const rendered = deps.dump?.renderPrompt(serverRoot, body).catch(() => undefined)
      const tokenize = deps.dump?.tokenize
      const assembler = responseAssembler(streaming)

      return {
        write: (chunk) => assembler.write(chunk),
        async end(status) {
          const response = assembler.end()
          const seconds = ((now().getTime() - startedAt.getTime()) / 1000).toFixed(1)
          deps.log(`#${id} done status=${status} ${timingSummary(response)} ${seconds}s`)
          const prompt = await rendered
          const promptTokens =
            prompt && tokenize
              ? await tokenize(serverRoot, prompt).catch(() => undefined)
              : undefined
          const held = match?.prev
          let divergence: TokenDivergence | undefined
          if (extendsPrev && promptTokens && held?.promptTokens && held.response.tokens?.length) {
            divergence = tokenDivergence(
              [...held.promptTokens, ...held.response.tokens],
              promptTokens,
              held.promptTokens.length,
            )
            const predicted = held.response.timings?.predicted_n
            const partial =
              typeof predicted === 'number' && predicted !== held.response.tokens.length
                ? ` (logprobs gave ${held.response.tokens.length} of ${predicted} generated tokens)`
                : ''
            deps.log(`#${id} tokens vs #${held.seq}: ${divergenceSummary(divergence)}${partial}`)
          }
          history.push({ seq: id, hashes, response, prompt, promptTokens })
          if (history.length > COMPARE_WINDOW) history.shift()
          for (const old of history.slice(0, -KEEP_TOKENS_FOR)) {
            old.promptTokens = undefined
            old.response.tokens = undefined
          }
          if (!deps.dump) return
          const shared = match?.shared ?? 0
          const { messages: _messages, ...settings } = body
          const stamp = startedAt.toISOString().replace(/[:.]/g, '-')
          deps.dump.write(`${stamp}-${String(id).padStart(4, '0')}.json`, {
            seq: id,
            startedAt: startedAt.toISOString(),
            endedAt: now().toISOString(),
            status,
            comparedTo: match?.prev.seq ?? null,
            sharedMessages: shared,
            comparison: echo || null,
            request: {
              ...settings,
              // Schemas only when no earlier request shows them; the log line hashes them each time.
              tools: match ? shortHash(body.tools) : body.tools,
              messageCount: messages.length,
              newMessages: messages.slice(shared),
            },
            response: { ...response, tokens: response.tokens?.length },
            tokenDivergence: divergence ?? null,
            renderedPrompt: prompt ? promptComparison(prompt, match?.prev) : null,
          })
        },
      }
    },
  }
}
