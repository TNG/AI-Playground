import { describe, expect, it, vi } from 'vitest'
import { createWindowPort, type WindowPortDeps } from '../../channels/windowPort'
import english from '@/assets/i18n/en-US.json'
import { answerRouterTextFrom } from '@/lib/answerRouterWording'
import type { ChannelAdapter } from '@/assets/js/store/channels/adapter'
import type { ChannelPortAsk, ChannelPortState } from '@/types/channelHostIpc'

function mirror(overrides: Partial<ChannelPortState> = {}): ChannelPortState {
  return {
    existing: ['s-1', 's-2'],
    reachable: ['s-1', 's-2'],
    activity: {},
    trialRuns: {},
    labels: { sessions: { 's-1': '"Trip"' }, harness: { 'h-1': '"Report"' }, trialRuns: {} },
    harness: { 'h-1': { realShell: false, assistantOf: 's-1' }, 'h-2': { realShell: true } },
    agentNames: { 'agent-1': 'Morning news' },
    typedQuestionKinds: [],
    copy: answerRouterTextFrom(english),
    ...overrides,
  }
}

const adapter = { kind: 'telegram' } as ChannelAdapter

function setup(deps: Partial<WindowPortDeps> = {}) {
  const asks: ChannelPortAsk[] = []
  const port = createWindowPort({
    post: (ask) => {
      asks.push(ask)
      return true
    },
    lookup: async () => null,
    recordStartPromptRequest: async () => {},
    log: () => {},
    ...deps,
  })
  /** A page subscribes and sends its first mirror; its ask is taken off `asks`. */
  const open = (state = mirror()) => {
    void port.subscribe()
    const ask = asks.pop()!
    port.answer({ requestId: ask.requestId, result: null, state })
  }
  return { port, asks, open }
}

describe('windowPort', () => {
  it('has no Sessions until the window sends its first mirror', async () => {
    const { port, asks } = setup()
    expect(port.port()).toBeNull()

    const subscribed = port.subscribe()
    expect(asks[0].call).toEqual({ op: 'subscribe' })
    port.answer({ requestId: asks[0].requestId, result: null, state: mirror() })
    await subscribed

    expect(port.ready()).toBe(true)
    expect(port.port()).not.toBeNull()
  })

  it('gives up on a subscribe the loading window never heard, so the next one can succeed', async () => {
    vi.useFakeTimers()
    try {
      const asks: ChannelPortAsk[] = []
      const port = createWindowPort({
        post: (ask) => {
          asks.push(ask)
          return true
        },
        lookup: async () => null,
        recordStartPromptRequest: async () => {},
        log: () => {},
        subscribeTimeoutMs: 1000,
      })

      const lost = port.subscribe()
      const failed = expect(lost).rejects.toThrow('did not answer')
      await vi.advanceTimersByTimeAsync(1000)
      await failed

      const retried = port.subscribe()
      port.answer({ requestId: asks[1].requestId, result: null, state: mirror() })
      await retried
      expect(port.ready()).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('answers the router’s synchronous questions from the mirror', () => {
    const { port, open } = setup()
    open(mirror({ activity: { 's-1': { kind: 'turn' } } }))
    const sessions = port.port()!

    expect(sessions.activity('s-1')).toEqual({ kind: 'turn' })
    expect(sessions.activity('s-2')).toEqual({ kind: 'idle' })
    expect(sessions.label({ sessionRef: 's-1' })).toBe('"Trip"')
    expect(sessions.agentName('agent-1')).toBe('Morning news')
    expect(sessions.usesRealShell({ sessionRef: 's-1', harnessSessionId: 'h-2' })).toBe(true)
    expect(sessions.turnTarget({ sessionRef: 's-1', harnessSessionId: 'h-1' })).toBe('s-1')
    expect(sessions.turnTarget({ sessionRef: 's-1', harnessSessionId: 'h-2' })).toBe('h-2')
  })

  it('takes the mirror an answer carries before the call resolves', async () => {
    const { port, asks, open } = setup()
    open(mirror())
    const sessions = port.port()!

    const sent = sessions.send({ sessionRef: 's-1' }, 'hello', { channel: 'telegram' })
    port.answer({
      requestId: asks[0].requestId,
      result: { ok: true, queuePosition: null },
      state: mirror({ activity: { 's-1': { kind: 'turn' } } }),
    })

    await expect(sent).resolves.toEqual({ ok: true, queuePosition: null })
    expect(sessions.activity('s-1')).toEqual({ kind: 'turn' })
  })

  it('tells the router a Session settled, lost reachability or was deleted', () => {
    const { port, open } = setup()
    open(mirror({ activity: { 's-1': { kind: 'turn' }, 's-2': { kind: 'agent-run', name: 'X' } } }))
    const changes: [string, string][] = []
    port.port()!.onSessionChange((sessionRef, change) => changes.push([sessionRef, change]))

    port.mirror(mirror({ existing: ['s-1'], reachable: [], activity: {} }))

    expect(changes).toEqual([
      ['s-1', 'unreachable'],
      ['s-2', 'deleted'],
      ['s-1', 'settled'],
      ['s-2', 'settled'],
    ])
  })

  it('tells the router a Trial Run was thrown away before any settle', () => {
    const { port, open } = setup()
    open(mirror({ trialRuns: { 't-1': { kind: 'turn' }, 't-2': { kind: 'turn' } } }))
    const changes: [string, string][] = []
    port.port()!.onTrialRunChange((id, change) => changes.push([id, change]))

    port.mirror(mirror({ trialRuns: { 't-2': { kind: 'idle' } } }))

    expect(changes).toEqual([
      ['t-1', 'thrown-away'],
      ['t-2', 'settled'],
    ])
  })

  it('leaves a typed yes/no or a confirm tap to the window’s verdict, whatever the mirror says', async () => {
    const { port, asks, open } = setup()
    open(mirror({ typedQuestionKinds: [] }))
    const { handleInbound } = port.questions
    const verdict = async (msg: { text?: string; callback?: string }, result: boolean) => {
      const claimed = handleInbound(adapter, msg)
      port.answer({ requestId: asks[asks.length - 1].requestId, result })
      return claimed
    }

    await expect(handleInbound(adapter, { callback: 'answer:1' })).resolves.toBe(false)
    expect(asks).toEqual([])
    await expect(verdict({ text: 'yes' }, true)).resolves.toBe(true)
    port.mirror(mirror({ typedQuestionKinds: ['telegram'] }))
    await expect(verdict({ text: 'yes' }, false)).resolves.toBe(false)
    await expect(verdict({ callback: 'confirm:abc:yes' }, true)).resolves.toBe(true)
    expect(asks.map((ask) => ask.call)).toEqual([
      { op: 'questionInbound', kind: 'telegram', msg: { text: 'yes' } },
      { op: 'questionInbound', kind: 'telegram', msg: { text: 'yes' } },
      { op: 'questionInbound', kind: 'telegram', msg: { callback: 'confirm:abc:yes' } },
    ])
  })

  it('waits for a speech model download through a second call', async () => {
    const { port, asks, open } = setup()
    open(mirror())

    const prepared = port.speech.prepare(adapter)
    port.answer({ requestId: asks[0].requestId, result: { downloadToken: 'tok' } })
    const preparation = await prepared
    expect('downloading' in preparation).toBe(true)
    expect(asks[1].call).toEqual({ op: 'speechDownload', token: 'tok' })

    port.answer({ requestId: asks[1].requestId, result: true })
    await expect((preparation as { downloading: Promise<boolean> }).downloading).resolves.toBe(true)
  })

  it('fails every call in flight and forgets the mirror when the window is replaced', async () => {
    const { port, open } = setup()
    open(mirror())
    const created = port.port()!.create()

    port.reset('The app window was replaced')

    await expect(created).rejects.toThrow('The app window was replaced')
    expect(port.port()).toBeNull()
  })

  it('settles a Session that finished while the window was reloading', () => {
    const { port, open } = setup()
    open(mirror({ activity: { 's-1': { kind: 'turn' } } }))
    const changes: [string, string][] = []
    port.port()!.onSessionChange((sessionRef, change) => changes.push([sessionRef, change]))

    port.reset('The app window reloaded')
    expect(port.ready()).toBe(false)
    open(mirror({ activity: {} }))

    expect(changes).toEqual([['s-1', 'settled']])
    port.mirror(mirror({ activity: {} }))
    expect(changes).toHaveLength(1)
  })

  it('stops claiming typed answers for a question the reloaded window no longer has', async () => {
    const { port, open } = setup()
    open(mirror({ typedQuestionKinds: ['telegram'] }))

    port.reset('The app window reloaded')

    await expect(port.questions.handleInbound(adapter, { text: 'yes' })).resolves.toBe(false)
  })

  it('words a queue position in the window’s language after the mirror crossed IPC as JSON', () => {
    const { port, open } = setup()
    const sent = mirror({ copy: answerRouterTextFrom(english, 'de-DE') })

    open(JSON.parse(JSON.stringify(sent)) as ChannelPortState)

    expect(port.copy()!.ordinal(2)).toBe('2.')
    expect(port.copy()!.queued).toBe(english.AGENT_ANSWER_QUEUED)
  })

  it('words the router in English while the window’s locale has not loaded yet', () => {
    const { port, open } = setup()

    open(mirror({ copy: answerRouterTextFrom({}) }))

    expect(port.copy()!.helpHelp).toBe(english.CHANNEL_HELP_HELP)
    expect(port.copy()!.notSent).toBe(english.AGENT_ANSWER_NOT_SENT)
  })

  it('fails a call at once when there is no window to post it to', async () => {
    let windowThere = true
    const { port, asks, open } = setup({
      post: (ask) => {
        asks.push(ask)
        return windowThere
      },
    })
    open()
    windowThere = false

    await expect(port.port()!.listReachable()).rejects.toThrow('No app window')
  })

  it('hears nothing from a page going away, so the next page is asked to subscribe', () => {
    const { port, asks, open } = setup()
    open(mirror({ activity: { 's-1': { kind: 'turn' } } }))
    const sessions = port.port()!
    const changes: [string, string][] = []
    sessions.onSessionChange((sessionRef, change) => changes.push([sessionRef, change]))
    const sent = sessions.send({ sessionRef: 's-1' }, 'hello', { channel: 'telegram' })
    void sent.catch(() => {})

    port.reset('The app window reloaded')
    port.mirror(mirror({ activity: {} }))
    port.answer({ requestId: asks[0].requestId, result: { ok: true, queuePosition: null } })

    expect(port.ready()).toBe(false)
    expect(port.port()).toBeNull()
    expect(changes).toEqual([])
    open(mirror({ activity: {} }))
    expect(port.ready()).toBe(true)
    expect(changes).toEqual([['s-1', 'settled']])
  })

  it('fails a call at once while no page listens, instead of leaving it unanswered', async () => {
    const { port, asks, open } = setup()
    open()
    const sessions = port.port()!

    port.reset('The app window reloaded')

    await expect(
      sessions.send({ sessionRef: 's-1' }, 'hello', { channel: 'telegram' }),
    ).rejects.toThrow('not listening')
    expect(asks).toEqual([])
  })

  it('fails a call the window never answers, but waits on a speech download for as long as it takes', async () => {
    vi.useFakeTimers()
    try {
      const { port, asks, open } = setup({ callTimeoutMs: 1000 })
      open()

      const created = port.port()!.create()
      const failed = expect(created).rejects.toThrow('did not answer')
      const prepared = port.speech.prepare(adapter)
      port.answer({ requestId: asks[1].requestId, result: { downloadToken: 'tok' } })
      const preparation = (await prepared) as { downloading: Promise<boolean> }
      await vi.advanceTimersByTimeAsync(10_000)
      await failed

      port.answer({ requestId: asks[2].requestId, result: true })
      await expect(preparation.downloading).resolves.toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})
