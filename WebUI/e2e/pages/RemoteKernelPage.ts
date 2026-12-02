import { expect, type Locator, type Page } from '@playwright/test'
import { AppShellPage } from './AppShellPage'

/** App Settings → Remote inference: a workstation's pairing code and devices, a thin client's pairing. */
export class RemoteKernelPage {
  private readonly shell: AppShellPage

  constructor(private readonly page: Page) {
    this.shell = new AppShellPage(page)
  }

  get section(): Locator {
    return this.shell
      .settingsPanel('App Settings')
      .getByRole('region', { name: 'Remote inference', exact: true })
  }

  /** The role's status line ("Serving on port …", "Connected to …", "Workstation unreachable: …"). */
  get status(): Locator {
    return this.section.getByRole('status').first()
  }

  /** A thin client's paired workstation, shown in place of the pairing form. */
  get pairedWith(): Locator {
    return this.section.getByText(/^Paired with /).first()
  }

  async open(): Promise<void> {
    await this.shell.openAppSettings()
    await this.shell.settingsTab('App Settings').click()
    await this.section.scrollIntoViewIfNeeded()
    await expect(this.section).toBeVisible()
  }

  async close(): Promise<void> {
    await this.shell.ensureSettingsClosed()
  }

  /** Opens pairing on the workstation and returns the code it shows. */
  async openPairingCode(): Promise<string> {
    await this.section.getByRole('button', { name: 'Pair a device', exact: true }).click()
    const code = this.section.getByRole('group', { name: 'Pairing code', exact: true })
    await expect(code).toContainText(/\d{4}/)
    return /(\d{4})/.exec(await code.innerText())![1]
  }

  /** On a thin client: pair with the workstation at `host:port` using its code. */
  async pair(host: string, port: number, code: string): Promise<void> {
    await this.section.getByLabel('Workstation address', { exact: true }).fill(host)
    await this.section.getByLabel('Port', { exact: true }).fill(String(port))
    await this.section.getByLabel('Pairing code', { exact: true }).fill(code)
    await this.section.getByRole('button', { name: 'Pair', exact: true }).click()
  }

  revokeButtons(): Locator {
    return this.section.getByRole('button', { name: /^Revoke / })
  }
}
