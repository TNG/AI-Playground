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

async function setup(inbox: ChannelInboundMessage[]) {
  const sent: { kind: string; action: string; payload: Record<string, unknown> }[] = []
  setChannelTransport(async (kind, action, payload) => {
    sent.push({ kind, action, payload })
    return { success: true }
  })
  const asks: ChannelPortAsk[] = []
  const windowPort = createWindowPort({
    post: (ask) => {
      asks.push(ask)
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
    log: () => {},
    pollIntervalMs: 10,
  })
  /** The window answers `subscribe` with its first mirror. */
  const open = (state = portState()) => {
    void windowPort.subscribe()
    const ask = asks.pop()!
    windowPort.answer({ requestId: ask.requestId, result: null, state })
  }
  return { host, windowPort, asks, poll, sent, writePointers, open }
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

  it('reads a Channel again after a call went out while the window was reloading', async () => {
    const inbox: ChannelInboundMessage[] = [{ text: 'hello', chat_id: 'browser-1' }]
    const { host, windowPort, asks, poll, open } = await setup(inbox)
    open(portState({ existing: ['s-1'], reachable: ['s-1'] }))
    host.setChannelSession('local-web', 's-1')

    const first = host.pollOnce('local-web')
    await vi.waitFor(() => expect(asks[0]?.call.op).toBe('isReachable'))
    windowPort.answer({ requestId: asks[0].requestId, result: true })
    windowPort.reset('The app window reloaded')
    await first

    open()
    inbox.push({ text: '/help', chat_id: 'browser-1' })
    await host.pollOnce('local-web')
    expect(poll).toHaveBeenCalledTimes(2)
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
