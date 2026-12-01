import path from 'path'
import { test, expect } from '../fixtures'
import { FIXTURE_DOC, FIXTURE_IMAGE, type AppDriver } from '../appDriver'
import { forEachHermesBackend, type HermesBackend } from '../hermesDriver'
import { MainPage } from '../pages/MainPage'
import { type AssistantCapability } from '../pages/AssistantSettingsPage'
import { skipIfTooHeavy } from '../hardware'

// AI Playground's own tools, which reach Hermes over the `aipg` MCP server (aipgMcpServer.ts).
// Each test switches on only the capability under test. "Files and shell" stays off, which also
// covers Hermes running without its file toolsets — but not without its `web` toolset, whose
// web_search / web_extract shadow AIPG's. Hermes defers every MCP tool behind `tool_search`, so a
// prompt that wants an AIPG tool over a Hermes one has the model look it up there first.

const FIXTURE_AUDIO = path.join(__dirname, '..', 'fixtures', 'speech.wav')

async function prepare(
  app: AppDriver,
  backend: HermesBackend,
  opts: {
    capabilities: readonly AssistantCapability[]
    mcpServer?: string
    configure?: () => Promise<void>
  },
): Promise<void> {
  await app.installAllBackends()
  await app.hermes.ensureInstalled()
  const ready = await app.hermes.prepareAssistant({ backend, ...opts })
  test.skip(!ready, `Assistant on ${backend.name} (or what it needs) is not offered here`)
}

/** Every media tool and workflow on, then the media specialist on or off. */
function mediaTools(app: AppDriver, specialist: boolean): () => Promise<void> {
  return async () => {
    expect(await app.tools.applyDefaultTools(), 'the Media tools should be offered').toBe(true)
    await app.tools.setMediaSpecialist(specialist)
  }
}

test.describe('Hermes with AI Playground tools', { tag: '@hermes' }, () => {
  forEachHermesBackend((backend) => {
    test('media: the media specialist generates an image', async ({ app }) => {
      test.setTimeout(60 * 60_000)
      await prepare(app, backend, {
        capabilities: ['Media generation'],
        configure: mediaTools(app, true),
      })

      await app.hermes.toolTurn(
        'Use the media tool to generate an image of a lighthouse at dusk with the ' +
          '"Draft Image" preset.',
        { media: ['media'] },
        MainPage.IMAGE_TIMEOUT + 10 * 60_000,
      )
      expect(await app.main.generatedImages.count()).toBeGreaterThanOrEqual(1)
    })

    test('generateImage and editImage: generate an image, then edit it', async ({ app }) => {
      test.setTimeout(60 * 60_000)
      await prepare(app, backend, {
        capabilities: ['Media generation'],
        configure: mediaTools(app, false),
      })

      await app.hermes.toolTurn(
        'Use the generateImage tool with the "Draft Image" workflow to create an image of a ' +
          'red bicycle. Tell me the path of the saved image.',
        { generateImage: ['generateImage'] },
        MainPage.IMAGE_TIMEOUT + 10 * 60_000,
      )
      const generated = await app.main.generatedImages.count()
      expect(generated).toBeGreaterThanOrEqual(1)

      // The dummy edit inverts colours with no model, so this proves the source image arrived.
      await app.hermes.toolTurn(
        'Use the editImage tool with the "Dummy Edit (test)" workflow on the image you just ' +
          'generated.',
        { editImage: ['editImage'] },
        MainPage.IMAGE_TIMEOUT,
      )
      expect(await app.main.generatedImages.count()).toBeGreaterThan(generated)
    })

    test('editImage: edits an attached image', async ({ app }) => {
      test.setTimeout(45 * 60_000)
      await prepare(app, backend, {
        capabilities: ['Media generation'],
        configure: mediaTools(app, false),
      })

      await app.main.attachChatFile(FIXTURE_IMAGE)
      await app.hermes.toolTurn(
        'Use the editImage tool with the "Dummy Edit (test)" workflow on the attached image.',
        { editImage: ['editImage'] },
        MainPage.IMAGE_TIMEOUT,
      )
      expect(await app.main.generatedImages.count()).toBeGreaterThanOrEqual(1)
    })

    test('rag: answers from an attached document', async ({ app }) => {
      test.setTimeout(45 * 60_000)
      await prepare(app, backend, { capabilities: ['Document search'] })

      await app.main.attachChatFile(FIXTURE_DOC)
      // The document is indexed on attach, with an embedding model that may need downloading.
      await app.resolveModelDownloadOrSkip('the embedding model')
      await app.hermes.toolTurn(
        'Use the rag tool to search my documents for the secret passphrase of the AI ' +
          'Playground e2e suite, and tell me the passphrase.',
        { rag: ['rag'] },
      )
      expect(await app.hermes.expectReply()).toContain('opalescent-narwhal-4271')
    })

    test('web: web_fetch, web_interact and webScreenshot', async ({ app }) => {
      test.setTimeout(45 * 60_000)
      await prepare(app, backend, { capabilities: ['Web access', 'Website screenshots'] })

      await app.hermes.toolTurn(
        'Find the web_fetch tool of the aipg server with tool_search, then call web_fetch ' +
          '(not web_extract) to open https://example.com and tell me the heading of the page.',
        { web_fetch: ['web_fetch'] },
      )
      expect(await app.hermes.expectReply()).toMatch(/example domain/i)

      await app.hermes.toolTurn(
        'Find the web_interact tool of the aipg server with tool_search, then call it to open ' +
          'https://example.com and follow its only link, and tell me the address you ended up on.',
        { web_interact: ['web_interact'] },
      )
      await app.hermes.toolTurn(
        'Find the webScreenshot tool of the aipg server with tool_search, then call it to take ' +
          'a screenshot of https://example.com.',
        { webScreenshot: ['webScreenshot'] },
      )
    })

    test('notify_user: sends a Channel notification', async ({ app }) => {
      test.setTimeout(45 * 60_000)
      await prepare(app, backend, { capabilities: ['Channel notifications'] })

      // No Channel is set up here, so the tool answers "not delivered" — still a completed call.
      await app.hermes.toolTurn(
        'Use the notify_user tool to notify me with the message: the e2e test says hello.',
        { notify_user: ['notify_user'] },
      )
    })

    test('MCP: a configured MCP server reaches Hermes through AI Playground', async ({ app }) => {
      test.setTimeout(45 * 60_000)
      await prepare(app, backend, { capabilities: [], mcpServer: 'DateTime MCP' })

      await app.hermes.toolTurn(
        'Use your MCP tools to tell me the current date and time in the UTC timezone. Call ' +
          'the tool to get it, do not guess.',
        { 'DateTime MCP': ['get_current_time', 'convert_time'] },
      )
    })

    test('speech: synthesizeTextToSpeech and transcribeAudio', async ({ app }) => {
      test.setTimeout(60 * 60_000)
      await app.installAllBackends()
      await app.ensureSpeechBackendsInstalled()
      await app.hermes.ensureInstalled()
      const ready = await app.hermes.prepareAssistant({
        backend,
        capabilities: ['Media generation'],
        configure: mediaTools(app, true),
      })
      test.skip(!ready, `Assistant on ${backend.name} is not offered in this product mode`)

      await app.hermes.toolTurn(
        'Use the synthesizeTextToSpeech tool to say: hello from the end to end test.',
        { synthesizeTextToSpeech: ['Synthesize speech'] },
      )
      await app.main.attachChatFile(FIXTURE_AUDIO)
      await app.hermes.toolTurn(
        'Use the transcribeAudio tool to transcribe the attached audio file and tell me what ' +
          'it says.',
        { transcribeAudio: ['transcribeAudio'] },
      )
    })
  })

  test.describe('heavy', { tag: '@heavy' }, () => {
    skipIfTooHeavy('Hermes generating a video')

    forEachHermesBackend((backend) => {
      test('media: the media specialist generates a video', async ({ app }) => {
        test.setTimeout(90 * 60_000)
        await prepare(app, backend, {
          capabilities: ['Media generation'],
          configure: mediaTools(app, true),
        })

        await app.hermes.toolTurn(
          'Use the media tool to generate a short video of waves rolling onto a beach with ' +
            'the "LTX-Video" preset.',
          { media: ['media'] },
          MainPage.VIDEO_TIMEOUT + 15 * 60_000,
        )
        expect(await app.main.generatedVideos.count()).toBeGreaterThanOrEqual(1)
      })
    })
  })
})
