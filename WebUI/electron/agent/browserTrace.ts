import type { WebContents } from 'electron'
import { appLoggerInstance } from '../observability/logger.ts'

// ── Agent browser call tracing ───────────────────────────────────────────────
//
// Diagnostics for agent browser calls that never return. Every call runs its
// awaits as named steps; while one is still pending after STALL_REPORT_MS the
// log gets a snapshot of the page (lifecycle events, open network requests),
// repeated until it settles, and again when the user presses Stop.

const logger = appLoggerInstance
const LOG_SOURCE = 'agentBrowser'
const STALL_REPORT_MS = 15_000
const SLOW_CALL_MS = 2_000
const MAX_EVENTS = 40
const MAX_LISTED_REQUESTS = 20
const MAX_URL = 200

type OpenRequest = { url: string; type: string; status?: number; startedAt: number }

export type PageActivity = {
  events: string[]
  openRequests: Map<string, OpenRequest>
  navigationStartedAt: number
}

export type TraceStep = <T>(name: string, work: () => Promise<T>) => Promise<T>

let callCounter = 0

const short = (url: string) => (url.length > MAX_URL ? `${url.slice(0, MAX_URL)}…` : url)

export function createPageActivity(): PageActivity {
  return { events: [], openRequests: new Map(), navigationStartedAt: Date.now() }
}

function noteEvent(activity: PageActivity, text: string): void {
  activity.events.push(`${text}@${Date.now() - activity.navigationStartedAt}ms`)
  if (activity.events.length > MAX_EVENTS) activity.events.shift()
}

/** Forget the previous page's events and requests before a navigation starts. */
export function beginNavigation(activity: PageActivity): void {
  activity.events.length = 0
  activity.openRequests.clear()
  activity.navigationStartedAt = Date.now()
}

export function watchPageLifecycle(
  webContents: WebContents,
  activity: PageActivity,
  sessionId: string,
): void {
  for (const name of ['did-start-loading', 'dom-ready', 'did-stop-loading', 'did-finish-load']) {
    webContents.on(name as 'dom-ready', () => noteEvent(activity, name))
  }
  webContents.on('did-navigate', (_event, url, code) =>
    noteEvent(activity, `did-navigate ${code} ${short(url)}`),
  )
  webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) =>
    noteEvent(
      activity,
      `did-fail-load ${code} ${description} ${isMainFrame ? 'main' : 'sub'} ${short(url)}`,
    ),
  )
  webContents.on('render-process-gone', (_event, details) => {
    noteEvent(activity, `render-process-gone ${details.reason}`)
    logger.warn(`[${sessionId}] page renderer gone: ${details.reason}`, LOG_SOURCE, true)
  })
  webContents.on('unresponsive', () => {
    noteEvent(activity, 'unresponsive')
    logger.warn(`[${sessionId}] page became unresponsive`, LOG_SOURCE, true)
  })
  webContents.on('responsive', () => noteEvent(activity, 'responsive'))
}

/** Feed CDP `Network.*` messages into the activity. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function notePageCdpMessage(activity: PageActivity, method: string, params: any): void {
  switch (method) {
    case 'Network.requestWillBeSent': {
      const url = String(params?.request?.url ?? '')
      if (url.startsWith('data:')) return
      activity.openRequests.set(params.requestId, {
        url,
        type: String(params?.type ?? '?'),
        startedAt: Date.now(),
      })
      return
    }
    case 'Network.responseReceived': {
      const open = activity.openRequests.get(params?.requestId)
      if (open) open.status = params?.response?.status
      return
    }
    case 'Network.loadingFinished':
    case 'Network.loadingFailed':
      activity.openRequests.delete(params?.requestId)
      return
  }
}

function snapshot(webContents: WebContents, activity: PageActivity): string {
  try {
    if (webContents.isDestroyed()) return 'window destroyed'
    const now = Date.now()
    const open = [...activity.openRequests.values()].sort((a, b) => a.startedAt - b.startedAt)
    const listed = open
      .slice(0, MAX_LISTED_REQUESTS)
      .map(
        (r) =>
          `    ${r.type} ${r.status ?? 'no-response'} open ${Math.round((now - r.startedAt) / 1000)}s ${short(r.url)}`,
      )
    return [
      `  page=${short(webContents.getURL())} isLoading=${webContents.isLoading()}` +
        ` waitingForResponse=${webContents.isWaitingForResponse()}`,
      `  events: ${activity.events.join(', ') || '(none)'}`,
      `  open requests: ${open.length}`,
      ...listed,
      ...(open.length > listed.length ? [`    … ${open.length - listed.length} more`] : []),
    ].join('\n')
  } catch (error) {
    return `  (snapshot failed: ${error})`
  }
}

/**
 * Run one browser call with its awaits as named `step`s. Logs nothing for a fast
 * call; a slow or failed one gets one summary line, a stalled one a snapshot
 * every STALL_REPORT_MS and on abort.
 */
export async function traceBrowserCall<T>(
  options: {
    sessionId: string
    action: string
    detail: string
    webContents: WebContents
    activity: PageActivity
    signal?: AbortSignal
  },
  body: (step: TraceStep) => Promise<T>,
  describe: (result: T) => string,
): Promise<T> {
  const { webContents, activity, signal } = options
  const label = `[${options.sessionId}] ${options.action}#${++callCounter} ${options.detail}`
  const startedAt = Date.now()
  const timings: string[] = []
  let current: { name: string; startedAt: number } | null = null

  const report = (why: string) => {
    const where = current
      ? `in ${current.name} for ${Math.round((Date.now() - current.startedAt) / 1000)}s`
      : 'between steps'
    logger.warn(
      `${label} ${why}: ${where}, call open ${Math.round((Date.now() - startedAt) / 1000)}s` +
        ` (done: ${timings.join(', ') || 'nothing'})\n${snapshot(webContents, activity)}`,
      LOG_SOURCE,
      true,
    )
  }
  const stallTimer = setInterval(() => report('still running'), STALL_REPORT_MS)
  const onAbort = () => report('Stop pressed while still running')
  signal?.addEventListener('abort', onAbort, { once: true })

  const step: TraceStep = async (name, work) => {
    current = { name, startedAt: Date.now() }
    try {
      const value = await work()
      timings.push(`${name} ${Date.now() - current.startedAt}ms`)
      return value
    } catch (error) {
      timings.push(`${name} threw after ${Date.now() - current.startedAt}ms`)
      throw error
    } finally {
      current = null
    }
  }

  let outcome = ''
  let failed = false
  try {
    const result = await body(step)
    outcome = describe(result)
    return result
  } catch (error) {
    failed = true
    outcome = `threw: ${error instanceof Error ? error.message : String(error)}`
    throw error
  } finally {
    clearInterval(stallTimer)
    signal?.removeEventListener('abort', onAbort)
    const elapsed = Date.now() - startedAt
    if (failed || elapsed >= SLOW_CALL_MS || signal?.aborted) {
      logger.info(
        `${label} finished after ${elapsed}ms${signal?.aborted ? ' (after Stop)' : ''}:` +
          ` ${timings.join(', ')} → ${outcome.slice(0, 200)}`,
        LOG_SOURCE,
        true,
      )
    }
  }
}
