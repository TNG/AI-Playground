import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, WebContents } from 'electron'

// The quit half of the preferences flush ask (persist/preferencesFlush.ts):
// the renderer owns the debounced writes, and the teardown destroys the window
// without ever running its beforeunload — so the ask must settle on an ack, a
// dead window, or a timeout, never hang the teardown.

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), on: vi.fn() } }))
vi.mock('../../observability/logger', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { askWindowToFlushPreferences, handlePreferencesFlushed, resetPreferencesFlushForTest } =
  await import('../../persist/preferencesFlush')

type FlushAsk = { requestId: string }

function fakeWindow(dead?: 'destroyed' | 'crashed') {
  const sent: { channel: string; payload: unknown }[] = []
  const webContents = Object.assign(new EventEmitter(), {
    send: (channel: string, payload: unknown) => sent.push({ channel, payload }),
    isCrashed: () => dead === 'crashed',
    isDestroyed: () => dead === 'destroyed',
  })
  const win = {
    webContents,
    isDestroyed: () => dead === 'destroyed',
  }
  return {
    win: win as unknown as BrowserWindow,
    webContents: webContents as unknown as WebContents,
    sent,
    asks: () =>
      sent
        .filter((entry) => entry.channel === 'preferences:flushAsk')
        .map((entry) => entry.payload as FlushAsk),
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  resetPreferencesFlushForTest()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the shutdown preferences flush ask', () => {
  it('asks nothing when there is no window', async () => {
    await expect(askWindowToFlushPreferences(null)).resolves.toBeUndefined()
  })

  it('asks nothing of a destroyed or crashed window', async () => {
    for (const dead of ['destroyed', 'crashed'] as const) {
      const { win, sent } = fakeWindow(dead)
      await expect(askWindowToFlushPreferences(win)).resolves.toBeUndefined()
      expect(sent).toEqual([])
    }
  })

  it('sends the ask and settles on the window ack', async () => {
    const { win, asks } = fakeWindow()
    const asked = askWindowToFlushPreferences(win)
    await vi.advanceTimersByTimeAsync(0)
    expect(asks()).toHaveLength(1)

    handlePreferencesFlushed({ requestId: asks()[0].requestId })
    await expect(asked).resolves.toBeUndefined()
  })

  it('ignores an ack for an unknown request', async () => {
    const { win, asks } = fakeWindow()
    const asked = askWindowToFlushPreferences(win)
    handlePreferencesFlushed({ requestId: 'not-the-one' })
    expect(asks()).toHaveLength(1)
    handlePreferencesFlushed({ requestId: asks()[0].requestId })
    await expect(asked).resolves.toBeUndefined()
  })

  it('settles on the timeout instead of hanging on a silent window', async () => {
    const { win } = fakeWindow()
    const asked = askWindowToFlushPreferences(win)
    await vi.advanceTimersByTimeAsync(2100)
    await expect(asked).resolves.toBeUndefined()
  })

  it('settles when the renderer dies mid-ask', async () => {
    const { win, webContents } = fakeWindow()
    const asked = askWindowToFlushPreferences(win)
    webContents.emit('render-process-gone')
    await expect(asked).resolves.toBeUndefined()
  })
})
