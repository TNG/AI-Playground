import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { KernelEvent } from '@/types/kernelEvents'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => './tmp' },
}))

const {
  setKernelEventWindow,
  emitServiceUpdate,
  beginAgentTurnSnapshot,
  emitAgentTurnState,
  emitAgentChunk,
  emitAgentToolProgress,
  emitAgentToolImage,
  emitAgentTurnDone,
  emitAgentTurnRewound,
  getKernelSnapshot,
  resetKernelBusForTest,
  emitMediaAgentEvent,
  endMediaAgentRun,
  emitActivity,
  emitFailure,
  emitStored,
  setInferenceProfileSnapshot,
  emitQueueEvent,
} = await import('../../kernel/kernelBus')
const { addRemotePeer, noteWorkOwner, resetRendererSinksForTest } =
  await import('../../kernel/rendererSinks')

function fakeWindow(): { win: BrowserWindow; sent: KernelEvent[] } {
  const sent: KernelEvent[] = []
  const win = {
    isDestroyed: () => false,
    webContents: { send: (_channel: string, event: KernelEvent) => void sent.push(event) },
  } as unknown as BrowserWindow
  return { win, sent }
}

beforeEach(() => {
  resetKernelBusForTest()
  resetRendererSinksForTest()
})

describe('kernel bus', () => {
  it('stamps every event with one strictly monotonic sequence', () => {
    const { win, sent } = fakeWindow()
    setKernelEventWindow(win)
    emitServiceUpdate({ serviceName: 'ai-backend', status: 'notYetStarted' })
    beginAgentTurnSnapshot('s1', 'turn-1')
    emitAgentChunk('s1', 'turn-1', { type: 'text-start' })
    emitAgentToolProgress('s1', 'turn-1', 'call-1', 'browser', 'navigating')
    emitAgentToolImage('s1', 'turn-1', 'call-1', 'data:image/png;base64,', 'cover.png')
    emitAgentTurnDone('s1', 'turn-1')
    const seqs = sent.map((event) => event.seq)
    expect(seqs).toEqual([1, 2, 3, 4, 5])
  })

  it('emits nothing and throws nothing without a live window', () => {
    emitServiceUpdate({ serviceName: 'ai-backend', status: 'notYetStarted' })
    expect(getKernelSnapshot().sequence).toBe(1)
  })

  it('survives a destroyed window', () => {
    setKernelEventWindow({ isDestroyed: () => true } as unknown as BrowserWindow)
    expect(() => emitServiceUpdate({ serviceName: 'ai-backend' })).not.toThrow()
  })

  it('records service info for the snapshot, keyed by serviceName', () => {
    emitServiceUpdate({ serviceName: 'ai-backend', status: 'notYetStarted' })
    emitServiceUpdate({ serviceName: 'ai-backend', status: 'running' })
    emitServiceUpdate({ serviceName: 'llamacpp-backend', status: 'running' })
    const snapshot = getKernelSnapshot()
    expect(snapshot.sequence).toBe(3)
    expect(snapshot.state.services).toEqual([
      { serviceName: 'ai-backend', status: 'running' },
      { serviceName: 'llamacpp-backend', status: 'running' },
    ])
  })

  it('ignores service payloads without a serviceName', () => {
    emitServiceUpdate({ status: 'running' })
    expect(getKernelSnapshot().state.services).toEqual([])
  })

  it('merges adjacent text deltas of the same part in the turn snapshot', () => {
    beginAgentTurnSnapshot('s1', 'turn-1')
    emitAgentChunk('s1', 'turn-1', { type: 'text-start', id: 'a' })
    emitAgentChunk('s1', 'turn-1', { type: 'text-delta', id: 'a', delta: 'Hel' })
    emitAgentChunk('s1', 'turn-1', { type: 'text-delta', id: 'a', delta: 'lo' })
    emitAgentChunk('s1', 'turn-1', { type: 'reasoning-delta', id: 'r', delta: 'hmm' })
    emitAgentChunk('s1', 'turn-1', { type: 'reasoning-delta', id: 'r', delta: '…' })
    expect(getKernelSnapshot().state.agentTurns[0]?.chunks).toEqual([
      { type: 'text-start', id: 'a' },
      { type: 'text-delta', id: 'a', delta: 'Hello' },
      { type: 'reasoning-delta', id: 'r', delta: 'hmm…' },
    ])
  })

  it('does not merge agent snapshot deltas across parts or types', () => {
    beginAgentTurnSnapshot('s1', 'turn-1')
    emitAgentChunk('s1', 'turn-1', { type: 'text-delta', id: 'a', delta: 'a' })
    emitAgentChunk('s1', 'turn-1', { type: 'text-delta', id: 'b', delta: 'b' })
    emitAgentChunk('s1', 'turn-1', { type: 'reasoning-delta', id: 'a', delta: 'c' })
    expect(getKernelSnapshot().state.agentTurns[0]?.chunks).toEqual([
      { type: 'text-delta', id: 'a', delta: 'a' },
      { type: 'text-delta', id: 'b', delta: 'b' },
      { type: 'reasoning-delta', id: 'a', delta: 'c' },
    ])
  })

  it('accumulates the active turn and clears it when the turn is done', () => {
    beginAgentTurnSnapshot('s1', 'turn-1')
    emitAgentTurnState('s1', 'turn-1', 'running')
    emitAgentChunk('s1', 'turn-1', { type: 'text-start' })
    emitAgentChunk('s1', 'turn-1', { type: 'text-delta', id: 'a', delta: 'hello' })
    emitAgentToolProgress('s1', 'turn-1', 'call-1', 'browser', 'navigating')
    emitAgentToolImage('s1', 'turn-1', 'call-1', 'data:image/png;base64,', 'cover.png')

    expect(getKernelSnapshot().state.agentTurns).toEqual([
      {
        sessionId: 's1',
        turnId: 'turn-1',
        state: 'running',
        chunks: [{ type: 'text-start' }, { type: 'text-delta', id: 'a', delta: 'hello' }],
        toolProgress: { 'call-1': 'navigating' },
        toolImages: {
          'call-1': [
            {
              type: 'agent-tool-image',
              sessionId: 's1',
              turnId: 'turn-1',
              toolCallId: 'call-1',
              dataUri: 'data:image/png;base64,',
              label: 'cover.png',
            },
          ],
        },
      },
    ])

    emitAgentTurnDone('s1', 'turn-1')
    expect(getKernelSnapshot().state.agentTurns).toEqual([])
  })

  it('clears the accumulator synchronously with the done event, so the watermark stays sound', () => {
    const { win, sent } = fakeWindow()
    setKernelEventWindow(win)
    beginAgentTurnSnapshot('s1', 'turn-1')
    emitAgentTurnDone('s1', 'turn-1')
    // The done event is on the stream; a snapshot at this seq must not still
    // name the turn, or a reconnect would adopt a dead one.
    expect(sent.at(-1)?.type).toBe('agent-turn-done')
    expect(getKernelSnapshot().state.agentTurns).toEqual([])
  })

  it('carries the rewind in the turn snapshot while the replacing turn runs', () => {
    beginAgentTurnSnapshot('s1', 'turn-2')
    emitAgentTurnState('s1', 'turn-2', 'running')
    emitAgentTurnRewound('s1', 'turn-2', 'turn-1')

    expect(getKernelSnapshot().state.agentTurns).toEqual([
      {
        sessionId: 's1',
        turnId: 'turn-2',
        state: 'running',
        rewoundTurnId: 'turn-1',
        chunks: [],
        toolProgress: {},
        toolImages: {},
      },
    ])

    // The rewind dies with the turn: a reconnect after it settled must not
    // drop answers that were not replaced.
    emitAgentTurnDone('s1', 'turn-2')
    expect(getKernelSnapshot().state.agentTurns).toEqual([])
  })

  it('stamps the rewind even when the turn began before the bus knew it', () => {
    // A rewind can be announced while the turn's registry entry is being set
    // up; the entry must exist for the snapshot to carry the rewind.
    emitAgentTurnRewound('s1', 'turn-2', 'turn-1')
    expect(getKernelSnapshot().state.agentTurns[0]).toMatchObject({
      turnId: 'turn-2',
      state: 'queued',
      rewoundTurnId: 'turn-1',
    })
  })

  it('ignores chunks and progress that belong to no open turn', () => {
    emitAgentChunk('s1', 'turn-9', { type: 'text-start' })
    emitAgentToolProgress('s1', 'turn-9', 'call-1', 'browser', 'x')
    emitAgentToolImage('s1', 'turn-9', 'call-9', 'data:image/png;base64,', 'orphan.png')
    const snapshot = getKernelSnapshot()
    expect(snapshot.state.agentTurns).toEqual([])
    expect(snapshot.sequence).toBe(3)
  })

  it('lists one snapshot per open session and keeps their chunks apart', () => {
    beginAgentTurnSnapshot('s1', 'turn-a')
    beginAgentTurnSnapshot('s2', 'turn-b')
    emitAgentTurnState('s1', 'turn-a', 'running')
    emitAgentChunk('s1', 'turn-a', { type: 'text-delta', id: 'p', delta: 'from a' })
    emitAgentChunk('s2', 'turn-b', { type: 'text-delta', id: 'p', delta: 'from b' })
    emitAgentToolImage('s2', 'turn-b', 'call-b', 'data:image/png;base64,', 'b.png')
    // A turn id that is not the session's open turn records nothing.
    emitAgentChunk('s1', 'turn-b', { type: 'text-delta', id: 'q', delta: 'stray' })

    const turns = getKernelSnapshot().state.agentTurns
    expect(turns.map(({ sessionId, turnId, state }) => ({ sessionId, turnId, state }))).toEqual([
      { sessionId: 's1', turnId: 'turn-a', state: 'running' },
      { sessionId: 's2', turnId: 'turn-b', state: 'queued' },
    ])
    expect(turns[0].chunks).toEqual([{ type: 'text-delta', id: 'p', delta: 'from a' }])
    expect(turns[0].toolImages).toEqual({})
    expect(turns[1].chunks).toEqual([{ type: 'text-delta', id: 'p', delta: 'from b' }])
    expect(Object.keys(turns[1].toolImages)).toEqual(['call-b'])

    emitAgentTurnDone('s1', 'turn-a')
    expect(getKernelSnapshot().state.agentTurns.map((turn) => turn.sessionId)).toEqual(['s2'])
  })

  it('keeps a queued agent turn’s Turn Queue position on its snapshot', () => {
    beginAgentTurnSnapshot('s1', 'turn-a')
    const queued = { kind: 'text', queueDepth: 0, conversationKey: 's1', runKey: 'turn-a' } as const
    emitQueueEvent({ ...queued, action: 'enqueued', position: 3 })
    emitQueueEvent({ ...queued, action: 'moved', position: 2 })
    expect(getKernelSnapshot().state.agentTurns[0].queuePosition).toBe(2)
    emitQueueEvent({ ...queued, action: 'started' })
    expect(getKernelSnapshot().state.agentTurns[0].queuePosition).toBeUndefined()
  })

  it('keeps what asked for a turn, and tells each renderer whether another one sent it', () => {
    const origin = { prompt: 'More cheese', userMessageId: 'u1' }
    beginAgentTurnSnapshot('s1', 'turn-a')
    emitAgentTurnState('s1', 'turn-a', 'queued', undefined, origin)
    emitAgentTurnState('s1', 'turn-a', 'running')
    noteWorkOwner(['s1'], 'phone')
    const disconnect = addRemotePeer({ id: 'phone', push: () => {} })

    expect(getKernelSnapshot('window').state.agentTurns[0]).toMatchObject({
      origin,
      startedElsewhere: true,
    })
    // The sender reloaded: it adopts its own turn again.
    expect(getKernelSnapshot('phone').state.agentTurns[0].startedElsewhere).toBeUndefined()
    // The sender is gone: nobody else would save it.
    disconnect()
    expect(getKernelSnapshot('window').state.agentTurns[0].startedElsewhere).toBeUndefined()

    noteWorkOwner(['s1'], 'window')
    expect(getKernelSnapshot('phone').state.agentTurns[0].startedElsewhere).toBe(true)
    expect(getKernelSnapshot().state.agentTurns[0].startedElsewhere).toBeUndefined()
  })

  it('stamps session and turn id on every agent event', () => {
    const { win, sent } = fakeWindow()
    setKernelEventWindow(win)
    beginAgentTurnSnapshot('s1', 'turn-1')
    emitAgentTurnState('s1', 'turn-1', 'running')
    emitAgentChunk('s1', 'turn-1', { type: 'text-start' })
    emitAgentToolProgress('s1', 'turn-1', 'call-1', 'browser', 'navigating')
    emitAgentToolImage('s1', 'turn-1', 'call-1', 'data:image/png;base64,', 'cover.png')
    emitAgentTurnDone('s1', 'turn-1')
    expect(sent.map((event) => [event.type, 'sessionId' in event && event.sessionId])).toEqual([
      ['agent-turn-state', 's1'],
      ['agent-chunk', 's1'],
      ['agent-tool-progress', 's1'],
      ['agent-tool-image', 's1'],
      ['agent-turn-done', 's1'],
    ])
    expect(sent.every((event) => 'turnId' in event && event.turnId === 'turn-1')).toBe(true)
    expect(
      sent.every((event) => event.scope.kind === 'run' && event.scope.runId === 'turn-1'),
    ).toBe(true)
  })

  it('sends to the window set by setKernelEventWindow, not an older one', () => {
    const first = fakeWindow()
    const second = fakeWindow()
    setKernelEventWindow(first.win)
    setKernelEventWindow(second.win)
    emitServiceUpdate({ serviceName: 'ai-backend' })
    expect(first.sent).toHaveLength(0)
    expect(second.sent).toHaveLength(1)
  })
})

describe('kernel bus media agent events', () => {
  it('coalesces adjacent narration deltas of one run until the flush window', async () => {
    vi.useFakeTimers()
    try {
      const { win, sent } = fakeWindow()
      setKernelEventWindow(win)
      emitMediaAgentEvent('run-1', { type: 'narration-delta', kind: 'text', text: 'Think' })
      emitMediaAgentEvent('run-1', { type: 'narration-delta', kind: 'text', text: 'ing' })
      emitMediaAgentEvent('run-1', { type: 'narration-delta', kind: 'text', text: '…' })
      expect(sent).toHaveLength(0)
      vi.advanceTimersByTime(40)
      expect(sent).toHaveLength(1)
      const event = sent[0] as Extract<KernelEvent, { type: 'media-agent-event' }>
      expect(event.runKey).toBe('run-1')
      expect(event.event).toEqual({ type: 'narration-delta', kind: 'text', text: 'Thinking…' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('flushes pending narration before a semantic event of the same run, preserving order', async () => {
    vi.useFakeTimers()
    try {
      const { win, sent } = fakeWindow()
      setKernelEventWindow(win)
      emitMediaAgentEvent('run-1', { type: 'narration-delta', kind: 'reasoning', text: 'plan' })
      emitMediaAgentEvent('run-1', {
        type: 'tool-start',
        toolCallId: 'c1',
        toolName: 'comfyUI',
        input: {},
      })
      expect(sent).toHaveLength(2)
      expect(sent[0]).toMatchObject({
        type: 'media-agent-event',
        event: { type: 'narration-delta', kind: 'reasoning', text: 'plan' },
      })
      expect(sent[1]).toMatchObject({ type: 'media-agent-event', event: { type: 'tool-start' } })
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not merge narration across runs or kinds', async () => {
    vi.useFakeTimers()
    try {
      const { win, sent } = fakeWindow()
      setKernelEventWindow(win)
      emitMediaAgentEvent('run-1', { type: 'narration-delta', kind: 'text', text: 'a' })
      emitMediaAgentEvent('run-1', { type: 'narration-delta', kind: 'reasoning', text: 'b' })
      emitMediaAgentEvent('run-2', { type: 'narration-delta', kind: 'text', text: 'c' })
      vi.advanceTimersByTime(40)
      expect(sent).toHaveLength(3)
      const texts = sent.map((e) => (e as { event: { text?: string } }).event.text)
      expect(texts).toEqual(['a', 'b', 'c'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('endMediaAgentRun flushes pending narration and stops tracking the run', async () => {
    vi.useFakeTimers()
    try {
      const { win, sent } = fakeWindow()
      setKernelEventWindow(win)
      emitMediaAgentEvent('run-1', { type: 'narration-delta', kind: 'text', text: 'final' })
      endMediaAgentRun('run-1')
      expect(sent).toHaveLength(1)
      // Post-run narration (should not happen) starts a fresh accumulator.
      emitMediaAgentEvent('run-1', { type: 'narration-delta', kind: 'text', text: 'late' })
      vi.advanceTimersByTime(40)
      expect(sent).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('kernel bus ledger events', () => {
  it('keeps in-flight activities on the snapshot and drops them when they end', () => {
    const { win, sent } = fakeWindow()
    setKernelEventWindow(win)
    emitActivity('begin', {
      id: 'backend-load-1',
      category: 'backend',
      label: 'Loading Qwen…',
      scope: { kind: 'global' },
      state: 'active',
    })
    expect(getKernelSnapshot().state.activities).toEqual([
      expect.objectContaining({ id: 'backend-load-1', state: 'active' }),
    ])
    emitActivity('end', {
      id: 'backend-load-1',
      category: 'backend',
      label: 'Loading Qwen…',
      scope: { kind: 'global' },
      state: 'done',
    })
    expect(getKernelSnapshot().state.activities).toEqual([])
    expect(sent.map((event) => event.type)).toEqual(['activity', 'activity'])
    expect((sent[1] as { action: string }).action).toBe('end')
  })

  it('stamps a failure onto the bus as an error event with surface', () => {
    const { win, sent } = fakeWindow()
    setKernelEventWindow(win)
    emitFailure({
      category: 'backend',
      code: 'backend/not-ready',
      userMessage: 'Could not load Qwen.',
      surface: 'silent',
    })
    expect(sent[0]).toMatchObject({
      type: 'error',
      error: {
        code: 'backend/not-ready',
        userMessage: 'Could not load Qwen.',
        surface: 'silent',
      },
    })
  })

  it('publishes the live inference profile as stored + snapshot memory', () => {
    const { win, sent } = fakeWindow()
    setKernelEventWindow(win)
    setInferenceProfileSnapshot({
      serviceName: 'llamacpp-backend',
      llmModelName: 'Qwen3-9B',
      active: true,
    })
    expect(getKernelSnapshot().state.inferenceProfile).toEqual({
      serviceName: 'llamacpp-backend',
      llmModelName: 'Qwen3-9B',
      active: true,
    })
    expect(sent[0]).toMatchObject({
      type: 'stored',
      kind: 'inference-profile',
      inferenceProfile: { llmModelName: 'Qwen3-9B', active: true },
    })
    emitStored('conversation', 'conv-1')
    expect(sent[1]).toMatchObject({ type: 'stored', kind: 'conversation', id: 'conv-1' })
  })
})
