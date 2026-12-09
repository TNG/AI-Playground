import type { ExtensionFactory } from '@earendil-works/pi-coding-agent'
import { withDocumentContext, type DocumentContext } from '../rag/documentContext.ts'

// ── A turn's document context ────────────────────────────────────────────────
//
// The passages a prompt matched go into the system prompt of every request the
// turn makes, and into none of the session's own records. Pi diffs a changed
// system prompt into a mid-conversation message further down the request, which
// would move Phison KM's merged group off the front, where its warmup put it in
// the KV cache. Writing it into the request body keeps that prefix byte-identical.

type ChatMessage = { role?: unknown; content?: unknown }

function isInstruction(message: ChatMessage | undefined): boolean {
  return (
    (message?.role === 'system' || message?.role === 'developer') &&
    typeof message.content === 'string'
  )
}

export function createDocumentContextExtension(
  getContext: () => DocumentContext | null,
): ExtensionFactory {
  return (pi) => {
    pi.on('before_provider_request', (event) => {
      const context = getContext()
      const payload = event.payload as { messages?: ChatMessage[] } | null
      if (!context || !payload || !Array.isArray(payload.messages)) return
      const [first, ...rest] = payload.messages
      const messages = isInstruction(first)
        ? [{ ...first, content: withDocumentContext(first!.content as string, context) }, ...rest]
        : [{ role: 'system', content: withDocumentContext('', context) }, ...payload.messages]
      return { ...payload, messages }
    })
  }
}
