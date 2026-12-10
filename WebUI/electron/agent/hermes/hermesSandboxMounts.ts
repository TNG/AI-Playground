import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  listSessionFolders,
  readSessionFile,
  sessionFolderPaths,
} from '../../persist/sessionFiles.ts'
import { readPreferenceSection } from '../../persist/preferencesFile.ts'
import { sessionFolderListOf } from '../../session/sessionFolderList.ts'
import { sessionWorkspaceDir } from '../../session/sessionWorkspace.ts'
import { SANDBOX_ATTACHMENTS_DIR, type AttachmentsFolder } from '../workspaceAttachments.ts'
import { sessionHarnessOf } from '@/lib/agentHarness'
import { workspaceEntryOf } from '@/lib/mountedFolders'
import { parseSessionSettings } from '@/types/sessionSettings'

// Where Hermes' tool container sees each folder (ADR-0024). Every Hermes Session's Workspace is
// mounted at a path that never changes for that Session, because Hermes stores a session's working
// directory and writes it into the transcript; the dashboard resumes any of them.

export const SANDBOX_SESSIONS_ROOT = '/sessions'
/** A turn folder that is no Session's Workspace: a game folder or an Agent's override. */
export const SANDBOX_RUNS_ROOT = '/runs'

/** A Hermes Session's folders on the host. */
export type SandboxSession = { id: string; workspaceDir: string; attachmentsDir?: string }

/** The turn the container's working directory belongs to. */
export type SandboxTurn = {
  /** The AIPG Session, when the turn has one. */
  sessionRef?: string
  harnessSessionId: string
  workspaceDir: string
  /** `workspaceDir` is `sessionRef`'s starred Workspace, not an Agent's override in it. */
  ownWorkspace: boolean
  /** The attachments are `sessionRef`'s internal ones, not a trial Agent's. */
  ownAttachments: boolean
  attachments: AttachmentsFolder
}

/** Where a turn's own folders appear in the container. */
export type SandboxTurnMounts = {
  workspaceMount: string
  /** Absent when the attachments sit inside the Workspace and are named relative to it. */
  attachmentsMount?: string
}

export type HermesSandbox = SandboxTurnMounts & {
  volumes: string[]
  cwd: string
  image?: string
  /** Changes exactly when a container started for the old value can no longer serve. */
  fingerprint: string
}

const sessionMount = (id: string) => `${SANDBOX_SESSIONS_ROOT}/${id}`
const sessionAttachmentsMount = (id: string) => `${SANDBOX_ATTACHMENTS_DIR}/${id}`

export function sandboxTurnMounts(turn: SandboxTurn): SandboxTurnMounts {
  const { sessionRef, harnessSessionId } = turn
  const workspaceMount =
    sessionRef && turn.ownWorkspace
      ? sessionMount(sessionRef)
      : `${SANDBOX_RUNS_ROOT}/${harnessSessionId}`
  if (turn.attachments.reference !== SANDBOX_ATTACHMENTS_DIR) return { workspaceMount }
  const owner = sessionRef && turn.ownAttachments ? sessionRef : harnessSessionId
  return { workspaceMount, attachmentsMount: sessionAttachmentsMount(owner) }
}

function volume(hostPath: string, mount: string, readOnly = false): string {
  return `${hostPath}:${mount}${readOnly ? ':ro' : ''}`
}

/**
 * The container's mounts: every Hermes Session's Workspace and attachments, plus the turn's own
 * folders when they are no Session's. Folders that do not exist are left out rather than letting
 * Docker create them as root.
 */
export function hermesSandbox(
  sessions: readonly SandboxSession[],
  turn: SandboxTurn | null,
  options: { exists: (dir: string) => boolean; image?: string },
): HermesSandbox {
  const { exists, image } = options
  const mounts = new Map<string, string>()
  const add = (hostPath: string, mount: string, readOnly = false) => {
    if (exists(hostPath)) mounts.set(mount, volume(hostPath, mount, readOnly))
  }
  const sorted = [...sessions].sort((a, b) => a.id.localeCompare(b.id))
  for (const { id, workspaceDir, attachmentsDir } of sorted) {
    add(workspaceDir, sessionMount(id))
    if (attachmentsDir) add(attachmentsDir, sessionAttachmentsMount(id), true)
  }
  const turnMounts = turn ? sandboxTurnMounts(turn) : undefined
  if (turn && turnMounts) {
    add(turn.workspaceDir, turnMounts.workspaceMount)
    if (turnMounts.attachmentsMount) add(turn.attachments.dir, turnMounts.attachmentsMount, true)
  }
  const volumes = [...mounts.keys()].sort().map((mount) => mounts.get(mount) as string)
  const fingerprint = createHash('sha256')
    .update(JSON.stringify({ volumes, image: image ?? null }))
    .digest('hex')
    .slice(0, 16)
  return {
    volumes,
    cwd: turnMounts?.workspaceMount ?? SANDBOX_SESSIONS_ROOT,
    workspaceMount: turnMounts?.workspaceMount ?? SANDBOX_SESSIONS_ROOT,
    ...(turnMounts?.attachmentsMount ? { attachmentsMount: turnMounts.attachmentsMount } : {}),
    ...(image ? { image } : {}),
    fingerprint,
  }
}

// ── Reading the inputs ──

const realDir = (dir: string): string => {
  try {
    return fs.realpathSync(dir)
  } catch {
    return path.resolve(dir)
  }
}

/** Whether Settings → Developer asks for Hermes' tools to run in a container. */
export async function hermesToolSandboxEnabled(): Promise<boolean> {
  const section: unknown = await readPreferenceSection('developerSettings').catch(() => null)
  return (section as { hermesToolSandbox?: unknown } | null)?.hermesToolSandbox === true
}

/** Every Session on Hermes, chosen or recorded, plus `include` whatever its Harness. */
export async function hermesSandboxSessions(include?: string): Promise<SandboxSession[]> {
  const sessions: SandboxSession[] = []
  for (const { id } of await listSessionFolders()) {
    const read = await readSessionFile(id)
    if (read.status !== 'ok') continue
    const { file } = read
    const { harness } = sessionHarnessOf(parseSessionSettings(file.settings), file)
    if (harness !== 'hermes' && id !== include) continue
    const workspace = workspaceEntryOf(sessionFolderListOf(file))
    if (!workspace) continue
    sessions.push({
      id,
      workspaceDir: realDir(workspace.hostPath),
      attachmentsDir: realDir(sessionFolderPaths(id).attachmentsDir),
    })
  }
  return sessions
}

export function sandboxTurnOf(input: {
  sessionRef?: string
  harnessSessionId: string
  workspaceDir: string
  attachments: AttachmentsFolder
}): SandboxTurn {
  const { sessionRef } = input
  const workspaceDir = realDir(input.workspaceDir)
  const attachmentsDir = realDir(input.attachments.dir)
  return {
    ...(sessionRef ? { sessionRef } : {}),
    harnessSessionId: input.harnessSessionId,
    workspaceDir,
    ownWorkspace: Boolean(sessionRef && realDir(sessionWorkspaceDir(sessionRef)) === workspaceDir),
    ownAttachments: Boolean(
      sessionRef && realDir(sessionFolderPaths(sessionRef).attachmentsDir) === attachmentsDir,
    ),
    attachments: { ...input.attachments, dir: attachmentsDir },
  }
}

/** The container for `turn`, or for the dashboard between turns when it is null. */
export async function resolveHermesSandbox(
  turn: SandboxTurn | null,
  image?: string,
): Promise<HermesSandbox> {
  const sessions = await hermesSandboxSessions(turn?.sessionRef)
  return hermesSandbox(sessions, turn, {
    exists: (dir) => fs.existsSync(dir) && fs.statSync(dir).isDirectory(),
    ...(image ? { image } : {}),
  })
}
