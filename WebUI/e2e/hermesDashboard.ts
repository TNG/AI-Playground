import { type ElectronApplication, type Page, expect } from '@playwright/test'
import { VITE_PORT } from './fixtures'

/** The app's Hermes windows: every page served from another port than the app. */
export function dashboardWindows(electronApp: ElectronApplication): Page[] {
  return electronApp.windows().filter((page) => {
    try {
      const url = new URL(page.url())
      return url.protocol === 'http:' && url.port !== String(VITE_PORT)
    } catch {
      return false
    }
  })
}

/**
 * The Hermes window's Webapp chat after "Open Hermes": the Session's own route (`/#/<id>`) once
 * Hermes has it (`resumed`), else the Webapp's start page once the launch link has signed it in.
 */
export async function dashboardChat(
  electronApp: ElectronApplication,
  timeout: number,
  { resumed }: { resumed: boolean },
): Promise<Page> {
  const landed = (page: Page) => {
    const url = new URL(page.url())
    if (url.pathname.startsWith('/webapp/')) return false
    return resumed ? url.hash.length > '#/'.length : true
  }
  await expect.poll(() => dashboardWindows(electronApp).some(landed), { timeout }).toBe(true)
  return dashboardWindows(electronApp).find(landed)!
}

/** Record every path main hands the OS file manager from here on, instead of opening it. */
export async function captureOpenedPaths(electronApp: ElectronApplication): Promise<void> {
  await electronApp.evaluate(({ shell }) => {
    const opened: string[] = []
    ;(globalThis as { __e2eOpenedPaths?: string[] }).__e2eOpenedPaths = opened
    shell.openPath = async (path: string) => {
      opened.push(path)
      return ''
    }
  })
}

export async function openedPaths(electronApp: ElectronApplication): Promise<string[]> {
  return electronApp.evaluate(() => [
    ...((globalThis as { __e2eOpenedPaths?: string[] }).__e2eOpenedPaths ?? []),
  ])
}

/** The Webapp composer's input: "Message", or "Message Hermes" in Hermes' redesigned shell. */
function composer(page: Page) {
  return page.getByRole('textbox', { name: /^Message( Hermes)?$/ })
}

/**
 * Wait until the Webapp chat can send: Hermes keeps Send disabled while its gateway socket is not
 * open, and the button only reads "Send" once the composer holds text.
 */
export async function expectDashboardChatLive(page: Page, timeout: number): Promise<Page> {
  const input = composer(page)
  await expect(input, 'the Webapp chat should show its composer').toBeVisible({ timeout })
  await input.click()
  await page.keyboard.type('ping')
  await expect(
    page.getByRole('button', { name: 'Send', exact: true }),
    'the Webapp chat should be connected to its gateway',
  ).toBeEnabled({ timeout })
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.press('Backspace')
  return page
}

export type DashboardTurnEnd = { outcome: string; endedAt?: string }

/**
 * Resolves with the next dashboard turn's `turn-summary`, which main logs to stdout when the turn
 * ends. Call it before sending the prompt; the TUI's status line is no reliable end signal, since
 * its scrollback keeps every earlier status.
 */
export function nextDashboardTurnEnd(
  electronApp: ElectronApplication,
  timeout: number,
): Promise<DashboardTurnEnd> {
  const stdout = electronApp.process().stdout
  if (!stdout) return Promise.reject(new Error('The app process has no stdout to read'))
  return new Promise((resolve, reject) => {
    let pending = ''
    const settle = (error?: Error, end?: DashboardTurnEnd) => {
      clearTimeout(timer)
      stdout.off('data', onData)
      if (error) reject(error)
      else resolve(end!)
    }
    const timer = setTimeout(
      () => settle(new Error(`No dashboard turn ended within ${timeout / 60_000} min`)),
      timeout,
    )
    const onData = (chunk: Buffer) => {
      const lines = (pending + chunk.toString()).split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) {
        const json = line.match(/\[turn-summary\]: (\{.*\})/)?.[1]
        if (!json) continue
        try {
          const summary = JSON.parse(json) as DashboardTurnEnd & { origin?: string }
          if (summary.origin === 'dashboard') settle(undefined, summary)
        } catch {
          // a summary split across a log line we cannot parse; the next one still counts
        }
      }
    }
    stdout.on('data', onData)
  })
}

/**
 * Type a prompt into the Webapp chat's composer and send it, as a user does. While a turn runs and
 * the composer is empty, Hermes turns Send into Stop, which shows the turn took the prompt.
 */
export async function sendDashboardPrompt(page: Page, prompt: string): Promise<void> {
  await composer(page).click()
  await page.keyboard.type(prompt)
  const send = page.getByRole('button', { name: 'Send', exact: true })
  await expect(send, 'the Webapp chat should be ready for a prompt').toBeEnabled({
    timeout: 120_000,
  })
  await send.click()
  await expect(
    page.getByRole('button', { name: 'Stop', exact: true }),
    'the Webapp chat should start a turn on the prompt',
  ).toBeVisible({ timeout: 60_000 })
}
