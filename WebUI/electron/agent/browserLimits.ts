import type { WebContents } from 'electron'
import { appLoggerInstance } from '../observability/logger.ts'

const logger = appLoggerInstance
export const LOG_SOURCE = 'agentBrowser'
const MAX_EVENTS = 20
const MAX_URL = 200

export const NAVIGATION_LIMIT_MS = 30_000
export const CAPTURE_LIMIT_MS = 10_000
export const SCRIPT_LIMIT_MS = 30_000

/** A page's recent lifecycle events, kept only to describe it when a limit fires. */
export type WatchedPage = { webContents: WebContents; events: string[]; startedAt: number }

export type LimitedStep = {
  tool: string
  step: string
  limitMs: number
  page: WatchedPage
  signal?: AbortSignal
}

export type PageLimit = Omit<LimitedStep, 'step' | 'limitMs'>

export type StepOutcome<T> = { timedOut: false; value: T } | { timedOut: true }

const truncateUrlForLog = (url: string) =>
  url.length > MAX_URL ? `${url.slice(0, MAX_URL)}…` : url

export const formatSeconds = (ms: number) => `${Math.round(ms / 1000)} s`

export function watchPage(webContents: WebContents): WatchedPage {
  const page: WatchedPage = { webContents, events: [], startedAt: Date.now() }
  const note = (text: string) => {
    page.events.push(`${text}@${Date.now() - page.startedAt}ms`)
    if (page.events.length > MAX_EVENTS) page.events.shift()
  }
  webContents.on('did-start-loading', () => note('did-start-loading'))
  webContents.on('did-stop-loading', () => note('did-stop-loading'))
  webContents.on('dom-ready', () => note('dom-ready'))
  webContents.on('did-finish-load', () => note('did-finish-load'))
  webContents.on('unresponsive', () => note('unresponsive'))
  webContents.on('responsive', () => note('responsive'))
  webContents.on('did-navigate', (_event, url, code) =>
    note(`did-navigate ${code} ${truncateUrlForLog(url)}`),
  )
  webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) =>
    note(
      `did-fail-load ${code} ${description} ${isMainFrame ? 'main' : 'sub'} ${truncateUrlForLog(url)}`,
    ),
  )
  webContents.on('render-process-gone', (_event, details) =>
    note(`render-process-gone ${details.reason}`),
  )
  return page
}

export function restartWatch(page: WatchedPage): void {
  page.events.length = 0
  page.startedAt = Date.now()
}

function describePage(page: WatchedPage): string {
  try {
    if (page.webContents.isDestroyed()) return 'window destroyed'
    return (
      `page=${truncateUrlForLog(page.webContents.getURL())} isLoading=${page.webContents.isLoading()}` +
      ` events: ${page.events.join(', ') || '(none)'}`
    )
  } catch (error) {
    return `(page state unavailable: ${error})`
  }
}

export function stoppedError(tool: string): Error {
  const error = new Error(`${tool} was stopped.`)
  error.name = 'AbortError'
  return error
}

/**
 * Wait for `work` at most `limitMs`, or until `signal` aborts (which rejects). Running out
 * logs one warning and resolves `{ timedOut: true }`; the abandoned work is left to settle
 * unobserved.
 */
export function withinLimit<T>(work: Promise<T>, limit: LimitedStep): Promise<StepOutcome<T>> {
  work.catch(() => undefined)
  return new Promise<StepOutcome<T>>((resolve, reject) => {
    if (limit.signal?.aborted) {
      reject(stoppedError(limit.tool))
      return
    }
    const startedAt = Date.now()
    const finish = () => {
      clearTimeout(timer)
      limit.signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      finish()
      reject(stoppedError(limit.tool))
    }
    const timer = setTimeout(() => {
      finish()
      logger.warn(
        `${limit.tool}: ${limit.step} did not finish within ${formatSeconds(limit.limitMs)}` +
          ` (ran ${Date.now() - startedAt}ms); ${describePage(limit.page)}`,
        LOG_SOURCE,
        true,
      )
      resolve({ timedOut: true })
    }, limit.limitMs)
    limit.signal?.addEventListener('abort', onAbort, { once: true })
    work.then(
      (value) => {
        finish()
        resolve({ timedOut: false, value })
      },
      (error) => {
        finish()
        reject(error)
      },
    )
  })
}

export function pause(ms: number, tool: string, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(stoppedError(tool))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(stoppedError(tool))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
