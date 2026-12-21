import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Load = (window: FakeWindow, url: string) => Promise<void>

type FakeWindow = {
  url: string
  loads: string[]
  webContents: EventEmitter & { session: object; setWindowOpenHandler: () => void }
  loadURL: (url: string) => Promise<void>
}

const fake = vi.hoisted(() => ({
  windows: [] as unknown[],
  loadChat: undefined as unknown,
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
    webContents = Object.assign(new EventEmitter(), {
      session: { setPermissionRequestHandler: () => {} },
      setWindowOpenHandler: () => {},
    })
    constructor() {
      super()
      fake.windows.push(this)
    }
    isDestroyed = () => false
    destroy = () => {}
    show = () => {}
    focus = () => {}
    async loadURL(url: string): Promise<void> {
      this.loads.push(url)
      if (new URL(url).pathname.startsWith('/webapp/launch')) {
        // The launch page spends its ticket and replaces itself with the start page.
        this.url = new URL('/', url).href
        this.webContents.emit('did-navigate', {}, this.url)
        return
      }
      return (fake.loadChat as Load)(this as unknown as FakeWindow, url)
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

const aborted = () => Object.assign(new Error('ERR_ABORTED (-3) loading'), { errno: -3 })

describe("opening a Harness Session's route in the Hermes window", () => {
  beforeEach(() => {
    fake.windows.length = 0
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it.each<[string, Load]>([
    ['settles', async (window, url) => navigateInPage(window, url)],
    [
      'is aborted',
      async (window, url) => {
        navigateInPage(window, url)
        throw aborted()
      },
    ],
    [
      'never settles',
      (window, url) => {
        navigateInPage(window, url)
        return new Promise(() => {})
      },
    ],
    [
      'fails with another error',
      async (window, url) => {
        navigateInPage(window, url)
        throw Object.assign(new Error('ERR_FAILED (-2) loading'), { errno: -2 })
      },
    ],
  ])('arrives on the route in the signed-in tab when the hash load %s', async (_case, load) => {
    fake.loadChat = load
    const target = nextTarget()

    await showHermesDashboard(target)

    const [window] = fake.windows as FakeWindow[]
    expect(fake.windows).toHaveLength(1)
    expect(window.loads).toEqual([target.launch, target.chat])
    expect(window.url).toBe(target.chat)
  })

  it('fails when the window never reaches the route', async () => {
    vi.useFakeTimers()
    fake.loadChat = async () => {
      throw aborted()
    }

    const opening = showHermesDashboard(nextTarget())
    const failure = expect(opening).rejects.toMatchObject({ errno: -3 })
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
    fake.loadChat = async (target: FakeWindow, url: string) => navigateInPage(target, url)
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
