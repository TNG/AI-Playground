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
    if (channel === 'preferences:read') {
      return {
        success: true,
        sections: { theme: { selected: 'workstation-theme' }, textInference: { shared: true } },
      }
    }
    if (channel === 'ragDocuments:upload') {
      return { success: true, path: '/ws/rag/uploads/ab/plan.md' }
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
  readLocalFile: vi.fn(async (filePath: string) =>
    filePath === '/home/me/plan.md' ? new Uint8Array([35, 32, 112]) : null,
  ),
}

function asThinClient() {
  setRemoteForwarder(workstation)
  setClientOverrides(
    buildThinClientOverrides({
      copies: { ofUrl: desktop.ofUrl, ofBytes: desktop.ofBytes },
      openPath: desktop.openPath,
      reveal: desktop.reveal,
      openPage: desktop.openPage,
      readLocalFile: desktop.readLocalFile,
    }),
  )
}

/** Register `channel` the way the registries do and call it as the window would. */
async function call(channel: string, ...args: unknown[]): Promise<unknown> {
  return callWith(channel, async () => 'ran on this device', ...args)
}

async function callWith(
  channel: string,
  own: (...args: unknown[]) => Promise<unknown>,
  ...args: unknown[]
): Promise<unknown> {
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

  it("indexes a document picked on this device from its bytes, not from this device's path", async () => {
    const document = {
      filename: 'plan.md',
      filepath: '/home/me/plan.md',
      type: 'md',
      splitDB: [],
      hash: '',
      isChecked: true,
    }

    await call('addDocumentToRAGList', document)

    expect(workstation.invoke).toHaveBeenNthCalledWith(1, 'ragDocuments:upload', [
      'plan.md',
      new Uint8Array([35, 32, 112]),
    ])
    expect(workstation.invoke).toHaveBeenNthCalledWith(2, 'addDocumentToRAGList', [
      { ...document, filepath: '/ws/rag/uploads/ab/plan.md' },
      undefined,
    ])
  })

  it('indexes a document that is already on the workstation as it is', async () => {
    const document = { filename: 'a.md', filepath: '/ws/rag/uploads/a.md', type: 'md' }

    await call('addDocumentToRAGList', document)

    expect(workstation.invoke).toHaveBeenCalledTimes(1)
    expect(workstation.invoke).toHaveBeenCalledWith('addDocumentToRAGList', [document, undefined])
  })

  it("keeps this device's own sections and shares the workstation's others", async () => {
    const own = vi.fn(async () => ({
      success: true,
      sections: { theme: { selected: 'client-theme' }, textInference: { stale: true } },
    }))

    await expect(callWith('preferences:read', own)).resolves.toEqual({
      success: true,
      sections: { theme: { selected: 'client-theme' }, textInference: { shared: true } },
    })
  })

  it("writes a device section to this device's file and the rest to the workstation's", async () => {
    const own = vi.fn(async () => ({ success: true }))

    await callWith('preferences:write', own, 'developerSettings', { openDevConsoleOnStartup: true })
    expect(own).toHaveBeenCalledTimes(1)
    expect(workstation.invoke).not.toHaveBeenCalled()

    await callWith('preferences:migrate', own, 'promptBarStyle', { selected: 'classic' })
    expect(own).toHaveBeenCalledTimes(2)

    await callWith('preferences:write', own, 'cloudMode', { providers: [] })
    expect(own).toHaveBeenCalledTimes(2)
    expect(workstation.invoke).toHaveBeenCalledWith('preferences:write', [
      'cloudMode',
      { providers: [] },
    ])
  })

  it('still forwards every other remote row', async () => {
    await expect(call('sessions:list')).resolves.toEqual({ forwarded: 'sessions:list', args: [] })
  })

  it('leaves a workstation, which has no forwarder, running its own handlers', async () => {
    setRemoteForwarder(null)

    await expect(call('sessions:openFolder', 's-1', 'f-1')).resolves.toBe('ran on this device')
  })
})
