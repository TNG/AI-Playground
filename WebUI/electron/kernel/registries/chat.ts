import type { ChatInvokeName, InvokeHandlerMap } from '../ipcRegistries'
import type { handleChatAnswer } from '../../chat/chatAsk'

/** The ask seam the chat handler closes over. */
export type ChatDeps = {
  handleChatAnswer: typeof handleChatAnswer
}

export function buildChatRegistry(deps: ChatDeps) {
  // A main-side tool that needs the window asks over `chat:ask`; the answer comes back here.
  return {
    'chat:answer': (_event, payload) => {
      deps.handleChatAnswer(payload)
    },
  } satisfies InvokeHandlerMap<ChatInvokeName>
}
