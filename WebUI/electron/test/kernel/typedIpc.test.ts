import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron'
import type { ConversationSaveRequest } from '@/types/conversationIpc'
import type { AgentToolExecuteRequest } from '@/types/agentIpc'

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}))

const { typedHandle, typedOn, typedSend, ipcErrorText } = await import('../../kernel/typedIpc')
const { ipcMain } = await import('electron')
const { dispatchRemote, setRemoteForwarder } = await import('../../kernel/remoteKernel/dispatch')
const { addRemotePeer, deliverPush, resetRendererSinksForTest, workOwner } =
  await import('../../kernel/rendererSinks')

const handle = vi.mocked(ipcMain.handle)
const on = vi.mocked(ipcMain.on)

beforeEach(() => {
  handle.mockClear()
  on.mockClear()
})

describe('typed IPC registration', () => {
  it('typedHandle registers under the exact channel name, forwards arguments, resolves the value', async () => {
    const request: ConversationSaveRequest = {
      id: 'thread-1',
      meta: null,
      ragHashes: [],
      messages: [],
      lastMainKey: null,
    }
    const event = {} as IpcMainInvokeEvent
    const handler = vi.fn(
      async (_event: IpcMainInvokeEvent, _request: ConversationSaveRequest) =>
        ({ success: true }) as const,
    )
    typedHandle('conversations:save', handler)
    expect(handle).toHaveBeenCalledTimes(1)
    expect(handle.mock.calls[0][0]).toBe('conversations:save')
    const registered = handle.mock.calls[0][1]
    const result = await registered(event, request)
    expect(result).toEqual({ success: true })
    expect(handler).toHaveBeenCalledWith(event, request)
  })

  it('typedOn registers the listener under the exact channel name via ipcMain.on', () => {
    const listener = vi.fn()
    typedOn('lifecycle:reportWork', listener)
    expect(on).toHaveBeenCalledTimes(1)
    expect(on.mock.calls[0][0]).toBe('lifecycle:reportWork')
    expect(on.mock.calls[0][1]).toBe(listener)
  })

  it('typedSend forwards the push payload verbatim under the exact channel name', () => {
    const send = vi.fn()
    const sender = { send } as unknown as WebContents
    const payload: AgentToolExecuteRequest = {
      requestId: 'tool-req-1',
      sessionId: 'aipg-agent-1',
      toolCallId: 'call-1',
      toolName: 'comfyUI',
      input: { prompt: 'a cat' },
    }
    typedSend(sender, 'agentMode:executeTool', payload)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith('agentMode:executeTool', payload)
  })

  it('typedSend rejects a payload of the wrong shape', () => {
    const send = vi.fn()
    const sender = { send } as unknown as WebContents
    const payload = {
      requestId: 'tool-req-1',
      sessionId: 'aipg-agent-1',
      toolCallId: 'call-1',
      input: {},
    }
    typedSend(
      sender,
      'agentMode:executeTool',
      // @ts-expect-error the dispatch always carries toolName; a payload without it is refused
      payload,
    )
    // The refusal is type-level only — the wrapper adds no runtime validation.
    expect(send).toHaveBeenCalledWith('agentMode:executeTool', payload)
  })

  it('in thin-client mode registers forwarders for remote rows and real handlers for local ones', async () => {
    const forwarder = { invoke: vi.fn(async () => 'from-workstation'), send: vi.fn() }
    setRemoteForwarder(forwarder)
    try {
      const remoteHandler = vi.fn()
      typedHandle('conversations:bootstrap', remoteHandler)
      const forwarded = handle.mock.calls[0][1]
      await expect(forwarded({} as IpcMainInvokeEvent)).resolves.toBe('from-workstation')
      expect(forwarder.invoke).toHaveBeenCalledWith('conversations:bootstrap', [])
      expect(remoteHandler).not.toHaveBeenCalled()

      const localHandler = vi.fn()
      typedHandle('zoomIn', localHandler)
      expect(handle.mock.calls[1][1]).toBe(localHandler)

      typedOn('permissions:awaitingUser', vi.fn())
      on.mock.calls[0][1]({} as IpcMainEvent, { conversationKey: 'c', waiting: true })
      expect(forwarder.send).toHaveBeenCalledWith('permissions:awaitingUser', [
        { conversationKey: 'c', waiting: true },
      ])
    } finally {
      setRemoteForwarder(null)
    }
  })

  it('keeps each turn on the renderer that started it', async () => {
    resetRendererSinksForTest()
    const peerPush = vi.fn()
    addRemotePeer({ id: 'peer-1', push: peerPush })
    typedHandle(
      'agentMode:startTurn',
      vi.fn(async () => ({ success: true }) as never),
    )
    await dispatchRemote(
      'peer-1',
      'invoke',
      'agentMode:startTurn',
      ['t-a', 'hi', { sessionId: 'A' }],
      null,
    )
    await handle.mock.calls[0][1]({} as IpcMainInvokeEvent, 't-b', 'hi', { sessionId: 'B' })
    expect(workOwner('A')).toBe('peer-1')
    expect(workOwner('B')).toBe('window')

    const windowSend = vi.fn()
    const sender = { send: windowSend, isDestroyed: () => false } as unknown as WebContents
    deliverPush(sender, 'agentMode:executeTool', { requestId: 'r', sessionId: 'A' } as never)
    expect(peerPush).toHaveBeenCalledWith('agentMode:executeTool', expect.anything())
    expect(windowSend).not.toHaveBeenCalled()
    resetRendererSinksForTest()
  })

  it('ipcErrorText reads Error messages and stringifies anything else', () => {
    expect(ipcErrorText(new Error('disk full'))).toBe('disk full')
    expect(ipcErrorText('rate limited')).toBe('rate limited')
    expect(ipcErrorText(42)).toBe('42')
    expect(ipcErrorText(undefined)).toBe('undefined')
    expect(ipcErrorText(null)).toBe('null')
  })
})
