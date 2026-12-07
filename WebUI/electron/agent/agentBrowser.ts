import { BrowserWindow } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import { appLoggerInstance } from '../observability/logger.ts'
import { freeName } from '../persist/fileOps.ts'
import { isInGamesLibrary } from '../session/sessionWorkspace.ts'
import {
  CAPTURE_LIMIT_MS,
  NAVIGATION_LIMIT_MS,
  pause,
  restartWatch,
  SCRIPT_LIMIT_MS,
  seconds,
  stoppedError,
  watchPage,
  withinLimit,
  type LimitedStep,
  type WatchedPage,
} from './browserLimits.ts'
import { formatProbeReport, PROBE_CALL, type ProbeReport } from './previewProbe.ts'
import { recordWorkspaceWrite } from './workspaceJournal.ts'

// ── Agent browser (Electron-native) ──────────────────────────────────────────
//
// A headless preview/debug browser for Agent Mode that reuses ELECTRON'S OWN
// bundled Chromium — no Playwright, no separate browser download, no extra
// packaging. One hidden BrowserWindow per agent session; the Chrome DevTools
// Protocol (exposed on every webContents via `webContents.debugger`) captures
// console output AND uncaught exceptions with full fidelity — the same protocol
// the Chrome DevTools MCP speaks, but on the bundled engine and behind a single
// small tool instead of 29 MCP schemas.

const logger = appLoggerInstance
const LOG_SOURCE = 'agentBrowser'

type BrowserSession = {
  win: BrowserWindow
  /** Console messages + uncaught exceptions captured since the last `open`. */
  logs: string[]
  attached: boolean
  page: WatchedPage
}

const sessions = new Map<string, BrowserSession>()

/** Best-effort flattening of a CDP Runtime.RemoteObject into a log string. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function formatRemoteObject(arg: any): string {
  if (arg == null) return ''
  if (arg.value !== undefined) {
    return typeof arg.value === 'object' ? JSON.stringify(arg.value) : String(arg.value)
  }
  return arg.description ?? arg.unserializableValue ?? arg.type ?? ''
}

function ensureBrowserSession(sessionId: string): BrowserSession {
  const existing = sessions.get(sessionId)
  if (existing && !existing.win.isDestroyed()) return existing

  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  })
  // This window is never shown, so a game's sound would come from nowhere and
  // outlive the play-test that started it — the page stays loaded all session.
  win.webContents.setAudioMuted(true)
  const session: BrowserSession = {
    win,
    logs: [],
    attached: false,
    page: watchPage(win.webContents),
  }

  // Prefer the CDP debugger (captures console.* AND uncaught exceptions). Fall
  // back to the plain console-message event (console.* only) if attach fails.
  try {
    win.webContents.debugger.attach('1.3')
    session.attached = true
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    win.webContents.debugger.on('message', (_event, method: string, params: any) => {
      if (method === 'Runtime.consoleAPICalled') {
        const text = (params.args ?? []).map(formatRemoteObject).join(' ')
        session.logs.push(`[${params.type}] ${text}`)
      } else if (method === 'Runtime.exceptionThrown') {
        const details = params.exceptionDetails
        const message = details?.exception?.description ?? details?.text ?? 'Uncaught exception'
        session.logs.push(`[error] ${message}`)
      } else if (method === 'Log.entryAdded') {
        session.logs.push(`[${params.entry.level}] ${params.entry.text}`)
      }
    })
    void win.webContents.debugger.sendCommand('Runtime.enable')
    void win.webContents.debugger.sendCommand('Log.enable')
  } catch (error) {
    logger.warn(`CDP attach failed, falling back to console-message: ${error}`, LOG_SOURCE)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    win.webContents.on('console-message', (event: any) => {
      const level = event?.level ?? 'log'
      const message = event?.message ?? String(event ?? '')
      session.logs.push(`[${level}] ${message}`)
    })
  }

  sessions.set(sessionId, session)
  return session
}

/**
 * Run the script inside its own try/catch in the page, reporting what actually
 * went wrong. Electron rejects a throwing `executeJavaScript` with one fixed
 * sentence ("Script failed to execute … check the renderer console"), which is
 * useless to a model that cannot read that console: it just guesses another
 * script. The real message ("move is not defined") ends the guessing.
 *
 * Models write both forms — a bare expression and a statement list ending in
 * `return` — so the page compiles an expression wrapper first and, only when
 * that fails to parse, compiles the script as statements. The script is passed
 * in as data; compiling it here would run untrusted source in the main process.
 * A runtime failure is not a parse failure: retrying it would run the script twice.
 */
function wrapForEval(script: string): string {
  return `(async () => {
    const script = ${JSON.stringify(script)}
    const compile = Object.getPrototypeOf(async function () {}).constructor
    try {
      let runner
      try {
        runner = new compile('return (\\n' + script + '\\n)')
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
        runner = new compile(script)
      }
      const value = await runner()
      // Stringified in the page: the result may be a DOM node or a cycle, which
      // could not cross the IPC boundary as-is.
      try {
        return { ok: true, text: typeof value === 'string' ? value : JSON.stringify(value) }
      } catch {
        return { ok: true, text: String(value) }
      }
    } catch (error) {
      return { ok: false, error: String((error && error.stack) || error) }
    }
  })()`
}

/** The model's report of an HTTP error response, quoting the page's text when it yields it in time. */
async function httpFailureText(
  win: BrowserWindow,
  url: string,
  status: number,
  statusText: string,
  limit: Omit<LimitedStep, 'step' | 'limitMs'>,
): Promise<string> {
  const failed = `Failed to open ${url}: HTTP ${status} ${statusText}.`
  let body
  try {
    body = await withinLimit(
      win.webContents.executeJavaScript('document.body?.innerText ?? ""', true),
      { ...limit, step: 'reading the error page', limitMs: SCRIPT_LIMIT_MS },
    )
  } catch (error) {
    if (limit.signal?.aborted) throw error
    return failed
  }
  if (body.timedOut) {
    return `${failed} Reading the error page did not finish within ${seconds(SCRIPT_LIMIT_MS)}.`
  }
  const detail = String(body.value).trim().slice(0, 300)
  return failed + (detail ? ` The server said: ${detail}` : '')
}

type CaptureOutcome = { png: Buffer } | { empty: true } | { timedOut: true }

/**
 * The window's own capture, never CDP: `Page.captureScreenshot` hung forever on hidden windows
 * (ADR 0022). An empty capture is a failure, never a 0-byte file.
 */
async function capturePngWithin(
  win: BrowserWindow,
  limit: Omit<LimitedStep, 'step' | 'limitMs'>,
): Promise<CaptureOutcome> {
  let outcome
  try {
    outcome = await withinLimit(win.webContents.capturePage(), {
      ...limit,
      step: 'capture',
      limitMs: CAPTURE_LIMIT_MS,
    })
  } catch (error) {
    if (limit.signal?.aborted) throw error
    logger.warn(`capturePage screenshot failed: ${error}`, LOG_SOURCE)
    return { empty: true }
  }
  if (outcome.timedOut) return { timedOut: true }
  const png = outcome.value.toPNG()
  return png.length > 0 ? { png } : { empty: true }
}

function captureTimedOutText(retry: string): string {
  return (
    `The screenshot did not finish within ${seconds(CAPTURE_LIMIT_MS)}, so no image was ` +
    `saved. ${retry}`
  )
}

/**
 * Save a capture under the workspace rules: the workspace root, or `generated/`
 * in the games library, under a collision-safe timestamped name. Returns the
 * workspace-relative path.
 */
async function saveScreenshotPng(
  sessionId: string,
  workspaceDir: string,
  png: Buffer,
): Promise<string> {
  const inGame = isInGamesLibrary(workspaceDir)
  const dir = inGame ? path.join(workspaceDir, 'generated') : workspaceDir
  fs.mkdirSync(dir, { recursive: true })
  const filename = await freeName(dir, `screenshot-${Date.now()}.png`)
  const target = path.join(dir, filename)
  recordWorkspaceWrite(sessionId, target)
  fs.writeFileSync(target, png)
  return inGame ? path.posix.join('generated', filename) : filename
}

// Models otherwise embed the path as a markdown image, which the chat cannot load.
export function savedScreenshotText(relativePath: string): string {
  return (
    `Saved screenshot to ${relativePath}. The user already sees this picture in the chat, ` +
    'so refer to it by this path only — do not embed it as a markdown image or link.'
  )
}

export type BrowserToolInput = {
  action: 'open' | 'console' | 'eval' | 'screenshot' | 'probe'
  url?: string
  script?: string
}

export type BrowserActionResult = {
  /** What the model is told. */
  text: string
  /** Workspace-relative path of a screenshot this action produced, for the UI. */
  screenshotPath?: string
}

/**
 * Execute one browser action for a session. Runs in the Electron main process
 * against a hidden BrowserWindow (bundled Chromium). Returns a plain string for
 * the model. A screenshot is saved at the workspace root, or in its `generated/`
 * folder inside the games library, and the tool returns the workspace-relative
 * PATH (never base64 — that overflows context).
 */
export async function runBrowserAction(
  sessionId: string,
  workspaceDir: string,
  input: BrowserToolInput,
  signal?: AbortSignal,
): Promise<BrowserActionResult> {
  const tool = `browser ${input.action}`
  if (signal?.aborted) throw stoppedError(tool)
  const session = ensureBrowserSession(sessionId)
  const limit = { tool, page: session.page, signal }
  switch (input.action) {
    case 'open': {
      if (!input.url) throw new Error("browser 'open' requires a url")
      try {
        return await openPage(session, input.url, limit)
      } catch (error) {
        if (signal?.aborted && !session.win.isDestroyed()) session.win.webContents.stop()
        throw error
      }
    }
    case 'console':
      return { text: session.logs.length > 0 ? session.logs.join('\n') : '<no console messages>' }
    case 'eval': {
      if (!input.script) throw new Error("browser 'eval' requires a script")
      const outcome = await evaluateWithin(session, input.script, limit)
      if (outcome.timedOut) throw new Error(stuckPageText('The script'))
      if (!outcome.value?.ok) {
        throw new Error(`The script threw: ${outcome.value?.error ?? 'unknown error'}`)
      }
      return { text: outcome.value.text ?? 'undefined' }
    }
    case 'probe': {
      const outcome = await evaluateWithin(session, PROBE_CALL, limit)
      if (outcome.timedOut) throw new Error(stuckPageText('The probe'))
      const raw = outcome.value
      if (!raw?.ok) {
        throw new Error(`The probe failed to run: ${raw?.error ?? 'unknown error'}`)
      }
      let report: ProbeReport
      try {
        report = JSON.parse(raw.text ?? '{}') as ProbeReport
      } catch {
        return { text: `The probe returned something unreadable: ${raw.text ?? '(nothing)'}` }
      }
      return { text: formatProbeReport(report) }
    }
    case 'screenshot': {
      const url = session.win.webContents.getURL()
      if (!url || url === 'about:blank') {
        return {
          text:
            'No page is open in the browser, so there is nothing to capture. Open one first ' +
            'with action "open" (for example {"action":"open","url":"index.html"}), then take ' +
            'the screenshot again.',
        }
      }
      if (url.startsWith('chrome-error://')) {
        return {
          text:
            'The page failed to load, so the browser has no page to capture. Open it again ' +
            'with action "open" (checking the URL), then take the screenshot again.',
        }
      }
      const captured = await capturePngWithin(session.win, limit)
      if ('timedOut' in captured) {
        return {
          text: captureTimedOutText(
            'Reload the page with action "open" and try the screenshot again.',
          ),
        }
      }
      if ('empty' in captured) {
        return {
          text:
            'The screenshot came back empty, so no image was saved. Reload the page with ' +
            'action "open" and try the screenshot again.',
        }
      }
      const relativePath = await saveScreenshotPng(sessionId, workspaceDir, captured.png)
      return { text: savedScreenshotText(relativePath), screenshotPath: relativePath }
    }
    default:
      throw new Error(`Unknown browser action: ${String((input as BrowserToolInput).action)}`)
  }
}

type PageLimit = Omit<LimitedStep, 'step' | 'limitMs'>

async function openPage(
  session: BrowserSession,
  url: string,
  limit: PageLimit,
): Promise<BrowserActionResult> {
  const { win } = session
  session.logs.length = 0
  restartWatch(session.page)
  // `loadURL` resolves for an error response just as it does for a page, so
  // without the navigation status a 404/500 looks like a successful open and
  // the model debugs a page the server never served.
  let status = 0
  let statusText = ''
  const onNavigate = (_event: unknown, _url: string, code: number, text: string) => {
    status = code
    statusText = text
  }
  win.webContents.on('did-navigate', onNavigate)
  let navigation
  try {
    navigation = await withinLimit(win.loadURL(url), {
      ...limit,
      step: 'navigation',
      limitMs: NAVIGATION_LIMIT_MS,
    })
  } finally {
    win.webContents.off('did-navigate', onNavigate)
  }
  if (navigation.timedOut && !win.isDestroyed()) win.webContents.stop()
  const stillLoading = navigation.timedOut
    ? ` The page was still loading after ${seconds(NAVIGATION_LIMIT_MS)}, so it may be incomplete.`
    : ''
  // Let late async console output / errors settle before returning.
  await pause(400, limit.tool, limit.signal)
  if (status >= 400) {
    return { text: (await httpFailureText(win, url, status, statusText, limit)) + stillLoading }
  }
  const title = win.webContents.getTitle()
  // The error count rides along on the open: a model that forgets to ask for
  // the console otherwise debugs a page it never learned was throwing.
  const errors = session.logs.filter((line) => line.startsWith('[error]')).length
  const trouble =
    errors > 0
      ? ` ${errors} console error${errors === 1 ? '' : 's'} already — read them with the` +
        ' console action.'
      : ''
  return { text: `Opened ${url}${title ? ` (title: ${title})` : ''}.${stillLoading}${trouble}` }
}

type EvalOutcome = { ok: boolean; text?: string; error?: string } | undefined

function evaluateWithin(session: BrowserSession, script: string, limit: PageLimit) {
  return withinLimit(
    session.win.webContents.executeJavaScript(wrapForEval(script), true) as Promise<EvalOutcome>,
    { ...limit, step: 'script', limitMs: SCRIPT_LIMIT_MS },
  )
}

function stuckPageText(what: string): string {
  return (
    `${what} did not finish within ${seconds(SCRIPT_LIMIT_MS)}, so it was abandoned. The page ` +
    'may be stuck (an endless loop blocks every later action too); reopen it with action ' +
    '"open" once the cause is fixed.'
  )
}

export type WebsiteCaptureInput = { url: string }

const CAPTURE_VIEWPORT = { width: 1280, height: 800 }

const captureWindows = new Set<BrowserWindow>()

/**
 * Load a page in a hidden window of its own and save a PNG of its 1280×800 viewport. Refuses
 * anything but http(s) in code: `file://` here would render local files outside the
 * mounted-folder containment.
 */
export async function captureWebsite(
  sessionId: string,
  workspaceDir: string,
  input: WebsiteCaptureInput,
  signal?: AbortSignal,
): Promise<BrowserActionResult> {
  let target: URL
  try {
    target = new URL(input.url)
  } catch {
    return {
      text: `Cannot capture "${input.url}": it is not a valid URL. Give the page's full http(s) URL.`,
    }
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return {
      text:
        `Refusing to open ${input.url}: only http(s) pages can be captured. ` +
        "This tool cannot render local files — give the page's full http(s) URL.",
    }
  }

  // Resizing a window is clamped to the screen on Windows, so the viewport is fixed (ADR 0022).
  const win = new BrowserWindow({
    show: false,
    width: CAPTURE_VIEWPORT.width,
    height: CAPTURE_VIEWPORT.height,
    useContentSize: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  })
  captureWindows.add(win)
  win.webContents.setAudioMuted(true)
  const page = watchPage(win.webContents)
  try {
    return await captureInWindow(page, win, sessionId, workspaceDir, input.url, signal)
  } finally {
    captureWindows.delete(win)
    if (!win.isDestroyed()) win.destroy()
  }
}

async function captureInWindow(
  page: WatchedPage,
  win: BrowserWindow,
  sessionId: string,
  workspaceDir: string,
  url: string,
  signal: AbortSignal | undefined,
): Promise<BrowserActionResult> {
  const tool = 'webScreenshot'
  restartWatch(page)
  let status = 0
  let statusText = ''
  const onNavigate = (_event: unknown, _url: string, code: number, phrase: string) => {
    status = code
    statusText = phrase
  }
  win.webContents.on('did-navigate', onNavigate)
  let navigation
  try {
    navigation = await withinLimit(win.loadURL(url), {
      tool,
      step: 'navigation',
      limitMs: NAVIGATION_LIMIT_MS,
      page,
      signal,
    })
  } finally {
    win.webContents.off('did-navigate', onNavigate)
  }
  if (navigation.timedOut && !win.isDestroyed()) win.webContents.stop()
  const stillLoading = navigation.timedOut
    ? ` The page was still loading after ${seconds(NAVIGATION_LIMIT_MS)}, so it may be incomplete.`
    : ''
  // Let late async content settle before capturing.
  await pause(400, tool, signal)
  if (win.webContents.getURL().startsWith('chrome-error://')) {
    return {
      text:
        `The page failed to load (${url}), so no screenshot was taken. ` +
        'Check the URL and try again.',
    }
  }
  if (status >= 400) {
    const failure = await httpFailureText(win, url, status, statusText, { tool, page, signal })
    return { text: failure + stillLoading }
  }

  const captured = await capturePngWithin(win, { tool, page, signal })
  if ('timedOut' in captured) {
    return { text: captureTimedOutText('Try the capture again, or another page.') }
  }
  if ('empty' in captured) {
    return {
      text: 'The screenshot came back empty, so no image was saved. Try the capture again.',
    }
  }
  const relativePath = await saveScreenshotPng(sessionId, workspaceDir, captured.png)
  return { text: savedScreenshotText(relativePath) + stillLoading, screenshotPath: relativePath }
}

/** Tear down a session's browser window (called on agent session teardown). */
export function closeBrowserSession(sessionId: string): void {
  const session = sessions.get(sessionId)
  if (!session) return
  sessions.delete(sessionId)
  try {
    if (!session.win.isDestroyed()) {
      if (session.attached) session.win.webContents.debugger.detach()
      session.win.destroy()
    }
  } catch (error) {
    logger.warn(`failed to close agent browser: ${error}`, LOG_SOURCE)
  }
}

/**
 * Tear down every session's browser window, whether or not a workspace runtime
 * still points at it.
 *
 * These windows are hidden but very much alive, and Electron only emits
 * `window-all-closed` once every window is destroyed. One survivor therefore
 * keeps the app running after the user closes the main window: the teardown
 * never runs, the backends stay up, and the single-instance lock stays held, so
 * the next launch is refused. Per-session cleanup alone cannot guarantee this —
 * a session whose runtime never started, or was replaced, is not reachable from
 * it — so app shutdown sweeps the whole map.
 */
export function closeAllBrowserSessions(): void {
  for (const sessionId of [...sessions.keys()]) closeBrowserSession(sessionId)
  for (const win of captureWindows) if (!win.isDestroyed()) win.destroy()
  captureWindows.clear()
}
