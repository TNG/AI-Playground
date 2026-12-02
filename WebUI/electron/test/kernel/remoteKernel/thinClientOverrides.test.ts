import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron'

// On a thin client, rows that act on "the" desktop must act on this device's (from a copy
// fetched over the link) or not at all — never open something on the workstation's screen.

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}))

const { typedHandle, typedOn } = await import('../../../kernel/typedIpc')
const { ipcMain } = await import('electron')
const { resetRemoteDispatchForTest, setClientOverrides, setRemoteForwarder } =
  await import('../../../kernel/remoteKernel/dispatch')
const { buildThinClientOverrides, OPENS_ON_WORKSTATION } =
  await import('../../../kernel/remoteKernel/thinClientOverrides')

const handle = vi.mocked(ipcMain.handle)
const on = vi.mocked(ipcMain.on)

const workstation = {
  invoke: vi.fn(async (channel: string, args: unknown[]): Promise<unknown> => {
    if (channel === 'games:read') {
      return {
        name: 'Space Rocks',
        dir: String.raw`C:\Users\ws\Documents\AI-Playground\games\space-rocks`,
        entryPath: String.raw`C:\Users\ws\Documents\AI-Playground\games\space-rocks\index.html`,
      }
    }
    if (channel === 'agentMode:sessionFileBytes') {
      return { success: true, name: 'notes.md', bytes: new Uint8Array([104, 105]) }
    }
    return { forwarded: channel, args }
  }),
  send: vi.fn(),
}
const desktop = {
  ofUrl: vi.fn(async (url: string) => `/tmp/copies/${url.split('/').pop()}`),
  ofBytes: vi.fn(async (_key: string, name: string) => `/tmp/copies/${name}`),
  openPath: vi.fn(async () => ''),
  reveal: vi.fn(),
  openPage: vi.fn(),
}

function asThinClient() {
  setRemoteForwarder(workstation)
  setClientOverrides(
    buildThinClientOverrides({
      copies: { ofUrl: desktop.ofUrl, ofBytes: desktop.ofBytes },
      openPath: desktop.openPath,
      reveal: desktop.reveal,
      openPage: desktop.openPage,
    }),
  )
}

/** Register `channel` the way the registries do and call it as the window would. */
async function call(channel: string, ...args: unknown[]): Promise<unknown> {
  const own = vi.fn(async () => 'ran on this device')
  typedHandle(channel as never, own as never)
  const registered = handle.mock.calls.at(-1)![1]
  return registered({} as IpcMainInvokeEvent, ...args)
}

beforeEach(() => {
  resetRemoteDispatchForTest()
  handle.mockClear()
  on.mockClear()
  workstation.invoke.mockClear()
  workstation.send.mockClear()
  for (const fn of Object.values(desktop)) fn.mockClear()
  asThinClient()
})

describe('thin-client desktop actions', () => {
  it('opens an artifact from a copy on this device instead of on the workstation', async () => {
    const url = 'aipg-media://folders/s-1/f-1/castle.png'

    await expect(call('sessions:openArtifact', 's-1', url)).resolves.toEqual({ success: true })

    expect(desktop.ofUrl).toHaveBeenCalledWith(url)
    expect(desktop.openPath).toHaveBeenCalledWith('/tmp/copies/castle.png')
    expect(workstation.invoke).not.toHaveBeenCalled()
  })

  it("opens and reveals a turn's written file from its bytes; deletes it on the workstation", async () => {
    await expect(call('agentMode:sessionFileAction', 's-1', 'notes.md', 'open')).resolves.toEqual({
      success: true,
    })
    expect(workstation.invoke).toHaveBeenCalledWith('agentMode:sessionFileBytes', [
      's-1',
      'notes.md',
    ])
    expect(desktop.openPath).toHaveBeenCalledWith('/tmp/copies/notes.md')

    await call('agentMode:sessionFileAction', 's-1', 'notes.md', 'reveal')
    expect(desktop.reveal).toHaveBeenCalledWith('/tmp/copies/notes.md')
    expect(workstation.invoke).not.toHaveBeenCalledWith(
      'agentMode:sessionFileAction',
      expect.anything(),
    )

    await call('agentMode:sessionFileAction', 's-1', 'notes.md', 'delete')
    expect(workstation.invoke).toHaveBeenCalledWith('agentMode:sessionFileAction', [
      's-1',
      'notes.md',
      'delete',
    ])
  })

  it("plays a game in a window on this device, served from the workstation's library", async () => {
    const dir = String.raw`C:\Users\ws\Documents\AI-Playground\games\space-rocks`

    await expect(call('games:play', dir)).resolves.toEqual({ success: true })

    expect(desktop.openPage).toHaveBeenCalledWith(
      'aipg-media://games/space-rocks/index.html',
      'Space Rocks',
    )
    expect(workstation.invoke).not.toHaveBeenCalledWith('games:play', expect.anything())
  })

  it('shows the arcade on this device', async () => {
    await call('games:openArcade')

    expect(desktop.openPage).toHaveBeenCalledWith('aipg-media://games/index.html', 'Arcade')
    expect(workstation.invoke).not.toHaveBeenCalled()
  })

  it("never opens a folder, ComfyUI or a model's folder on the workstation's screen", async () => {
    for (const [channel, args] of [
      ['sessions:openFolder', ['s-1', 'f-1']],
      ['agentMode:openWorkspaceFolder', ['/ws/folder']],
      ['agentMode:openTaskFolder', ['agent-1', '/ws/folder']],
      ['showModelInFolder', ['/ws/models/x.gguf']],
      ['comfyui:openInBrowser', []],
    ] as const) {
      await expect(call(channel, ...args), channel).resolves.toEqual({
        success: false,
        error: OPENS_ON_WORKSTATION,
      })
    }
    await expect(call('games:openFolder', '/ws/games/x')).resolves.toBeUndefined()

    for (const channel of ['mcp:openConfig', 'mcp:openConfigInFolder'] as const) {
      typedOn(channel, vi.fn())
      on.mock.calls.at(-1)![1]({} as IpcMainEvent)
    }

    expect(workstation.invoke).not.toHaveBeenCalled()
    expect(workstation.send).not.toHaveBeenCalled()
    expect(desktop.openPath).not.toHaveBeenCalled()
  })

  it('still forwards every other remote row', async () => {
    await expect(call('sessions:list')).resolves.toEqual({ forwarded: 'sessions:list', args: [] })
  })

  it('leaves a workstation, which has no forwarder, running its own handlers', async () => {
    setRemoteForwarder(null)

    await expect(call('sessions:openFolder', 's-1', 'f-1')).resolves.toBe('ran on this device')
  })
})
