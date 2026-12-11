import { expect, test } from './fixtures'
import { fullModeCardName, modeLabelFor } from './modeCards'

// What a reduced mode hides is a product promise: it ships the agent presets to
// run, but no Agent Maker — no Agent Library, no Agent Schedules, no Overviews,
// no Hermes harness row. Both describes pin their mode at launch through the
// fixture option, so what they assert never depends on the machine or on what
// earlier tests left persisted.

const AGENT_LIBRARY = 'Open the Agent Library'

test.describe('studio', () => {
  test.use({ productMode: 'studio' })

  test('a reduced mode hides the agent features, and switching to agent box reveals them', async ({
    app,
    window,
  }) => {
    test.setTimeout(40 * 60_000)
    await app.installAllBackends()

    await test.step('the pinned mode is the one running', async () => {
      await app.components.open()
      await expect(app.components.hardwareModeRow).toContainText(modeLabelFor('studio'))
    })

    await test.step('no Agent Maker surface is offered', async () => {
      await expect(window.getByRole('button', { name: AGENT_LIBRARY, exact: true })).toHaveCount(0)
      await expect(window.getByRole('tab', { name: 'Agent Schedules' })).toHaveCount(0)
      await expect(window.getByRole('button', { name: 'Included in Overviews' })).toHaveCount(0)
      await expect(app.components.toggle('Hermes Agent')).toHaveCount(0)
    })

    await test.step('switching to agent box reveals them without a restart', async () => {
      await app.components.openHardwareModeDialog()
      await app.components.applyHardwareMode(fullModeCardName())

      await expect(window.getByRole('button', { name: AGENT_LIBRARY, exact: true })).toBeVisible()
      await expect(window.getByRole('tab', { name: 'Agent Schedules' })).toBeVisible()
      await expect(window.getByRole('button', { name: 'Included in Overviews' })).toBeVisible()
      await expect(app.components.toggle('Hermes Agent')).toHaveCount(1)
    })
    // The mode outlives this test, but the fixture re-pins it at the next launch.
  })
})

test.describe('essentials', () => {
  test.use({ productMode: 'essentials' })

  test('essentials hides the same surfaces and offers only its included presets', async ({
    app,
    window,
  }) => {
    test.setTimeout(40 * 60_000)
    await app.installAllBackends()

    await test.step('the pinned mode is the one running', async () => {
      await app.components.open()
      await expect(app.components.hardwareModeRow).toContainText(modeLabelFor('essentials'))
    })

    await test.step('no Agent Maker surface is offered', async () => {
      await expect(window.getByRole('button', { name: AGENT_LIBRARY, exact: true })).toHaveCount(0)
      await expect(window.getByRole('tab', { name: 'Agent Schedules' })).toHaveCount(0)
      await expect(window.getByRole('button', { name: 'Included in Overviews' })).toHaveCount(0)
      await expect(app.components.toggle('Hermes Agent')).toHaveCount(0)
    })

    await test.step('the prompt bar offers Assistant but not Game Agent', async () => {
      await app.shell.ensureSettingsClosed()
      // Game Agent's preset is outside essentials' includePresets list, so its
      // card is absent from the picker; Assistant is the first included one.
      expect(await app.main.selectPreset('Assistant', 'Game Agent')).toBe(false)
      expect(await app.main.selectPreset('Assistant', 'Assistant')).toBe(true)
    })
  })
})
