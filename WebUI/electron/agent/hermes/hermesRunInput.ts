import { documentsLine } from '../sessionDocuments.ts'
import {
  attachmentsSeenBy,
  withAttachmentReferences,
  type AttachmentsFolder,
} from '../workspaceAttachments.ts'

/**
 * The `input` of a Hermes run. Hermes has no sandbox, so a Session's `@/attachments/…` has to
 * name their real folder, and — as on a Pi turn — the Session's documents ride on the message.
 */
export function hermesRunInput(
  prompt: string,
  attachments: AttachmentsFolder,
  documentSearch: boolean,
): string {
  const seen = attachmentsSeenBy(attachments, true)
  return [withAttachmentReferences(prompt, seen), documentSearch ? documentsLine(seen) : '']
    .filter(Boolean)
    .join('\n\n')
}
