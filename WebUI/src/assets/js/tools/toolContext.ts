import { z } from 'zod'

// The conversation a chat-engine tool call belonged to, typed on each tool through
// `contextSchema`; kept so the tool parts of saved chat turns keep their types.
export const ToolConversationContextSchema = z.object({
  conversationKey: z.string().optional(),
})

export type ToolConversationContext = z.infer<typeof ToolConversationContextSchema>
