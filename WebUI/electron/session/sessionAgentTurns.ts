import fs from 'node:fs'
import path from 'node:path'
import { appLoggerInstance } from '../observability/logger'
import { emitSessionChanged } from '../kernel/kernelBus'
import { onGeneratedMedia } from '../agent/generatedMedia'
import type { AgentTurnEnd } from '../agent/agentTurnOutcome'
import { artifactReferenceOf } from './historyArtifacts'
import { readSessionFolders } from './sessionFolders'
import { settleTurn } from './sessionSettlement'
import { mutateSession, sessionDocumentOf } from './sessions'
import { markAssistantTurn } from './sessionHarness'
import { afterTurn, autoTitle } from './sessionTitle'
import type { AgentHarness } from '@/lib/agentHarness'
import type { AgentFollowUpTag } from '@/types/agentSessionIpc'
import type { ArtifactMediaType, HistoryArtifact, Summariser } from '@/types/sessionIpc'

const MEDIA_TYPES: Record<string, ArtifactMediaType> = {
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.webp': 'image',
  '.gif': 'image',
  '.bmp': 'image',
  '.mp4': 'video',
  '.webm': 'video',
  '.mov': 'video',
  '.wav': 'audio',
  '.mp3': 'audio',
  '.ogg': 'audio',
  '.flac': 'audio',
  '.m4a': 'audio',
  '.glb': 'model3d',
  '.gltf': 'model3d',
  '.obj': 'model3d',
}

export type AgentTurnInSession = {
  sessionRef: string
  presetName: string
  workspaceDir: string
  prompt: string
  harnessSessionId: string
  harness: AgentHarness
  /** The harness turn, stamped on the entry so delete/regenerate can remove it. */
  turnId: string
  taskRun?: { taskName: string; input?: string }
  followUp?: AgentFollowUpTag
  /** The renderer-resolved local model and reply language for the Session's summary. */
  summariser?: Summariser
  /** The turn ran on a cloud model: the summary waits for the next local turn. */
  cloudTurn?: boolean
  /** Media the turn saved before it was tracked: a Hermes dashboard turn is recorded afterwards. */
  mediaFiles?: string[]
}

/** An Agent Run is recorded as what was run, not as the run prompt holding every Step. */
function recordedPrompt(turn: AgentTurnInSession): string {
  if (!turn.taskRun) return turn.prompt
  const { taskName, input } = turn.taskRun
  return input?.trim() ? `Run Agent ${taskName}: ${input.trim()}` : `Run Agent ${taskName}`
}

/** The Title this turn gives a Session that has none, known before the turn runs. */
export function agentTurnTitle(
  turn: Pick<AgentTurnInSession, 'presetName' | 'prompt' | 'taskRun'>,
): string {
  return autoTitle({
    kind: 'agent',
    preset: turn.presetName,
    prompt: recordedPrompt(turn as AgentTurnInSession),
  })
}

/**
 * Media the agent moved within the Workspace before its turn ended (into `images/`, say), found
 * again by name: a saved file never takes a name the folder already holds, so one match is it.
 */
async function whereNow(files: string[], workspace: string): Promise<string[]> {
  const gone = await Promise.all(
    files.map((file) =>
      fs.promises.access(file).then(
        () => false,
        () => true,
      ),
    ),
  )
  if (!gone.some(Boolean)) return files
  const entries = await fs.promises
    .readdir(workspace, { recursive: true, withFileTypes: true })
    .catch(() => [])
  const byName = new Map<string, string[]>()
  for (const entry of entries) {
    if (!entry.isFile()) continue
    byName.set(entry.name, [
      ...(byName.get(entry.name) ?? []),
      path.join(entry.parentPath, entry.name),
    ])
  }
  return files.map((file, at) => {
    const matches = gone[at] ? (byName.get(path.basename(file)) ?? []) : []
    return matches.length === 1 ? matches[0] : file
  })
}

async function artifactsOf(sessionId: string, files: string[]): Promise<HistoryArtifact[]> {
  const list = await readSessionFolders(sessionId)
  return files.flatMap((file) => {
    const mediaType = MEDIA_TYPES[path.extname(file).toLowerCase()]
    const reference = mediaType ? artifactReferenceOf(file, list) : null
    return reference && mediaType ? [{ ...reference, mediaType }] : []
  })
}

/** Collects an agent turn's media while it runs; only files in the Session's folders count. */
export function trackAgentTurnInSession(turn: AgentTurnInSession): {
  settle: (end: AgentTurnEnd) => Promise<void>
} {
  const workspace = path.resolve(turn.workspaceDir)
  const files: string[] = (turn.mediaFiles ?? []).map((file) => path.resolve(file))
  const prompt = recordedPrompt(turn)
  const mark = () =>
    markAssistantTurn(turn.sessionRef, turn.harnessSessionId, turn.harness).then(
      () => true,
      (error) => {
        appLoggerInstance.warn(`agent turn's Harness not marked: ${error}`, 'sessions')
        return false
      },
    )
  const marked = mark()
  const stop = onGeneratedMedia((workspaceDir, relativePaths, sessionCopies) => {
    if (path.resolve(workspaceDir) !== workspace) return
    const saved =
      sessionCopies.length > 0
        ? sessionCopies
        : relativePaths.map((relativePath) => path.resolve(workspace, relativePath))
    for (const file of saved.map((saved) => path.resolve(saved))) {
      if (!files.includes(file)) files.push(file)
    }
  })
  return {
    settle: async (end) => {
      stop()
      if (!(await marked)) await mark()
      try {
        const artifacts = await artifactsOf(turn.sessionRef, await whereNow(files, workspace))
        await settleTurn(
          turn.sessionRef,
          {
            preset: turn.presetName,
            kind: 'agent',
            prompt,
            status: end.outcome,
            artifacts,
            ...(end.outcome === 'completed' && end.reply ? { response: end.reply } : {}),
            harnessSessionId: turn.harnessSessionId,
            turnId: turn.turnId,
            ...(turn.taskRun ? { taskName: turn.taskRun.taskName } : {}),
            ...(turn.followUp ? { ...turn.followUp, followUp: true } : {}),
          },
          { summariser: turn.summariser, ...(turn.cloudTurn ? { cloudTurn: true } : {}) },
        )
        const file = await mutateSession(turn.sessionRef, (current) => ({
          ...current,
          ...afterTurn(current, { kind: 'agent', preset: turn.presetName, prompt }),
          updatedAt: Math.max(Date.now(), current.updatedAt),
        }))
        emitSessionChanged(sessionDocumentOf(file))
      } catch (error) {
        appLoggerInstance.warn(`agent turn not recorded in its Session: ${error}`, 'sessions')
      }
    },
  }
}
