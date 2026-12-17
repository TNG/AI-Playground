import { createHash } from 'node:crypto'

type Json = Record<string, unknown>

export type AssembledToolCall = { id?: string; name: string; arguments: string }

/** One token as llama-server's `/tokenize` reports it. */
export type Token = { id?: number; piece: string }

/** What `/slots` says one slot last generated, as raw model text. */
export type SlotGeneration = { generated: string; decoded?: number }

export type AssembledResponse = {
  content: string
  reasoning: string
  toolCalls: AssembledToolCall[]
  finishReason?: string
  timings?: Json
  usage?: Json
}

export type ExchangeRecord = {
  write(chunk: Uint8Array): void
  /** Runs before the reply's last bytes go out, while the server's slot still holds this reply. */
  beforeClose?(): Promise<void>
  end(status: number): Promise<void>
}

export type ExchangeRecorder = {
  /** One completion request as sent upstream; `serverRoot` is the live llama-server root. */
  begin(body: Json, serverRoot: string, streaming: boolean): ExchangeRecord
}

export type ExchangeDump = {
  /** Writes one exchange's JSON document under a name that sorts by time. */
  write: (name: string, document: Json) => void
  /** The prompt llama-server renders for a body, or undefined when it cannot say. */
  renderPrompt: (serverRoot: string, body: Json) => Promise<string | undefined>
  /** How llama-server tokenizes a rendered prompt. */
  tokenize?: (serverRoot: string, text: string) => Promise<Token[] | undefined>
  /** Each slot's last raw generation, from `/slots`. */
  slotGenerations?: (serverRoot: string) => Promise<SlotGeneration[] | undefined>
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
  promptTokenCount?: number
  /** The raw text the model generated, tool-call markup included. */
  generatedText?: string
}

const COMPARE_WINDOW = 8
const PROMPT_CONTEXT_CHARS = 400
const PROMPT_EXCERPT_CHARS = 6_000
const TEXT_CONTEXT_CHARS = 80
const RESENT_TOKENS_MAX = 20_000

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

/** The slot that produced a reply: the one that decoded as many tokens, else the only one. */
export function pickGeneration(slots: SlotGeneration[], decoded: unknown): string | undefined {
  const withText = slots.filter((slot) => slot.generated !== '')
  const exact = withText.filter((slot) => slot.decoded === decoded)
  if (exact.length === 1) return exact[0].generated
  return withText.length === 1 ? withText[0].generated : undefined
}

export type GenerationCheck = {
  generatedChars: number
  /** How far the resent prompt repeats the raw generation, counted from the previous prompt's end. */
  sharedChars: number
  identical: boolean
  generatedAround?: string
  resentAround?: string
}

/** Whether the resent prompt repeats, character for character, what the model generated. */
export function generationCheck(generated: string, resentAfterPrompt: string): GenerationCheck {
  const shared = sharedCharLength(generated, resentAfterPrompt)
  if (shared >= generated.length) {
    return { generatedChars: generated.length, sharedChars: shared, identical: true }
  }
  const from = Math.max(0, shared - TEXT_CONTEXT_CHARS)
  return {
    generatedChars: generated.length,
    sharedChars: shared,
    identical: false,
    generatedAround: generated.slice(from, shared + TEXT_CONTEXT_CHARS),
    resentAround: resentAfterPrompt.slice(from, shared + TEXT_CONTEXT_CHARS),
  }
}

function checkSummary(check: GenerationCheck): string {
  if (check.identical) {
    return `resent text repeats all ${check.generatedChars} generated chars; a re-read here is tokenization`
  }
  return [
    `resent text leaves the generation at char ${check.sharedChars} of ${check.generatedChars}:`,
    `generated ${JSON.stringify(check.generatedAround)}`,
    `| resent ${JSON.stringify(check.resentAround)}`,
  ].join(' ')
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

/** Time llama-server spent neither reading nor generating: mostly waiting for a busy slot. */
function queuedNote(response: AssembledResponse, seconds: number): string {
  const t = response.timings ?? {}
  if (typeof t.prompt_ms !== 'number' || typeof t.predicted_ms !== 'number') return ''
  return ` queued≈${Math.max(0, seconds - (t.prompt_ms + t.predicted_ms) / 1000).toFixed(1)}s`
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
          typeof body.id_slot === 'number' ? `slot=${body.id_slot}` : '',
          match
            ? `vs #${match.prev.seq}: shares ${match.shared}/${match.prev.hashes.length} msgs; ${echo}`
            : 'vs none',
        ]
          .filter(Boolean)
          .join(' '),
      )
      const rendered = deps.dump?.renderPrompt(serverRoot, body).catch(() => undefined)
      const dump = deps.dump
      const assembler = responseAssembler(streaming)
      let assembled: AssembledResponse | undefined
      const finish = () => (assembled ??= assembler.end())
      let generatedText: string | undefined
      const readSlots = dump?.slotGenerations

      return {
        write: (chunk) => assembler.write(chunk),
        ...(readSlots && {
          async beforeClose() {
            const slots = await readSlots(serverRoot).catch(() => undefined)
            generatedText = slots && pickGeneration(slots, finish().timings?.predicted_n)
          },
        }),
        async end(status) {
          const response = finish()
          const seconds = (now().getTime() - startedAt.getTime()) / 1000
          deps.log(
            `#${id} done status=${status} ${timingSummary(response)} ${seconds.toFixed(1)}s${queuedNote(response, seconds)}`,
          )
          const prompt = await rendered
          const tokens =
            prompt && dump?.tokenize
              ? await dump.tokenize(serverRoot, prompt).catch(() => undefined)
              : undefined
          const held = match?.prev
          let check: GenerationCheck | undefined
          let resentTokens: Json | undefined
          if (
            extendsPrev &&
            prompt &&
            held?.prompt &&
            held.generatedText &&
            prompt.startsWith(held.prompt)
          ) {
            check = generationCheck(held.generatedText, prompt.slice(held.prompt.length))
            deps.log(`#${id} text vs #${held.seq}: ${checkSummary(check)}`)
            if (check.identical && tokens && held.promptTokenCount !== undefined) {
              const from = held.promptTokenCount
              const decoded = held.response.timings?.predicted_n
              const count = Math.min(
                RESENT_TOKENS_MAX,
                (typeof decoded === 'number' ? decoded : RESENT_TOKENS_MAX) + 64,
              )
              const region = tokens.slice(from, from + count)
              resentTokens = {
                from,
                ids: region.map((token) => token.id ?? null),
                pieces: region.map((token) => token.piece),
              }
            }
          }
          history.push({
            seq: id,
            hashes,
            response,
            prompt,
            promptTokenCount: tokens?.length,
            generatedText,
          })
          if (history.length > COMPARE_WINDOW) history.shift()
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
            response,
            generatedText: generatedText ?? null,
            generationCheck: check ?? null,
            // From the previous prompt's end, to look up the position llama-server logs as its LCP.
            resentTokens: resentTokens ?? null,
            renderedPrompt: prompt ? promptComparison(prompt, match?.prev) : null,
          })
        },
      }
    },
  }
}
