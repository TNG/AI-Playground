import type { ExtensionFactory } from '@earendil-works/pi-coding-agent'
import type { DocumentContext } from '../rag/documentContext.ts'
import { augmentSystemPrompt } from '@/lib/ragSources'

// ── A turn's document context ────────────────────────────────────────────────
//
// The passages a prompt matched go into the system prompt of every request the
// turn makes, and into none of the session's own records. Pi diffs a changed
// system prompt into a mid-conversation message further down the request, which
// would move Phison KM's merged group off the front, where its warmup put it in
// the KV cache. Writing it into the request body keeps that prefix byte-identical.
//
// A KM turn offers no tools, as aiDAPTIV did before it ran on Pi: templates render the
// tool list ahead of the system text (Qwen3.5) or flag its presence in a header
// (gpt-oss), and the warmup, run when a document is uploaded, cannot know a turn's tools.

type ChatMessage = { role?: unknown; content?: unknown }

function isInstruction(
  message: ChatMessage | undefined,
): message is { role: string; content: string } {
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
      const payload = event.payload as
        ({ messages?: ChatMessage[] } & Record<string, unknown>) | null
      if (!context || !payload || !Array.isArray(payload.messages)) return
      // Under KM the context leads the prompt, the prefix its warmup cached; otherwise it trails.
      const withContext = (prompt: string) =>
        augmentSystemPrompt(prompt, context.pageContents, context.useGroupRetrieval)
      const [first, ...rest] = payload.messages
      const messages = isInstruction(first)
        ? [{ ...first, content: withContext(first.content) }, ...rest]
        : [{ role: 'system', content: withContext('') }, ...payload.messages]
      if (!context.useGroupRetrieval) return { ...payload, messages }
      const {
        tools: _tools,
        tool_choice: _choice,
        parallel_tool_calls: _parallel,
        ...body
      } = payload
      return { ...body, messages }
    })
  }
}
