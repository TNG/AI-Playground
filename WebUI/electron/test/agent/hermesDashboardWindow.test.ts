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
