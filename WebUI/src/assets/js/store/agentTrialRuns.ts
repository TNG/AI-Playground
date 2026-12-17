import { acceptHMRUpdate, defineStore } from 'pinia'
import { computed, reactive, ref } from 'vue'
import type { InFlightWorkItem } from '@/types/lifecycleIpc'
import type { AgentAnswerOrigin } from '@/types/agentIpc'
import type { TrialRunRecord } from '@/types/agentTaskIpc'
import type { TrialRunView } from '@/lib/trialRunTimeline'
import { useAgentMode, type SendToSessionResult, type TurnOutcome } from './agentMode'
import { HARNESS_CHAT_PRESET } from '@/lib/harnessChatPreset'
import { useAgentTasks, type ModelDownloadRefusal } from './agentTasks'
import { useErrors } from './errors'
import { useI18N } from './i18n'
import { useUIStore } from './ui'
import { createAppError, extractMessage } from '@/assets/js/errors/appError'
import { agentComposerState, type AgentComposerState } from '@/lib/agentComposer'
import { sameAgentSetup } from '@/lib/agentSetup'
import { afterRunTurn, sendRunTurn } from '@/lib/agentRunTurn'
import { cloneForIpc } from '@/lib/cloneForIpc'
import {
  agentDisplayName,
  neverRunRefusal,
  trialRunDisplayName,
  type NeverRunRefusal,
} from '@/lib/agentNames'
import { fillTemplate } from '@/lib/fillTemplate'
import { liveAgentSessions } from '@/lib/liveAgentSessions'
import { isThinClient } from '@/lib/thinClient'
import {
  describeSettingsProblems,
  type SessionSettingsProblem,
} from '@/lib/sessionSettingsProblems'

/** An Agent's Trial Run: the one in flight, or the last one, kept until the next starts. */
export type TrialRun = TrialRunRecord

export type StartTrialRunResult =
  | { ok: true }
  | { ok: false; reason: 'no-agent' | 'running' | 'stopped' | 'no-steps' | 'empty-step' }
  | { ok: false; reason: 'settings-problems'; problems: SessionSettingsProblem[]; message: string }
  | { ok: false; reason: 'not-started'; message: string }
  | ({ ok: false; message: string } & ModelDownloadRefusal)

export type TrialFollowUpResult =
  SendToSessionResult | { ok: false; reason: 'running' } | NeverRunRefusal

type TrialRunFailureCode =
  | 'agent-library/trial-save-failed'
  | 'agent-library/trial-read-failed'
  | 'agent-library/trial-discard-failed'

/** An Agent's Draft run from the Agent Library, owned by no Session. */
export const useAgentTrialRuns = defineStore('agentTrialRuns', () => {
  const agentMode = useAgentMode()
  const agentTasks = useAgentTasks()
  const errors = useErrors()
  const i18n = useI18N()
  const ui = useUIStore()

  /** Each Agent's Trial Run, by Agent id; the last one stays until the next one starts. */
  const trialRuns = ref<Record<string, TrialRun>>({})
  /** The abort that keeps an ended Trial Run from sending, by Agent id. */
  const trialAborts: Record<string, AbortController> = {}
  /** Agents whose Trial Run is still being checked, possibly waiting on a download; Stop aborts it. */
  const startingTrials = reactive(new Map<string, AbortController>())
  const sendingFollowUps = reactive(new Set<string>())
  /** Turns that ended before `init` restored the runs, which may have been theirs. */
  let earlySettles: [string, TurnOutcome][] | null = []
  /** The workstation's running Trial Runs, which a thin client shows but does not settle. */
  const observedTrials = new Set<string>()

  function trialRunSessionOf(agentId: string): string | undefined {
    return trialRuns.value[agentId]?.harnessSessionId
  }

  function trialRunOfSession(sessionId: string): TrialRun | undefined {
    return Object.values(trialRuns.value).find((run) => run.harnessSessionId === sessionId)
  }

  function trialRunInFlight(agentId: string): boolean {
    const run = trialRuns.value[agentId]
    return startingTrials.has(agentId) || run?.state === 'running' || followUpInFlight(agentId)
  }

  function followUpInFlight(agentId: string): boolean {
    const run = trialRuns.value[agentId]
    return (
      sendingFollowUps.has(agentId) || (!!run && !!agentMode.sessionTurns[run.harnessSessionId])
    )
  }

  /** The Agents whose Trial Run is in flight, for the header indicator. */
  const trialRunsInFlight = computed((): string[] => [
    ...new Set([
      ...startingTrials.keys(),
      ...Object.values(trialRuns.value)
        .filter((run) => run.state === 'running')
        .map((run) => run.agentId),
    ]),
  ])

  /** Each Agent's typed-but-unsent Trial Run prompt, kept across the Library overlay's closes. */
  const draftInputs = ref<Record<string, string>>({})

  function draftInputOf(agentId: string): string {
    return draftInputs.value[agentId] ?? ''
  }

  function setDraftInput(agentId: string, text: string): void {
    draftInputs.value[agentId] = text
  }

  agentTasks.contributeInFlightWork(() =>
    trialRunsInFlight.value.map((agentId): InFlightWorkItem => {
      const run = trialRuns.value[agentId]
      if (run?.state !== 'running') {
        const agent = agentTasks.libraryAgents.find((entry) => entry.id === agentId)
        const name = agent?.name.trim() || undefined
        return {
          kind: 'trial-run',
          agentId,
          ...(name ? { name } : {}),
          state: { status: 'starting' },
        }
      }
      return {
        kind: 'trial-run',
        agentId,
        sessionId: run.harnessSessionId,
        name: run.name,
        state: { status: 'running' },
      }
    }),
  )

  agentTasks.onAgentDeleted((agentId) => discardTrialRun(agentId))

  agentMode.registerPauseNotice((sessionId) => {
    const run = trialRunOfSession(sessionId)
    if (!run) return undefined
    const name = trialRunDisplayName(run, libraryAgent(run.agentId)?.name, i18n.state)
    return {
      message: fillTemplate(i18n.state.AGENT_LIBRARY_TRIAL_RUN_NEEDS_INPUT ?? '', { name }),
      open: () => ui.openAgentLibrary({ agentId: run.agentId, showTrialRun: true }),
    }
  })

  agentMode.onTurnSettled((sessionId, outcome) => {
    if (earlySettles) earlySettles.push([sessionId, outcome])
    else onTurnSettled(sessionId, outcome)
  })

  function onTurnSettled(sessionId: string, outcome: TurnOutcome): void {
    const run = trialRunOfSession(sessionId)
    if (run?.state !== 'running') return
    const end = afterRunTurn(outcome)
    if (end.kind === 'failed') settleTrialRun(run.agentId, 'failed', end.message)
    else settleTrialRun(run.agentId, end.kind)
  }

  /** Main keeps it beside the run's folder, so a reloaded window can pick the run up. */
  function putTrialRun(run: TrialRun): void {
    observedTrials.delete(run.agentId)
    trialRuns.value = { ...trialRuns.value, [run.agentId]: run }
    void window.electronAPI.agentMode
      .saveTrialRun(cloneForIpc(run))
      .catch((error: unknown) => ({ success: false as const, error: String(error) }))
      .then((result) => {
        if (!result.success) reportTrialRunFailure('agent-library/trial-save-failed', result.error)
      })
  }

  function reportTrialRunFailure(code: TrialRunFailureCode, message: string): void {
    errors.report(
      createAppError({
        category: 'backend',
        code,
        surface: 'silent',
        userMessage: message,
        technicalMessage: message,
      }),
    )
  }

  /** After a reload; turns that settle meanwhile are held until the runs are back. */
  async function init(): Promise<void> {
    earlySettles ??= []
    try {
      await restoreTrialRuns()
    } finally {
      const settled = earlySettles
      earlySettles = null
      for (const [sessionId, outcome] of settled) onTurnSettled(sessionId, outcome)
    }
  }

  /** A run whose turn main or this window still holds goes on; one whose turn is gone failed. */
  async function restoreTrialRuns(): Promise<void> {
    let records: TrialRunRecord[]
    try {
      const result = await window.electronAPI.agentMode.readTrialRuns()
      if (!result.success) throw new Error(result.error)
      records = result.trialRuns
    } catch (error) {
      reportTrialRunFailure('agent-library/trial-read-failed', extractMessage(error))
      return
    }
    const running = records.filter((run) => run.state === 'running')
    const live = running.length > 0 ? await liveAgentSessions() : new Set<string>()
    const thinClient = running.length > 0 && (await isThinClient())
    for (const run of records) {
      if (trialRuns.value[run.agentId]) continue
      trialRuns.value = { ...trialRuns.value, [run.agentId]: run }
      if (run.state !== 'running') continue
      if (thinClient) observedTrials.add(run.agentId)
      else if (!turnStillHeard(run.harnessSessionId, live)) {
        settleTrialRun(
          run.agentId,
          'failed',
          i18n.state.AGENT_TASKS_OUTCOME_APP_CLOSED ?? 'The app closed during the run.',
        )
        continue
      }
      agentMode.quietSessionErrors(run.harnessSessionId)
    }
  }

  function turnStillHeard(sessionId: string, live: Set<string>): boolean {
    return (
      live.has(sessionId) ||
      !!agentMode.sessionTurns[sessionId] ||
      !!earlySettles?.some(([settled]) => settled === sessionId)
    )
  }

  /** What the Agent Library renders of the Agent's Trial Run, through `trialRunItems`. */
  function trialRunView(agentId: string): TrialRunView | undefined {
    const run = trialRuns.value[agentId]
    if (!run) return undefined
    const record = agentMode.sessions[run.harnessSessionId]
    const live = agentMode.streamingMessagesOf(run.harnessSessionId)
    return {
      harnessSessionId: run.harnessSessionId,
      presetName: HARNESS_CHAT_PRESET,
      taskRun: record?.taskRun ?? {
        taskName: run.name,
        startedAt: run.startedAt,
        trigger: 'manual',
      },
      saved: record?.messages ?? [],
      ...(live ? { live } : {}),
      ...(run.state === 'running' ? { inFlight: true } : {}),
    }
  }

  /** Run the Agent's Draft (or saved Agent), all its Steps in one turn, `input` adjusting them. */
  async function startTrialRun(
    agentId: string,
    options: { input?: string } = {},
  ): Promise<StartTrialRunResult> {
    if (trialRunInFlight(agentId)) return { ok: false, reason: 'running' }
    const starting = new AbortController()
    startingTrials.set(agentId, starting)
    try {
      return await beginTrialRun(agentId, options, starting.signal)
    } finally {
      if (startingTrials.get(agentId) === starting) startingTrials.delete(agentId)
    }
  }

  const libraryAgent = (agentId: string) =>
    agentTasks.libraryAgents.find((agent) => agent.id === agentId)

  async function beginTrialRun(
    agentId: string,
    { input }: { input?: string },
    signal: AbortSignal,
  ): Promise<StartTrialRunResult> {
    const listed = libraryAgent(agentId)
    if (!listed) return { ok: false, reason: 'no-agent' }
    await agentMode.loadMcpServersFor(listed.settingsTemplate.capabilities ?? [])
    if (signal.aborted) return { ok: false, reason: 'stopped' }
    const checked = libraryAgent(agentId)
    if (!checked) return { ok: false, reason: 'no-agent' }
    if (checked.steps.length === 0) return { ok: false, reason: 'no-steps' }
    if (checked.steps.some((step) => !step.prompt.trim()))
      return { ok: false, reason: 'empty-step' }
    const problems = agentMode.problemsOf(checked.settingsTemplate)
    if (problems.length > 0) {
      const message = describeSettingsProblems(problems, i18n.state)
      return { ok: false, reason: 'settings-problems', problems, message }
    }
    const refusal = await agentTasks.chatModelRefusal(checked.settingsTemplate, checked.steps)
    if (signal.aborted) return { ok: false, reason: 'stopped' }
    if (refusal) return { ok: false, ...refusal }
    // Taken after the waits, so the edits made meanwhile are the ones that run.
    const agent = libraryAgent(agentId)
    if (!agent) return { ok: false, reason: 'no-agent' }
    const plan = cloneForIpc(agent)
    await dropTrialRun(agentId)
    let harness: { harnessSessionId: string; workspaceDir: string }
    try {
      const result = await window.electronAPI.agentMode.trialRunHarness(agentId)
      if (!result.success) throw new Error(result.error)
      harness = result.harness
    } catch (error) {
      return { ok: false, reason: 'not-started', message: extractMessage(error) }
    }
    if (signal.aborted) return { ok: false, reason: 'stopped' }
    const name = agentDisplayName(plan.name, i18n.state)
    const startedAt = Date.now()
    const leading = input?.trim()
    agentMode.createSession({
      id: harness.harnessSessionId,
      // The scratch folder is still made: main keeps the run's record and media copies there.
      workspaceDir:
        plan.settingsTemplate.folderOverrides?.workspace?.hostPath ?? harness.workspaceDir,
      settings: cloneForIpc(plan.settingsTemplate),
      presetName: HARNESS_CHAT_PRESET,
      title: name,
      taskRun: {
        taskName: name,
        startedAt,
        trigger: 'manual',
        ...(leading ? { input: leading } : {}),
      },
      steps: plan.steps,
    })
    const abort = new AbortController()
    trialAborts[agentId] = abort
    putTrialRun({
      agentId,
      harnessSessionId: harness.harnessSessionId,
      name,
      startedAt,
      state: 'running',
      ...(leading ? { input: leading } : {}),
    })
    void sendRunTurn(
      agentMode,
      {
        sessionId: harness.harnessSessionId,
        taskName: name,
        steps: plan.steps,
        settingsTemplate: plan.settingsTemplate,
        signal: abort.signal,
        ...(leading ? { prompt: leading } : {}),
      },
      (message) => settleTrialRun(agentId, 'failed', message),
    )
    return { ok: true }
  }

  function settleTrialRun(
    agentId: string,
    state: Exclude<TrialRun['state'], 'running'>,
    message?: string,
  ): void {
    const run = trialRuns.value[agentId]
    if (run?.state !== 'running') return
    trialAborts[agentId]?.abort()
    delete trialAborts[agentId]
    if (observedTrials.delete(agentId)) {
      const ended = { ...run, state, ...(message !== undefined ? { message } : {}) }
      trialRuns.value = { ...trialRuns.value, [agentId]: ended }
      return
    }
    putTrialRun({ ...run, state, ...(message !== undefined ? { message } : {}) })
    if (state !== 'completed') {
      agentMode.endAgentRun(run.harnessSessionId, {
        kind: state,
        ...(message !== undefined ? { message } : {}),
      })
    }
  }

  /** Stop the Agent's Trial Run or its Follow-up, or keep the one still starting from starting. */
  async function stopTrialRun(agentId: string): Promise<void> {
    startingTrials.get(agentId)?.abort()
    startingTrials.delete(agentId)
    await stopRunningTrial(agentId)
    const run = trialRuns.value[agentId]
    if (run && agentMode.sessionTurns[run.harnessSessionId]) {
      await agentMode.stopSession(run.harnessSessionId)
    }
  }

  /** Continue the Agent's Trial Run's Harness Session, on the Draft snapshot it started with. */
  async function followUpTrialRun(
    agentId: string,
    prompt: string,
    { answer }: { answer?: AgentAnswerOrigin } = {},
  ): Promise<TrialFollowUpResult> {
    const run = trialRuns.value[agentId]
    if (!run) return neverRun(agentId)
    if (trialRunInFlight(agentId)) return { ok: false, reason: 'running' }
    const settings = agentMode.sessions[run.harnessSessionId]?.settings
    if (!settings) return neverRun(agentId)
    const agentName = libraryAgent(agentId)?.name.trim() || run.name
    sendingFollowUps.add(agentId)
    try {
      return await agentMode.sendToSession(run.harnessSessionId, prompt, {
        settings: cloneForIpc(settings),
        followUp: { agentId, agentName },
        ...(answer ? { answer } : {}),
      })
    } finally {
      sendingFollowUps.delete(agentId)
    }
  }

  function neverRun(agentId: string): NeverRunRefusal {
    return neverRunRefusal(libraryAgent(agentId)?.name ?? '', i18n.state)
  }

  /**
   * Which of Run and Send Enter triggers in the Agent's Trial Run panel (ADR 0008): Run once the
   * Steps and Settings Template a new Trial Run would use differ from the ones this one ran on.
   */
  function trialComposer(agentId: string): AgentComposerState {
    const run = trialRuns.value[agentId]
    if (!run) return agentComposerState({ agentEdited: false })
    const ran = agentMode.sessions[run.harnessSessionId]
    const next = libraryAgent(agentId)
    const agentEdited =
      !!ran &&
      !!next &&
      !sameAgentSetup(
        { settings: ran.settings ?? {}, steps: ran.steps ?? [] },
        { settings: next.settingsTemplate, steps: next.steps },
      )
    return agentComposerState({
      latestRun: { harnessSessionId: run.harnessSessionId, startedAt: run.startedAt },
      latestTurn: { harnessSessionId: run.harnessSessionId, ranBy: run.name },
      agentEdited,
    })
  }

  async function stopRunningTrial(agentId: string): Promise<void> {
    const run = trialRuns.value[agentId]
    if (run?.state !== 'running') return
    // Settled first, so the stopped turn's own settle finds no run left to end.
    settleTrialRun(agentId, 'stopped')
    await agentMode.stopSession(run.harnessSessionId)
  }

  /** Forget the Agent's Trial Run and its Harness Session here; main removes its folder. */
  async function dropTrialRun(agentId: string): Promise<void> {
    const run = trialRuns.value[agentId]
    if (!run) return
    await stopRunningTrial(agentId)
    const { [agentId]: _dropped, ...rest } = trialRuns.value
    trialRuns.value = rest
    await agentMode.deleteSession(run.harnessSessionId)
  }

  /** Throw the Agent's Trial Run away with its folder, as deleting the Agent does. */
  async function discardTrialRun(agentId: string): Promise<void> {
    await stopTrialRun(agentId)
    await dropTrialRun(agentId)
    const result = await window.electronAPI.agentMode
      .discardTrialRun(agentId)
      .catch((error: unknown) => ({ success: false as const, error: String(error) }))
    if (!result.success) reportTrialRunFailure('agent-library/trial-discard-failed', result.error)
  }

  return {
    trialRuns,
    trialRunSessionOf,
    trialRunOfSession,
    trialRunInFlight,
    trialRunsInFlight,
    trialRunView,
    draftInputOf,
    setDraftInput,
    init,
    startTrialRun,
    stopTrialRun,
    followUpTrialRun,
    trialComposer,
  }
})

if (import.meta.hot) import.meta.hot.accept(acceptHMRUpdate(useAgentTrialRuns, import.meta.hot))
