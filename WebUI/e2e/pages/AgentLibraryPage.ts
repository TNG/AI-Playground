import { type Page, type Locator, test, expect } from '@playwright/test'

/**
 * Page object for the Agent Library overlay (`views/AgentLibrary.vue`), opened from the header's
 * "Open the Agent Library" button.
 */
export class AgentLibraryPage {
  constructor(private readonly window: Page) {}

  private get library(): Locator {
    return this.window.getByRole('dialog', { name: 'Agent Library' })
  }

  async open(): Promise<void> {
    await test.step('Open the Agent Library', async () => {
      if (await this.library.isVisible().catch(() => false)) return
      // The header button, not the prompt bar's "Manage Agents…": the Classic bar has none.
      await this.window
        .getByRole('banner')
        .getByRole('button', { name: 'Open the Agent Library', exact: true })
        .click()
      await expect(this.library).toBeVisible({ timeout: 15_000 })
    })
  }

  async close(): Promise<void> {
    await this.library.getByRole('button', { name: 'Close Agent Library' }).click()
    await expect(this.library).toBeHidden()
  }

  /** A saved one-Step Agent with "Can be started from a Channel" on. */
  async createStartableAgent(name: string, step: string): Promise<void> {
    await test.step(`Create the Agent "${name}", startable from a Channel`, async () => {
      await this.open()
      await this.library.getByRole('button', { name: 'New Agent' }).click()
      await this.library.getByRole('textbox', { name: 'Name', exact: true }).fill(name)
      // Steps are a tab, and a new Agent starts with none.
      await this.library.getByRole('tab', { name: 'Steps', exact: true }).click()
      const firstStep = this.library.getByRole('textbox', { name: 'Step 1 prompt' })
      if ((await firstStep.count()) === 0) {
        await this.library.getByRole('button', { name: 'Add step', exact: true }).click()
      }
      await firstStep.fill(step)
      await this.library.getByRole('button', { name: 'Save', exact: true }).click()
      const startable = this.library.getByRole('switch', { name: 'Can be started from a Channel' })
      await expect(startable).toBeEnabled({ timeout: 15_000 })
      await startable.click()
      await expect(startable).toBeChecked()
      await this.close()
    })
  }
}
