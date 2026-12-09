import { type Locator, type Page, expect } from '@playwright/test'
import { sessionTabPanel, showSessionTab } from './uiControls'

/** The harness options' visible labels (AGENT_SETTINGS_HARNESS_PI / _HERMES). */
export type HarnessLabel = 'AI Playground agent' | 'Hermes Agent'

/** The Attributes panel holding the choice, and how to bring it on screen. */
export type HarnessPanel = { panel: () => Locator; show: () => Promise<void> }

/**
 * The Harness choice in an Attributes tab (SettingsAgentAttributes.vue), shown once Hermes Agent
 * is installed on a developer build: an Assistant Session's by default, or an Agent's Settings
 * Template in the Agent Library when given its panel.
 */
export class HarnessSettingsPage {
  private readonly where: HarnessPanel

  constructor(page: Page, where?: HarnessPanel) {
    this.where = where ?? {
      panel: () => sessionTabPanel(page, 'Attributes'),
      show: () => showSessionTab(page, 'Attributes'),
    }
  }

  get group(): Locator {
    return this.where.panel().getByRole('radiogroup', { name: 'Harness', exact: true })
  }

  /** A harness radio; its name runs on into the hint, hence the prefix match. */
  option(label: HarnessLabel): Locator {
    return this.group.getByRole('radio', { name: new RegExp(`^${label}`) })
  }

  /** Opens the Hermes dashboard; disabled while it starts. */
  get openDashboardButton(): Locator {
    return this.where.panel().getByRole('button', { name: 'Open Hermes', exact: true })
  }

  /** What the dashboard's start waits on, shown beside the button while it starts. */
  get dashboardStartStatus(): Locator {
    return this.where
      .panel()
      .getByRole('status')
      .filter({ hasText: /(Starting Hermes Agent|Building the dashboard|Starting the dashboard)/ })
  }

  get lockedNotice(): Locator {
    return this.where.panel().getByText('This Session has already run on this harness')
  }

  async isOffered(): Promise<boolean> {
    await this.where.show()
    return this.group
      .waitFor({ state: 'visible', timeout: 5_000 })
      .then(() => true)
      .catch(() => false)
  }

  async select(label: HarnessLabel): Promise<void> {
    await this.where.show()
    const radio = this.option(label)
    await expect(radio, `the "${label}" harness should be offered`).toBeEnabled({
      timeout: 15_000,
    })
    if ((await radio.getAttribute('aria-checked')) !== 'true') await radio.click()
    await expect(radio).toHaveAttribute('aria-checked', 'true')
  }

  /** Shown instead of the choice once the Session ran a turn: the Harness in use, locked. */
  get locked(): Locator {
    return this.where.panel().getByRole('group', { name: 'Harness', exact: true })
  }

  /** The Session ran a turn on `label`, so no choice is offered any more. */
  async expectLockedOn(label: HarnessLabel): Promise<void> {
    await this.where.show()
    await expect(this.locked.getByText(new RegExp(`^${label}`))).toBeVisible()
    await expect(this.locked.getByRole('img', { name: 'Harness locked' })).toBeVisible()
    await expect(this.group).toHaveCount(0)
    await expect(this.lockedNotice).toBeVisible()
  }
}
