import path from 'node:path'
import { documentsLine } from '../sessionDocuments.ts'
import {
  attachmentsSeenBy,
  SANDBOX_ATTACHMENTS_DIR,
  withAttachmentReferences,
  type AttachmentsFolder,
} from '../workspaceAttachments.ts'

/**
 * The `input` of a Hermes run. On the host a Session's `@/attachments/…` has to name their real
 * folder; in the tool container, where they are mounted (`attachmentsMount`). As on a Pi turn,
 * the Session's documents ride on the message.
 */
export function hermesRunInput(
  prompt: string,
  attachments: AttachmentsFolder,
  documentSearch: boolean,
  attachmentsMount?: string,
): string {
  const seen =
    attachmentsMount && attachments.reference === SANDBOX_ATTACHMENTS_DIR
      ? { dir: attachments.dir, reference: attachmentsMount }
      : attachmentsSeenBy(attachments, !attachmentsMount)
  const input = [withAttachmentReferences(prompt, seen), documentSearch ? documentsLine(seen) : '']
    .filter(Boolean)
    .join('\n\n')
  return attachmentsMount ? input : nativeSeparators(input, seen, attachments)
}

/**
 * Windows paths with backslashes: models copy `C:/…` as `/C:/…`, which Hermes' file and image
 * tools resolve to a path that does not exist. Attachments sit flat in their folder, so only the
 * folder prefix changes.
 */
function nativeSeparators(
  input: string,
  seen: AttachmentsFolder,
  stored: AttachmentsFolder,
): string {
  if (path.sep === '/' || seen.reference === stored.reference) return input
  return input.split(`${seen.reference}/`).join(`${path.resolve(stored.dir)}${path.sep}`)
}
