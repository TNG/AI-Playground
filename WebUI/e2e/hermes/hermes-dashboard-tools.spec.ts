import { test, expect } from '../fixtures'
import { connectAipgMcp } from '../aipgMcpProbe'

// The Hermes dashboard reads AIPG's tools over the `aipg` MCP server between AIPG turns and
// re-lists them on every change notice. A rebuild that announced an empty catalog first could
// leave a dashboard session built in that gap without them.

const SETTLE_MS = 3_000

test.describe('Hermes dashboard: AIPG tools between turns', { tag: '@hermes' }, () => {
  test('a Session prompted in AIPG keeps its media tool listed through settings changes', async ({
    app,
    electronApp,
    window,
  }) => {
    test.setTimeout(45 * 60_000)
    await app.installAllBackends()
    await app.hermes.ensureInstalled()
    const ready = await app.hermes.prepareAssistant({
      capabilities: ['Media generation'],
      configure: async () => {
        expect(await app.tools.applyDefaultTools(), 'the Media tools should be offered').toBe(true)
        await app.tools.setMediaSpecialist(true)
      },
    })
    test.skip(!ready, 'Assistant (or what it needs) is not offered here')

    await app.hermes.runTurn('Reply with the single word: ready.')

    const probe = await connectAipgMcp(electronApp)
    try {
      await expect.poll(() => probe.toolNames()).toContain('media')

      await test.step('Settings that keep the same tools announce no change', async () => {
        await app.settings.open('Attributes')
        expect(await app.tools.useOnlyWorkflows(['Draft Image', 'Dummy Edit (test)'])).toBe(true)
        expect(await app.tools.applyDefaultTools()).toBe(true)
        await app.settings.close()
        // The rebuild runs after the switches persist.
        await window.waitForTimeout(SETTLE_MS)

        expect(probe.listChanges).toBe(0)
        expect(await probe.toolNames()).toContain('media')
      })
    } finally {
      await probe.close()
    }
  })
})
