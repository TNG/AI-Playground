import { BrowserWindow, shell } from 'electron'

/** Where to open Hermes' Webapp: a one-use launch link, then the Harness Session's route. */
export type HermesDashboardTarget = { launch: string; chat?: string }

const SIGN_IN_TIMEOUT_MS = 15_000
const ROUTE_TIMEOUT_MS = 15_000
// Its own session: the app's rewrites every Origin to `*`, which fails Hermes' same-origin sign-in.
const PARTITION = 'persist:hermes-dashboard'
// Hermes has no setting for it, and its dismiss button only lasts the browser session.
const HIDE_DEPRECATION_BANNER =
  '[data-testid="dashboard-deprecated-banner"] { display: none !important; }'

let dashboard: { window: BrowserWindow; origin: string } | null = null

/**
 * Opens the Webapp in an app window, which can follow the launch link with a Harness Session's
 * route: the launch page signs the tab in but always lands on the start page.
 */
export async function showHermesDashboard(target: HermesDashboardTarget): Promise<void> {
  const origin = new URL(target.launch).origin
  if (dashboard && (dashboard.window.isDestroyed() || dashboard.origin !== origin)) {
    if (!dashboard.window.isDestroyed()) dashboard.window.destroy()
    dashboard = null
  }
  dashboard ??= { window: createDashboardWindow(origin), origin }
  const { window } = dashboard
  const signedIn = leftLaunchPage(window)
  await window.loadURL(target.launch)
  window.show()
  window.focus()
  if (!(await signedIn)) throw new Error('The Hermes window did not sign in')
  if (target.chat) await openRoute(window, target.chat)
}

function createDashboardWindow(origin: string): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    title: 'Hermes Agent',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, partition: PARTITION },
  })
  window.webContents.session.setPermissionRequestHandler((_, permission, callback) =>
    callback(permission === 'media' || permission === 'clipboard-sanitized-write'),
  )
  const openOutside = (url: string) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
  }
  window.webContents.setWindowOpenHandler(({ url }) => {
    openOutside(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin === origin) return
    event.preventDefault()
    openOutside(url)
  })
  window.webContents.on('dom-ready', () => {
    void window.webContents.insertCSS(HIDE_DEPRECATION_BANNER)
  })
  window.on('closed', () => {
    if (dashboard?.window === window) dashboard = null
  })
  return window
}

/** Resolves true once the launch page has spent its ticket and moved on, false on timeout. */
function leftLaunchPage(window: BrowserWindow): Promise<boolean> {
  const { webContents } = window
  return new Promise((resolve) => {
    const onNavigate = (_event: unknown, url: string) => {
      if (!new URL(url).pathname.startsWith('/webapp/launch')) done(true)
    }
    const timer = setTimeout(() => done(false), SIGN_IN_TIMEOUT_MS)
    function done(result: boolean) {
      clearTimeout(timer)
      webContents.off('did-navigate', onNavigate)
      resolve(result)
    }
    webContents.on('did-navigate', onNavigate)
  })
}

/**
 * Loads a hash route in the signed-in tab, done once the tab is on it: how a same-document
 * `loadURL` settles (resolves, ERR_ABORTED, or not at all) is not something to rely on.
 */
function openRoute(window: BrowserWindow, url: string): Promise<void> {
  const { webContents } = window
  const href = new URL(url).href
  return new Promise((resolve, reject) => {
    let failure: unknown = new Error('The Hermes window did not open the Session')
    const onNavigate = (_event: unknown, to: string) => {
      if (new URL(to).href === href) done()
    }
    const timer = setTimeout(() => done(failure), ROUTE_TIMEOUT_MS)
    function done(error?: unknown) {
      clearTimeout(timer)
      webContents.off('did-navigate', onNavigate)
      webContents.off('did-navigate-in-page', onNavigate)
      if (error === undefined) resolve()
      else reject(error)
    }
    webContents.on('did-navigate', onNavigate)
    webContents.on('did-navigate-in-page', onNavigate)
    window.loadURL(url).then(
      () => done(),
      (error: unknown) => (failure = error),
    )
  })
}
