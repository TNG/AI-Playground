import { type ElectronApplication, type Page, type WebSocket, expect } from '@playwright/test'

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
  const terminal = terminalOutput(page, timeout)
  terminal.catch(() => {})
  await page.goto(`${new URL(dashboardUrl).origin}/chat`)
  await terminal
  await expect(page.getByText('Chat disconnected.')).toHaveCount(0)
  await expect(page.getByText('Chat is reconnecting.')).toHaveCount(0)
  return page
}

/**
 * Resolves on the chat terminal's first output, listening from before the page loads. Hermes
 * reports a terminal that cannot start as one red line and a close, and control messages as JSON.
 */
function terminalOutput(page: Page, timeout: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const settle = (error?: Error) => {
      clearTimeout(timer)
      page.off('websocket', onSocket)
      if (error) reject(error)
      else resolve()
    }
    const timer = setTimeout(
      () => settle(new Error('The dashboard chat terminal sent no output')),
      timeout,
    )
    const onSocket = (socket: WebSocket) => {
      if (!socket.url().includes('/api/pty')) return
      socket.on('framereceived', ({ payload }) => {
        const text = payload.toString()
        if (text.startsWith('\r\n\x1b[31m')) {
          settle(new Error(`The dashboard chat terminal did not start: ${text.trim()}`))
        } else if (!text.trimStart().startsWith('{')) {
          settle()
        }
      })
      socket.on('close', () =>
        settle(new Error('The dashboard chat terminal closed before it sent output')),
      )
    }
    page.on('websocket', onSocket)
  })
}
