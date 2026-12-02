import { randomUUID } from 'node:crypto'
import type { BrowserWindow } from 'electron'
import { typedSend } from '../kernel/typedIpc'
import { appLoggerInstance } from '../observability/logger'

const LOG_SCOPE = 'preferences'

/** How long the quit teardown waits for the window's flush ack. */
const FLUSH_TIMEOUT_MS = 2000

type FlushAskPayload = { requestId: string }

const pending = new Map<string, () => void>()

/**
 * The quit half of the flush ask: the renderer owns the debounced writes to
 * the kernel-owned preference files (fileBackedPreferences.ts), and the
 * teardown's last step kills the window with `BrowserWindow.destroy()`, which
 * never runs the renderer's `beforeunload`. Ask it to flush while it can
 * still answer; a missing, crashed or silent window resolves anyway so
 * teardown never stalls.
 */
export function askWindowToFlushPreferences(win: BrowserWindow | null): Promise<void> {
  if (!win || win.isDestroyed() || win.webContents.isCrashed()) return Promise.resolve()
  const { webContents } = win
  const requestId = randomUUID()
  return new Promise<void>((resolve) => {
    // `timer` is assigned before any listener or ack can call `settle`, so the
    // closure never observes it uninitialized.
    const settle = () => {
      clearTimeout(timer)
      pending.delete(requestId)
      webContents.removeListener('render-process-gone', gone)
      webContents.removeListener('destroyed', gone)
      resolve()
    }
    const gone = () => settle()
    const timer = setTimeout(() => {
      appLoggerInstance.warn('preferences flush ask timed out; quitting anyway', LOG_SCOPE)
      settle()
    }, FLUSH_TIMEOUT_MS)
    pending.set(requestId, settle)
    webContents.once('render-process-gone', gone)
    webContents.once('destroyed', gone)
    typedSend(webContents, 'preferences:flushAsk', { requestId } satisfies FlushAskPayload)
  })
}

export function handlePreferencesFlushed(payload: FlushAskPayload): void {
  pending.get(payload?.requestId)?.()
}

export function resetPreferencesFlushForTest(): void {
  pending.clear()
}
