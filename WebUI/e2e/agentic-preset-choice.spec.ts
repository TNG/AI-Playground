import { test, expect } from './fixtures'
import { MainPage } from './pages/MainPage'

// The one agentic test on the default media selection — the workflows a reset leaves on —
// at the same 8K context the other agent tests run with. Every other test enables only the workflows it
// needs, so this is where a catalog grown too big for a small window shows up — the media
// specialist then runs out of room before its first tool call ("No media generated.").

const PRESET = 'Draft Image'
const PROMPT = `Generate exactly one image of a lighthouse at dusk using the "${PRESET}" preset.`

test('Assistant finds the named preset among the default media workflows', async ({
  app,
  window,
}) => {
  test.setTimeout(30 * 60_000)
  await app.installAllBackends()

  const ready = await app.prepareAgentPreset(undefined, undefined, 'defaults')
  test.skip(!ready, 'Assistant is not available in this product mode')

  await test.step(`Ask for the "${PRESET}" preset → expect an image made with it`, async () => {
    await app.runAgentTurn(PROMPT, MainPage.IMAGE_TIMEOUT)
    await app.main.assertNoGenerationError()
    await expect(app.main.generatedImages.first()).toBeVisible()
    // The turn header names each workflow it ran: "Ran with Image “Draft Image”, <variant>".
    await expect(
      window.getByRole('note', { name: new RegExp(`“${PRESET}”`) }).first(),
      `the turn should name "${PRESET}" as the workflow it ran`,
    ).toBeVisible()
  })
})
