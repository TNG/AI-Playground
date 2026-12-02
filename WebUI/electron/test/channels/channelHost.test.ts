import { afterEach, describe, expect, it, vi } from 'vitest'
import { createChannelHost } from '../../channels/channelHost'
import { createChannelState, type ChannelStore } from '../../channels/channelState'
import { createWindowPort } from '../../channels/windowPort'
import { setChannelTransport } from '@/assets/js/store/channels/channelTransport'
import english from '@/assets/i18n/en-US.json'
import { answerRouterTextFrom } from '@/lib/answerRouterWording'
import type { ChannelPortAsk, ChannelPortState } from '@/types/channelHostIpc'
import type { ChannelInboundMessage } from '@/types/channelIpc'

const portState = (over: Partial<ChannelPortState> = {}): ChannelPortState => ({
  existing: [],
  reachable: [],
  activity: {},
  trialRuns: {},
  labels: { sessions: {}, harness: {}, trialRuns: {} },
  harness: {},
  agentNames: {},
  typedQuestionKinds: [],
  copy: answerRouterTextFrom(english),
  ...over,
})

const store: ChannelStore = {
  loadConfig: () => ({ password: 'pw', sessionId: 'local' }),
  saveConfig: () => ({ success: true }),
  clearConfig: () => {},
  loadPrefs: () => ({ verified: true, enabled: true }),
  savePrefs: () => ({ success: true }),
  inject: async () => ({ status: 'ok' }),
}

/** `askQuestions` leaves the window's Channel Question verdicts to the test; else none is open. */
async function setup(
  inbox: ChannelInboundMessage[],
  onPost?: () => void,
  { askQuestions = false } = {},
) {
  const sent: { kind: string; action: string; payload: Record<string, unknown> }[] = []
  setChannelTransport(async (kind, action, payload) => {
    sent.push({ kind, action, payload })
    onPost?.()
    return { success: true }
  })
  const logs: string[] = []
  const asks: ChannelPortAsk[] = []
  const windowPort = createWindowPort({
    post: (ask) => {
      if (ask.call.op === 'questionInbound' && !askQuestions) {
        queueMicrotask(() => windowPort.answer({ requestId: ask.requestId, result: false }))
      } else asks.push(ask)
      return true
    },
    lookup: async () => null,
    recordStartPromptRequest: async () => {},
    log: () => {},
  })
  const state = createChannelState({
    store,
    readMaster: async () => true,
    writeMaster: async () => {},
    log: () => {},
  })
  await state.init()
  state.setAvailable(true)
  const poll = vi.fn(async (kind: string) => (kind === 'local-web' ? inbox.splice(0) : []))
  const writePointers = vi.fn(async () => {})
  const host = createChannelHost({
    poll,
    state,
    windowPort,
    readPointers: async () => ({ telegram: 's-old' }),
    writePointers,
    publishQueues: () => {},
    log: (message) => logs.push(message),
    pollIntervalMs: 10,
  })
  /** The window answers `subscribe` with its first mirror. */
  const open = (state = portState()) => {
    void windowPort.subscribe()
    const ask = asks.pop()!
    windowPort.answer({ requestId: ask.requestId, result: null, state })
  }
  return { host, windowPort, asks, poll, sent, logs, writePointers, open }
}

describe('channelHost', () => {
  afterEach(() => vi.useRealTimers())

  it('reads nothing off a Channel until the window mirrors its Sessions', async () => {
    const { host, windowPort, asks, poll } = await setup([{ text: '/help', chat_id: 'browser-1' }])
    await host.start()

    await vi.waitFor(() => expect(asks[0]?.call).toEqual({ op: 'subscribe' }))
    expect(poll).not.toHaveBeenCalled()

    windowPort.answer({ requestId: asks[0].requestId, result: null, state: portState() })
    await vi.waitFor(() => expect(poll).toHaveBeenCalledWith('local-web'))
    host.stop()
  })

  it('routes a Channel’s message and answers on that Channel', async () => {
    const { host, open, sent } = await setup([{ text: '/help', chat_id: 'browser-1' }])
    open()

    await host.pollOnce('local-web')

    expect(sent).toEqual([
      {
        kind: 'local-web',
        action: 'post',
        payload: { text: expect.stringContaining('/sessions') },
      },
    ])
  })

  it('asks the next page to subscribe after a reload, whatever the page going away still sent', async () => {
    vi.useFakeTimers()
    const { host, windowPort, asks, open } = await setup([])
    open()

    windowPort.reset('The app window reloaded')
    windowPort.mirror(portState())
    await host.start()
    await vi.advanceTimersByTimeAsync(10)
    host.stop()

    expect(asks.map((ask) => ask.call.op)).toEqual(['subscribe'])
  })

  it('routes a message again once the next page subscribes when the window went away under it', async () => {
    const inbox: ChannelInboundMessage[] = [{ text: 'hello', chat_id: 'browser-1' }]
    const { host, windowPort, asks, poll, sent, open } = await setup(inbox)
    open(portState({ existing: ['s-1'], reachable: ['s-1'] }))
    host.setChannelSession('local-web', 's-1')

    const first = host.pollOnce('local-web')
    await vi.waitFor(() => expect(asks[0]?.call.op).toBe('isReachable'))
    windowPort.answer({ requestId: asks[0].requestId, result: true })
    windowPort.reset('The app window reloaded')
    await first
    expect(sent).toEqual([])

    open(portState({ existing: ['s-1'], reachable: ['s-1'] }))
    const second = host.pollOnce('local-web')
    await vi.waitFor(() => expect(asks[1]?.call.op).toBe('isReachable'))
    windowPort.answer({ requestId: asks[1].requestId, result: true })
    await vi.waitFor(() => expect(asks[2]?.call).toMatchObject({ op: 'send', message: 'hello' }))
    windowPort.answer({ requestId: asks[2].requestId, result: { ok: true, queuePosition: null } })
    await second
    expect(poll).toHaveBeenCalledTimes(1)

    await host.pollOnce('local-web')
    expect(poll).toHaveBeenCalledTimes(2)
  })

  it('routes the rest of a batch after one message’s call failed', async () => {
    const inbox: ChannelInboundMessage[] = [
      { text: 'hello', chat_id: 'browser-1' },
      { text: '/help', chat_id: 'browser-1' },
    ]
    const { host, windowPort, asks, sent, logs, open } = await setup(inbox)
    open()
    host.setChannelSession('local-web', 's-1')

    const polled = host.pollOnce('local-web')
    await vi.waitFor(() => expect(asks[0]?.call.op).toBe('isReachable'))
    windowPort.answer({ requestId: asks[0].requestId, error: 'The Sessions are not ready yet' })
    await polled

    expect(logs).toContain('channels: routing a local-web message failed:')
    expect(sent).toEqual([
      expect.objectContaining({ payload: { text: expect.stringContaining('/sessions') } }),
    ])
  })

  it('keeps the rest of a batch for the next page when the window reloads mid-batch', async () => {
    const inbox: ChannelInboundMessage[] = [
      { text: '/help', chat_id: 'browser-1' },
      { text: '/help', chat_id: 'browser-1' },
    ]
    let reload = true
    const ctx = await setup(inbox, () => {
      if (reload) ctx.windowPort.reset('The app window reloaded')
      reload = false
    })
    ctx.open()

    await ctx.host.pollOnce('local-web')
    expect(ctx.sent).toHaveLength(1)

    ctx.open()
    await ctx.host.pollOnce('local-web')
    expect(ctx.sent).toHaveLength(2)
    expect(ctx.poll).toHaveBeenCalledTimes(1)
  })

  it('puts a queued batch back when the window goes away while it is sent', async () => {
    const inbox: ChannelInboundMessage[] = [{ text: 'hello', chat_id: 'browser-1' }]
    const { host, windowPort, asks, sent, open } = await setup(inbox)
    const busy = portState({
      existing: ['s-1'],
      reachable: ['s-1'],
      activity: { 's-1': { kind: 'turn' } },
    })
    open(busy)
    host.setChannelSession('local-web', 's-1')
    const polled = host.pollOnce('local-web')
    await vi.waitFor(() => expect(asks[0]?.call.op).toBe('isReachable'))
    windowPort.answer({ requestId: asks[0].requestId, result: true })
    await polled
    expect(host.queues().queued['s-1']).toHaveLength(1)

    const sends = () => asks.filter((ask) => ask.call.op === 'send')
    windowPort.mirror(portState({ existing: ['s-1'], reachable: ['s-1'] }))
    await vi.waitFor(() => expect(sends()).toHaveLength(1))
    windowPort.reset('The app window reloaded')
    await vi.waitFor(() => expect(host.queues().sending).toEqual([]))

    expect(host.queues().queued['s-1']).toHaveLength(1)
    expect(sent.map(({ payload }) => String(payload.text))).not.toContainEqual(
      expect.stringContaining('Not sent'),
    )
    open(portState({ existing: ['s-1'], reachable: ['s-1'] }))
    await vi.waitFor(() => expect(sends()).toHaveLength(2))
    expect(sends()[1].call).toMatchObject({ message: 'hello' })
  })

  it('routes a typed yes to the Session when the window has no question open for it', async () => {
    const inbox: ChannelInboundMessage[] = [{ text: 'yes', chat_id: 'browser-1' }]
    const { host, windowPort, asks, open } = await setup(inbox, undefined, { askQuestions: true })
    open(portState({ existing: ['s-1'], reachable: ['s-1'], typedQuestionKinds: ['local-web'] }))
    host.setChannelSession('local-web', 's-1')

    const polled = host.pollOnce('local-web')
    await vi.waitFor(() => expect(asks[0]?.call.op).toBe('questionInbound'))
    windowPort.answer({ requestId: asks[0].requestId, result: false })
    await vi.waitFor(() => expect(asks[1]?.call.op).toBe('isReachable'))
    windowPort.answer({ requestId: asks[1].requestId, result: true })
    await vi.waitFor(() => expect(asks[2]?.call).toMatchObject({ op: 'send', message: 'yes' }))
    windowPort.answer({ requestId: asks[2].requestId, result: { ok: true, queuePosition: null } })
    await polled
  })

  it('keeps each Channel’s Channel Session, a pointer set before the file was read included', async () => {
    const { host, writePointers } = await setup([])
    host.setChannelSession('local-web', 's-new')
    await host.start()
    host.setChannelSession('slack', null)

    expect(writePointers).toHaveBeenLastCalledWith({ telegram: 's-old', 'local-web': 's-new' })
    host.stop()
  })
})
