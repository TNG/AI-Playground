import fs from 'node:fs'
import type { AgentSession, SessionEntry, SessionManager } from '@earendil-works/pi-coding-agent'
import { loadPi } from './piRuntime.ts'
import { piSessionDir, readSessionStore } from './piSessionStore.ts'
import { active, agentTurns } from './piAgentState.ts'
import { removeTimelineMessages, removeTimelineMessagesOfTurn } from '../session/sessionTimeline.ts'
import { removeHistoryEntries } from '../session/sessionHistory.ts'
import { sessionDocumentOf } from '../session/sessions.ts'
import { readSessionFile } from '../persist/sessionFiles.ts'
import {
  readAgentSessionRecord,
  readAgentSessionSessionRef,
  removeAgentSessionMessagesOfTurn,
} from '../persist/agentSessionFiles.ts'
import { emitSessionChanged } from '../kernel/kernelBus.ts'
import { deleteTurnJournal, restoreTurnJournal, turnJournalHostShell } from './workspaceJournal.ts'
import { appLoggerInstance } from '../observability/logger.ts'
import { HARNESS_TURN_REFUSALS, type DeleteAgentTurnsRequest } from '@/types/agentIpc'

const logger = appLoggerInstance
const LOG_SOURCE = 'harnessTurns'

/** Opens each turn in the Harness Session; it is not model context, so the KV cache is kept. */
export const HARNESS_TURN_ENTRY = 'aipg-turn'

export function markHarnessTurn(session: AgentSession, turnId: string): void {
  session.sessionManager.appendCustomEntry(HARNESS_TURN_ENTRY, { turnId })
}

function turnMarkerId(entry: SessionEntry): string | undefined {
  if (entry.type !== 'custom' || entry.customType !== HARNESS_TURN_ENTRY) return undefined
  const turnId = (entry.data as { turnId?: unknown } | undefined)?.turnId
  return typeof turnId === 'string' ? turnId : ''
}

function reachesModel(entry: SessionEntry): boolean {
  if (entry.type === 'custom_message') return true
  return (
    entry.type === 'message' &&
    (entry.message.role === 'user' ||
      entry.message.role === 'assistant' ||
      entry.message.role === 'toolResult')
  )
}

/** Pi entries are append-only, so a turn is dropped with one context edit per entry. */
function omitHarnessTurns(manager: SessionManager, turnIds: ReadonlySet<string>): boolean {
  let inTurn = false
  const omit: string[] = []
  for (const entry of manager.getBranch()) {
    const marker = turnMarkerId(entry)
    if (marker !== undefined) inTurn = turnIds.has(marker)
    else if (inTurn && reachesModel(entry)) omit.push(entry.id)
  }
  for (const id of omit) manager.appendContextEdit(id, null)
  return omit.length > 0
}

/** The markers of a branch's live turns, in the order the turns ran. */
function harnessTurnMarkers(manager: SessionManager): string[] {
  return liveTurnMarkers(manager).ids
}

/** Live-turn markers with index; a marker outlives the delete that nulls its turn's entries. */
function liveTurnMarkers(manager: SessionManager): { at: number[]; ids: string[] } {
  const branch = manager.getBranch()
  const nulled = new Set(
    branch.flatMap((entry) =>
      entry.type === 'context_edit' && entry.replacement === null ? [entry.targetId] : [],
    ),
  )
  const at: number[] = []
  const ids: string[] = []
  let pending: { index: number; id: string } | undefined
  let live = false
  const flush = () => {
    if (pending && live && pending.id !== '') {
      at.push(pending.index)
      ids.push(pending.id)
    }
  }
  branch.forEach((entry, index) => {
    const marker = turnMarkerId(entry)
    if (marker !== undefined) {
      flush()
      pending = { index, id: marker }
      live = false
    } else if (pending && reachesModel(entry) && !nulled.has(entry.id)) {
      live = true
    }
  })
  flush()
  return { at, ids }
}

/**
 * Delete joins Regenerate and Edit on the trailing turns only: rolling back an
 * earlier one would put the workspace back under the work built on top of it.
 * The requested turns must therefore be the session's newest; they come back
 * here in the order they ran.
 */
function trailingTurns(markers: string[], turnIds: ReadonlySet<string>): string[] {
  const trailing = markers.slice(-turnIds.size)
  if (trailing.length !== turnIds.size || trailing.some((id) => !turnIds.has(id))) {
    throw new Error(HARNESS_TURN_REFUSALS.notLatest)
  }
  return trailing
}

/** A turn that ran with the host shell cannot be rolled back, so deleting it is refused. */
function assertTurnsNotHostShell(sessionId: string, turnIds: ReadonlySet<string>): void {
  for (const turnId of turnIds) {
    if (turnJournalHostShell(sessionId, turnId)) throw new Error(HARNESS_TURN_REFUSALS.hostShell)
  }
}

type PromptImages = NonNullable<NonNullable<Parameters<AgentSession['prompt']>[1]>['images']>

/** The user message a rewound turn opened with, exactly as the model was sent it. */
export type RewoundPrompt = { text: string; images: PromptImages }

/** Moves the leaf to just before the latest live turn, leaving the history ahead untouched. */
export function rewindHarnessTurn(session: AgentSession, turnId: string): RewoundPrompt {
  const branch = session.sessionManager.getBranch()
  const at = liveTurnMarkers(session.sessionManager).at.at(-1)
  if (at === undefined || turnMarkerId(branch[at]) !== turnId) {
    throw new Error(HARNESS_TURN_REFUSALS.notLatest)
  }
  const opening = branch
    .slice(at + 1)
    .find((entry) => entry.type === 'message' && entry.message.role === 'user')
  if (opening?.type !== 'message' || opening.message.role !== 'user') {
    throw new Error(HARNESS_TURN_REFUSALS.noPrompt)
  }
  const { content } = opening.message
  const parts = typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content
  const text = parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('')
  const images = parts.filter((part) => part.type === 'image')
  const parentId = branch[at].parentId
  if (parentId) session.sessionManager.branch(parentId)
  else session.sessionManager.resetLeaf()
  session.refreshContext()
  return { text, images }
}

type ClaimedTurnMessage = {
  metadata?: {
    harnessTurnId?: unknown
    harness?: unknown
    agentTurn?: { harnessSessionId?: unknown } | undefined
  }
}

/** The harness turns a saved message list still shows answers of. */
function claimedTurnIds(
  messages: readonly unknown[],
  harnessSessionId: string,
  scoped: boolean,
): Set<string> {
  const ids = new Set<string>()
  for (const message of messages) {
    const metadata = (message as ClaimedTurnMessage | null)?.metadata
    if (typeof metadata?.harnessTurnId !== 'string') continue
    if (metadata.harness === 'hermes') continue
    if (scoped && metadata.agentTurn?.harnessSessionId !== harnessSessionId) continue
    ids.add(metadata.harnessTurnId)
  }
  return ids
}

/**
 * After an unclean shutdown mid-regenerate, the saved record and timeline can
 * still show a turn the harness branch no longer contains: the rewind is
 * durable at turn start, while dropping the replaced turn's answers ran in the
 * turn's finally. Take what the view still claims of turns that are not live
 * on the reopened branch back out, so Regenerate is never offered on a turn
 * that cannot be rewound. Only a branch the pointer itself resumed counts: a
 * freshly minted session file shares no turns with the saved record.
 */
export async function reconcileHarnessSessionRecord(
  sessionId: string,
  sessionFilePath: string | undefined,
  manager: SessionManager,
): Promise<void> {
  try {
    const pointerPath = readSessionStore()[sessionId]?.sessionFilePath
    if (!sessionFilePath || pointerPath !== sessionFilePath) return
    const live = new Set(harnessTurnMarkers(manager))
    const sessionRef = await readAgentSessionSessionRef(sessionId)
    const claimed = new Set<string>()
    let timelineBefore: number | undefined
    if (sessionRef) {
      const read = await readSessionFile(sessionRef)
      if (read.status === 'ok') {
        timelineBefore = read.file.timeline.length
        for (const id of claimedTurnIds(read.file.timeline, sessionId, true)) claimed.add(id)
      }
    }
    const record = await readAgentSessionRecord(sessionId)
    if (record) {
      for (const id of claimedTurnIds(record.messages, sessionId, false)) claimed.add(id)
    }
    const stale = [...claimed].filter((id) => !live.has(id))
    if (stale.length === 0) return
    logger.warn(`taking stale harness turns ${stale.join(', ')} out of the saved view`, LOG_SOURCE)
    for (const turnId of [...stale].reverse()) {
      // A host-shell turn's workspace cannot be rolled back.
      if (turnJournalHostShell(sessionId, turnId)) continue
      try {
        const report = await restoreTurnJournal(sessionId, turnId)
        deleteTurnJournal(sessionId, turnId)
        if (report?.unrestorable.length) {
          logger.warn(
            `journal restore of ${turnId} could not put back: ${report.unrestorable.join(', ')}`,
            LOG_SOURCE,
          )
        }
      } catch (error) {
        logger.warn(`journal restore of ${turnId} failed; journal kept: ${error}`, LOG_SOURCE)
      }
    }
    for (const turnId of stale) {
      await removeAgentSessionMessagesOfTurn(sessionId, turnId)
    }
    if (sessionRef) {
      await removeHistoryEntries(sessionRef, sessionId, new Set(stale))
      let timelineAfter: readonly unknown[] | undefined
      for (const turnId of stale) {
        timelineAfter = await removeTimelineMessagesOfTurn(sessionRef, sessionId, turnId)
      }
      if (timelineBefore !== undefined && timelineAfter?.length !== timelineBefore) {
        const read = await readSessionFile(sessionRef)
        if (read.status === 'ok') emitSessionChanged(sessionDocumentOf(read.file))
      }
    }
  } catch (error) {
    logger.warn(`harness session reconcile failed (${sessionId}): ${error}`, LOG_SOURCE)
  }
}

/** How a delete left the workspace behind: paths that could not be put back. */
export type DeleteAgentTurnsResult = { unrestorable: string[] }

/** Deletes turns from a Harness Session and their messages from the Session's timeline. */
export async function deleteAgentTurns(
  request: DeleteAgentTurnsRequest,
): Promise<DeleteAgentTurnsResult> {
  const { harnessSessionId, sessionRef } = request
  if (agentTurns.has(harnessSessionId)) throw new Error(HARNESS_TURN_REFUSALS.running)
  const turnIds = new Set(request.turnIds)
  const unrestorable: string[] = []
  // Turns still on the branch after the deleted ones go: their workspaces are
  // restored too, newest first, so each restore undoes the turn on top of it.
  let trailing: string[] = []
  if (turnIds.size > 0) {
    const liveSession = active?.sessionId === harnessSessionId ? active.session : undefined
    let manager: SessionManager | undefined
    if (liveSession) {
      manager = liveSession.sessionManager
    } else {
      const file = readSessionStore()[harnessSessionId]?.sessionFilePath
      if (file && fs.existsSync(file)) {
        const pi = await loadPi()
        manager = pi.SessionManager.open(file, piSessionDir())
        await reconcileHarnessSessionRecord(harnessSessionId, file, manager)
      }
    }
    if (manager) {
      trailing = trailingTurns(harnessTurnMarkers(manager), turnIds)
      assertTurnsNotHostShell(harnessSessionId, turnIds)
      // The journal restore can fail on a locked path, so it runs before anything commits.
      for (const turnId of [...trailing].reverse()) {
        const report = await restoreTurnJournal(harnessSessionId, turnId).catch(
          (error: unknown) => {
            throw new Error(
              `could not restore the workspace of turn ${turnId}: ` +
                `${error instanceof Error ? error.message : String(error)}`,
            )
          },
        )
        if (report?.unrestorable.length) {
          unrestorable.push(...report.unrestorable)
          logger.warn(
            `journal restore of ${turnId} could not put back: ${report.unrestorable.join(', ')}`,
            LOG_SOURCE,
          )
        }
        deleteTurnJournal(harnessSessionId, turnId)
      }
      if (omitHarnessTurns(manager, turnIds)) liveSession?.refreshContext()
    }
  }
  if (sessionRef) {
    if (turnIds.size > 0) await removeHistoryEntries(sessionRef, harnessSessionId, turnIds)
    if (request.messageIds.length > 0) {
      await removeTimelineMessages(sessionRef, request.messageIds)
    }
  }
  return { unrestorable }
}
