type Json = Record<string, unknown>

const MAX_REMEMBERED_BYTES = 16 * 1024 * 1024

export type ToolCallArgumentMemory = {
  /** Reads one completion's reply and remembers each tool call's arguments as generated. */
  watch(streaming: boolean): { write(chunk: Uint8Array): void; end(): void }
  /** The body with every re-serialized argument string swapped back for the generated one. */
  restore(body: Json): Json
}

/** JSON text with object keys sorted at every level, so key order never tells two values apart. */
function canonicalJson(value: unknown): string {
  return (
    JSON.stringify(value, (_key, v: unknown) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : v,
    ) ?? ''
  )
}

function sameJson(a: string, b: string): boolean {
  try {
    return canonicalJson(JSON.parse(a)) === canonicalJson(JSON.parse(b))
  } catch {
    return false
  }
}

type CollectedCall = { id?: string; arguments: string }

/** The tool calls of one completion body, streamed (SSE deltas) or a single JSON object. */
function toolCallCollector(streaming: boolean) {
  const decoder = new TextDecoder()
  const calls: CollectedCall[] = []
  let pending = ''

  const applyEvent = (text: string) => {
    let event: Json
    try {
      event = JSON.parse(text) as Json
    } catch {
      return
    }
    for (const choice of (event.choices as Json[] | undefined) ?? []) {
      const delta = (choice.delta ?? choice.message ?? {}) as Json
      for (const call of (delta.tool_calls as Json[] | undefined) ?? []) {
        const index = typeof call.index === 'number' ? call.index : calls.length
        const collected = (calls[index] ??= { arguments: '' })
        const fn = (call.function ?? {}) as Json
        if (typeof call.id === 'string') collected.id = call.id
        if (typeof fn.arguments === 'string') collected.arguments += fn.arguments
      }
    }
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
    end(): CollectedCall[] {
      pending += decoder.decode()
      if (streaming) scanLines(true)
      else if (pending.trim()) applyEvent(pending)
      return calls.filter(Boolean)
    },
  }
}

/**
 * Hermes re-sorts tool-call argument keys before resending history, so the chat template renders
 * the parameters in another order than the model wrote them and llama-server re-reads every
 * generated token from there. Only strings that parse to the same JSON are swapped back.
 */
export function createToolCallArgumentMemory(
  maxBytes = MAX_REMEMBERED_BYTES,
): ToolCallArgumentMemory {
  const generated = new Map<string, string>()
  let bytes = 0

  const remember = (id: string, args: string) => {
    const previous = generated.get(id)
    if (previous !== undefined) {
      bytes -= previous.length
      generated.delete(id)
    }
    generated.set(id, args)
    bytes += args.length
    for (const [oldest, value] of generated) {
      if (bytes <= maxBytes || generated.size <= 1) break
      generated.delete(oldest)
      bytes -= value.length
    }
  }

  const restoreCall = (call: Json): Json => {
    const fn = call.function as Json | undefined
    if (typeof call.id !== 'string' || typeof fn?.arguments !== 'string') return call
    const original = generated.get(call.id)
    if (original === undefined) return call
    // Re-inserting keeps the calls still in the conversation the last to be evicted.
    remember(call.id, original)
    if (original === fn.arguments || !sameJson(original, fn.arguments)) return call
    return { ...call, function: { ...fn, arguments: original } }
  }

  return {
    watch(streaming) {
      const collector = toolCallCollector(streaming)
      return {
        write: (chunk) => collector.write(chunk),
        end() {
          for (const call of collector.end()) {
            if (call.id && call.arguments) remember(call.id, call.arguments)
          }
        },
      }
    },
    restore(body) {
      if (!Array.isArray(body.messages) || generated.size === 0) return body
      let changed = false
      const messages = (body.messages as Json[]).map((message) => {
        if (!Array.isArray(message?.tool_calls)) return message
        const calls = (message.tool_calls as Json[]).map(restoreCall)
        if (calls.every((call, i) => call === (message.tool_calls as Json[])[i])) return message
        changed = true
        return { ...message, tool_calls: calls }
      })
      return changed ? { ...body, messages } : body
    },
  }
}
