import type { BrowserWindow } from 'electron'
import { typedSend } from './typedIpc'
import { makeWindowAsk } from './windowAsk'
import { appLoggerInstance } from '../observability/logger'
import type { PreferencesFlushPayload } from '@/types/preferencesIpc'

const FLUSH_TIMEOUT_MS = 2000

const flushAsk = makeWindowAsk<'flushed' | 'no-window' | 'timed-out'>()

/** Quit asks the window to write its debounced preferences; a silent window cannot stall teardown. */
export async function askWindowToFlushPreferences(win: BrowserWindow | null): Promise<void> {
  if (!win || win.isDestroyed() || win.webContents.isCrashed()) return
  const { webContents } = win
  const answer = await flushAsk.ask(webContents, {
    fallback: 'no-window',
    timeout: { ms: FLUSH_TIMEOUT_MS, answer: 'timed-out' },
    send: (requestId) => typedSend(webContents, 'preferences:flushAsk', { requestId }),
  })
  if (answer === 'timed-out')
    appLoggerInstance.warn('preferences flush ask timed out; quitting anyway', 'preferences')
}

export function handlePreferencesFlushed(payload: PreferencesFlushPayload): void {
  flushAsk.answer(payload?.requestId, 'flushed')
}

export function resetPreferencesFlushForTest(): void {
  flushAsk.resetForTest()
}
