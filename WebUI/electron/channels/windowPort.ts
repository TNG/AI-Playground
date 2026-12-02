import { randomUUID } from 'node:crypto'
import type {
  ChannelSpeech,
  SessionActivity,
  SessionChange,
  SessionPort,
  TrialRunChange,
} from '@/assets/js/store/channels/answerRouter'
import { answerRouterCopyOf, type AnswerRouterCopy } from '@/lib/answerRouterWording'
import type { ChannelQuestionRegistry } from '@/assets/js/store/channels/channelQuestions'
import { parseConfirmationReply } from '@/assets/js/store/confirmationReply'
import { windowGoneError } from '@/assets/js/store/channels/windowGone'
import type {
  ChannelPortAnswer,
  ChannelPortAsk,
  ChannelPortCall,
  ChannelPortResults,
  ChannelPortState,
} from '@/types/channelHostIpc'

type Op = ChannelPortCall['op']

export type WindowPortDeps = {
  /** Hands one call to the window; false when there is no window to take it. */
  post: (ask: ChannelPortAsk) => boolean
  lookup: SessionPort['lookup']
  recordStartPromptRequest: SessionPort['recordStartPromptRequest']
  log: (message: string, error: unknown) => void
  /** How long the window has to answer `subscribe`; a window still loading misses the ask. */
  subscribeTimeoutMs?: number
  /** How long any other call may go unanswered before it fails. */
  callTimeoutMs?: number
}

const SUBSCRIBE_TIMEOUT_MS = 5000
const CALL_TIMEOUT_MS = 60_000

export type WindowPort = {
  /** Null until the window has sent its first mirror, so the router drops nothing on purpose. */
  port: () => SessionPort | null
  speech: ChannelSpeech
  questions: Pick<ChannelQuestionRegistry, 'handleInbound'>
  /** Asks the window to start mirroring; resolves once the first mirror has arrived. */
  subscribe: () => Promise<void>
  answer: (payload: ChannelPortAnswer) => void
  /** Taken only from the page that answered `subscribe`. */
  mirror: (state: ChannelPortState) => void
  /** The window went away: calls in flight fail and the mirror is dropped until it subscribes. */
  reset: (reason: string) => void
  ready: () => boolean
  /** The router's wording in the window's language, once mirrored. */
  copy: () => AnswerRouterCopy | null
}

const IDLE: SessionActivity = { kind: 'idle' }

/**
 * The Sessions as the router sees them while Agent Mode's stores still live in the window: reads
 * answer from the window's mirror, everything that changes a Session is a call to that window.
 */
export function createWindowPort(deps: WindowPortDeps): WindowPort {
  const pending = new Map<
    string,
    { request: ChannelPortCall; resolve: (value: unknown) => void; reject: (e: Error) => void }
  >()
  let state: ChannelPortState | null = null
  // Only the page that answered `subscribe` is heard: a page going away can still push or answer.
  let subscribed = false
  // What the window last showed before it went away, so a Session that settled meanwhile still
  // settles for the router when the next window sends its first mirror.
  let beforeReset: ChannelPortState | null = null
  // Whose send or Agent start the window lost: settled for the router once a page mirrors again,
  // so a batch put back for it is sent even though no turn ever ran.
  const interrupted = { sessions: new Set<string>(), trialRuns: new Set<string>() }
  const sessionListeners = new Set<(sessionRef: string, change: SessionChange) => void>()
  const trialRunListeners = new Set<(harnessSessionId: string, change: TrialRunChange) => void>()

  function call<O extends Op>(
    request: Extract<ChannelPortCall, { op: O }>,
    timeoutMs: number | null = deps.callTimeoutMs ?? CALL_TIMEOUT_MS,
  ): Promise<ChannelPortResults[O]> {
    if (request.op !== 'subscribe' && !subscribed) {
      noteInterrupted(request)
      return Promise.reject(windowGoneError('The app window is not listening for the Channels yet'))
    }
    const requestId = randomUUID()
    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs === null
          ? undefined
          : setTimeout(() => {
              pending.delete(requestId)
              reject(new Error('The app window did not answer'))
            }, timeoutMs)
      const settle = () => clearTimeout(timer)
      pending.set(requestId, {
        request,
        resolve: (value) => {
          settle()
          ;(resolve as (value: unknown) => void)(value)
        },
        reject: (error) => {
          settle()
          reject(error)
        },
      })
      let posted = false
      try {
        posted = deps.post({ requestId, call: request })
      } catch (error) {
        pending.delete(requestId)
        settle()
        reject(error instanceof Error ? error : new Error(String(error)))
        return
      }
      if (!posted) {
        pending.delete(requestId)
        settle()
        noteInterrupted(request)
        reject(windowGoneError('No app window to reach the Sessions through'))
      }
    })
  }

  function noteInterrupted(request: ChannelPortCall): void {
    if (request.op === 'startAgent') interrupted.sessions.add(request.sessionRef)
    if (request.op !== 'send') return
    if ('trialRunSessionId' in request.target) {
      interrupted.trialRuns.add(request.target.trialRunSessionId)
    } else interrupted.sessions.add(request.target.sessionRef)
  }

  function busy(next: ChannelPortState | null): Set<string> {
    return new Set(Object.keys(next?.activity ?? {}))
  }

  function busyTrialRuns(next: ChannelPortState | null): Set<string> {
    return new Set(
      Object.entries(next?.trialRuns ?? {})
        .filter(([, activity]) => activity.kind !== 'idle')
        .map(([id]) => id),
    )
  }

  // Same order as the window's own watch: losing reachability first, so a queue dropped for it
  // is not also run by the settle that comes with it.
  function applyMirror(next: ChannelPortState): void {
    const previous = state ?? beforeReset
    beforeReset = null
    state = next
    const lost = { sessions: [...interrupted.sessions], trialRuns: [...interrupted.trialRuns] }
    interrupted.sessions.clear()
    interrupted.trialRuns.clear()
    if (!previous) return
    const reachable = new Set(next.reachable)
    const existing = new Set(next.existing)
    const tell = (sessionRef: string, change: SessionChange) => {
      for (const listener of [...sessionListeners]) listener(sessionRef, change)
    }
    for (const sessionRef of previous.reachable) {
      if (reachable.has(sessionRef)) continue
      tell(sessionRef, existing.has(sessionRef) ? 'unreachable' : 'deleted')
    }
    const nowBusy = busy(next)
    for (const sessionRef of new Set([...busy(previous), ...lost.sessions]))
      if (!nowBusy.has(sessionRef)) tell(sessionRef, 'settled')

    const tellTrial = (harnessSessionId: string, change: TrialRunChange) => {
      for (const listener of [...trialRunListeners]) listener(harnessSessionId, change)
    }
    const live = new Set(Object.keys(next.trialRuns))
    for (const id of Object.keys(previous.trialRuns))
      if (!live.has(id)) tellTrial(id, 'thrown-away')
    const trialBusy = busyTrialRuns(next)
    for (const id of new Set([...busyTrialRuns(previous), ...lost.trialRuns])) {
      if (!trialBusy.has(id) && live.has(id)) tellTrial(id, 'settled')
    }
  }

  function mirror(next: ChannelPortState): void {
    if (subscribed) applyMirror(next)
  }

  function answer(payload: ChannelPortAnswer): void {
    const entry = pending.get(payload.requestId)
    if (!entry) return
    if (entry.request.op === 'subscribe' && !('error' in payload)) subscribed = true
    if (payload.state) mirror(payload.state)
    pending.delete(payload.requestId)
    if ('error' in payload) entry.reject(new Error(payload.error))
    else entry.resolve(payload.result)
  }

  function reset(reason: string): void {
    subscribed = false
    beforeReset = state ?? beforeReset
    state = null
    const cutOff = [...pending.values()]
    pending.clear()
    for (const entry of cutOff) {
      noteInterrupted(entry.request)
      entry.reject(windowGoneError(reason))
    }
  }

  const quoted = (labels: Record<string, string> | undefined, id: string) => labels?.[id] ?? ''

  const port: SessionPort = {
    exists: (sessionRef) => call({ op: 'exists', sessionRef }),
    isReachable: (sessionRef) => call({ op: 'isReachable', sessionRef }),
    listReachable: () => call({ op: 'listReachable' }),
    create: () => call({ op: 'create' }),
    transcript: (sessionRef) => call({ op: 'transcript', sessionRef }),
    lookup: deps.lookup,
    recordStartPromptRequest: deps.recordStartPromptRequest,
    label: (target) =>
      'trialRunSessionId' in target
        ? quoted(state?.labels.trialRuns, target.trialRunSessionId)
        : 'harnessSessionId' in target
          ? quoted(state?.labels.harness, target.harnessSessionId)
          : quoted(state?.labels.sessions, target.sessionRef),
    usesRealShell: ({ harnessSessionId }) => state?.harness[harnessSessionId]?.realShell === true,
    turnTarget: (target) => {
      if ('trialRunSessionId' in target) return target.trialRunSessionId
      if (!('harnessSessionId' in target)) return target.sessionRef
      const assistantOf = state?.harness[target.harnessSessionId]?.assistantOf
      return assistantOf === target.sessionRef ? target.sessionRef : target.harnessSessionId
    },
    attach: (target, file) => call({ op: 'attach', target, file }),
    send: (target, message, origin) => call({ op: 'send', target, message, origin }),
    listStartableAgents: () => call({ op: 'listStartableAgents' }),
    agentName: (agentId) => state?.agentNames[agentId] ?? null,
    startAgent: (sessionRef, agentId, origin, prompt) =>
      call({ op: 'startAgent', sessionRef, agentId, origin, ...(prompt ? { prompt } : {}) }),
    bringIntoView: async (sessionRef, view) => {
      await call({ op: 'bringIntoView', sessionRef, view })
    },
    unpickAgent: async (sessionRef) => {
      await call({ op: 'unpickAgent', sessionRef })
    },
    activity: (sessionRef) => state?.activity[sessionRef] ?? IDLE,
    stop: (sessionRef) => call({ op: 'stop', sessionRef }),
    onSessionChange: (listener) => {
      sessionListeners.add(listener)
      return () => sessionListeners.delete(listener)
    },
    trialRunLive: (harnessSessionId) => !!state && harnessSessionId in state.trialRuns,
    trialRunActivity: (harnessSessionId) => state?.trialRuns[harnessSessionId] ?? IDLE,
    onTrialRunChange: (listener) => {
      trialRunListeners.add(listener)
      return () => trialRunListeners.delete(listener)
    },
  }

  const speech: ChannelSpeech = {
    prepare: async (adapter, meta) => {
      const prepared = await call({
        op: 'speechPrepare',
        kind: adapter.kind,
        ...(meta ? { meta } : {}),
      })
      if ('ready' in prepared) return prepared
      // No backstop: it waits on the user's download.
      const download = call({ op: 'speechDownload', token: prepared.downloadToken }, null)
      return { downloading: download }
    },
    transcribe: (adapter, audio, meta) =>
      call({ op: 'speechTranscribe', kind: adapter.kind, audio, ...(meta ? { meta } : {}) }),
  }

  // A question lives in the window that asked it; whether a message answers one is decided here,
  // from the mirror, and the answer goes back to the window to settle it.
  const questions: Pick<ChannelQuestionRegistry, 'handleInbound'> = {
    handleInbound: (adapter, msg, meta) => {
      const forward = () =>
        void call({
          op: 'questionInbound',
          kind: adapter.kind,
          msg,
          ...(meta ? { meta } : {}),
        }).catch((error: unknown) =>
          deps.log('channels: answering a Channel Question failed:', error),
        )
      if (msg.callback) {
        if (!msg.callback.startsWith('confirm:')) return false
        forward()
        return true
      }
      if (!state?.typedQuestionKinds.includes(adapter.kind)) return false
      forward()
      return parseConfirmationReply(msg.text ?? '') !== null
    },
  }

  return {
    port: () => (state ? port : null),
    speech,
    questions,
    subscribe: async () => {
      await call({ op: 'subscribe' }, deps.subscribeTimeoutMs ?? SUBSCRIBE_TIMEOUT_MS)
    },
    answer,
    mirror,
    reset,
    ready: () => state !== null,
    copy: () => (state ? answerRouterCopyOf(state.copy) : null),
  }
}
