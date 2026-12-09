import { test, expect } from '../fixtures'
import { LLAMACPP_ONLY_TAG } from '../chatBackend'
import { captureOpenedUrls, expectDashboardChatLive, openedUrls } from '../hermesDashboard'

// The Hermes harness itself: it installs from the wizard, an Assistant Session can choose
// it, a plain text turn runs on it, and the choice locks once the Session has run. The
// other agent presets run on Pi only, so they must not offer the choice at all.

/** Gateway plus dashboard; the install already built the dashboard and its chat terminal. */
const DASHBOARD_START = 5 * 60_000
const CHAT_LIVE = 90_000

const HAIKU = 'Write a haiku about a lighthouse keeper. Reply with the haiku only, no tools.'

/** Agent presets that run on Pi only (their preset names, unbranded). */
const PI_ONLY_AGENT_PRESETS = ['Game Agent', 'Quick Coder', 'Overview Agent'] as const

test.describe('Hermes harness', { tag: '@hermes' }, () => {
  test('Assistant runs a text turn on Hermes, then the harness is locked', async ({ app }) => {
    test.setTimeout(45 * 60_000)

    await app.installAllBackends()
    await app.hermes.ensureInstalled()

    const ready = await app.hermes.prepareAssistant({})
    test.skip(!ready, 'Assistant is not offered in this product mode')

    await test.step('A text turn on Hermes ends in a reply', async () => {
      await app.hermes.runTurn(HAIKU)
      await app.hermes.expectReply()
    })

    await test.step('The Session is now pinned to Hermes', async () => {
      await app.settings.open('Attributes')
      await app.hermes.harness.expectLockedOn('Hermes Agent')
      await app.settings.close()
    })

    await test.step('A Hermes turn offers no Regenerate, which would rewind a Pi session', async () => {
      await expect(app.main.assistantResponses.last()).toBeVisible()
      await expect(
        app.main.assistantResponses.last().getByRole('button', { name: 'Regenerate' }),
      ).toHaveCount(0)
    })
  })

  // Runs no turn, so it needs no backend; the llama.cpp suites carry it because every machine runs them.
  test(
    'Open Hermes shows its start, then opens one tab on a working chat',
    { tag: LLAMACPP_ONLY_TAG },
    async ({ app, electronApp, window: mainWindow }) => {
      test.setTimeout(30 * 60_000)

      await app.installAllBackends()
      await app.hermes.ensureInstalled()
      await captureOpenedUrls(electronApp)

      await test.step('Choose the Hermes harness for an Assistant Session', async () => {
        expect(await app.main.selectPreset('Assistant', 'Assistant')).toBe(true)
        await app.hermes.harness.select('Hermes Agent')
      })

      const harness = app.hermes.harness
      await test.step('While it starts, the button is busy and says what it waits on', async () => {
        await harness.openDashboardButton.click()
        await expect(harness.openDashboardButton).toBeDisabled()
        await expect(harness.dashboardStartStatus).toBeVisible()
      })

      await test.step('A second request during the start shares it', async () => {
        const second = mainWindow.evaluate(() => window.electronAPI.hermes.openDashboard())
        await expect(harness.openDashboardButton).toBeEnabled({ timeout: DASHBOARD_START })
        await expect(harness.dashboardStartStatus).toHaveCount(0)
        expect(await second).toMatchObject({ success: true })
        expect(await openedUrls(electronApp), 'one start opens one tab').toHaveLength(1)
      })

      await test.step("The opened dashboard's chat is live", async () => {
        const [url] = await openedUrls(electronApp)
        const page = await expectDashboardChatLive(electronApp, url, CHAT_LIVE)
        await page.close()
      })
    },
  )

  // Runs no turn, so it needs no backend; the llama.cpp suites carry it because every machine runs them.
  test('only Assistant offers the harness choice', { tag: LLAMACPP_ONLY_TAG }, async ({ app }) => {
    test.setTimeout(30 * 60_000)

    await app.installAllBackends()
    await app.hermes.ensureInstalled()

    await test.step('Assistant offers it', async () => {
      expect(await app.main.selectPreset('Assistant', 'Assistant')).toBe(true)
      expect(await app.hermes.harness.isOffered(), 'Assistant should offer the harness').toBe(true)
      await app.settings.close()
    })

    let checked = 0
    for (const preset of PI_ONLY_AGENT_PRESETS) {
      await test.step(`"${preset}" does not`, async () => {
        if (!(await app.main.selectPreset('Assistant', preset))) {
          test.info().annotations.push({ type: 'preset', description: `${preset} not offered` })
          return
        }
        expect(
          await app.hermes.harness.isOffered(),
          `${preset} runs on Pi only and should not offer a harness`,
        ).toBe(false)
        await app.settings.close()
        checked += 1
      })
    }
    expect(checked, 'at least one Pi-only agent preset should be offered').toBeGreaterThan(0)
  })
})
