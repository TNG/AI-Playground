import { emitSessionChanged } from '../kernel/kernelBus'
import { mutateSession, sessionDocumentOf } from './sessions'
import { afterTurn } from './sessionTitle'
import {
  asChatTranscriptMessage as asChatMessage,
  chatTranscriptOf,
  type ChatTranscriptMessage,
} from '@/lib/sessionChat'
import type { SessionDocument } from '@/types/sessionIpc'

export type { ChatTranscriptMessage }

function tagged(
  message: ChatTranscriptMessage,
  stored: ChatTranscriptMessage | undefined,
): ChatTranscriptMessage {
  const update = message.metadata?.sessionUpdate ?? stored?.metadata?.sessionUpdate
  return {
    ...message,
    metadata: { ...message.metadata, chatTurn: true, ...(update ? { sessionUpdate: update } : {}) },
  }
}

/**
 * Makes `messages` the timeline's chat transcript: chat messages it no longer
 * holds drop out, the rest are replaced where they stand, and a new reply lands
 * right after the prompt it answers (a regenerate), anything else at the end.
 */
export function mergeChatTranscript(
  timeline: readonly unknown[],
  messages: ChatTranscriptMessage[],
): unknown[] {
  const stored = new Map(chatTranscriptOf(timeline).map((message) => [message.id, message]))
  const incoming = new Map(
    messages.map((message) => [message.id, tagged(message, stored.get(message.id))]),
  )
  const next: unknown[] = []
  for (const value of timeline) {
    const message = asChatMessage(value)
    if (!message) next.push(value)
    else if (incoming.has(message.id)) next.push(incoming.get(message.id))
  }
  messages.forEach((message, index) => {
    if (stored.has(message.id)) return
    const previous = messages[index - 1]
    const at =
      previous?.role === 'user'
        ? next.findIndex((value) => (value as { id?: string } | null)?.id === previous.id)
        : -1
    if (at >= 0) next.splice(at + 1, 0, incoming.get(message.id))
    else next.push(incoming.get(message.id))
  })
  return next
}

/** Saves the Session's chat transcript, titling the Session from a settled turn's prompt. */
export async function saveChatTranscript(
  sessionId: string,
  messages: ChatTranscriptMessage[],
  settled?: { preset: string; prompt: string },
): Promise<SessionDocument> {
  const file = await mutateSession(sessionId, (current) => ({
    ...current,
    timeline: mergeChatTranscript(current.timeline, messages),
    ...(settled
      ? {
          ...afterTurn(current, { kind: 'chat', ...settled }),
          updatedAt: Math.max(Date.now(), current.updatedAt),
        }
      : {}),
  }))
  const document = sessionDocumentOf(file)
  emitSessionChanged(document)
  return document
}

export function textOfMessage(message: ChatTranscriptMessage | undefined): string {
  return ((message?.parts ?? []) as Array<{ type?: string; text?: string }>)
    .flatMap((part) => (part.type === 'text' && part.text ? [part.text] : []))
    .join('\n\n')
}
