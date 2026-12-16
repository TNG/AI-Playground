import { canonicalJson, responseAssembler } from './llmExchangeRecorder.ts'

type Json = Record<string, unknown>

const MAX_REMEMBERED_BYTES = 16 * 1024 * 1024

export type ToolCallArgumentMemory = {
  /** Reads one completion's reply and remembers each tool call's arguments as generated. */
  watch(streaming: boolean): { write(chunk: Uint8Array): void; end(): void }
  /** The body with every re-serialized argument string swapped back for the generated one. */
  restore(body: Json): Json
}

function sameJson(a: string, b: string): boolean {
  try {
    return canonicalJson(JSON.parse(a)) === canonicalJson(JSON.parse(b))
  } catch {
    return false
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
      const assembler = responseAssembler(streaming)
      return {
        write: (chunk) => assembler.write(chunk),
        end() {
          for (const call of assembler.end().toolCalls) {
            if (call?.id && call.arguments) remember(call.id, call.arguments)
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
