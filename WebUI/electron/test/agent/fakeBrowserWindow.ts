import { vi } from 'vitest'

// Electron's BrowserWindow and web contents, as the agent browser tests fake them.

export const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001',
  'hex',
)

export const never = () => new Promise<never>(() => undefined)

type Listener = (...args: unknown[]) => void

type WindowOptions = {
  show?: boolean
  width?: number
  height?: number
  useContentSize?: boolean
  webPreferences?: { sandbox?: boolean; contextIsolation?: boolean; nodeIntegration?: boolean }
}

export class FakeBrowserWindow {
  destroyed = false
  url = ''
  /** Where a load lands, when it should end on an error page instead of the URL. */
  loadedUrl: string | null = null
  /** HTTP status the did-navigate listeners report; 0 means a successful load. */
  httpStatus = 0
  httpStatusText = ''
  /** A load that reports its navigation but never finishes. */
  loadHangs = false
  /** What the page answers to the failed-load body-text probe. */
  bodyText = ''
  capturePageResult: { toPNG: () => Buffer } | Error = { toPNG: () => PNG }
  private listeners: Record<string, Listener[]> = {}
  sendCommand = vi.fn(async (_method: string, _params?: unknown) => ({}))
  webContents = {
    setAudioMuted: vi.fn(),
    debugger: {
      attach: vi.fn(),
      detach: vi.fn(),
      on: vi.fn(),
      sendCommand: (...args: [string, unknown?]) => this.sendCommand(...args),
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
      this.url = this.loadedUrl ?? url
      if (this.httpStatus > 0) {
        for (const listener of this.listeners['did-navigate'] ?? []) {
          listener({}, this.url, this.httpStatus, this.httpStatusText)
        }
      }
      if (this.loadHangs) return never()
    }),
    capturePage: vi.fn(async (): Promise<{ toPNG: () => Buffer }> => {
      if (this.capturePageResult instanceof Error) throw this.capturePageResult
      return this.capturePageResult
    }),
    executeJavaScript: vi.fn(async (script: string): Promise<unknown> => {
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
    fakeWindows.instances.push(this)
    fakeWindows.configureNext?.(this)
  }
}

export const fakeWindows: {
  instances: FakeBrowserWindow[]
  /** Shapes each new window before it loads. */
  configureNext: ((win: FakeBrowserWindow) => void) | null
} = { instances: [], configureNext: null }

export function resetFakeWindows(): void {
  fakeWindows.instances.length = 0
  fakeWindows.configureNext = null
}
