import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type FakeWindow = {
  url: string
  loads: string[]
  loading: boolean
  scripts: string[]
  webContents: EventEmitter & { session: object; setWindowOpenHandler: () => void }
  loadURL: (url: string) => Promise<void>
}

// What the page answers: whether the Webapp shows its message box, and what a hash switch does.
type Page = {
  started: (window: FakeWindow) => boolean
  switchHash: (window: FakeWindow, hash: string) => void
}

const fake = vi.hoisted(() => ({
  windows: [] as unknown[],
  page: undefined as unknown,
  startsLoading: false,
  logged: [] as { source: string; message: string }[],
}))

vi.mock('../../observability/logger', () => ({
  appLoggerInstance: {
    logMessageToFile: (message: string, source: string) => fake.logged.push({ source, message }),
  },
}))

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  class BrowserWindow extends EventEmitter {
    url = ''
    loads: string[] = []
    loading = false
    scripts: string[] = []
    webContents = Object.assign(new EventEmitter(), {
      session: { setPermissionRequestHandler: () => {} },
      setWindowOpenHandler: () => {},
      isLoading: () => this.loading,
      executeJavaScript: async (code: string) => {
        this.scripts.push(code)
        const page = fake.page as Page
        const hash = /^location\.hash = (".*")$/.exec(code)
        if (hash) return page.switchHash(this as never, JSON.parse(hash[1]) as string)
        return page.started(this as never)
      },
    })
    constructor() {
      super()
      this.loading = fake.startsLoading
      fake.windows.push(this)
    }
    isDestroyed = () => false
    destroy = () => {}
    show = () => {}
    focus = () => {}
    async loadURL(url: string): Promise<void> {
      this.loads.push(url)
      // The launch page spends its ticket and replaces itself with the start page.
      this.url = new URL('/', url).href
      this.webContents.emit('did-navigate', {}, this.url)
    }
  }
  return { BrowserWindow, shell: { openExternal: async () => {} } }
})

const { showHermesDashboard } = await import('../../agent/hermes/hermesDashboardWindow')

let port = 19200

// A new origin per test, so each one opens its own window.
function nextTarget() {
  const webapp = `http://127.0.0.1:${++port}`
  return { launch: `${webapp}/webapp/launch#ticket=t`, chat: `${webapp}/#/session%201` }
}

function navigateInPage(window: FakeWindow, url: string) {
  window.url = url
  window.webContents.emit('did-navigate-in-page', {}, url, true)
}

const windowLog = () =>
  fake.logged.filter((line) => line.source === 'hermes-window').map((line) => line.message)

const startedAfter = (polls: number): Page => {
  let seen = 0
  return { started: () => ++seen > polls, switchHash: switchInPage }
}

function switchInPage(window: FakeWindow, hash: string) {
  navigateInPage(window, new URL(hash, window.url).href)
}

describe("opening a Harness Session's route in the Hermes window", () => {
  beforeEach(() => {
    fake.windows.length = 0
    fake.startsLoading = false
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('lets the Webapp start on its start page, then switches to the route inside the page', async () => {
    vi.useFakeTimers()
    fake.page = startedAfter(3)
    const target = nextTarget()

    const opening = showHermesDashboard(target)
    await vi.advanceTimersByTimeAsync(5_000)
    await opening

    const [window] = fake.windows as FakeWindow[]
    expect(window.loads).toEqual([target.launch])
    expect(window.scripts.filter((code) => code.startsWith('location.hash'))).toEqual([
      'location.hash = "#/session%201"',
    ])
    expect(window.scripts.slice(0, 4).every((code) => code.includes('[role="textbox"]'))).toBe(true)
    expect(window.url).toBe(target.chat)
  })

  it('waits for the start page to finish loading first', async () => {
    fake.page = startedAfter(0)
    fake.startsLoading = true
    const target = nextTarget()

    const opening = showHermesDashboard(target)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const [window] = fake.windows as FakeWindow[]
    expect(window.scripts).toEqual([])
    window.loading = false
    window.webContents.emit('did-finish-load')
    await opening

    expect(window.url).toBe(target.chat)
  })

  it('still switches when the Webapp never shows its message box, and says so', async () => {
    vi.useFakeTimers()
    fake.page = { started: () => false, switchHash: switchInPage }
    const target = nextTarget()
    const steps: string[] = []

    const opening = showHermesDashboard(target, (message) => steps.push(message))
    await vi.advanceTimersByTimeAsync(60_000)
    await opening

    expect((fake.windows[0] as FakeWindow).url).toBe(target.chat)
    expect(steps.some((message) => message.includes('no message box'))).toBe(true)
  })

  it('fails when the window never reaches the route', async () => {
    vi.useFakeTimers()
    fake.page = { started: () => true, switchHash: () => {} }

    const opening = showHermesDashboard(nextTarget())
    const failure = expect(opening).rejects.toThrow('did not open the Session')
    await vi.advanceTimersByTimeAsync(60_000)
    await failure
  })
})

describe("the Hermes window's own trouble, in the app log", () => {
  let window: FakeWindow & EventEmitter
  let launch: string

  beforeEach(async () => {
    fake.windows.length = 0
    fake.logged.length = 0
    fake.page = startedAfter(0)
    const target = nextTarget()
    launch = target.launch
    await showHermesDashboard({ launch })
    window = fake.windows[0] as FakeWindow & EventEmitter
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('logs where it navigated, never the launch ticket', () => {
    expect(windowLog().join('\n')).not.toContain('ticket=t')
    expect(windowLog()).toContain(`[info] did-navigate ${new URL('/', launch).href}`)
    window.webContents.emit('did-navigate-in-page', {}, `${new URL('/', launch).href}#/abc`, true)
    expect(windowLog().at(-1)).toBe(`[info] did-navigate-in-page ${new URL('/', launch).href}#/abc`)
  })

  it('logs console warnings and errors with their source, but not other console lines', () => {
    const { webContents } = window
    webContents.emit('console-message', {
      level: 'info',
      message: 'loaded',
      sourceId: 'app.js',
      lineNumber: 1,
    })
    webContents.emit('console-message', {
      level: 'error',
      message: `Uncaught TypeError: x is undefined at ${launch}`,
      sourceId: 'http://127.0.0.1/assets/index.js',
      lineNumber: 42,
    })
    expect(windowLog().filter((line) => line.startsWith('[console'))).toEqual([
      '[console error] Uncaught TypeError: x is undefined at ' +
        `${launch.replace('ticket=t', 'ticket=<redacted>')} (http://127.0.0.1/assets/index.js:42)`,
    ])
  })

  it('caps a hot console loop at a few lines a second', () => {
    vi.useFakeTimers()
    const burst = () => {
      for (let i = 0; i < 50; i++) {
        window.webContents.emit('console-message', {
          level: 'error',
          message: `boom ${i}`,
          sourceId: 'a.js',
          lineNumber: 1,
        })
      }
    }
    burst()
    const firstSecond = windowLog().filter((line) => line.startsWith('[console'))
    expect(firstSecond).toHaveLength(10)
    expect(windowLog().at(-1)).toMatch(/suppress/)
    vi.advanceTimersByTime(1100)
    burst()
    expect(windowLog().filter((line) => line.startsWith('[console'))).toHaveLength(20)
  })

  it('logs failed loads, a crashed page and a hung page', () => {
    const { webContents } = window
    webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', launch, true)
    webContents.emit('did-fail-provisional-load', {}, -3, 'ERR_ABORTED', 'http://x/', false)
    webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 5 })
    window.emit('unresponsive')
    window.emit('responsive')
    expect(windowLog().slice(-5)).toEqual([
      `[error] did-fail-load -102 ERR_CONNECTION_REFUSED ${launch.replace('ticket=t', 'ticket=<redacted>')} (main frame)`,
      '[error] did-fail-provisional-load -3 ERR_ABORTED http://x/ (subframe)',
      '[error] render-process-gone reason=crashed exitCode=5',
      '[warn] unresponsive',
      '[info] responsive again',
    ])
  })
})
