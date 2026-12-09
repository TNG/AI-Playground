import { type ElectronApplication, type Page, expect } from '@playwright/test'

// The Hermes dashboard opens in the OS browser. The test swaps `shell.openExternal` in main for
// a recorder, so no real browser opens on the test box, then loads the recorded URL in a window
// of the app itself: the suite installs no separate browser (see localWebBrowser.ts).

/** Record every URL main hands the OS browser from here on, instead of opening it. */
export async function captureOpenedUrls(electronApp: ElectronApplication): Promise<void> {
  await electronApp.evaluate(({ shell }) => {
    const opened: string[] = []
    ;(globalThis as { __e2eOpenedUrls?: string[] }).__e2eOpenedUrls = opened
    shell.openExternal = async (url: string) => {
      opened.push(url)
    }
  })
}

export async function openedUrls(electronApp: ElectronApplication): Promise<string[]> {
  return electronApp.evaluate(() => [
    ...((globalThis as { __e2eOpenedUrls?: string[] }).__e2eOpenedUrls ?? []),
  ])
}

/**
 * Load the dashboard's chat in a new window and wait for its chat terminal to send output.
 * The page answers long before the terminal works, which is what used to read as "no connection".
 */
export async function expectDashboardChatLive(
  electronApp: ElectronApplication,
  dashboardUrl: string,
  timeout: number,
): Promise<Page> {
  const pagePromise = electronApp.waitForEvent('window')
  await electronApp.evaluate(async ({ BrowserWindow }) => {
    const win = new BrowserWindow({ width: 1100, height: 800 })
    await win.loadURL('about:blank')
  })
  const page = await pagePromise
  const terminal = page.waitForEvent('websocket', {
    predicate: (socket) => socket.url().includes('/api/pty'),
    timeout,
  })
  await page.goto(`${new URL(dashboardUrl).origin}/chat`)
  const socket = await terminal
  await socket.waitForEvent('framereceived', { timeout })
  await expect(page.getByText('Chat disconnected.')).toHaveCount(0)
  await expect(page.getByText('Chat is reconnecting.')).toHaveCount(0)
  return page
}
