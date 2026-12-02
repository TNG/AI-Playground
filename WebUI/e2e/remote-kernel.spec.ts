import fs from 'fs'
import os from 'os'
import path from 'path'
import type { ElectronApplication, Page } from '@playwright/test'
import { closeApp, expect, launchElectronApp, prepareWindow, test } from './fixtures'
import { getMainWindow } from './helpers'
import { AppDriver } from './appDriver'
import { AppShellPage } from './pages/AppShellPage'
import { MainPage } from './pages/MainPage'
import { SetupWizardPage } from './pages/SetupWizardPage'
import { RemoteKernelPage } from './pages/RemoteKernelPage'

// A workstation and a thin client on one machine. Each runs from a userData folder of its own,
// which is what lets two instances hold the single-instance lock at once; the backends and
// models live in the checkout, so the workstation still finds what installAllBackends set up.
// The client is in client mode before its first launch: an `off` client would start (and reap)
// the very backends the workstation is using.

const HOST_PORT = 47800
const PROMPT = 'Reply with the single word PINEAPPLE.'

type Role = 'host' | 'client'

/** The developer's own settings overlay, so both instances keep this machine's product mode. */
function seedUserData(root: string, role: Role): string {
  const dir = path.join(root, role)
  fs.mkdirSync(dir, { recursive: true })
  const base =
    process.platform === 'win32'
      ? path.join(process.env.APPDATA ?? '', 'ai-playground')
      : path.join(os.homedir(), '.config', 'ai-playground')
  const file = 'ai-playground-local-settings.json'
  let settings: Record<string, unknown> = {}
  try {
    settings = JSON.parse(fs.readFileSync(path.join(base, file), 'utf8'))
  } catch {
    // No overlay yet: the dev defaults apply.
  }
  settings.remoteKernelMode = role
  settings.remoteKernelHostPort = HOST_PORT
  fs.writeFileSync(path.join(dir, file), JSON.stringify(settings, null, 2))
  return dir
}

async function launch(userDataDir: string): Promise<{ app: ElectronApplication; window: Page }> {
  const app = await launchElectronApp({ userDataDir })
  const window = await getMainWindow(app)
  await prepareWindow(window)
  return { app, window }
}

test.describe('Remote kernel — workstation and thin client', () => {
  test('pairs a thin client that runs its turns on the workstation, until revoked', async () => {
    test.setTimeout(30 * 60_000)
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipg-remote-kernel-'))
    const hostDir = seedUserData(root, 'host')
    const clientDir = seedUserData(root, 'client')
    const running: ElectronApplication[] = []

    try {
      const host = await launch(hostDir)
      running.push(host.app)
      await new AppDriver(host.window).installAllBackends()
      const hostSettings = new RemoteKernelPage(host.window)

      const code = await test.step('The workstation serves and shows a pairing code', async () => {
        await hostSettings.open()
        await expect(hostSettings.status).toContainText(`Serving on port ${HOST_PORT}`)
        return hostSettings.openPairingCode()
      })

      await test.step('The thin client pairs with the code', async () => {
        const client = await launch(clientDir)
        running.push(client.app)
        const clientSettings = new RemoteKernelPage(client.window)
        await clientSettings.open()
        await clientSettings.pair('127.0.0.1', HOST_PORT, code)
        await expect(clientSettings.pairedWith).toBeVisible({ timeout: 30_000 })
        await expect(hostSettings.revokeButtons()).toHaveCount(1)
        // "Save and restart" cannot relaunch an unpackaged app, so the restart is done here.
        await closeApp(client.app)
        running.pop()
      })

      const client = await launch(clientDir)
      running.push(client.app)
      const clientSettings = new RemoteKernelPage(client.window)

      await test.step('After its restart the client is connected to the workstation', async () => {
        // Connected, a fresh client opens on the Setup Wizard; Close leaves the workstation as is.
        const wizard = new SetupWizardPage(client.window)
        await expect(
          wizard.heading.or(new AppShellPage(client.window).appSettingsButton),
        ).toBeVisible({
          timeout: 120_000,
        })
        if (await wizard.isVisible()) await wizard.dismiss()
        await clientSettings.open()
        await expect(clientSettings.status).toContainText('Connected to', { timeout: 60_000 })
        await expect(hostSettings.status).toContainText('1 connected', { timeout: 30_000 })
        await clientSettings.close()
      })

      await test.step('A turn sent on the client runs on the workstation', async () => {
        // The client starts no backends of its own, so a reply can only come from the workstation.
        const clientApp = new AppDriver(client.window)
        expect(await clientApp.prepareAgentPreset('llamaCPP - GGUF')).toBe(true)
        await clientApp.runAgentTurn(PROMPT, MainPage.TEXT_TIMEOUT)
      })

      await test.step('Revoking the device disconnects the client', async () => {
        await hostSettings.revokeButtons().click()
        await expect(hostSettings.revokeButtons()).toHaveCount(0)
        await expect(hostSettings.status).toContainText('0 connected', { timeout: 30_000 })
        await clientSettings.open()
        await expect(clientSettings.status).not.toContainText('Connected to', { timeout: 30_000 })
      })
    } finally {
      for (const app of running.reverse()) await closeApp(app).catch(() => {})
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
