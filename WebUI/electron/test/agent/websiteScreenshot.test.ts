import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Drives the `webScreenshot` capability against the real capture engine, faking
// only Electron's window and web contents.

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001',
  'hex',
)

type WindowOptions = {
  show?: boolean
  width?: number
  height?: number
  useContentSize?: boolean
  webPreferences?: { sandbox?: boolean; contextIsolation?: boolean; nodeIntegration?: boolean }
}

class FakeBrowserWindow {
  destroyed = false
  url = ''
  /** Where a load lands, when it should end on an error page instead of the URL. */
  loadedUrl: string | null = null
  /** HTTP status the did-navigate listener reports; 0 means a successful load. */
  httpStatus = 0
  httpStatusText = ''
  /** A load that reports its navigation but never finishes. */
  loadHangs = false
  /** What the page answers to the failed-load body-text probe. */
  bodyText = ''
  capturePageResult: { toPNG: () => Buffer } | Error = { toPNG: () => PNG }
  private listeners: Record<string, (...args: unknown[]) => void> = {}
  sendCommand = vi.fn(async (_method: string, _params?: unknown) => ({}))
  webContents = {
    setAudioMuted: vi.fn(),
    debugger: {
      attach: vi.fn(),
      detach: vi.fn(),
      on: vi.fn(),
      sendCommand: (...args: [string, unknown?]) => this.sendCommand(...args),
    },
    on: vi.fn((_event: string, listener: (...args: unknown[]) => void) => {
      this.listeners[_event] = listener
    }),
    off: vi.fn(),
    stop: vi.fn(),
    getTitle: () => 'Example',
    getURL: () => this.url,
    loadURL: vi.fn(async (url: string): Promise<void> => {
      this.url = this.loadedUrl ?? url
      if (this.httpStatus > 0) {
        this.listeners['did-navigate']?.({}, this.url, this.httpStatus, this.httpStatusText)
      }
      if (this.loadHangs) return never()
    }),
    capturePage: vi.fn(async () => {
      if (this.capturePageResult instanceof Error) throw this.capturePageResult
      return this.capturePageResult
    }),
    executeJavaScript: vi.fn(async (script: string) => {
      if (script.includes('document.body')) return this.bodyText
      return ''
    }),
  }
  isDestroyed = () => this.destroyed
  loadURL = vi.fn(async (url: string) => this.webContents.loadURL(url))
  destroy = vi.fn(() => {
    this.destroyed = true
  })

  constructor(readonly options: WindowOptions = {}) {
    instances.push(this)
    configureNextWindow?.(this)
  }
}

const instances: FakeBrowserWindow[] = []
/** Each capture opens a window of its own; this shapes the next one before it loads. */
let configureNextWindow: ((win: FakeBrowserWindow) => void) | null = null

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

vi.mock('../../agent/piWorkspaceRuntime.ts', () => ({
  resolvePreviewUrl: (url: string | undefined) =>
    url && !/^[a-z][a-z0-9+.-]*:/i.test(url)
      ? `http://127.0.0.1:41235/${url.replace(/^\/+/, '')}`
      : url,
}))

const { webScreenshotCapability } = await import('../../agent/capabilities/webScreenshot.ts')
const { closeAllBrowserSessions, savedScreenshotText } = await import('../../agent/agentBrowser.ts')

type Tool = {
  name: string
  execute: (
    id: string,
    params: unknown,
    signal?: AbortSignal,
  ) => Promise<{ content: { type: 'text'; text: string }[]; details?: unknown }>
}

const tempDirs: string[] = []

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function webShotTool(workspaceDir: string, sessionId = 'web-shot-session'): Promise<Tool> {
  const built = (await webScreenshotCapability.buildTools?.({
    sessionId,
    workspaceDir,
    toolSpecs: [],
  } as never)) as unknown as Tool[]
  return built.find((tool) => tool.name === 'webScreenshot') as Tool
}

const text = (result: { content: { text: string }[] }) => result.content[0].text

function pngFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.png'))
    .map((entry) => entry.name)
}

const capture = async (tool: Tool, params: Record<string, unknown>, signal?: AbortSignal) =>
  tool.execute('web-shot-1', params, signal)

const never = () => new Promise<never>(() => undefined)

/** Settles the call into an observable state so a test can ask whether it has finished. */
function track<T>(promise: Promise<T>) {
  const state: { settled: boolean; value?: T; error?: unknown } = { settled: false }
  promise.then(
    (value) => Object.assign(state, { settled: true, value }),
    (error) => Object.assign(state, { settled: true, error }),
  )
  return state
}

describe('the webScreenshot tool', () => {
  it('offers only the page, rejecting text, selector, width and height', async () => {
    const workspace = tempDir('aipg-webshot-schema-')
    const tool = await webShotTool(workspace)

    const schema = (tool as unknown as { parameters: Record<string, unknown> }).parameters
    const properties = schema.properties as Record<string, unknown>

    expect(schema.additionalProperties).toBe(false)
    expect(schema.required).toEqual(['url'])
    expect(Object.keys(properties)).toEqual(['url'])
  })

  it('says it captures the viewport at a fixed desktop size', async () => {
    const tool = await webShotTool(tempDir('aipg-webshot-description-'))

    const description = (tool as unknown as { description: string }).description

    expect(description).toContain('fixed desktop size')
    expect(description).not.toContain('chosen size')
  })

  it('refuses text, selector, width and height before opening a window or a file', async () => {
    const workspace = tempDir('aipg-webshot-reject-')
    const tool = await webShotTool(workspace)

    await expect(capture(tool, { url: 'https://example.com', text: 'Pricing' })).rejects.toThrow(
      /viewport only and does not accept "text"/,
    )
    await expect(
      capture(tool, { url: 'https://example.com', selector: '#pricing' }),
    ).rejects.toThrow(/viewport only and does not accept "selector"/)
    await expect(capture(tool, { url: 'https://example.com', width: 900 })).rejects.toThrow(
      /viewport only and does not accept "width"/,
    )
    await expect(
      capture(tool, { url: 'https://example.com', width: 900, height: 3000 }),
    ).rejects.toThrow(/viewport only and does not accept "width" or "height"/)
    expect(instances).toHaveLength(0)
    expect(pngFiles(workspace)).toHaveLength(0)
  })

  const originalHome = process.env.HOME
  const originalUserProfile = process.env.USERPROFILE

  beforeEach(() => {
    instances.length = 0
    configureNextWindow = null
  })

  afterEach(() => {
    closeAllBrowserSessions()
    vi.restoreAllMocks()
    if (originalHome === undefined) delete process.env.HOME
    else process.env.HOME = originalHome
    if (originalUserProfile === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = originalUserProfile
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  })

  it('saves one plain viewport capture of the page at the workspace root', async () => {
    const workspace = tempDir('aipg-webshot-root-')
    const tool = await webShotTool(workspace)

    const result = await capture(tool, { url: 'https://example.com/page' })

    const files = pngFiles(workspace)
    expect(files).toHaveLength(1)
    expect(fs.statSync(path.join(workspace, files[0])).size).toBe(PNG.length)
    expect(text(result)).toBe(savedScreenshotText(files[0]))
    expect(result.details).toBeUndefined()
    expect(instances[0].webContents.loadURL).toHaveBeenCalledWith('https://example.com/page')
  })

  it('captures its own hidden, sandboxed, muted 1280×800 window via capturePage', async () => {
    const workspace = tempDir('aipg-webshot-window-')
    const tool = await webShotTool(workspace)

    await capture(tool, { url: 'https://example.com' })

    expect(instances).toHaveLength(1)
    const [win] = instances
    expect(win.options).toMatchObject({
      show: false,
      width: 1280,
      height: 800,
      useContentSize: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    expect(win.webContents.setAudioMuted).toHaveBeenCalledWith(true)
    expect(win.webContents.capturePage).toHaveBeenCalledOnce()
    expect(win.webContents.debugger.attach).not.toHaveBeenCalled()
    expect(win.sendCommand).not.toHaveBeenCalled()
    expect(win.destroy).toHaveBeenCalled()
  })

  it('opens a fresh window for every capture', async () => {
    const workspace = tempDir('aipg-webshot-fresh-')
    const tool = await webShotTool(workspace)

    await capture(tool, { url: 'https://example.com/a' })
    await capture(tool, { url: 'https://example.com/b' })

    expect(instances).toHaveLength(2)
    expect(instances.every((win) => win.destroyed)).toBe(true)
  })

  it('refuses a file:// URL without navigating', async () => {
    const workspace = tempDir('aipg-webshot-file-')
    const tool = await webShotTool(workspace)

    const result = await capture(tool, { url: 'file:///etc/passwd' })

    expect(text(result)).toContain('Refusing to open file:///etc/passwd')
    expect(text(result)).toContain('http(s)')
    expect(instances).toHaveLength(0)
    expect(pngFiles(workspace)).toHaveLength(0)
  })

  it('reports an HTTP failure with the server detail, saves nothing, closes its window', async () => {
    const workspace = tempDir('aipg-webshot-http-')
    const tool = await webShotTool(workspace)
    configureNextWindow = (win) => {
      win.httpStatus = 404
      win.httpStatusText = 'Not Found'
      win.bodyText = 'The requested page moved away.'
    }

    const result = await capture(tool, { url: 'https://example.com/gone' })

    expect(text(result)).toContain('Failed to open https://example.com/gone: HTTP 404 Not Found')
    expect(text(result)).toContain('The server said: The requested page moved away.')
    expect(pngFiles(workspace)).toHaveLength(0)
    expect(instances[0].destroyed).toBe(true)
  })

  it('reports a chrome-error load as a failure, writes no file and closes its window', async () => {
    const workspace = tempDir('aipg-webshot-chrome-error-')
    const tool = await webShotTool(workspace)
    configureNextWindow = (win) => {
      win.loadedUrl = 'chrome-error://chromewebdata/'
    }

    const result = await capture(tool, { url: 'https://unreachable.example.com' })

    expect(text(result)).toContain('failed to load')
    expect(text(result)).toContain('https://unreachable.example.com')
    expect(pngFiles(workspace)).toHaveLength(0)
    expect(instances[0].destroyed).toBe(true)
  })

  it('writes no file when the capture comes back empty, and closes its window', async () => {
    const workspace = tempDir('aipg-webshot-empty-')
    const tool = await webShotTool(workspace)
    configureNextWindow = (win) => {
      win.capturePageResult = { toPNG: () => Buffer.alloc(0) }
    }

    const result = await capture(tool, { url: 'https://example.com' })

    expect(text(result)).toContain('came back empty')
    expect(pngFiles(workspace)).toHaveLength(0)
    expect(instances[0].destroyed).toBe(true)
  })

  it('closes its window when the capture throws', async () => {
    const workspace = tempDir('aipg-webshot-throws-')
    const tool = await webShotTool(workspace)
    configureNextWindow = (win) => {
      win.capturePageResult = new Error('no frame')
    }

    await capture(tool, { url: 'https://example.com' }).catch(() => undefined)

    expect(pngFiles(workspace)).toHaveLength(0)
    expect(instances[0].destroyed).toBe(true)
  })

  it('leaves no capture window open past app shutdown', async () => {
    const workspace = tempDir('aipg-webshot-shutdown-')
    const tool = await webShotTool(workspace)
    let finishLoad: () => void = () => undefined
    configureNextWindow = (win) => {
      win.webContents.loadURL.mockImplementation(
        () => new Promise<void>((resolve) => (finishLoad = resolve)),
      )
    }

    const pending = capture(tool, { url: 'https://example.com' }).catch(() => undefined)
    await vi.waitFor(() => expect(instances[0]?.webContents.loadURL).toHaveBeenCalled())
    closeAllBrowserSessions()

    expect(instances[0].destroyed).toBe(true)
    finishLoad()
    await pending
  })

  it('resolves a workspace-relative URL against the preview server', async () => {
    const workspace = tempDir('aipg-webshot-preview-')
    const tool = await webShotTool(workspace)

    await capture(tool, { url: 'index.html' })

    expect(instances[0].webContents.loadURL).toHaveBeenCalledWith(
      'http://127.0.0.1:41235/index.html',
    )
    expect(pngFiles(workspace)).toHaveLength(1)
  })

  it('keeps a game workspace capture in generated/', async () => {
    const home = tempDir('aipg-webshot-home-')
    delete process.env.USERPROFILE
    process.env.HOME = home
    const workspace = path.join(home, 'AI-Playground', 'games', 'Star Blaster')
    fs.mkdirSync(workspace, { recursive: true })
    const tool = await webShotTool(workspace)

    const result = await capture(tool, { url: 'https://example.com' })

    const saved = fs.readdirSync(path.join(workspace, 'generated'))
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatch(/^screenshot-\d+\.png$/)
    expect(text(result)).toBe(savedScreenshotText(`generated/${saved[0]}`))
    expect(pngFiles(workspace)).toHaveLength(0)
  })

  describe('time limits and Stop', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('captures what rendered when the page is still loading after 30 s, and says so', async () => {
      const workspace = tempDir('aipg-webshot-slow-load-')
      const tool = await webShotTool(workspace)
      configureNextWindow = (win) => {
        win.webContents.loadURL.mockImplementation(never)
      }

      const call = track(capture(tool, { url: 'https://example.com/slow' }))
      await vi.advanceTimersByTimeAsync(29_000)
      expect(call.settled).toBe(false)
      await vi.advanceTimersByTimeAsync(2_000)
      await vi.waitFor(() => expect(call.settled).toBe(true))

      const files = pngFiles(workspace)
      expect(files).toHaveLength(1)
      expect(text(call.value as never)).toContain(files[0])
      expect(text(call.value as never)).toContain('still loading after 30 s')
      expect(instances[0].webContents.stop).toHaveBeenCalled()
      expect(instances[0].destroyed).toBe(true)
    })

    it('fails a capture that has not finished after 10 s, saving nothing', async () => {
      const workspace = tempDir('aipg-webshot-slow-capture-')
      const tool = await webShotTool(workspace)
      configureNextWindow = (win) => {
        win.webContents.capturePage.mockImplementation(never)
      }

      const call = track(capture(tool, { url: 'https://example.com' }))
      await vi.advanceTimersByTimeAsync(400 + 9_000)
      expect(call.settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1_500)
      await vi.waitFor(() => expect(call.settled).toBe(true))

      expect(text(call.value as never)).toContain('The screenshot did not finish within 10 s')
      expect(pngFiles(workspace)).toHaveLength(0)
      expect(instances[0].destroyed).toBe(true)
    })

    it.each([
      [
        'navigation',
        (win: FakeBrowserWindow) => win.webContents.loadURL.mockImplementation(never),
        0,
      ],
      ['settling', () => undefined, 100],
      [
        'capture',
        (win: FakeBrowserWindow) => win.webContents.capturePage.mockImplementation(never),
        400,
      ],
    ])('settles at once on Stop during %s, saving nothing', async (_step, shape, stopAtMs) => {
      const workspace = tempDir('aipg-webshot-stop-')
      const tool = await webShotTool(workspace)
      configureNextWindow = shape
      const stop = new AbortController()

      const call = track(capture(tool, { url: 'https://example.com' }, stop.signal))
      await vi.advanceTimersByTimeAsync(stopAtMs)
      expect(call.settled).toBe(false)
      stop.abort()
      await vi.advanceTimersByTimeAsync(0)

      expect(call.settled).toBe(true)
      expect(String(call.error)).toContain('stopped')
      expect(pngFiles(workspace)).toHaveLength(0)
      expect(instances[0].destroyed).toBe(true)
    })

    it('does not start when Stop was pressed before the call', async () => {
      const workspace = tempDir('aipg-webshot-stopped-')
      const tool = await webShotTool(workspace)
      const stop = new AbortController()
      stop.abort()

      await expect(capture(tool, { url: 'https://example.com' }, stop.signal)).rejects.toThrow(
        /stopped/,
      )
      expect(pngFiles(workspace)).toHaveLength(0)
      expect(instances.every((win) => win.destroyed)).toBe(true)
    })

    it('reports an HTTP failure after 30 s when the error page never yields its text', async () => {
      const workspace = tempDir('aipg-webshot-slow-body-')
      const tool = await webShotTool(workspace)
      configureNextWindow = (win) => {
        win.httpStatus = 500
        win.httpStatusText = 'Internal Server Error'
        win.webContents.executeJavaScript.mockImplementation(never)
      }

      const call = track(capture(tool, { url: 'https://example.com/broken' }))
      await vi.advanceTimersByTimeAsync(400 + 29_000)
      expect(call.settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1_500)
      await vi.waitFor(() => expect(call.settled).toBe(true))

      expect(text(call.value as never)).toContain(
        'Failed to open https://example.com/broken: HTTP 500 Internal Server Error',
      )
      expect(text(call.value as never)).toContain('did not finish within 30 s')
      expect(pngFiles(workspace)).toHaveLength(0)
      expect(instances[0].destroyed).toBe(true)
    })

    it('reports an HTTP failure that is still loading after 30 s with both notes', async () => {
      const workspace = tempDir('aipg-webshot-slow-http-')
      const tool = await webShotTool(workspace)
      configureNextWindow = (win) => {
        win.httpStatus = 503
        win.httpStatusText = 'Service Unavailable'
        win.loadHangs = true
      }

      const call = track(capture(tool, { url: 'https://example.com/busy' }))
      await vi.advanceTimersByTimeAsync(30_000 + 400)
      await vi.waitFor(() => expect(call.settled).toBe(true))

      expect(text(call.value as never)).toContain(
        'Failed to open https://example.com/busy: HTTP 503 Service Unavailable',
      )
      expect(text(call.value as never)).toContain('still loading after 30 s')
      expect(pngFiles(workspace)).toHaveLength(0)
    })

    it('ends cleanly when the abandoned navigation rejects as its window is destroyed', async () => {
      const workspace = tempDir('aipg-webshot-late-reject-')
      const tool = await webShotTool(workspace)
      const late = vi.fn()
      process.on('unhandledRejection', late)
      configureNextWindow = (win) => {
        win.webContents.loadURL.mockImplementation(
          () =>
            new Promise<void>((_resolve, reject) => {
              win.destroy.mockImplementation(() => {
                win.destroyed = true
                reject(new Error('ERR_ABORTED (-3) loading https://example.com'))
              })
            }),
        )
      }
      const stop = new AbortController()

      const call = track(capture(tool, { url: 'https://example.com' }, stop.signal))
      await vi.advanceTimersByTimeAsync(1_000)
      stop.abort()
      await vi.advanceTimersByTimeAsync(0)
      await new Promise((resolve) => setImmediate(resolve))
      process.off('unhandledRejection', late)

      expect(String(call.error)).toContain('stopped')
      expect(instances[0].destroyed).toBe(true)
      expect(late).not.toHaveBeenCalled()
    })
  })
})
