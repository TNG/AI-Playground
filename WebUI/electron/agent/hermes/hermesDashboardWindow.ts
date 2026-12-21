import { BrowserWindow, shell } from 'electron'
import { appLoggerInstance } from '../../observability/logger.ts'
import { redactHermesSecrets } from './hermesOpenLog.ts'

/** Where to open Hermes' Webapp: a one-use launch link, then the Harness Session's route. */
export type HermesDashboardTarget = { launch: string; chat?: string }

const SIGN_IN_TIMEOUT_MS = 15_000
const ROUTE_TIMEOUT_MS = 15_000
// Its own session: the app's rewrites every Origin to `*`, which fails Hermes' same-origin sign-in.
const PARTITION = 'persist:hermes-dashboard'
// Hermes has no setting for it, and its dismiss button only lasts the browser session.
const HIDE_DEPRECATION_BANNER =
  '[data-testid="dashboard-deprecated-banner"] { display: none !important; }'
const LOG_SOURCE = 'hermes-window'
const CONSOLE_LOG_WINDOW_MS = 1000
const MAX_CONSOLE_LOGS_PER_WINDOW = 10

let dashboard: { window: BrowserWindow; origin: string } | null = null

/**
 * Opens the Webapp in an app window, which can follow the launch link with a Harness Session's
 * route: the launch page signs the tab in but always lands on the start page.
 */
export async function showHermesDashboard(
  target: HermesDashboardTarget,
  step: (message: string) => void = () => {},
): Promise<void> {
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
  step('window signed in')
  if (!target.chat) return
  await openRoute(window, target.chat)
  step("window is on the Session's route")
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
  logWindowTrouble(window)
  return window
}

// Writes the file directly: the logger's other methods echo to the app window's console, which
// main pipes back into the file.
function logWindowTrouble(window: BrowserWindow): void {
  const log = (level: string, message: string) =>
    appLoggerInstance.logMessageToFile(`[${level}] ${redactHermesSecrets(message)}`, LOG_SOURCE)
  const { webContents } = window
  let consoleWindowStart = 0
  let consoleCount = 0
  webContents.on('console-message', (event) => {
    if (event.level !== 'warning' && event.level !== 'error') return
    const now = Date.now()
    if (now - consoleWindowStart > CONSOLE_LOG_WINDOW_MS) {
      consoleWindowStart = now
      consoleCount = 0
    }
    if (consoleCount < MAX_CONSOLE_LOGS_PER_WINDOW) {
      log(`console ${event.level}`, `${event.message} (${event.sourceId}:${event.lineNumber})`)
    } else if (consoleCount === MAX_CONSOLE_LOGS_PER_WINDOW) {
      log('warn', 'console rate limit exceeded, suppressing further messages this second')
    }
    consoleCount++
  })
  const failedLoad =
    (name: string) =>
    (_event: unknown, code: number, description: string, url: string, isMainFrame: boolean) =>
      log(
        'error',
        `${name} ${code} ${description} ${url} (${isMainFrame ? 'main frame' : 'subframe'})`,
      )
  webContents.on('did-fail-load', failedLoad('did-fail-load'))
  webContents.on('did-fail-provisional-load', failedLoad('did-fail-provisional-load'))
  webContents.on('render-process-gone', (_event, details) =>
    log('error', `render-process-gone reason=${details.reason} exitCode=${details.exitCode}`),
  )
  webContents.on('did-navigate', (_event, url) => log('info', `did-navigate ${url}`))
  webContents.on('did-navigate-in-page', (_event, url) =>
    log('info', `did-navigate-in-page ${url}`),
  )
  window.on('unresponsive', () => log('warn', 'unresponsive'))
  window.on('responsive', () => log('info', 'responsive again'))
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
