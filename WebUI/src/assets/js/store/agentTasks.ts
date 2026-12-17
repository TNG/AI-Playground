import { acceptHMRUpdate, defineStore } from 'pinia'
import { computed, reactive, ref, shallowRef, watch } from 'vue'
import {
  MODEL_DOWNLOAD_DECLINED,
  promptHasImageAttachment,
  type AgentAnswerOrigin,
} from '@/types/agentIpc'
import type { AgentFollowUpTag, AgentSessionSettings } from '@/types/agentSessionIpc'
import type { DeviceChoice } from '@/types/chatIpc'
import type { PauseReason } from '@/types/kernelEvents'
import type { InFlightWorkItem } from '@/types/lifecycleIpc'
import type { MissingWorkspace, SessionSummary } from '@/types/sessionIpc'
import type {
  AgentDraft,
  AgentSessionSchedule,
  AgentTask,
  AgentTaskActiveRun,
  AgentTaskOutcome,
  AgentTaskSchedule,
  AgentTaskStep,
} from '@/types/agentTaskIpc'
import { NEW_SESSION_SCHEDULE_PREFIX } from '@/types/agentTaskIpc'
import {
  agentShareFromTask,
  parseAgentShare,
  serializeAgentShare,
  taskFromAgentShare,
  type AgentShare,
} from '@/types/agentShare'
import { AGENT_TEMPLATE_CAPABILITY_IDS, MCP_CAPABILITY_PREFIX } from '@/types/agentCapabilities'
import {
  useAgentMode,
  type SendToSessionResult,
  type SessionTurnInfo,
  type TurnOutcome,
} from './agentMode'
import { HARNESS_CHAT_PRESET, isHarnessChatPreset } from '@/lib/harnessChatPreset'
import { sessionSettingsFromBag } from '@/lib/agentSessionSettings'
import {
  mergeDevicePicks,
  sessionDevicePickFrom,
  deviceServiceOfBackend,
} from '@/lib/agentRunDevice'
import { useQueuedChannelMessages } from './queuedChannelMessages'
import { useDemoMode } from './demoMode'
import { useErrors } from './errors'
import { useI18N } from './i18n'
import { useMcp } from './mcp'
import { usePresets } from './presets'
import { useProductMode } from './productMode'
import { useSessions } from './sessions'
import { useTextInference, type LlmBackend } from './textInference'
import { useUIStore } from './ui'
import { createAppError, extractMessage, isCancellation } from '@/assets/js/errors/appError'
import { requestDownload, requestMissingWorkspace } from '@/assets/js/permissions/permissions'
import { editableFolders, withWorkspaceAt } from '@/lib/agentFolderOverrides'
import { pickWorkstationFolder } from '@/lib/thinClient'
import {
  folderBaseName,
  mountedFolderRefusal,
  type MountedFolderRefusal,
} from '@/lib/mountedFolders'
import { cloneForIpc } from '@/lib/cloneForIpc'
import { windowsSafeFileName } from '@/lib/fileName'
import { afterRunTurn, sendRunTurn } from '@/lib/agentRunTurn'
import { liveAgentSessions } from '@/lib/liveAgentSessions'
import { isThinClient } from '@/lib/thinClient'
import { nextSlotAfter, scheduleProblem, type ScheduleProblem } from '@/lib/taskSchedule'
import { fillTemplate } from '@/lib/fillTemplate'
import { neverRunRefusal, type NeverRunRefusal } from '@/lib/agentNames'
import {
  agentComposerState,
  type AgentComposerState,
  type LatestAgentRun,
} from '@/lib/agentComposer'
import { latestTurnOf } from '@/lib/sessionTimeline'
import { taskRunWorkItem } from '@/lib/inFlightWorkItem'
import { agentMakerAvailable } from '@/lib/productModeFeatures'
import {
  describeSettingsProblems,
  type SessionSettingsProblem,
} from '@/lib/sessionSettingsProblems'

export type TaskDraft = { name: string; steps: AgentTaskStep[] }

/** What a prompt sent from the prompt bar waits for in its Session. */
export type HeldPrompt = { behind: 'agent-run'; name: string } | { behind: 'channel-messages' }

/** How starting an Agent Run from a Channel went; a busy Session takes it once its turn ends. */
export type ChannelStartResult =
  | { ok: true }
  | { ok: false; reason: 'no-task' | 'busy' | 'task-locked' | 'not-started'; message: string }
  | { ok: false; reason: 'settings-problems'; message: string }

/** What the Agent Library edits on an Agent; it goes to the Agent's Draft. */
export type AgentDraftEdit = Partial<
  Pick<AgentDraft, 'name' | 'description' | 'image' | 'steps' | 'settingsTemplate'>
>

/** What exporting a saved Agent did; `canceled` is the user closing the save dialog. */
export type ExportAgentResult =
  | { ok: true; path: string }
  | { ok: false; reason: 'no-task' }
  | { ok: false; reason: 'canceled' }
  | { ok: false; reason: 'save-failed' }

/** What importing an Agent file did. */
export type ImportAgentResult =
  { ok: true; task: AgentTask } | { ok: false; reason: 'persist-failed' }

/** An Agent as the Agent Library lists it: its Draft over the saved Agent. */
export type LibraryAgent = {
  id: string
  name: string
  description?: string
  image?: string
  steps: AgentTaskStep[]
  settingsTemplate: AgentSessionSettings
  /** False while the Agent exists only as a Draft. */
  saved: boolean
  hasDraft: boolean
}

const DRAFT_FIELDS = ['name', 'description', 'image', 'steps', 'settingsTemplate'] as const

/** The editable fields of a Draft or Agent, without the absent ones. */
function editableFields(source: AgentDraftEdit): AgentDraftEdit {
  return Object.fromEntries(
    DRAFT_FIELDS.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]),
  )
}

/** Why a draft cannot be saved yet; `settings` only for an Agent Library Draft. */
export type SessionScheduleState = 'active' | 'paused'

export type NextSendInference = {
  backend: LlmBackend
  model: string | null | undefined
  contextWindow: number
  /** The device pick the next send runs on: a picked Agent's pin, else the Session's. */
  deviceChoice: DeviceChoice | undefined
}

export type SaveTaskBlocker = 'name' | 'no-steps' | 'empty-step' | 'settings'

export const SAVE_TASK_BLOCKER_KEYS = {
  name: 'AGENT_TASK_BLOCKED_NAME',
  'no-steps': 'AGENT_TASK_BLOCKED_NO_STEPS',
  'empty-step': 'AGENT_TASK_BLOCKED_EMPTY_STEP',
  settings: 'AGENT_LIBRARY_BLOCKED_SETTINGS',
} as const satisfies Record<SaveTaskBlocker, string>

/** An Agent Run in flight, in memory only; `skippedSlots` passed while it was paused. */
export type TaskRun = {
  taskId: string
  sessionId: string
  sessionRef: string
  skippedSlots?: number
  waiting?: boolean
}

/** A Task Run as shown: `paused` while its Harness Session waits on the user. */
export type TaskRunState = TaskRun & { paused?: { reason?: PauseReason } }

export type TaskState = { running: TaskRunState } | { idle: AgentTaskOutcome | undefined }

/** The chat model a Settings Template runs on was not downloaded. */
export type ModelDownloadRefusal =
  { reason: 'download-declined' } | { reason: 'download-failed'; error: string }

export type DuplicateAgentResult =
  { ok: true; task: AgentTask } | { ok: false; reason: 'no-task' | 'persist-failed' }

export type SaveTaskResult =
  | { ok: true; task: AgentTask }
  | { ok: false; reason: SaveTaskBlocker | 'persist-failed' | 'no-task' }

export type RunTaskResult =
  | { ok: true }
  | { ok: false; reason: 'no-task' | 'running' | 'no-session' | 'missing-workspace' }
  | { ok: false; reason: 'settings-problems'; problems: SessionSettingsProblem[]; message: string }
  | ({ ok: false; message: string } & ModelDownloadRefusal)

export type FollowUpResult = RunTaskResult | SendToSessionResult | NeverRunRefusal

export type SetScheduleResult =
  | { ok: true; task: AgentTask }
  | { ok: false; reason: 'no-task' | 'persist-failed' | 'no-session' }
  | { ok: false; reason: 'invalid'; problem: ScheduleProblem }

/** An Agent's Schedule in one Session; empty when it has none there. */
export type TaskScheduleState = { schedule?: AgentTaskSchedule; nextRunAt?: number }

export type AddScheduleResult = SetScheduleResult | { ok: false; reason: 'already-scheduled' }

/** One of an Agent's Schedules, as the Agent Library lists it. */
export type AgentScheduleEntry = {
  sessionRef: string
  schedule: AgentTaskSchedule
  nextRunAt?: number
  /** Set only by a "new Session every run" Schedule (its `sessionRef` is synthetic). */
  newSessionEachRun?: true
  /** Set only by a "new Session on first run" Schedule (its `sessionRef` is synthetic). */
  newSessionOnFirstRun?: true
  /** The Session a "new Session on first run" Schedule created, once it has run. */
  createdSessionRef?: string
}

/** One Schedule in a Session, of any Agent, as the Session's Agent Schedules tab lists it. */
export type SessionScheduleEntry = Omit<AgentScheduleEntry, 'sessionRef'> & { agentId: string }

type RunEnd = Pick<AgentTaskOutcome, 'kind' | 'message'>

/** An Agent Run in flight in a Session: its first turn, or a Follow-up continuing it. */
type RunInFlight = Pick<TaskRun, 'taskId' | 'sessionId' | 'sessionRef'>

type OutcomeFields = Omit<AgentTaskOutcome, 'at'>

function scheduleIn(task: AgentTask, sessionRef: string): AgentSessionSchedule | undefined {
  return task.schedules?.find((schedule) => schedule.sessionRef === sessionRef)
}

/** The Task with its Schedule in `sessionRef` replaced in place, added, or removed when absent. */
function withSchedule(
  task: AgentTask,
  sessionRef: string,
  schedule: AgentSessionSchedule | undefined,
): AgentTask {
  const current = task.schedules ?? []
  const replaced = current.some((entry) => entry.sessionRef === sessionRef)
    ? current.map((entry) => (entry.sessionRef === sessionRef ? schedule : entry))
    : [...current, schedule]
  return withEntries(
    task,
    'schedules',
    replaced.filter((entry): entry is AgentSessionSchedule => entry !== undefined),
  )
}

/** The Task with `key` set to `entries`, or without it when there are none. */
function withEntries<K extends 'schedules' | 'activeRuns'>(
  task: AgentTask,
  key: K,
  entries: NonNullable<AgentTask[K]>,
): AgentTask {
  const next: AgentTask = { ...task }
  delete next[key]
  return entries.length > 0 ? { ...next, [key]: entries } : next
}

/** What starting or minting a run of the Task in the Session is keyed by. */
const runSlot = (taskId: string, sessionRef: string) => `${taskId}\n${sessionRef}`

/** Mints the synthetic key a "new Session every run" Schedule is keyed by. */
function newSessionScheduleKey(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${NEW_SESSION_SCHEDULE_PREFIX}${hex}`
}

const SCHEDULE_TICK_MS = 30_000
/**
 * A due slot older than this was missed (app closed, machine asleep) and is not run. The margin
 * covers Chromium aligning a hidden window's timers to one wake-up a minute.
 */
const FRESH_SLOT_MS = SCHEDULE_TICK_MS + 60_000

export const useAgentTasks = defineStore('agentTasks', () => {
  const agentMode = useAgentMode()
  const queuedChannelMessages = useQueuedChannelMessages()
  const demoMode = useDemoMode()
  const errors = useErrors()
  const i18n = useI18N()
  const mcp = useMcp()
  const presets = usePresets()
  const productMode = useProductMode()
  const sessionsStore = useSessions()
  const textInference = useTextInference()
  const ui = useUIStore()

  /** The Agents library, listed in every Session. */
  const tasks = ref<AgentTask[]>([])

  /** Each Agent's unsaved edits, by Agent id; an Agent never saved exists only here. */
  const drafts = ref<Record<string, AgentDraft>>({})
  /** New Agents not edited yet: their Drafts are not on disk, and go when the Library leaves them. */
  const untouchedDrafts = new Set<string>()

  /** Runs in flight by Harness Session; at most one per Agent and Session. */
  const runs = ref<Record<string, TaskRun>>({})
  /** The Agent as its run started, and the abort that keeps an ended run from sending its turn. */
  const runContexts: Record<
    string,
    {
      plan: AgentTask
      abort: AbortController
      scheduled: boolean
      prompt?: string
      origin?: AgentAnswerOrigin
      /** The workstation's run, which a thin client follows but does not settle. */
      observed?: boolean
    }
  > = {}

  /** Runs (by `runSlot`) whose ▶ Run is still being checked, possibly waiting on a download. */
  const starting = reactive(new Set<string>())
  /** Runs (by `runSlot`) getting their Harness Session from main. */
  const minting = reactive(new Set<string>())
  /**
   * Tasks whose new-Session slot is between its fire and its run's marker; the
   * run's Session does not exist yet, so no `runSlot` can stand in for it.
   */
  const newSessionFiring = reactive(new Set<string>())

  const contributedWork = shallowRef<(() => InFlightWorkItem[])[]>([])
  const agentDeletedListeners = new Set<(agentId: string) => Promise<void>>()

  /** Follow-ups running in a saved Agent's run Harness Session, after that run's first turn. */
  const followUpsInFlight = computed((): RunInFlight[] =>
    Object.values(agentMode.sessions).flatMap((record) => {
      const taskId = record.taskRun?.taskId
      const live = !!agentMode.sessionTurns[record.id] && !runs.value[record.id]
      return taskId && record.sessionRef && live
        ? [{ taskId, sessionId: record.id, sessionRef: record.sessionRef }]
        : []
    }),
  )

  const agentRunsInFlight = computed((): RunInFlight[] => [
    ...Object.values(runs.value),
    ...followUpsInFlight.value,
  ])

  /** Whether a run of the Agent is starting or minting its Harness Session, in any Session. */
  function slotClaimedBy(taskId: string): boolean {
    const slotPrefix = `${taskId}\n`
    return [...starting, ...minting].some((slot) => slot.startsWith(slotPrefix))
  }

  // Main reads Task Run markers from the tasks file; this covers what it cannot see yet.
  const inFlightWork = computed((): InFlightWorkItem[] => [
    ...agentRunsInFlight.value.flatMap((run) => {
      const task = savedAgent(run.taskId)
      return task ? [taskRunWorkItem(task, run)] : []
    }),
    ...[...new Set([...starting, ...minting])].flatMap((slot) => {
      const [taskId, sessionRef] = slot.split('\n')
      const task = savedAgent(taskId)
      return task && !runIn(taskId, sessionRef) ? [taskRunWorkItem(task)] : []
    }),
    // A new-Session fire before its Harness mint: no `runSlot` names it yet.
    ...[...newSessionFiring].flatMap((taskId) => {
      const task = savedAgent(taskId)
      return task && !slotClaimedBy(taskId) ? [taskRunWorkItem(task)] : []
    }),
    ...contributedWork.value.flatMap((work) => work()),
  ])

  watch(inFlightWork, (work) => window.electronAPI?.reportInFlightWork?.(work), {
    immediate: true,
  })

  /** In-flight Work another store owns, reported with this store's own. */
  function contributeInFlightWork(work: () => InFlightWorkItem[]): void {
    contributedWork.value = [...contributedWork.value, work]
  }

  let scheduleTicker: ReturnType<typeof setInterval> | undefined
  /** Main holds Schedules while it asks whether to quit. */
  let schedulesHeld = false
  /** Tasks whose delete is in flight; a tick saving one would write it back. */
  const deleting = new Set<string>()
  /** The Harness Sessions of the runs whose first turn is in flight. */
  const firstTurnsInFlight = computed((): string[] => Object.keys(runs.value))

  function runIn(taskId: string, sessionRef: string): TaskRun | undefined {
    return Object.values(runs.value).find(
      (run) => run.taskId === taskId && run.sessionRef === sessionRef,
    )
  }

  /** A run of the Agent is in flight in the Session, or getting its Harness Session there. */
  function runsIn(taskId: string, sessionRef: string): boolean {
    return !!runIn(taskId, sessionRef) || minting.has(runSlot(taskId, sessionRef))
  }

  /**
   * Any run of the Agent in flight or getting started, in any Session; a new-Session
   * fire excludes its own claim with `ignoreFiring`.
   */
  function agentRunInFlight(taskId: string, ignoreFiring = false): boolean {
    return (
      agentRunsInFlight.value.some((run) => run.taskId === taskId) ||
      slotClaimedBy(taskId) ||
      (!ignoreFiring && newSessionFiring.has(taskId))
    )
  }

  /** The workstation fires the Schedules and settles run markers; a thin client must not too. */
  let thinClient = false

  async function init(): Promise<void> {
    earlySettles ??= []
    thinClient = await isThinClient()
    try {
      if (!(await restoreLibrary())) return
    } finally {
      replayEarlySettles()
    }
    if (thinClient) return
    skipMissedSlots()
    clearInterval(scheduleTicker)
    scheduleTicker = setInterval(tickSchedules, SCHEDULE_TICK_MS)
  }

  async function restoreLibrary(): Promise<boolean> {
    try {
      const result = await window.electronAPI.agentMode.readTasks()
      if (!result.success) throw new Error(result.error)
      tasks.value = result.tasks
    } catch (error) {
      reportReadFailure(error)
      return false
    }
    await readDrafts()
    await settleInterruptedRuns()
    return true
  }

  /**
   * Re-read the saved Agents, so a decision made for Channel traffic sees writes this window
   * did not make — a thin client's import, saved on the workstation. This window's own run
   * state wins over the file: a run marking or settle whose write is still in flight would
   * otherwise be dropped by the re-read. A failure keeps the current list; nobody acted, so
   * it stays silent.
   */
  async function refreshTasks(): Promise<void> {
    try {
      const result = await window.electronAPI.agentMode.readTasks()
      if (!result.success) throw new Error(result.error)
      tasks.value = result.tasks.map((read) => {
        const local = tasks.value.find((task) => task.id === read.id)
        if (!local) return read
        const activeRuns = local.activeRuns ?? read.activeRuns
        const lastOutcome = local.lastOutcome ?? read.lastOutcome
        return {
          ...read,
          ...(activeRuns ? { activeRuns } : {}),
          ...(lastOutcome ? { lastOutcome } : {}),
        }
      })
    } catch (error) {
      errors.report(
        createAppError({
          category: 'backend',
          code: 'agent-tasks/read-failed',
          severity: 'warning',
          surface: 'silent',
          userMessage: i18n.state.AGENT_TASK_READ_FAILED ?? 'Could not read the saved agents.',
          technicalMessage: extractMessage(error),
          cause: error,
        }),
      )
    }
  }

  /** No catch-up at launch: slots that fell while the app was closed are skipped. */
  function skipMissedSlots(): void {
    const now = Date.now()
    for (const due of dueSchedules(now)) advanceNextRun(due.taskId, due.schedule, now)
  }

  function setSchedulesHeld(held: boolean): void {
    schedulesHeld = held
  }

  function tickSchedules(): void {
    if (demoMode.ephemeral || schedulesHeld) return
    // A reduced mode ships no Agent Maker and hides every Schedules surface, so a
    // Schedule must not fire there either. Keep its Next Run moving anyway: no
    // catch-up run when a full mode comes back.
    if (!agentMakerAvailable(productMode.productMode)) {
      skipMissedSlots()
      return
    }
    const now = Date.now()
    for (const { taskId, schedule } of dueSchedules(now)) {
      if (deleting.has(taskId)) continue
      const fresh = schedule.nextRunAt !== undefined && now - schedule.nextRunAt < FRESH_SLOT_MS
      advanceNextRun(taskId, schedule, now)
      if (!fresh) continue
      // One run per Agent and Session: a slot that finds one in flight is skipped, not queued.
      // A new-Session Schedule holds the Agent anywhere: one run of it at a time, total.
      if (schedule.newSessionEachRun) {
        const run = agentRunsInFlight.value.find((entry) => entry.taskId === taskId)
        if (!agentRunInFlight(taskId)) void runScheduled(taskId, schedule.sessionRef)
        else if (run && pausedTurnOf(run)) countSkippedSlot(run.sessionId)
        continue
      }
      // Before its first run, a "new Session on first run" Schedule holds the Agent anywhere,
      // since there is no Session yet to key a run by.
      if (schedule.newSessionOnFirstRun && !schedule.createdSessionRef) {
        const run = agentRunsInFlight.value.find((entry) => entry.taskId === taskId)
        if (!agentRunInFlight(taskId)) void runScheduled(taskId, schedule.sessionRef)
        else if (run && pausedTurnOf(run)) countSkippedSlot(run.sessionId)
        continue
      }
      const runRef =
        schedule.newSessionOnFirstRun && schedule.createdSessionRef
          ? schedule.createdSessionRef
          : schedule.sessionRef
      const run = runIn(taskId, runRef)
      if (!run) void runScheduled(taskId, schedule.sessionRef)
      else if (pausedTurnOf(run)) countSkippedSlot(run.sessionId)
    }
  }

  function pausedTurnOf(run: TaskRun): SessionTurnInfo | undefined {
    const turn = agentMode.sessionTurns[run.sessionId]
    return turn?.state === 'paused' ? turn : undefined
  }

  function countSkippedSlot(sessionId: string): void {
    const run = runs.value[sessionId]
    const skippedSlots = (run.skippedSlots ?? 0) + 1
    runs.value = { ...runs.value, [sessionId]: { ...run, skippedSlots } }
  }

  function dueSchedules(now: number): { taskId: string; schedule: AgentSessionSchedule }[] {
    return tasks.value.flatMap((task) =>
      (task.schedules ?? [])
        .filter(
          (schedule) =>
            schedule.enabled && !(schedule.nextRunAt !== undefined && schedule.nextRunAt > now),
        )
        .map((schedule) => ({ taskId: task.id, schedule })),
    )
  }

  function advanceNextRun(taskId: string, schedule: AgentSessionSchedule, now: number): void {
    const task = savedAgent(taskId)
    if (!task) return
    const next = { ...schedule, nextRunAt: nextSlotAfter(schedule, now) }
    void persistTask(replaceTask(withSchedule(task, schedule.sessionRef, next)))
  }

  /**
   * A run marker with no turn left in main was cut off (process death). A turn
   * main still holds is the same run: keep the step loop attached to it.
   */
  async function settleInterruptedRuns(): Promise<void> {
    const live = await liveAgentSessions()
    for (const task of [...tasks.value]) {
      for (const activeRun of task.activeRuns ?? []) {
        const { sessionId } = activeRun
        if (turnStillHeard(sessionId, live)) {
          reattachRun(task, activeRun)
          continue
        }
        // A run waiting for its busy Session has a marker but no turn yet.
        if (thinClient) continue
        agentMode.endAgentRun(sessionId, {
          kind: 'failed',
          message: i18n.state.AGENT_TASKS_OUTCOME_APP_CLOSED ?? 'The app closed during the run.',
        })
        await recordOutcome(task.id, { kind: 'failed', sessionId, reason: 'app-closed' })
      }
    }
  }

  function reattachRun(task: AgentTask, activeRun: AgentTaskActiveRun): void {
    runs.value = {
      ...runs.value,
      [activeRun.sessionId]: {
        taskId: task.id,
        sessionId: activeRun.sessionId,
        sessionRef: activeRun.sessionRef,
      },
    }
    runContexts[activeRun.sessionId] = {
      plan: cloneForIpc(task),
      abort: new AbortController(),
      scheduled: activeRun.scheduled === true,
      ...(thinClient ? { observed: true } : {}),
    }
    agentMode.quietSessionErrors(activeRun.sessionId)
  }

  function reportReadFailure(error: unknown): void {
    errors.report(
      createAppError({
        category: 'backend',
        code: 'agent-tasks/read-failed',
        severity: 'warning',
        surface: 'toast',
        userMessage: i18n.state.AGENT_TASK_READ_FAILED ?? 'Could not read the saved agents.',
        technicalMessage: extractMessage(error),
        cause: error,
      }),
    )
  }

  function saveBlocker(draft: TaskDraft): SaveTaskBlocker | null {
    if (!draft.name.trim()) return 'name'
    if (draft.steps.length === 0) return 'no-steps'
    if (draft.steps.some((step) => !step.prompt.trim())) return 'empty-step'
    return null
  }

  /**
   * The Task's local chat model, with its vision projector when a Step hands it an image, is
   * downloaded with the user's consent when missing; a refusal says why it is not on disk.
   */
  async function chatModelRefusal(
    template: AgentSessionSettings,
    steps: readonly AgentTaskStep[],
  ): Promise<(ModelDownloadRefusal & { message: string }) | null> {
    const { inference } = textInference.inferenceForSettings(HARNESS_CHAT_PRESET, template)
    if (inference.backend === 'cloud') return null
    const model = inference.activeModel ?? ''
    const needsVision =
      inference.modelSupportsVision && steps.some((step) => promptHasImageAttachment(step.prompt))
    try {
      const missing = await textInference.getMissingLlmModels(
        inference.backend as 'llamaCPP' | 'openVINO',
        model,
        { needsVision },
      )
      if (missing.length > 0) await requestDownload(missing)
      return null
    } catch (error) {
      if (isCancellation(error)) {
        const declined =
          i18n.state.AGENT_TASK_RUN_DOWNLOAD_DECLINED ??
          'Not started: the agent’s chat model {model} has to be downloaded first.'
        return { reason: 'download-declined', message: fillTemplate(declined, { model }) }
      }
      const technical = extractMessage(error)
      const failed =
        i18n.state.AGENT_TASK_RUN_DOWNLOAD_FAILED ??
        'Not started: the download of {model} failed: {error}'
      const message = fillTemplate(failed, { model, error: technical })
      errors.report(
        createAppError({
          category: 'backend',
          code: 'agent-tasks/model-download-failed',
          severity: 'warning',
          surface: 'toast',
          userMessage: message,
          technicalMessage: technical,
          cause: error,
        }),
      )
      return { reason: 'download-failed', error: technical, message }
    }
  }

  /** Upsert one Task into the tasks file; a failure is toasted. */
  async function persistTask(
    task: AgentTask,
    failure: { code: string; userMessage: string } = {
      code: 'agent-tasks/save-failed',
      userMessage: i18n.state.AGENT_TASK_SAVE_FAILED ?? 'Could not save the agent.',
    },
  ): Promise<boolean> {
    const result = await window.electronAPI.agentMode
      .saveTask(cloneForIpc(task))
      .catch((error: unknown) => ({ success: false as const, error: String(error) }))
    if (result.success) return true
    errors.report(
      createAppError({
        category: 'backend',
        ...failure,
        technicalMessage: result.error,
        surface: 'toast',
      }),
    )
    return false
  }

  /** Sessions holding a Schedule; paused only when none of their Schedules is enabled. */
  const scheduledSessions = computed(() => {
    const states = new Map<string, SessionScheduleState>()
    for (const entry of tasks.value.flatMap((task) => task.schedules ?? [])) {
      if (entry.enabled) states.set(entry.sessionRef, 'active')
      else if (!states.has(entry.sessionRef)) states.set(entry.sessionRef, 'paused')
    }
    return states
  })

  function savedAgent(id: string): AgentTask | undefined {
    return tasks.value.find((task) => task.id === id)
  }

  /** How many Sessions hold a Schedule of the Agent, paused ones included. */
  function scheduledSessionCount(id: string): number {
    return savedAgent(id)?.schedules?.length ?? 0
  }

  /** How many Sessions the Agent has a run in flight in; deleting it is refused until none. */
  function runningSessionCount(id: string): number {
    return Object.values(runs.value).filter((run) => run.taskId === id).length
  }

  function onAgentDeleted(listener: (agentId: string) => Promise<void>): void {
    agentDeletedListeners.add(listener)
  }

  /** Removes its Schedules in every Session, keeping its runs; refused while it runs. */
  async function deleteTask(id: string): Promise<boolean> {
    if (runningSessionCount(id) > 0) return false
    deleting.add(id)
    const result = await window.electronAPI.agentMode
      .deleteTask(id)
      .catch((error: unknown) => ({ success: false as const, error: String(error) }))
      .finally(() => deleting.delete(id))
    if (!result.success) {
      errors.report(
        createAppError({
          category: 'backend',
          code: 'agent-tasks/delete-failed',
          userMessage: i18n.state.AGENT_TASK_DELETE_FAILED ?? 'Could not delete the agent.',
          technicalMessage: result.error,
          surface: 'toast',
        }),
      )
      return false
    }
    await Promise.all([...agentDeletedListeners].map((listener) => listener(id)))
    tasks.value = tasks.value.filter((task) => task.id !== id)
    const { [id]: _draft, ...otherDrafts } = drafts.value
    drafts.value = otherDrafts
    await forgetPicksOf(id)
    return true
  }

  /** The saved Agent picked in the Session's prompt bar, whatever preset is active there. */
  function pickedAgentIn(sessionRef: string | null | undefined): AgentTask | undefined {
    const id = sessionRef ? sessionsStore.sessions[sessionRef]?.pickedAgentId : undefined
    return id ? savedAgent(id) : undefined
  }

  /** The open Session's picked Agent, in effect while Assistant is the active preset. */
  const pickedAgent = computed((): AgentTask | undefined =>
    isHarnessChatPreset(presets.activePresetWithVariant?.name)
      ? pickedAgentIn(sessionsStore.openSessionId)
      : undefined,
  )

  /** What blocks an agent prompt: the picked Agent's Settings Template, else the Session's settings. */
  const agentSettingsProblems = computed((): SessionSettingsProblem[] =>
    pickedAgent.value ? taskProblems(pickedAgent.value.id) : agentMode.settingsProblems,
  )

  // Listed so the template's problems include missing MCP servers before ▶ is pressed.
  watch(pickedAgent, (agent) => {
    if (agent) void agentMode.loadMcpServersFor(agent.settingsTemplate.capabilities ?? [])
  })

  /** Pick a saved Agent in the open Session's prompt bar, or `null` for Assistant itself. */
  async function pickAgent(agentId: string | null): Promise<boolean> {
    if (agentId !== null && !tasks.value.some((task) => task.id === agentId)) return false
    const sessionRef = await sessionsStore.ensureOpenSession()
    if (!sessionRef) return false
    if ((sessionsStore.sessions[sessionRef]?.pickedAgentId ?? null) === agentId) return true
    return sessionsStore.pickAgent(sessionRef, agentId)
  }

  // A reduced mode ships no Agent Maker, so a picked Agent cannot run there:
  // clear the open Session's pick when the mode loses it (or a pick-carrying
  // Session is opened in one), instead of letting a ghost template drive turns.
  watch(
    [() => productMode.productMode, () => sessionsStore.openSessionId],
    ([mode, sessionRef]) => {
      if (agentMakerAvailable(mode)) return
      if (sessionRef && (sessionsStore.sessions[sessionRef]?.pickedAgentId ?? null) !== null) {
        void sessionsStore.pickAgent(sessionRef, null)
      }
    },
    { immediate: true },
  )

  /** ▶ with an Agent picked: an Agent Run of it in the open Session, the prompt its Start Prompt. */
  async function runPickedAgent(prompt: string): Promise<RunTaskResult> {
    const agent = pickedAgent.value
    if (!agent) return { ok: false, reason: 'no-task' }
    return runTask(agent.id, prompt)
  }

  /** The Harness Session of the Agent's latest Agent Run in the Session, scheduled ones included. */
  function latestRunOf(agentId: string, sessionRef: string): LatestAgentRun | undefined {
    const runs = Object.values(agentMode.sessions).flatMap((record) =>
      record.sessionRef === sessionRef && record.taskRun?.taskId === agentId
        ? [{ startedAt: record.taskRun.startedAt, harnessSessionId: record.id }]
        : [],
    )
    return runs.sort((a, b) => a.startedAt - b.startedAt).at(-1)
  }

  /** The picked Agent's latest Agent Run in the open Session. */
  const pickedAgentLatestRun = computed((): LatestAgentRun | undefined => {
    const agent = pickedAgent.value
    const open = sessionsStore.openSessionId
    return agent && open ? latestRunOf(agent.id, open) : undefined
  })

  /** The Harness Session whose usage the prompt bar reports; a picked Agent runs in its own. */
  const usageSessionId = computed((): string =>
    pickedAgent.value
      ? (pickedAgentLatestRun.value?.harnessSessionId ?? '')
      : agentMode.openSessionId,
  )

  /**
   * What the next send in the open Session runs on: the picked Agent's saved Settings Template over
   * the Assistant preset's Default Settings, else the Session's own inference. The device pick
   * mirrors what a run inherits: a template pin wins, an unpinned one uses the Session's.
   */
  const nextSendInference = computed((): NextSendInference => {
    const deviceChoiceOf = (backend: LlmBackend, template?: AgentSessionSettings) => {
      const service = deviceServiceOfBackend(backend)
      return template?.devices?.[service] ?? textInference.sessionDeviceChoice(service)
    }
    const agent = pickedAgent.value
    if (!agent) {
      return {
        backend: textInference.backend,
        model: textInference.activeModel,
        contextWindow: textInference.effectiveContextWindow,
        deviceChoice: deviceChoiceOf(textInference.backend),
      }
    }
    const { inference } = textInference.inferenceForSettings(
      HARNESS_CHAT_PRESET,
      agent.settingsTemplate,
    )
    const backend = inference.backend as LlmBackend
    return {
      backend,
      model: inference.activeModel,
      contextWindow: inference.effectiveContextWindow,
      deviceChoice: deviceChoiceOf(backend, agent.settingsTemplate),
    }
  })

  /** Which of ▶ and → Enter triggers with an Agent picked, from its runs and the Session timeline. */
  const pickedAgentComposer = computed((): AgentComposerState | undefined => {
    const agent = pickedAgent.value
    if (!agent) return undefined
    const latestRun = pickedAgentLatestRun.value
    return agentComposerState({
      latestRun,
      latestTurn: latestTurnOf(
        sessionsStore.openTimeline,
        (id) => agentMode.sessions[id]?.agentChat?.agentName,
      ),
      agentEdited: !!latestRun && agent.updatedAt > latestRun.startedAt,
    })
  })

  /**
   * → with an Agent picked: a Follow-up, continuing the Harness Session of its latest Agent Run in
   * the open Session on the Agent's saved Settings Template; refused when it has not run there.
   */
  async function followUpPickedAgent(prompt: string): Promise<FollowUpResult> {
    const picked = pickedAgent.value
    if (!picked) return { ok: false, reason: 'no-task' }
    const open = sessionsStore.openSessionId
    if (!open || !latestRunOf(picked.id, open)) return neverRun(picked)
    await agentMode.loadMcpServersFor(picked.settingsTemplate.capabilities ?? [])
    const problems = taskProblems(picked.id)
    if (problems.length > 0) {
      const message = describeSettingsProblems(problems, i18n.state)
      return { ok: false, reason: 'settings-problems', problems, message }
    }
    const refusal = await chatModelRefusal(picked.settingsTemplate, [{ id: 'prompt', prompt }])
    if (refusal) return { ok: false, ...refusal }
    if (!(await readyAgentWorkspaceForTurn(picked.id))) {
      return { ok: false, reason: 'missing-workspace' }
    }
    // The download may have taken long enough for a delete or a new run to overtake it.
    const agent = savedAgent(picked.id)
    if (!agent) return { ok: false, reason: 'no-task' }
    const harnessSessionId = latestRunOf(agent.id, open)?.harnessSessionId
    if (!harnessSessionId) return neverRun(agent)
    return agentMode.sendToSession(harnessSessionId, prompt, {
      settings: mergeDevicePicks(
        cloneForIpc(agent.settingsTemplate),
        agentMode.sessions[harnessSessionId]?.settings?.devices,
      ),
      followUp: { agentId: agent.id, agentName: agent.name },
    })
  }

  const neverRun = (agent: AgentTask) => neverRunRefusal(agent.name, i18n.state)

  /** A deleted Agent's Sessions fall back to Assistant. */
  async function forgetPicksOf(agentId: string): Promise<void> {
    const picked = Object.values(sessionsStore.sessions).filter(
      (session) => session.pickedAgentId === agentId,
    )
    await Promise.all(picked.map((session) => sessionsStore.pickAgent(session.id, null)))
  }

  // Main drops a deleted Session's Schedules from the file; its runs stop, every Agent stays.
  watch(
    () => sessionsStore.sessions,
    (known, before) => {
      const gone = Object.keys(before ?? {}).filter((id) => !known[id])
      if (gone.length > 0) void forgetSessions(new Set(gone))
    },
  )

  async function forgetSessions(gone: ReadonlySet<string>): Promise<void> {
    tasks.value = tasks.value.map((task) => {
      const { sessionRef: madeIn, ...rest } = task
      const base = madeIn !== undefined && gone.has(madeIn) ? rest : task
      return withEntries(
        base,
        'schedules',
        (task.schedules ?? []).filter((entry) => !gone.has(entry.sessionRef)),
      )
    })
    const ended = Object.values(runs.value).filter((run) => gone.has(run.sessionRef))
    await Promise.all(ended.map((run) => stopRun(run.sessionId)))
  }

  async function readDrafts(): Promise<void> {
    try {
      const result = await window.electronAPI.agentMode.readDrafts()
      if (!result.success) throw new Error(result.error)
      drafts.value = Object.fromEntries(result.drafts.map((draft) => [draft.agentId, draft]))
    } catch (error) {
      errors.report(
        createAppError({
          category: 'backend',
          code: 'agent-library/drafts-read-failed',
          surface: 'toast',
          userMessage:
            i18n.state.AGENT_LIBRARY_DRAFTS_READ_FAILED ??
            'Could not read the unsaved agent edits.',
          technicalMessage: extractMessage(error),
          cause: error,
        }),
      )
    }
  }

  /** Saved Agents in library order, then Agents that exist only as a Draft. */
  const libraryAgents = computed((): LibraryAgent[] => {
    const listed = tasks.value.map((task): LibraryAgent => {
      const draft = drafts.value[task.id]
      return {
        id: task.id,
        ...editableFields(task),
        ...(draft ? editableFields(draft) : {}),
        ...(draft ? { description: draft.description, image: draft.image } : {}),
        saved: true,
        hasDraft: !!draft,
      } as LibraryAgent
    })
    const draftOnly = Object.values(drafts.value)
      .filter((draft) => !tasks.value.some((task) => task.id === draft.agentId))
      .sort((a, b) => a.updatedAt - b.updatedAt)
      .map(
        (draft): LibraryAgent =>
          ({
            id: draft.agentId,
            ...editableFields(draft),
            saved: false,
            hasDraft: true,
          }) as LibraryAgent,
      )
    return [...listed, ...draftOnly]
  })

  async function writeDraft(draft: AgentDraft): Promise<boolean> {
    drafts.value = { ...drafts.value, [draft.agentId]: draft }
    untouchedDrafts.delete(draft.agentId)
    const result = await window.electronAPI.agentMode
      .saveDraft(cloneForIpc(draft))
      .catch((error: unknown) => ({ success: false as const, error: String(error) }))
    if (result.success) return true
    errors.report(
      createAppError({
        category: 'backend',
        code: 'agent-library/draft-save-failed',
        surface: 'toast',
        userMessage:
          i18n.state.AGENT_LIBRARY_DRAFT_SAVE_FAILED ?? 'Could not keep the agent edits.',
        technicalMessage: result.error,
      }),
    )
    return false
  }

  /** The Default Settings as resolved now, so a new Agent does not follow later changes to them. */
  function settingsTemplateFromDefaults(): AgentSessionSettings {
    const bag = textInference.settingsPerPreset?.[HARNESS_CHAT_PRESET] ?? {}
    const resolved = textInference.inferenceForSettings(HARNESS_CHAT_PRESET, {})
    const backend = resolved.inference.backend as LlmBackend
    const { activeModel } = resolved.inference
    const { capabilities: _capabilities, ...agentDefaults } = agentMode.agentDefaults()
    // A new Agent starts unpinned: its runs use the device of the Session they run in.
    // `sessionSettingsFromBag` copies a bag's devices, which a legacy defaults bag may hold.
    const { devices: _leakedDevices, ...fromBag } = sessionSettingsFromBag(
      bag,
      textInference.embeddingBackend,
    )
    return {
      ...fromBag,
      ...cloneForIpc(agentDefaults),
      backend,
      ...(activeModel ? { model: activeModel } : {}),
      ...(backend === 'cloud' && resolved.cloud.selectedProviderId
        ? { cloudProviderId: resolved.cloud.selectedProviderId }
        : {}),
      capabilities: [...AGENT_TEMPLATE_CAPABILITY_IDS],
    }
  }

  /** A new Agent, which exists only as this Draft until it is first saved. */
  async function createAgentDraft(): Promise<AgentDraft> {
    const draft: AgentDraft = {
      agentId: crypto.randomUUID(),
      name: '',
      settingsTemplate: settingsTemplateFromDefaults(),
      steps: [],
      updatedAt: Date.now(),
    }
    drafts.value = { ...drafts.value, [draft.agentId]: draft }
    untouchedDrafts.add(draft.agentId)
    return draft
  }

  watch(
    () => ui.agentLibrary?.agentId,
    (_selected, left) => {
      if (left && untouchedDrafts.has(left)) forgetDraft(left)
    },
  )

  /** Apply an edit to the Agent's Draft, starting one from the saved Agent when it has none. */
  async function editDraft(id: string, edit: AgentDraftEdit): Promise<boolean> {
    const base = drafts.value[id] ?? savedAgent(id)
    if (!base) return false
    const merged = { ...editableFields(base), ...edit }
    const draft: AgentDraft = {
      agentId: id,
      name: merged.name ?? '',
      settingsTemplate: cloneForIpc(merged.settingsTemplate ?? {}),
      steps: (merged.steps ?? []).map((step) => ({ id: step.id, prompt: step.prompt })),
      updatedAt: Date.now(),
      ...(merged.description !== undefined ? { description: merged.description } : {}),
      ...(merged.image !== undefined ? { image: merged.image } : {}),
    }
    return writeDraft(draft)
  }

  /** Change some of the Draft's Settings Template, keeping the rest. */
  async function editDraftSettings(id: string, change: AgentSessionSettings): Promise<boolean> {
    const base = drafts.value[id] ?? savedAgent(id)
    if (!base) return false
    return editDraft(id, { settingsTemplate: { ...base.settingsTemplate, ...change } })
  }

  /** Why the Agent's Draft cannot be saved yet; null when it can, or when there is none. */
  function draftBlocker(id: string): SaveTaskBlocker | null {
    const draft = drafts.value[id]
    if (!draft) return null
    return saveBlocker(draft) ?? (draftSettingsProblems(id).length > 0 ? 'settings' : null)
  }

  /** What in the Draft's Settings Template cannot be used right now. */
  function draftSettingsProblems(id: string): SessionSettingsProblem[] {
    const draft = drafts.value[id]
    return draft ? agentMode.problemsOf(draft.settingsTemplate) : []
  }

  /**
   * Replace the Agent's editable fields with its Draft and remove the Draft. Runs in flight keep
   * the copy they started with; the next run uses the saved Agent.
   */
  async function saveAgentDraft(id: string): Promise<SaveTaskResult> {
    const draft = drafts.value[id]
    if (!draft) return { ok: false, reason: 'no-task' }
    const blocker = draftBlocker(id)
    if (blocker) return { ok: false, reason: blocker }
    const saved = savedAgent(id)
    const now = Date.now()
    const {
      description: _description,
      image: _image,
      ...kept
    } = saved ?? {
      id,
      createdAt: now,
      updatedAt: now,
    }
    const task: AgentTask = {
      ...kept,
      name: draft.name.trim(),
      ...(draft.description?.trim() ? { description: draft.description.trim() } : {}),
      ...(draft.image ? { image: draft.image } : {}),
      settingsTemplate: cloneForIpc(draft.settingsTemplate),
      steps: draft.steps.map((step) => ({ id: step.id, prompt: step.prompt })),
      updatedAt: saved ? Math.max(now, saved.updatedAt + 1) : now,
    } as AgentTask
    if (saved) replaceTask(task)
    // Applied before the write, so a run marking or settling the Agent meanwhile writes it too.
    if (!(await persistTask(task))) {
      if (saved) restoreEditableFields(saved)
      return { ok: false, reason: 'persist-failed' }
    }
    if (!saved) tasks.value = [...tasks.value, task]
    await removeDraft(id)
    return { ok: true, task }
  }

  /** The first free name in a "{name} (word)" then "{name} (word {n})" series. */
  function freeSeriesName(
    name: string,
    taken: ReadonlySet<string>,
    first: string,
    numbered: string,
  ): string {
    if (!taken.has(first)) return first
    for (let n = 2; ; n++) {
      const candidate = fillTemplate(numbered, { name, n })
      if (!taken.has(candidate)) return candidate
    }
  }

  function copyName(name: string): string {
    return freeSeriesName(
      name,
      new Set(tasks.value.map((task) => task.name)),
      fillTemplate(i18n.state.AGENT_LIBRARY_COPY_NAME ?? '{name} (copy)', { name }),
      i18n.state.AGENT_LIBRARY_COPY_NAME_N ?? '{name} (copy {n})',
    )
  }

  /** An imported Agent keeps a free name; a taken one becomes "{name} (import)". */
  function importName(name: string): string {
    const taken = new Set(tasks.value.map((task) => task.name))
    if (!taken.has(name)) return name
    return freeSeriesName(
      name,
      taken,
      fillTemplate(i18n.state.AGENT_LIBRARY_IMPORT_NAME ?? '{name} (import)', { name }),
      i18n.state.AGENT_LIBRARY_IMPORT_NAME_N ?? '{name} (import {n})',
    )
  }

  /** A new saved Agent from the saved definition only: no runs, Schedules, outcome or Session. */
  async function duplicateAgent(id: string): Promise<DuplicateAgentResult> {
    const original = savedAgent(id)
    if (!original) return { ok: false, reason: 'no-task' }
    const {
      id: _id,
      createdAt: _createdAt,
      updatedAt: _updatedAt,
      lastOutcome: _lastOutcome,
      activeRuns: _activeRuns,
      schedules: _schedules,
      sessionRef: _sessionRef,
      workspaceDir: _workspaceDir,
      ...definition
    } = original
    const now = Date.now()
    const steps = original.steps.map((step) => ({ ...step, id: crypto.randomUUID() }))
    const copyStepIdFor = new Map(original.steps.map((step, at) => [step.id, steps[at].id]))
    const task: AgentTask = {
      ...definition,
      id: crypto.randomUUID(),
      name: copyName(original.name),
      settingsTemplate: cloneForIpc(original.settingsTemplate),
      steps,
      createdAt: now,
      updatedAt: now,
    }
    const persisted = await persistTask(task, {
      code: 'agent-tasks/duplicate-failed',
      userMessage: i18n.state.AGENT_LIBRARY_DUPLICATE_FAILED ?? 'Could not duplicate the agent.',
    })
    if (!persisted) return { ok: false, reason: 'persist-failed' }
    tasks.value = [...tasks.value, task]
    const draft = drafts.value[id]
    if (draft) {
      const carried = await writeDraft({
        ...cloneForIpc(draft),
        agentId: task.id,
        name: draft.name.trim() === original.name.trim() ? task.name : draft.name,
        steps: draft.steps.map((step) => ({
          ...step,
          id: copyStepIdFor.get(step.id) ?? crypto.randomUUID(),
        })),
        updatedAt: now,
      })
      if (!carried) forgetDraft(task.id)
    }
    return { ok: true, task }
  }

  /** Write the Agent's definition to a file the user picks; cancelling is quiet. */
  async function exportAgent(id: string): Promise<ExportAgentResult> {
    const task = savedAgent(id)
    if (!task) return { ok: false, reason: 'no-task' }
    const share = agentShareFromTask(task)
    const fileName = `${windowsSafeFileName(share.agent.name) || 'Agent'}.json`
    const bytes = new TextEncoder().encode(serializeAgentShare(share))
    const result = await window.electronAPI
      .saveBytesToPickedFile(bytes, fileName)
      .catch((error: unknown) => ({ success: false as const, error: String(error) }))
    if (!result.success) {
      errors.report(
        createAppError({
          category: 'backend',
          code: 'agent-library/export-failed',
          surface: 'toast',
          userMessage: i18n.state.AGENT_LIBRARY_EXPORT_FAILED ?? 'Could not export the agent.',
          technicalMessage: result.error,
        }),
      )
      return { ok: false, reason: 'save-failed' }
    }
    return result.data ? { ok: true, path: result.data } : { ok: false, reason: 'canceled' }
  }

  /** Read a picked file as an Agent file; null, and toasted, when it is not one. */
  async function importAgentFile(file: File): Promise<AgentShare | null> {
    const share = parseAgentShare(await file.text())
    if (!share) {
      errors.report(
        createAppError({
          category: 'validation',
          code: 'agent-library/import-invalid',
          surface: 'toast',
          userMessage: fillTemplate(
            i18n.state.AGENT_LIBRARY_INVALID_FILE ?? '“{file}” is not an AI Playground Agent file.',
            { file: file.name },
          ),
        }),
      )
    }
    return share
  }

  /** Add an Agent file's definition as a new saved Agent. */
  async function importAgentShare(share: AgentShare): Promise<ImportAgentResult> {
    const task = taskFromAgentShare(share, importName(share.name))
    const persisted = await persistTask(task, {
      code: 'agent-library/import-failed',
      userMessage: i18n.state.AGENT_LIBRARY_IMPORT_FAILED ?? 'Could not import the agent.',
    })
    if (!persisted) return { ok: false, reason: 'persist-failed' }
    tasks.value = [...tasks.value, task]
    return { ok: true, task }
  }

  /** Drop the Agent's Draft; the saved Agent shows again, and an unsaved one is gone. */
  async function discardAgentDraft(id: string): Promise<boolean> {
    return removeDraft(id)
  }

  function forgetDraft(id: string): void {
    untouchedDrafts.delete(id)
    const { [id]: _removed, ...rest } = drafts.value
    drafts.value = rest
  }

  async function removeDraft(id: string): Promise<boolean> {
    if (!drafts.value[id]) return true
    if (untouchedDrafts.has(id)) {
      forgetDraft(id)
      return true
    }
    const result = await window.electronAPI.agentMode
      .deleteDraft(id)
      .catch((error: unknown) => ({ success: false as const, error: String(error) }))
    if (!result.success) {
      errors.report(
        createAppError({
          category: 'backend',
          code: 'agent-library/draft-delete-failed',
          surface: 'toast',
          userMessage:
            i18n.state.AGENT_LIBRARY_DRAFT_DELETE_FAILED ?? 'Could not remove the agent edits.',
          technicalMessage: result.error,
        }),
      )
      return false
    }
    forgetDraft(id)
    return true
  }

  /** Set, pause or resume the Agent's Schedule in one Session. */
  async function setSchedule(
    id: string,
    schedule: AgentTaskSchedule,
    sessionRef: string,
  ): Promise<SetScheduleResult> {
    const problem = scheduleProblem(schedule)
    if (problem) return { ok: false, reason: 'invalid', problem }
    const saved = tasks.value.find((entry) => entry.id === id)
    if (!saved) return { ok: false, reason: 'no-task' }
    if (!sessionRef) return { ok: false, reason: 'no-session' }
    const { every, unit, startAt, enabled } = schedule
    // Editing a new-Session Schedule keeps its mode (and the Session it created), whatever it names.
    const existing = scheduleIn(saved, sessionRef)
    const newSession = existing?.newSessionEachRun
      ? { newSessionEachRun: true as const }
      : existing?.newSessionOnFirstRun
        ? {
            newSessionOnFirstRun: true as const,
            ...(existing.createdSessionRef
              ? { createdSessionRef: existing.createdSessionRef }
              : {}),
          }
        : {}
    return writeSchedule(id, sessionRef, {
      sessionRef,
      every,
      unit,
      startAt,
      enabled,
      ...newSession,
      ...(enabled ? { nextRunAt: nextSlotAfter(schedule, Date.now()) } : {}),
    })
  }

  /** Remove the Agent's Schedule in a Session. */
  async function removeSchedule(id: string, sessionRef: string): Promise<boolean> {
    return (await writeSchedule(id, sessionRef, undefined)).ok
  }

  async function writeSchedule(
    id: string,
    sessionRef: string,
    schedule: AgentSessionSchedule | undefined,
  ): Promise<SetScheduleResult> {
    const saved = savedAgent(id)
    if (!saved) return { ok: false, reason: 'no-task' }
    // Applied before the write, so a run marking or settling the Task meanwhile writes it too.
    const task = replaceTask(withSchedule(saved, sessionRef, schedule))
    if (await persistTask(task)) return { ok: true, task }
    const latest = savedAgent(id)
    if (latest) replaceTask(withSchedule(latest, sessionRef, scheduleIn(saved, sessionRef)))
    return { ok: false, reason: 'persist-failed' }
  }

  /** The Agent's Schedule in a Session. */
  function taskSchedule(id: string, sessionRef: string): TaskScheduleState {
    const task = savedAgent(id)
    const entry = task ? scheduleIn(task, sessionRef) : undefined
    if (!entry) return {}
    const { every, unit, startAt, enabled, nextRunAt } = entry
    return {
      schedule: { every, unit, startAt, enabled },
      ...(nextRunAt !== undefined ? { nextRunAt } : {}),
    }
  }

  // Agent Library Schedules: only for a saved Agent.
  /** Schedule a saved Agent in a Session that does not schedule it yet. */
  async function addSchedule(
    id: string,
    sessionRef: string,
    schedule: AgentTaskSchedule,
  ): Promise<AddScheduleResult> {
    const task = savedAgent(id)
    if (!task) return { ok: false, reason: 'no-task' }
    if (!sessionsStore.sessions[sessionRef]) return { ok: false, reason: 'no-session' }
    if (scheduleIn(task, sessionRef)) return { ok: false, reason: 'already-scheduled' }
    return setSchedule(id, schedule, sessionRef)
  }

  /**
   * A Schedule keyed by a synthetic id, so it needs no existing Session and more than one can
   * exist per Agent. `newSessionOnFirstRun` creates its Session on its first run and reuses it;
   * `newSessionEachRun` creates a fresh one every run.
   */
  async function addSyntheticSchedule(
    id: string,
    schedule: AgentTaskSchedule,
    mode: 'newSessionEachRun' | 'newSessionOnFirstRun',
  ): Promise<AddScheduleResult> {
    const problem = scheduleProblem(schedule)
    if (problem) return { ok: false, reason: 'invalid', problem }
    if (!savedAgent(id)) return { ok: false, reason: 'no-task' }
    const sessionRef = newSessionScheduleKey()
    const { every, unit, startAt, enabled } = schedule
    return writeSchedule(id, sessionRef, {
      sessionRef,
      every,
      unit,
      startAt,
      enabled,
      ...(mode === 'newSessionEachRun'
        ? { newSessionEachRun: true as const }
        : { newSessionOnFirstRun: true as const }),
      ...(enabled ? { nextRunAt: nextSlotAfter(schedule, Date.now()) } : {}),
    })
  }

  /** A "new Session every run" Schedule: a fresh Session each time it fires. */
  async function addNewSessionSchedule(
    id: string,
    schedule: AgentTaskSchedule,
  ): Promise<AddScheduleResult> {
    return addSyntheticSchedule(id, schedule, 'newSessionEachRun')
  }

  /**
   * What a Session created for the Agent's Schedules carries: the Agent's own tools, or
   * Assistant's defaults when its Template names none, so the Session is never pinned bare.
   */
  function sessionCapabilities(task: AgentTask): string[] {
    return task.settingsTemplate.capabilities ?? agentMode.agentDefaults().capabilities
  }

  /**
   * A "new Session on first run" Schedule: nothing exists until it first fires, then the
   * Session it created is reused for every later run of the same Schedule.
   */
  async function addScheduleToNewSession(
    id: string,
    schedule: AgentTaskSchedule,
  ): Promise<AddScheduleResult> {
    return addSyntheticSchedule(id, schedule, 'newSessionOnFirstRun')
  }

  function agentSchedules(id: string): AgentScheduleEntry[] {
    const task = savedAgent(id)
    return (task?.schedules ?? []).map(
      ({
        sessionRef,
        every,
        unit,
        startAt,
        enabled,
        nextRunAt,
        newSessionEachRun,
        newSessionOnFirstRun,
        createdSessionRef,
      }) => ({
        sessionRef,
        schedule: { every, unit, startAt, enabled },
        ...(nextRunAt !== undefined ? { nextRunAt } : {}),
        ...(newSessionEachRun ? { newSessionEachRun: true } : {}),
        ...(newSessionOnFirstRun ? { newSessionOnFirstRun: true } : {}),
        ...(createdSessionRef ? { createdSessionRef } : {}),
      }),
    )
  }

  /** Existing Sessions a saved Agent can still be scheduled in, most recent first. */
  function schedulableSessions(id: string): SessionSummary[] {
    const task = savedAgent(id)
    if (!task) return []
    return sessionsStore.orderedSessions.filter((session) => !scheduleIn(task, session.id))
  }

  /** Every Agent's Schedule in the Session, in library order. */
  function sessionSchedules(sessionRef: string): SessionScheduleEntry[] {
    return tasks.value.flatMap((task) => {
      const entry = scheduleIn(task, sessionRef)
      if (!entry) return []
      const { every, unit, startAt, enabled, nextRunAt } = entry
      return [
        {
          agentId: task.id,
          schedule: { every, unit, startAt, enabled },
          ...(nextRunAt !== undefined ? { nextRunAt } : {}),
        },
      ]
    })
  }

  /** Saved Agents an existing Session can still schedule, in library order. */
  function schedulableAgents(sessionRef: string): AgentTask[] {
    if (!sessionsStore.sessions[sessionRef]) return []
    return tasks.value.filter((task) => !scheduleIn(task, sessionRef))
  }

  /** Ids of the Agents with a Schedule in the Session, paused ones included. */
  function agentsScheduledIn(sessionRef: string): string[] {
    return tasks.value.filter((task) => scheduleIn(task, sessionRef)).map((task) => task.id)
  }

  /** The Agent's run in a Session, the open one by default, or its last outcome. */
  function taskState(id: string, sessionRef = sessionsStore.openSessionId): TaskState {
    const run = sessionRef ? runIn(id, sessionRef) : undefined
    if (run) {
      const turn = pausedTurnOf(run)
      if (!turn) return { running: { ...run } }
      const reason = turn.pauseReason
      return { running: { ...run, paused: reason ? { reason } : {} } }
    }
    return { idle: savedAgent(id)?.lastOutcome }
  }

  /** What in the Task's Settings Template cannot be used right now; empty when it can run. */
  function taskProblems(id: string): SessionSettingsProblem[] {
    const task = savedAgent(id)
    return task ? agentMode.problemsOf(task.settingsTemplate) : []
  }

  /** Start an Agent Run in the open Session; refused while it cannot run or already runs there. */
  async function runTask(id: string, prompt = ''): Promise<RunTaskResult> {
    const slot = runSlot(id, sessionsStore.openSessionId ?? '')
    if (starting.has(slot)) return { ok: false, reason: 'running' }
    starting.add(slot)
    try {
      return await startManualRun(id, prompt)
    } finally {
      starting.delete(slot)
    }
  }

  async function startManualRun(id: string, prompt: string): Promise<RunTaskResult> {
    const capabilities = savedAgent(id)?.settingsTemplate.capabilities
    await agentMode.loadMcpServersFor(capabilities ?? [])
    // Looked up after the wait, which a delete or a second Run may have overtaken.
    const checked = savedAgent(id)
    if (!checked) return { ok: false, reason: 'no-task' }
    const open = sessionsStore.openSessionId
    if (open && runsIn(id, open)) return { ok: false, reason: 'running' }
    const problems = taskProblems(id)
    if (problems.length > 0) {
      const message = describeSettingsProblems(problems, i18n.state)
      return { ok: false, reason: 'settings-problems', problems, message }
    }
    const refusal = await chatModelRefusal(checked.settingsTemplate, checked.steps)
    if (refusal) return { ok: false, ...refusal }
    const sessionRef = await sessionsStore.ensureOpenSession()
    if (!sessionRef) return { ok: false, reason: 'no-session' }
    if (!(await sessionsStore.readyWorkspaceForTurn(sessionRef))) {
      return { ok: false, reason: 'missing-workspace' }
    }
    if (!(await readyAgentWorkspaceForTurn(id))) return { ok: false, reason: 'missing-workspace' }
    // The download may have taken long enough for a delete or a Scheduled Run to overtake it.
    const task = savedAgent(id)
    if (!task) return { ok: false, reason: 'no-task' }
    if (runsIn(id, sessionRef)) return { ok: false, reason: 'running' }
    await startRun(task, sessionRef, false, prompt)
    return { ok: true }
  }

  /** A Scheduled Run nobody watches: a refusal is kept as the outcome and toasted. */
  async function runScheduled(id: string, sessionRef: string): Promise<void> {
    const slotTask = stillScheduled(id, sessionRef)
    if (!slotTask) return
    const entry = scheduleIn(slotTask, sessionRef)
    if (entry?.newSessionEachRun === true) {
      await runScheduledInNewSession(slotTask, sessionRef)
      return
    }
    if (entry?.newSessionOnFirstRun === true) {
      await runScheduledInOwnSession(slotTask, sessionRef)
      return
    }
    await agentMode.loadMcpServersFor(slotTask.settingsTemplate.capabilities ?? [])
    // A delete, pause or manual Run may have overtaken the wait.
    const task = stillScheduled(id, sessionRef)
    if (!task) return
    const refusal = scheduledRefusal(task)
    if (!refusal) {
      await startRun(task, sessionRef, true)
      return
    }
    await recordNotStarted(task, refusal, true)
  }

  /**
   * A new-Session slot: the Session is created here, and the Agent runs there once
   * (one run of it at a time, in any Session). Its key is the Schedule's, not the
   * new Session's, so the run still checks the Schedule it fired from.
   */
  async function runScheduledInNewSession(task: AgentTask, scheduleRef: string): Promise<void> {
    if (agentRunInFlight(task.id)) return
    newSessionFiring.add(task.id)
    try {
      await agentMode.loadMcpServersFor(task.settingsTemplate.capabilities ?? [])
      // A delete, pause or manual Run may have overtaken the wait.
      const current = stillScheduled(task.id, scheduleRef)
      if (!current) return
      if (agentRunInFlight(task.id, true)) return
      const refusal = scheduledRefusal(current)
      if (refusal) {
        await recordNotStarted(current, refusal, true)
        return
      }
      let sessionRef: string
      try {
        sessionRef = await sessionsStore.createReachable(sessionCapabilities(current))
      } catch (error) {
        if (!deleting.has(task.id)) await recordNotStarted(current, extractMessage(error), true)
        return
      }
      await startRun(current, sessionRef, true, '', undefined, scheduleRef)
    } finally {
      newSessionFiring.delete(task.id)
    }
  }

  /**
   * A "new Session on first run" slot: its Session is created here the first time it fires,
   * remembered on the Schedule, then reused for every later run of that Schedule.
   */
  async function runScheduledInOwnSession(task: AgentTask, scheduleRef: string): Promise<void> {
    const entry = scheduleIn(task, scheduleRef)
    const created = entry?.createdSessionRef
    if (created && sessionsStore.sessions[created]) {
      await agentMode.loadMcpServersFor(task.settingsTemplate.capabilities ?? [])
      const current = stillScheduled(task.id, scheduleRef)
      if (!current || runsIn(task.id, created) || starting.has(runSlot(task.id, created))) {
        return
      }
      const refusal = scheduledRefusal(current)
      if (!refusal) {
        await startRun(current, created, true, '', undefined, scheduleRef)
        return
      }
      await recordNotStarted(current, refusal, true)
      return
    }
    newSessionFiring.add(task.id)
    try {
      await agentMode.loadMcpServersFor(task.settingsTemplate.capabilities ?? [])
      // A delete, pause or manual Run may have overtaken the wait.
      const current = stillScheduled(task.id, scheduleRef)
      if (!current) return
      if (agentRunInFlight(task.id, true)) return
      const refusal = scheduledRefusal(current)
      if (refusal) {
        await recordNotStarted(current, refusal, true)
        return
      }
      let sessionRef: string
      try {
        sessionRef = await sessionsStore.createReachable(sessionCapabilities(current))
      } catch (error) {
        if (!deleting.has(task.id)) await recordNotStarted(current, extractMessage(error), true)
        return
      }
      await sessionsStore.rename(sessionRef, current.name)
      await rememberCreatedSession(current.id, scheduleRef, sessionRef)
      await startRun(current, sessionRef, true, '', undefined, scheduleRef)
    } finally {
      newSessionFiring.delete(task.id)
    }
  }

  /** Points a "new Session on first run" Schedule at the Session it created. */
  async function rememberCreatedSession(
    taskId: string,
    scheduleRef: string,
    createdSessionRef: string,
  ): Promise<void> {
    const task = savedAgent(taskId)
    const entry = task ? scheduleIn(task, scheduleRef) : undefined
    if (!task || !entry) return
    await writeSchedule(taskId, scheduleRef, { ...entry, createdSessionRef })
  }

  async function recordNotStarted(task: AgentTask, message: string, scheduled: boolean) {
    await recordOutcome(task.id, { kind: 'failed', reason: 'not-started', message }, scheduled)
  }

  function stillScheduled(id: string, sessionRef: string): AgentTask | undefined {
    const task = savedAgent(id)
    if (!task || scheduleIn(task, sessionRef)?.enabled !== true) return undefined
    if (runsIn(id, sessionRef) || starting.has(runSlot(id, sessionRef))) return undefined
    if (deleting.has(id)) return undefined
    return task
  }

  function scheduledRefusal(task: AgentTask): string | null {
    if (!presets.presets.some((preset) => isHarnessChatPreset(preset.name))) {
      return i18n.state.AGENT_TASK_PRESET_UNAVAILABLE ?? 'The Assistant preset is not available.'
    }
    const needsMcp = (task.settingsTemplate.capabilities ?? []).some((id) =>
      id.startsWith(MCP_CAPABILITY_PREFIX),
    )
    if (needsMcp && !mcp.serversLoaded) {
      return fillTemplate(
        i18n.state.AGENT_TASK_MCP_UNAVAILABLE ?? 'The MCP servers could not be loaded: {error}',
        { error: mcp.configError ?? '' },
      )
    }
    const problems = taskProblems(task.id)
    if (problems.length > 0) return describeSettingsProblems(problems, i18n.state)
    return null
  }

  /** The Agents `/agents` lists on a Channel. */
  const startableAgents = computed(() =>
    tasks.value
      .filter((task) => task.startableFromChannel)
      .map((task) => ({ agentId: task.id, name: task.name })),
  )

  /** Lets a Channel list and start the Agent, or no longer; written at once like a Schedule. */
  async function setStartableFromChannel(id: string, startable: boolean): Promise<boolean> {
    const saved = savedAgent(id)
    if (!saved) return false
    const { startableFromChannel: _was, ...rest } = saved
    const task = replaceTask(startable ? { ...rest, startableFromChannel: true } : rest)
    if (await persistTask(task)) return true
    const latest = savedAgent(id)
    if (latest) replaceTask({ ...latest, startableFromChannel: saved.startableFromChannel })
    return false
  }

  /**
   * An Agent Run a Channel asked for, in that Channel's Session on the Agent's Settings Template.
   * Like a Scheduled Run nobody watches, a missing model is asked for by its turn.
   */
  async function startFromChannel(
    id: string,
    sessionRef: string,
    origin: AgentAnswerOrigin,
    prompt = '',
  ): Promise<ChannelStartResult> {
    const notStartable = () => ({
      ok: false as const,
      reason: 'no-task' as const,
      message:
        i18n.state.AGENT_TASK_NOT_STARTABLE_FROM_CHANNEL ??
        'This agent can no longer be started from a Channel.',
    })
    const slot = runSlot(id, sessionRef)
    if (!savedAgent(id)?.startableFromChannel) return notStartable()
    const running = agentRunIn(sessionRef)
    if (running || starting.has(slot) || minting.has(slot)) {
      return { ok: false, reason: 'task-locked', message: running?.name ?? '' }
    }
    if (sessionBusy(sessionRef)) return { ok: false, reason: 'busy', message: '' }
    starting.add(slot)
    try {
      const capabilities = savedAgent(id)?.settingsTemplate
      await agentMode.loadMcpServersFor(capabilities?.capabilities ?? [])
      // A delete, an edit or another run may have overtaken the wait.
      const task = savedAgent(id)
      if (!task?.startableFromChannel || deleting.has(id)) return notStartable()
      if (agentRunIn(sessionRef)) return { ok: false, reason: 'task-locked', message: '' }
      const refusal = scheduledRefusal(task)
      if (refusal) return { ok: false, reason: 'settings-problems', message: refusal }
      const failed = await startRun(task, sessionRef, false, prompt, origin)
      return failed === null ? { ok: true } : { ok: false, reason: 'not-started', message: failed }
    } finally {
      starting.delete(slot)
    }
  }

  /**
   * A message to an Agent Run's Harness Session is a Follow-up on its Agent's saved Settings
   * Template; undefined when the Harness Session is no saved Agent's run. The run keeps the
   * device picks it inherited at start — the template's unpinned services stay unpinned for
   * the *next* run, not re-resolved mid-conversation.
   */
  function followUpOf(
    harnessSessionId: string,
  ): { settings: AgentSessionSettings; followUp: AgentFollowUpTag } | undefined {
    const session = agentMode.sessions[harnessSessionId]
    const taskId = session?.taskRun?.taskId
    const agent = taskId ? savedAgent(taskId) : undefined
    if (!agent) return undefined
    return {
      settings: mergeDevicePicks(cloneForIpc(agent.settingsTemplate), session?.settings?.devices),
      followUp: { agentId: agent.id, agentName: agent.name },
    }
  }

  /**
   * An unpinned Settings Template's run uses the device of the Session it runs in: read the
   * host Session's pick for the run's backend service and fill it in. A template pin wins; a
   * read that fails leaves the machine selection.
   */
  async function inheritSessionDevice(
    sessionRef: string,
    template: AgentSessionSettings,
  ): Promise<AgentSessionSettings> {
    const service = deviceServiceOfBackend(template.backend)
    if (template.devices?.[service]) return template
    try {
      const result = await window.electronAPI.sessions.readSettings(sessionRef)
      if (!result.success) return template
      const pick = sessionDevicePickFrom(result.settings, result.selectedPreset, service)
      return pick ? mergeDevicePicks(template, { [service]: pick }) : template
    } catch {
      return template
    }
  }

  /**
   * A run gets a fresh Harness Session in its Session, so it carries no earlier context. Returns
   * why it did not start, or null; a run overtaken by a delete or another run counts as started.
   * `scheduleRef` is the Session a Scheduled Run is keyed by — the Schedule's synthetic key
   * for a new-Session one, whose entry a run in the fresh Session must still answer to.
   */
  async function startRun(
    task: AgentTask,
    sessionRef: string,
    scheduled: boolean,
    prompt = '',
    origin?: AgentAnswerOrigin,
    scheduleRef = sessionRef,
  ): Promise<string | null> {
    const id = task.id
    const slot = runSlot(id, sessionRef)
    const plan = cloneForIpc(task)
    minting.add(slot)
    let harness: { harnessSessionId: string; workspaceDir: string }
    try {
      const result = await window.electronAPI.sessions.taskRunHarness(sessionRef)
      if (!result.success) throw new Error(result.error)
      harness = result.harness
    } catch (error) {
      minting.delete(slot)
      const message = extractMessage(error)
      if (!deleting.has(id)) await recordNotStarted(task, message, scheduled)
      return message
    }
    minting.delete(slot)
    // Fill unpinned device services from the host Session before anything reads the plan —
    // the session record, a waiting run's later send, and the turn all see the same picks.
    plan.settingsTemplate = await inheritSessionDevice(sessionRef, plan.settingsTemplate)
    // A delete, pause or manual Run may have overtaken the wait.
    const current = savedAgent(id)
    if (!current || runIn(id, sessionRef) || deleting.has(id)) return null
    if (scheduled && scheduleIn(current, scheduleRef)?.enabled !== true) return null
    const sessionId = agentMode.createSession({
      id: harness.harnessSessionId,
      sessionRef,
      workspaceDir: harness.workspaceDir,
      settings: cloneForIpc(plan.settingsTemplate),
      presetName: HARNESS_CHAT_PRESET,
      title: plan.name,
      taskId: plan.id,
      taskRun: {
        taskId: plan.id,
        taskName: plan.name,
        startedAt: Date.now(),
        trigger: origin ? 'channel' : scheduled ? 'scheduled' : 'manual',
        ...(origin ? { channel: origin.channel } : {}),
        ...(prompt.trim() ? { input: prompt.trim() } : {}),
      },
    })
    runContexts[sessionId] = {
      plan,
      abort: new AbortController(),
      scheduled,
      prompt,
      ...(origin ? { origin } : {}),
    }
    runs.value = {
      ...runs.value,
      [sessionId]: { taskId: id, sessionId, sessionRef },
    }
    if (!origin) {
      void sendRun(sessionId)
      return null
    }
    // The Channel hears a refused run turn as the start's own refusal.
    return sendRun(sessionId)
  }

  /** A Session runs one turn at a time: a run due while it has one in flight waits for it. */
  function sessionBusy(sessionRef: string): boolean {
    return !!sessionsStore.turns[sessionRef]
  }

  watch(
    () => sessionsStore.turns,
    () => {
      for (const run of Object.values(runs.value)) {
        if (run.waiting && !sessionBusy(run.sessionRef)) {
          void sendRun(run.sessionId)
        }
      }
    },
  )

  /** The Agent whose run is in flight in the Session, a running Follow-up included. */
  function agentRunIn(sessionRef: string): AgentTask | undefined {
    const run = agentRunsInFlight.value.find((entry) => entry.sessionRef === sessionRef)
    return run ? savedAgent(run.taskId) : undefined
  }

  /** The Agent whose folders are in effect: the picked one, else the one running here. */
  const activeAgent = computed((): AgentTask | undefined => {
    const open = sessionsStore.openSessionId
    return pickedAgent.value ?? (open ? agentRunIn(open) : undefined)
  })

  /** Agents whose own Workspace folder no longer exists, as last checked. */
  const missingAgentWorkspaces = ref<Record<string, MissingWorkspace>>({})

  function noteAgentMissing(agentId: string, missing: MissingWorkspace | null): void {
    const { [agentId]: _was, ...rest } = missingAgentWorkspaces.value
    missingAgentWorkspaces.value = missing ? { ...rest, [agentId]: missing } : rest
  }

  /** Checks on disk whether the Agent's own Workspace is missing; null when it has none. */
  async function checkAgentWorkspace(agentId: string): Promise<MissingWorkspace | null> {
    const own = savedAgent(agentId)?.settingsTemplate.folderOverrides?.workspace
    let missing: MissingWorkspace | null = null
    if (own) {
      const present = await window.electronAPI.isFolderPath(own.hostPath).catch((error) => {
        errors.report(error, { code: 'agent-tasks/check-workspace-failed', surface: 'silent' })
        return true
      })
      if (!present) {
        const name = folderBaseName(own.hostPath) || own.hostPath
        missing = { folderId: own.id, hostPath: own.hostPath, name }
      }
    }
    noteAgentMissing(agentId, missing)
    return missing
  }

  watch(
    () => [activeAgent.value?.id, activeAgent.value?.settingsTemplate.folderOverrides?.workspace],
    ([id]) => {
      if (typeof id === 'string') void checkAgentWorkspace(id)
    },
    { immediate: true },
  )

  /** Re-points the Agent's own Workspace at a folder the user picks, keeping its id and slug. */
  async function locateAgentWorkspace(
    agentId: string,
  ): Promise<'located' | 'cancelled' | MountedFolderRefusal> {
    let hostPath: string | undefined
    let refusal: MountedFolderRefusal | undefined
    try {
      hostPath = await pickWorkstationFolder()
      const agent = savedAgent(agentId)
      if (!hostPath || !agent) return 'cancelled'
      refusal = mountedFolderRefusal(hostPath, {
        homeFolder: await window.electronAPI.getHomePath(),
        mountedFolders: editableFolders(agent.settingsTemplate.folderOverrides?.folders ?? []),
      })
    } catch (error) {
      errors.report(error, { code: 'agent-tasks/locate-workspace-failed', surface: 'toast' })
      return 'cancelled'
    }
    if (refusal) return refusal
    const previous = savedAgent(agentId)
    const workspaceId = previous?.settingsTemplate.folderOverrides?.workspace?.id
    if (!previous || !hostPath || !workspaceId) return 'cancelled'
    if (!(await persistTask(replaceTask(withWorkspaceAt(previous, hostPath))))) {
      replaceTask(previous)
      return 'cancelled'
    }
    const draft = drafts.value[agentId]
    if (draft?.settingsTemplate.folderOverrides?.workspace?.id === workspaceId) {
      await writeDraft(withWorkspaceAt(cloneForIpc(draft), hostPath))
    }
    return (await checkAgentWorkspace(agentId)) === null ? 'located' : 'cancelled'
  }

  /** Whether an interactive run may start: a missing own Workspace is asked about first. */
  async function readyAgentWorkspaceForTurn(agentId: string): Promise<boolean> {
    const missing = await checkAgentWorkspace(agentId)
    if (!missing) return true
    let refusal: MountedFolderRefusal | undefined
    for (;;) {
      const agent = savedAgent(agentId)
      if (!agent) return false
      const choice = await requestMissingWorkspace({
        missing,
        refusal,
        agent: { id: agent.id, name: agent.name },
      })
      if (choice === 'edit-agent') {
        ui.openAgentLibrary({ agentId })
        return false
      }
      if (choice !== 'locate') return false
      const located = await locateAgentWorkspace(agentId)
      if (located === 'located') return true
      refusal = located === 'cancelled' ? undefined : located
    }
  }

  /** Each Session's prompt waiting for its Agent Run or queued Channel messages. Memory only. */
  const queuedPrompts = ref<Record<string, HeldPrompt>>({})
  const queuedHolds: Record<string, { release: (go: boolean) => void; prompt?: string }> = {}
  /** Held prompts whose Session was left before the run ended, for its prompt bar to take back. */
  const unsentPrompts: Record<string, string> = {}

  function releaseQueuedPrompt(sessionRef: string, go: boolean): void {
    const hold = queuedHolds[sessionRef]
    if (!hold) return
    delete queuedHolds[sessionRef]
    const { [sessionRef]: _released, ...rest } = queuedPrompts.value
    queuedPrompts.value = rest
    hold.release(go)
  }

  /**
   * Resolves once the Session's Agent Run (ADR-0005), the Channel messages queued in it and its
   * last turn are over; false if unsent.
   */
  function afterAgentRun(sessionRef: string | null, prompt?: string): Promise<boolean> {
    if (!sessionRef) return Promise.resolve(true)
    const run = agentRunIn(sessionRef)
    if (!run && !queuedChannelMessages.holdsPrompts(sessionRef)) return Promise.resolve(true)
    releaseQueuedPrompt(sessionRef, false)
    const held: HeldPrompt = run
      ? { behind: 'agent-run', name: run.name }
      : { behind: 'channel-messages' }
    queuedPrompts.value = { ...queuedPrompts.value, [sessionRef]: held }
    return new Promise((release) => (queuedHolds[sessionRef] = { release, prompt }))
  }

  function cancelQueuedPrompt(sessionRef: string): void {
    releaseQueuedPrompt(sessionRef, false)
  }

  /** The held prompt of a Session the user left, handed out once. */
  function takeUnsentPrompt(sessionRef: string): string | undefined {
    const prompt = unsentPrompts[sessionRef]
    delete unsentPrompts[sessionRef]
    return prompt
  }

  // A held prompt is sent by the prompt bar's mode, which follows the open Session.
  watch(
    () => sessionsStore.openSessionId,
    (open) => {
      for (const sessionRef of Object.keys(queuedHolds)) {
        if (sessionRef !== open) handBackQueuedPrompt(sessionRef)
      }
    },
  )

  function handBackQueuedPrompt(sessionRef: string): void {
    const held = queuedPrompts.value[sessionRef]
    const prompt = queuedHolds[sessionRef]?.prompt
    if (prompt) unsentPrompts[sessionRef] = prompt
    releaseQueuedPrompt(sessionRef, false)
    const template =
      held?.behind === 'channel-messages'
        ? prompt
          ? (i18n.state.CHANNEL_QUEUED_PROMPT_RETURNED ??
            'Not sent: you left the session before the Channel messages queued in it had run. Your prompt is back in that session’s prompt bar.')
          : (i18n.state.CHANNEL_QUEUED_PROMPT_DROPPED ??
            'Not sent: you left the session before the Channel messages queued in it had run.')
        : prompt
          ? (i18n.state.AGENT_RUN_QUEUED_PROMPT_RETURNED ??
            'Not sent: you left the session before Agent Run “{name}” ended. Your prompt is back in that session’s prompt bar.')
          : (i18n.state.AGENT_RUN_QUEUED_PROMPT_DROPPED ??
            'Not sent: you left the session before Agent Run “{name}” ended.')
    const name = held?.behind === 'agent-run' ? held.name : ''
    const userMessage = fillTemplate(template, { name })
    errors.report(
      createAppError({
        category: 'validation',
        code: 'agent-tasks/held-prompt-not-sent',
        severity: 'info',
        surface: 'toast',
        userMessage,
        technicalMessage: userMessage,
      }),
    )
  }

  /** A turn this window runs in the Session, which main's ledger may not show yet. */
  function liveTurnIn(sessionRef: string): boolean {
    return Object.values(agentMode.sessions).some(
      (record) => record.sessionRef === sessionRef && !!agentMode.sessionTurns[record.id],
    )
  }

  watch(
    [
      runs,
      () => sessionsStore.turns,
      () => agentMode.sessionTurns,
      () => queuedChannelMessages.queued,
      () => queuedChannelMessages.sending,
    ],
    () => {
      for (const sessionRef of Object.keys(queuedHolds)) {
        const free =
          !agentRunIn(sessionRef) &&
          !sessionBusy(sessionRef) &&
          !queuedChannelMessages.holdsPrompts(sessionRef) &&
          !liveTurnIn(sessionRef)
        if (free) releaseQueuedPrompt(sessionRef, true)
      }
    },
  )

  /** Sends the run's turn unless it has to wait; returns why the window refused it, or null. */
  async function sendRun(sessionId: string): Promise<string | null> {
    const run = runs.value[sessionId]
    const context = runContexts[sessionId]
    if (!run || !context) return null
    const { plan, abort } = context
    const waiting = sessionBusy(run.sessionRef)
    const { waiting: _wasWaiting, ...rest } = run
    runs.value = { ...runs.value, [sessionId]: { ...rest, ...(waiting ? { waiting } : {}) } }
    markRunInFlight(run.taskId, {
      sessionId,
      sessionRef: run.sessionRef,
      ...(context.scheduled ? { scheduled: true } : {}),
    })
    if (waiting) return null
    let refusal: string | null = null
    await sendRunTurn(
      agentMode,
      {
        sessionId,
        taskName: plan.name,
        steps: plan.steps,
        settingsTemplate: plan.settingsTemplate,
        signal: abort.signal,
        ...(context.scheduled ? { scheduled: true } : {}),
        ...(context.prompt !== undefined ? { prompt: context.prompt } : {}),
        ...(context.origin ? { origin: context.origin } : {}),
      },
      (message) => {
        refusal = message
        return settleRun(sessionId, { kind: 'failed', message })
      },
    )
    return refusal
  }

  function markRunInFlight(taskId: string, activeRun: AgentTaskActiveRun): void {
    const task = savedAgent(taskId)
    if (!task) return
    const others = (task.activeRuns ?? []).filter((run) => run.sessionId !== activeRun.sessionId)
    void persistTask(replaceTask(withEntries(task, 'activeRuns', [...others, activeRun])))
  }

  function replaceTask(updated: AgentTask): AgentTask {
    tasks.value = tasks.value.map((entry) => (entry.id === updated.id ? updated : entry))
    return updated
  }

  /** Stop the Agent's run in a Session, the open one by default. */
  async function stopTask(id: string, sessionRef = sessionsStore.openSessionId): Promise<void> {
    const run = sessionRef ? runIn(id, sessionRef) : undefined
    if (run) await stopRun(run.sessionId)
  }

  /** Stop the Session's Agent Run, whichever Agent; stopping a Follow-up keeps the outcome. */
  async function stopRunIn(sessionRef: string): Promise<void> {
    const run = agentRunsInFlight.value.find((entry) => entry.sessionRef === sessionRef)
    if (!run) return
    if (runs.value[run.sessionId]) await stopRun(run.sessionId)
    else await agentMode.stopSession(run.sessionId)
  }

  async function stopRun(sessionId: string): Promise<void> {
    if (!runs.value[sessionId]) return
    // Settled first, so the stopped turn's own settle finds no run.
    const settled = settleRun(sessionId, { kind: 'stopped' })
    await agentMode.stopSession(sessionId)
    await settled
  }

  function isSessionLockedByTask(sessionId: string): boolean {
    return runs.value[sessionId] !== undefined
  }

  agentMode.setTaskLockLookup((sessionId) => {
    const run = runs.value[sessionId]
    if (!run) return undefined
    const taskName = savedAgent(run.taskId)?.name ?? ''
    return { taskName, signal: runContexts[sessionId]?.abort.signal }
  })

  agentMode.setTaskStepsLookup((taskId) => savedAgent(taskId)?.steps)

  agentMode.setTaskSettingsLookup((harnessSessionId) => followUpOf(harnessSessionId)?.settings)

  /** The open Harness Session's run uses its Agent's Settings Template: its own are locked. */
  const openSessionSettingsReadOnly = computed(() => isSessionLockedByTask(agentMode.openSessionId))

  /** Turns that ended while `init` restored the runs, which may have been theirs. */
  let earlySettles: [string, TurnOutcome][] | null = null

  function replayEarlySettles(): void {
    const settled = earlySettles ?? []
    earlySettles = null
    for (const [sessionId, outcome] of settled) onTurnSettled(sessionId, outcome)
  }

  /** Main or this window still holds the run's turn, or it ended while the runs were restored. */
  function turnStillHeard(sessionId: string, live: Set<string>): boolean {
    return (
      live.has(sessionId) ||
      !!agentMode.sessionTurns[sessionId] ||
      !!earlySettles?.some(([settled]) => settled === sessionId)
    )
  }

  agentMode.onTurnSettled((sessionId, outcome) => {
    if (earlySettles) earlySettles.push([sessionId, outcome])
    else onTurnSettled(sessionId, outcome)
  })

  function onTurnSettled(sessionId: string, outcome: TurnOutcome): void {
    if (!runs.value[sessionId]) return
    void settleRun(sessionId, afterRunTurn(outcome))
  }

  /** End the run and keep how it ended as the Task's only outcome. */
  async function settleRun(sessionId: string, end: RunEnd): Promise<void> {
    const run = runs.value[sessionId]
    if (!run) return
    const { [sessionId]: _ended, ...rest } = runs.value
    runs.value = rest
    const scheduled = runContexts[sessionId]?.scheduled === true
    const observed = runContexts[sessionId]?.observed === true
    runContexts[sessionId]?.abort.abort()
    delete runContexts[sessionId]
    if (observed) return
    const declined = end.kind === 'failed' && end.message === MODEL_DOWNLOAD_DECLINED
    if (end.kind !== 'completed') {
      agentMode.endAgentRun(sessionId, {
        kind: end.kind,
        ...(end.message !== undefined ? { message: end.message } : {}),
      })
    }
    await recordOutcome(
      run.taskId,
      {
        ...end,
        sessionId,
        ...(declined ? { reason: 'download-declined' as const } : {}),
      },
      scheduled,
    )
  }

  /** Keeps the outcome and drops the run marker of the Harness Session it names. */
  async function recordOutcome(
    taskId: string,
    fields: OutcomeFields,
    scheduled = false,
  ): Promise<void> {
    const task = savedAgent(taskId)
    if (!task) return
    if (fields.kind === 'failed') reportRunFailure(task, fields, scheduled)
    const lastOutcome: AgentTaskOutcome = {
      kind: fields.kind,
      at: Date.now(),
      ...(fields.sessionId !== undefined ? { sessionId: fields.sessionId } : {}),
      ...(fields.message !== undefined ? { message: fields.message } : {}),
      ...(fields.reason !== undefined ? { reason: fields.reason } : {}),
    }
    const activeRuns = (task.activeRuns ?? []).filter((run) => run.sessionId !== fields.sessionId)
    await persistTask(replaceTask({ ...withEntries(task, 'activeRuns', activeRuns), lastOutcome }))
  }

  /** The outcome shows a failed run, so only a Scheduled Run, which nobody watched, is toasted. */
  function reportRunFailure(task: AgentTask, end: OutcomeFields, scheduled: boolean): void {
    const declined =
      end.reason === 'download-declined' ? i18n.state.AGENT_TASKS_OUTCOME_DOWNLOAD_DECLINED : null
    const message = declined ?? end.message ?? end.reason ?? ''
    if (scheduled) {
      const notStarted = end.reason === 'not-started'
      const report = notStarted
        ? {
            category: 'validation' as const,
            code: 'agent-tasks/scheduled-run-not-started',
            template:
              i18n.state.AGENT_TASK_SCHEDULED_RUN_NOT_STARTED ??
              'The scheduled run of “{name}” could not start: {reason}',
          }
        : {
            category: 'inference' as const,
            code: 'agent-tasks/scheduled-run-failed',
            template:
              i18n.state.AGENT_TASK_SCHEDULED_RUN_FAILED ??
              'The scheduled run of “{name}” failed: {reason}',
          }
      const userMessage = fillTemplate(report.template, { name: task.name, reason: message })
      errors.report(
        createAppError({
          category: report.category,
          code: report.code,
          severity: 'warning',
          surface: 'toast',
          userMessage,
          technicalMessage: `Agent "${task.name}": ${userMessage}`,
          context: { taskId: task.id },
        }),
      )
      return
    }
    errors.report(
      createAppError({
        category: 'inference',
        code: 'agent-tasks/run-failed',
        severity: 'warning',
        surface: 'silent',
        userMessage: message,
        technicalMessage: `Agent Run of "${task.name}" failed: ${message}`,
        context: { taskId: task.id },
      }),
    )
  }

  function restoreEditableFields(saved: AgentTask): void {
    const latest = savedAgent(saved.id)
    if (!latest) return
    const { name, description, image, steps, settingsTemplate, updatedAt } = saved
    const { description: _description, image: _image, ...rest } = latest
    replaceTask({
      ...rest,
      name,
      ...(description !== undefined ? { description } : {}),
      ...(image !== undefined ? { image } : {}),
      steps,
      settingsTemplate,
      updatedAt,
    })
  }

  /** Send a prompt from the prompt bar to Assistant as one turn. */
  async function submitPrompt(prompt: string): Promise<void> {
    if (isSessionLockedByTask(agentMode.openSessionId)) return
    await agentMode.generate(prompt)
  }

  return {
    tasks,
    drafts,
    libraryAgents,
    createAgentDraft,
    editDraft,
    editDraftSettings,
    draftBlocker,
    draftSettingsProblems,
    saveAgentDraft,
    duplicateAgent,
    exportAgent,
    importAgentFile,
    importAgentShare,
    discardAgentDraft,
    chatModelRefusal,
    contributeInFlightWork,
    onAgentDeleted,
    firstTurnsInFlight,
    scheduledSessions,
    scheduledSessionCount,
    runningSessionCount,
    init,
    setSchedulesHeld,
    saveBlocker,
    deleteTask,
    pickedAgentIn,
    pickedAgent,
    activeAgent,
    missingAgentWorkspaces,
    agentSettingsProblems,
    pickAgent,
    runPickedAgent,
    followUpPickedAgent,
    pickedAgentComposer,
    usageSessionId,
    nextSendInference,
    setSchedule,
    removeSchedule,
    taskSchedule,
    addSchedule,
    addNewSessionSchedule,
    addScheduleToNewSession,
    agentSchedules,
    schedulableSessions,
    sessionSchedules,
    schedulableAgents,
    agentsScheduledIn,
    taskState,
    taskProblems,
    runTask,
    startableAgents,
    refreshTasks,
    setStartableFromChannel,
    startFromChannel,
    followUpOf,
    stopTask,
    stopRunIn,
    agentRunIn,
    isSessionLockedByTask,
    afterAgentRun,
    cancelQueuedPrompt,
    takeUnsentPrompt,
    queuedPrompts,
    openSessionSettingsReadOnly,
    submitPrompt,
  }
})

if (import.meta.hot) import.meta.hot.accept(acceptHMRUpdate(useAgentTasks, import.meta.hot))
