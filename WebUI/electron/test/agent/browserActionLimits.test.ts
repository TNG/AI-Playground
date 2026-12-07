import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Time limits and Stop for the Web debugging `browser` tool, driven through its `execute` with
// only Electron's window faked.

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001',
  'hex',
)

type Listener = (...args: unknown[]) => void

class FakeBrowserWindow {
  destroyed = false
  url = ''
  /** HTTP status the did-navigate listeners report; 0 means a successful load. */
  httpStatus = 0
  /** A load that reports its navigation but never finishes. */
  loadHangs = false
  private listeners: Record<string, Listener[]> = {}
  webContents = {
    setAudioMuted: vi.fn(),
    debugger: {
      attach: vi.fn(),
      detach: vi.fn(),
      on: vi.fn(),
      sendCommand: vi.fn(async () => ({})),
    },
    on: vi.fn((event: string, listener: Listener) => {
      ;(this.listeners[event] ??= []).push(listener)
    }),
    off: vi.fn((event: string, listener: Listener) => {
      this.listeners[event] = (this.listeners[event] ?? []).filter((l) => l !== listener)
    }),
    stop: vi.fn(),
    isDestroyed: () => this.destroyed,
    isLoading: () => false,
    getTitle: () => 'Example',
    getURL: () => this.url,
    loadURL: vi.fn(async (url: string): Promise<void> => {
      this.url = url
      if (this.httpStatus > 0) {
        for (const listener of this.listeners['did-navigate'] ?? []) {
          listener({}, url, this.httpStatus, 'Server Error')
        }
      }
      if (this.loadHangs) return never()
    }),
    capturePage: vi.fn(async (): Promise<{ toPNG: () => Buffer }> => ({ toPNG: () => PNG })),
    executeJavaScript: vi.fn(async (_script: string): Promise<unknown> => ''),
  }
  isDestroyed = () => this.destroyed
  loadURL = vi.fn(async (url: string) => this.webContents.loadURL(url))
  destroy = vi.fn(() => {
    this.destroyed = true
  })

  constructor() {
    instances.push(this)
  }
}

const instances: FakeBrowserWindow[] = []

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir() },
  BrowserWindow: FakeBrowserWindow,
}))

vi.mock('../../observability/logger.ts', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('../../agent/piRuntime.ts', () => ({
  loadPi: async () => ({ defineTool: (definition: unknown) => definition }),
}))

const { appLoggerInstance } = await import('../../observability/logger.ts')
const { webDebugCapability } = await import('../../agent/capabilities/webDebug.ts')
const { closeAllBrowserSessions } = await import('../../agent/agentBrowser.ts')

type ToolResult = { content: { type: 'text'; text: string }[]; details?: unknown }
type Tool = {
  name: string
  execute: (id: string, params: unknown, signal?: AbortSignal) => Promise<ToolResult>
}

const tempDirs: string[] = []

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function browserTool(workspaceDir: string): Promise<Tool> {
  const built = (await webDebugCapability.buildTools?.({
    sessionId: 'limits-session',
    workspaceDir,
    toolSpecs: [],
  } as never)) as unknown as Tool[]
  return built.find((tool) => tool.name === 'browser') as Tool
}

const text = (result: unknown) => (result as ToolResult).content[0].text

function pngFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter((name) => name.endsWith('.png'))
}

const never = () => new Promise<never>(() => undefined)

function track<T>(promise: Promise<T>) {
  const state: { settled: boolean; value?: T; error?: unknown } = { settled: false }
  promise.then(
    (value) => Object.assign(state, { settled: true, value }),
    (error) => Object.assign(state, { settled: true, error }),
  )
  return state
}

/** Opens a page and lets the post-load settle pass, leaving the shared window in place. */
async function openPage(tool: Tool, url = 'https://example.com/page') {
  const call = track(tool.execute('open', { action: 'open', url }))
  await vi.advanceTimersByTimeAsync(400)
  await vi.waitFor(() => expect(call.settled).toBe(true))
  return call
}

describe('the browser tool under time limits and Stop', () => {
  beforeEach(() => {
    instances.length = 0
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })

  afterEach(() => {
    vi.useRealTimers()
    closeAllBrowserSessions()
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  })

  it('returns an open that is still loading after 30 s with the page as it is, and says so', async () => {
    const tool = await browserTool(tempDir('aipg-browser-slow-open-'))
    await openPage(tool)
    instances[0].webContents.loadURL.mockImplementation(async (url: string) => {
      instances[0].url = url
      return never()
    })

    const call = track(
      tool.execute('open-slow', { action: 'open', url: 'https://example.com/slow' }),
    )
    await vi.advanceTimersByTimeAsync(29_000)
    expect(call.settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000 + 400)
    await vi.waitFor(() => expect(call.settled).toBe(true))

    expect(text(call.value)).toContain('Opened https://example.com/slow')
    expect(text(call.value)).toContain('still loading after 30 s')
    expect(instances[0].webContents.stop).toHaveBeenCalled()
  })

  it('reports an HTTP failure that is still loading after 30 s with both notes', async () => {
    const tool = await browserTool(tempDir('aipg-browser-slow-http-'))
    await openPage(tool)
    instances[0].httpStatus = 500
    instances[0].loadHangs = true

    const call = track(tool.execute('open-500', { action: 'open', url: 'https://example.com/x' }))
    await vi.advanceTimersByTimeAsync(30_000 + 400)
    await vi.waitFor(() => expect(call.settled).toBe(true))

    expect(text(call.value)).toContain('Failed to open https://example.com/x: HTTP 500')
    expect(text(call.value)).toContain('still loading after 30 s')
  })

  it('logs the page events of a slow open timed from that open, not from the window', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const tool = await browserTool(tempDir('aipg-browser-slow-log-'))
    await openPage(tool)
    await vi.advanceTimersByTimeAsync(60_000)
    instances[0].httpStatus = 500
    instances[0].loadHangs = true
    vi.mocked(appLoggerInstance.warn).mockClear()

    const call = track(tool.execute('open-500', { action: 'open', url: 'https://example.com/x' }))
    await vi.advanceTimersByTimeAsync(30_000 + 400)
    await vi.waitFor(() => expect(call.settled).toBe(true))

    const logged = vi.mocked(appLoggerInstance.warn).mock.calls.map(([line]) => String(line))
    expect(logged.find((line) => line.includes('navigation'))).toContain(
      'did-navigate 500 https://example.com/x@0ms',
    )
  })

  it.each([
    [
      'eval',
      { action: 'eval', script: 'while (true) {}' },
      'The script did not finish within 30 s',
    ],
    ['probe', { action: 'probe' }, 'The probe did not finish within 30 s'],
  ])(
    'fails %s that has not settled after 30 s, keeping the window',
    async (_name, params, says) => {
      const tool = await browserTool(tempDir('aipg-browser-slow-script-'))
      await openPage(tool)
      instances[0].webContents.executeJavaScript.mockImplementation(never)

      const call = track(tool.execute('script', params))
      await vi.advanceTimersByTimeAsync(29_000)
      expect(call.settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1_000)
      await vi.waitFor(() => expect(call.settled).toBe(true))

      expect(String(call.error)).toContain(says)
      expect(instances).toHaveLength(1)
      expect(instances[0].destroyed).toBe(false)
    },
  )

  it('fails a screenshot whose capture has not finished after 10 s, writing no file', async () => {
    const workspace = tempDir('aipg-browser-slow-shot-')
    const tool = await browserTool(workspace)
    await openPage(tool)
    instances[0].webContents.capturePage.mockImplementation(never)

    const call = track(tool.execute('shot', { action: 'screenshot' }))
    await vi.advanceTimersByTimeAsync(9_000)
    expect(call.settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => expect(call.settled).toBe(true))

    expect(text(call.value)).toContain('The screenshot did not finish within 10 s')
    expect(pngFiles(workspace)).toHaveLength(0)
  })

  it('reports an HTTP failure after 30 s when the error page never yields its text', async () => {
    const tool = await browserTool(tempDir('aipg-browser-http-'))
    await openPage(tool)
    instances[0].httpStatus = 500
    instances[0].webContents.executeJavaScript.mockImplementation(never)

    const call = track(tool.execute('open-500', { action: 'open', url: 'https://example.com/x' }))
    await vi.advanceTimersByTimeAsync(400 + 29_000)
    expect(call.settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => expect(call.settled).toBe(true))

    expect(text(call.value)).toContain('Failed to open https://example.com/x: HTTP 500')
    expect(text(call.value)).toContain('within 30 s')
  })

  it('stops loading on Stop during open, settles at once and keeps the window for the next open', async () => {
    const tool = await browserTool(tempDir('aipg-browser-stop-open-'))
    await openPage(tool)
    instances[0].webContents.loadURL.mockImplementationOnce(never)
    const stop = new AbortController()

    const call = track(
      tool.execute('open-stop', { action: 'open', url: 'https://example.com/hang' }, stop.signal),
    )
    await vi.advanceTimersByTimeAsync(5_000)
    expect(call.settled).toBe(false)
    stop.abort()
    await vi.advanceTimersByTimeAsync(0)

    expect(call.settled).toBe(true)
    expect(String(call.error)).toContain('stopped')
    expect(instances[0].webContents.stop).toHaveBeenCalled()
    expect(instances[0].destroyed).toBe(false)

    const next = await openPage(tool, 'https://example.com/next')
    expect(text(next.value)).toContain('Opened https://example.com/next')
    expect(instances).toHaveLength(1)
  })

  it.each([
    ['eval', { action: 'eval', script: 'while (true) {}' }],
    ['probe', { action: 'probe' }],
    ['screenshot', { action: 'screenshot' }],
  ])('settles %s at once on Stop, keeping the window as it is', async (_name, params) => {
    const workspace = tempDir('aipg-browser-stop-')
    const tool = await browserTool(workspace)
    await openPage(tool)
    instances[0].webContents.executeJavaScript.mockImplementation(never)
    instances[0].webContents.capturePage.mockImplementation(never)
    const stop = new AbortController()

    const call = track(tool.execute('stop', params, stop.signal))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(call.settled).toBe(false)
    stop.abort()
    await vi.advanceTimersByTimeAsync(0)

    expect(call.settled).toBe(true)
    expect(String(call.error)).toContain('stopped')
    expect(pngFiles(workspace)).toHaveLength(0)
    expect(instances).toHaveLength(1)
    expect(instances[0].destroyed).toBe(false)
  })

  it('does not start an action when Stop was pressed before the call', async () => {
    const tool = await browserTool(tempDir('aipg-browser-stopped-'))
    const stop = new AbortController()
    stop.abort()

    await expect(
      tool.execute('open', { action: 'open', url: 'https://example.com' }, stop.signal),
    ).rejects.toThrow(/stopped/)
    expect(instances.every((win) => win.loadURL.mock.calls.length === 0)).toBe(true)
  })
})
