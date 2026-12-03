import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { NOTIFY_CAPABILITY_ID } from '@/types/agentCapabilities'
import { sendNotification } from '../notifier.ts'
import { allowedAttachmentExtensions } from '../notificationAttachments.ts'
import { jsonSchemaParameters, textResult } from '../piCustomTools.ts'
import { loadPi } from '../piRuntime.ts'
import type { AgentCapability, CapabilityHost } from './types.ts'

export const NOTIFY_USER_TOOL = 'notify_user'

const NOTIFY_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    message: { type: 'string', description: 'Plain text to send. Keep it short.' },
    attachments: {
      type: 'array',
      items: { type: 'string' },
      description:
        'Workspace-relative paths of files to send with the message, in order; the message ' +
        'captions the first; a 3D model arrives as a picture plus the file. ' +
        `Allowed: ${allowedAttachmentExtensions()}.`,
    },
  },
  required: ['message'],
}

async function buildNotifyTools(host: CapabilityHost): Promise<ToolDefinition[]> {
  const pi = await loadPi()
  return [
    pi.defineTool({
      name: NOTIFY_USER_TOOL,
      label: NOTIFY_USER_TOOL,
      description:
        'Send a short notification to every Channel the user has set up (Telegram, Slack or LAN ' +
        'chat), which reaches them away from AI Playground. The user can answer it; an answer ' +
        'arrives in this session as their next message. ' +
        'Call it whenever the user asks to be notified, pinged, messaged, alerted or told about ' +
        'something ("let me know when it is done", "notify me if it fails"), even without naming ' +
        'a device or channel; whenever they ask to have something sent, shared or forwarded to ' +
        'them on a Channel, Telegram, Slack or their phone ("send me the picture via channel"); ' +
        'and when a Step says so. Do not notify the user unasked. ' +
        'To show the user a file (an image, video, speech clip, 3D model, document or any other ' +
        `file you made), pass it in \`attachments\` (${allowedAttachmentExtensions()}); for a ` +
        '3D model the user receives a picture of it plus the file. Files are not sent with a ' +
        'notification unless attached, and the user cannot open a workspace path, so attach ' +
        'the file instead of naming its location.',
      promptSnippet:
        'Notify the user or send them files on their Channels (Telegram, Slack, LAN chat)',
      promptGuidelines: [
        'When the user asks to be notified, pinged, messaged or told when something happens, ' +
          'call notify_user once it happens; a reply in this chat does not count as notifying them',
        'When the user asks to have a file sent to them on a Channel, call notify_user with it ' +
          'in attachments; a workspace path in this chat does not reach them',
      ],
      parameters: jsonSchemaParameters(NOTIFY_SCHEMA),
      execute: async (_toolCallId, params) => {
        const { message, attachments } = params as { message: string; attachments?: string[] }
        const delivery = await sendNotification(message, {
          sessionId: host.sessionId,
          ...(attachments?.length ? { attachments: { files: host, paths: attachments } } : {}),
        })
        if (!delivery.delivered) return textResult(`not delivered: ${delivery.reason}`)
        return textResult(
          delivery.fileNotSentReason
            ? `delivered (file not sent: ${delivery.fileNotSentReason})`
            : 'delivered',
        )
      },
    }) as ToolDefinition,
  ]
}

// No `unavailableReason`: Channels and reachability can change mid-session, so delivery is
// checked at call time and the tool always exists.
export const notifyCapability: AgentCapability = {
  id: NOTIFY_CAPABILITY_ID,
  label: 'Channel notifications',
  summary:
    'Sends the user messages and files (images, videos, audio, 3D models, documents) on their ' +
    'Channels: Telegram, Slack or LAN chat. Activate it whenever the user asks to be notified, ' +
    'pinged or told when something happens, or to have something sent to them on a Channel or ' +
    'their phone.',
  buildTools: buildNotifyTools,
  requestable: true,
  lazyEligible: true,
}
