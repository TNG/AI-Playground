import { type Locator, type Page, test, expect } from '@playwright/test'
import type { AppDriver } from './appDriver'
import { BACKEND_DISPLAY_NAMES } from './backends'
import { MainPage } from './pages/MainPage'
import { HarnessSettingsPage } from './pages/HarnessSettingsPage'
import { type AssistantCapability } from './pages/AssistantSettingsPage'
import { onLargeGpu, onSmallGpu, skipOpenVinoOnNvidia } from './hardware'
import { hermesStreamDrops } from './mainProcessLog'
import type { SessionSummary } from '@/types/sessionIpc'

const HERMES_ROW = BACKEND_DISPLAY_NAMES['hermes-backend']

// Each drop is a reply that streamed nothing for the proxy's 300 s, and Hermes retries it.
const MAX_STREAM_DROPS = 2

function assertModelNotRunaway(): void {
  if (hermesStreamDrops() < MAX_STREAM_DROPS) return
  throw new Error(
    `Hermes lost the model's stream ${hermesStreamDrops()} times: the model is stuck in a ` +
      'runaway generation, so the turn will not finish',
  )
}

/** `work`, failed as soon as the model runs away instead of after its whole timeout. */
async function failOnRunawayModel<T>(work: Promise<T>): Promise<T> {
  work.catch(() => {})
  let poll: ReturnType<typeof setInterval> | undefined
  const runaway = new Promise<never>((_, reject) => {
    poll = setInterval(() => {
      try {
        assertModelNotRunaway()
      } catch (error) {
        reject(error)
      }
    }, 5_000)
  })
  try {
    return await Promise.race([work, runaway])
  } finally {
    clearInterval(poll)
  }
}

/** A chat backend a Hermes turn can run on, by its Inferencing picker label. */
export type HermesBackend = {
  label: 'llamaCPP - GGUF' | 'OpenVINO'
  name: 'llama.cpp' | 'OpenVINO'
}

export const HERMES_BACKENDS: readonly HermesBackend[] = [
  { label: 'llamaCPP - GGUF', name: 'llama.cpp' },
  { label: 'OpenVINO', name: 'OpenVINO' },
]

/** The tag that puts a Hermes test in one backend's suite (`e2e:hermes:llama` / `:openvino`). */
export const HERMES_LLAMACPP_TAG = '@llamacpp'

/**
 * One describe per chat backend, tagged `@llamacpp` or `@openvino` so each backend's scripts
 * select its tests and no other's. The OpenVINO one skips on NVIDIA, where it is not offered.
 */
export function forEachHermesBackend(body: (backend: HermesBackend) => void): void {
  for (const backend of HERMES_BACKENDS) {
    const openVino = backend.name === 'OpenVINO'
    const tag = openVino ? '@openvino' : HERMES_LLAMACPP_TAG
    test.describe(`on ${backend.name}`, { tag }, () => {
      if (openVino) skipOpenVinoOnNvidia(`Hermes on ${backend.name}`)
      body(backend)
    })
  }
}

/**
 * Drives the Hermes Agent harness: its opt-in install, choosing it for an Assistant
 * Session, and asserting on the tool calls a Hermes turn made. Composed over {@link AppDriver}.
 */
export class HermesDriver {
  /** A Hermes turn re-reads its config and may start the gateway before the model runs. */
  static readonly TURN_TIMEOUT = 15 * 60_000

  /** Hermes asks for a 64k window, beside which only the 4B fits a GPU under 16 GB. */
  private static readonly SMALL_GPU_MODEL: Record<HermesBackend['label'], string> = {
    'llamaCPP - GGUF': 'Qwen3.5-4B-Q4_K_M.gguf',
    OpenVINO: 'Qwen3.5-4B-int4-ov',
  }

  /** The default 9B loops on Hermes' long multi-step runs (int4 on OVMS above all); 3B active keeps this fast. */
  private static readonly LARGE_GPU_MODEL: Record<HermesBackend['label'], string> = {
    'llamaCPP - GGUF': 'Qwen3.6-35B-A3B-UD-Q3_K_XL.gguf',
    OpenVINO: 'Qwen3.6-35B-A3B-int4-ov',
  }

  /** The model the suite pins on this GPU, or null to keep the preset's default. */
  private static pinnedModel(backend: HermesBackend['label']): string | null {
    if (onSmallGpu()) return HermesDriver.SMALL_GPU_MODEL[backend]
    if (onLargeGpu()) return HermesDriver.LARGE_GPU_MODEL[backend]
    return null
  }

  readonly harness: HarnessSettingsPage

  constructor(
    private readonly app: AppDriver,
    private readonly page: Page,
  ) {
    this.harness = new HarnessSettingsPage(page)
  }

  /** Hermes is opt-in, so installAllBackends leaves it out; install it, or update it to its pin. */
  async ensureInstalled(): Promise<void> {
    await test.step('Ensure Hermes Agent is installed and up to date', async () => {
      await this.app.shell.openSetupWizard()
      await this.app.wizard.expectVisible()
      await this.app.wizard.disableBackend('Channels')
      expect(
        await this.app.wizard.isAvailable(HERMES_ROW),
        'Hermes Agent should be offered in the Setup Wizard on a developer build',
      ).toBe(true)
      await this.app.wizard.enable(HERMES_ROW)
      await this.app.wizard.installAndContinue()
      await this.app.shell.expectRunning()
      await this.app.shell.ensureSettingsClosed()

      await this.app.shell.openSetupWizard()
      await this.app.wizard.expectVisible()
      await this.app.wizard.disableBackend('Channels')
      if (await this.app.wizard.hasUpdateAvailable(HERMES_ROW)) {
        await this.app.wizard.updateToLatest(HERMES_ROW)
      }
      expect(await this.app.wizard.hasUpdateAvailable(HERMES_ROW)).toBe(false)
      await this.app.wizard.continueOut()
      await this.app.shell.expectRunning()
      await this.app.shell.ensureSettingsClosed()
    })
  }

  /**
   * Assistant on `backend` with exactly `capabilities` (Assistant's defaults when omitted),
   * optionally one MCP server, and the Hermes harness chosen. False when Assistant or the
   * backend is not offered here.
   */
  async prepareAssistant(opts: {
    backend: HermesBackend
    capabilities?: readonly AssistantCapability[]
    mcpServer?: string
    /** Runs with the Attributes tab shown, after the capabilities are set. */
    configure?: () => Promise<void>
  }): Promise<boolean> {
    if (!(await this.app.prepareAgentPreset(opts.backend.label))) return false
    const model = HermesDriver.pinnedModel(opts.backend.label)
    if (model) {
      await test.step(`Pin ${model} for this GPU at Hermes' context`, async () => {
        await this.app.settings.open('Inferencing')
        await this.app.settings.selectModel(model)
      })
    }
    return test.step('Choose the Hermes harness and the tools under test', async () => {
      await this.app.settings.open('Attributes')
      await this.harness.select('Hermes Agent')
      if (opts.capabilities) await this.app.assistant.enforceCapabilities(opts.capabilities)
      if (opts.mcpServer && !(await this.app.assistant.enableMcpServer(opts.mcpServer))) {
        await this.app.settings.close()
        return false
      }
      await opts.configure?.()
      await this.app.settings.close()
      return true
    })
  }

  /** Send one prompt and wait for the Hermes turn to finish cleanly, clearing download prompts. */
  async runTurn(prompt: string, timeout = HermesDriver.TURN_TIMEOUT): Promise<void> {
    await failOnRunawayModel(this.app.runAgentTurn(prompt, timeout))
    await this.app.main.assertNoGenerationError()
  }

  /** One turn that has to call `tools` (what → accepted tool names), each to completion. */
  async toolTurn(
    prompt: string,
    tools: Record<string, readonly string[]>,
    timeout = HermesDriver.TURN_TIMEOUT,
  ): Promise<void> {
    await test.step(`Hermes calls ${Object.keys(tools).join(', ')}`, async () => {
      await this.runTurn(prompt, timeout)
      await this.expectToolsCompleted(tools)
    })
  }

  /**
   * The last turn called each tool group at least once, and every such call completed. `scope`
   * is where the turn is shown: the open Session by default, or e.g. a Trial Run's log.
   */
  async expectToolsCompleted(
    groups: Record<string, readonly string[]>,
    scope: Page | Locator = this.page,
  ): Promise<void> {
    await this.app.main.openLastTurnDetails(scope)
    for (const [what, names] of Object.entries(groups)) {
      const cards = this.app.main.toolCallCards(names, scope)
      await expect(
        cards.first(),
        `Hermes should have called ${what} (${names.join(' / ')})`,
      ).toBeVisible()
      const completed = cards.filter({ has: this.page.getByText('Completed', { exact: true }) })
      if (
        !(await completed
          .first()
          .isVisible()
          .catch(() => false))
      ) {
        expect(
          await completed.count(),
          `Hermes' ${what} call should complete; it reported: ${await this.cardText(cards.first())}`,
        ).toBeGreaterThan(0)
      }
    }
  }

  /** A tool card's text, expanded so its input and output show. */
  private async cardText(card: Locator): Promise<string> {
    await card.getByText(/^Tool call - /).click()
    return (await card.innerText()).replace(/\s+/g, ' ').slice(0, 2_000)
  }

  /**
   * Open (or create) the saved Agent `name` with one Step, run its Settings Template on Hermes
   * with `backend`, and save it. False when the backend is not offered here.
   */
  async prepareLibraryAgent(opts: {
    name: string
    step: string
    backend: HermesBackend
  }): Promise<boolean> {
    const library = this.app.library
    await library.openOrCreateAgent(opts.name, opts.step)
    const ready =
      await test.step(`Run "${opts.name}" on Hermes with ${opts.backend.name}`, async () => {
        await library.showTab('Inferencing')
        const panel = library.tabPanel('Inferencing')
        const offered = await this.app.settings.availableBackends(panel)
        if (offered.length > 0 && !offered.includes(opts.backend.label)) return false
        if (offered.length > 0) await this.app.settings.selectBackend(opts.backend.label, panel)
        const model = HermesDriver.pinnedModel(opts.backend.label)
        if (model) await this.app.settings.selectModel(model, panel)
        await library.harness.select('Hermes Agent')
        return true
      })
    await library.save()
    return ready
  }

  /** Wait for the selected Agent's Trial Run to finish, clearing download prompts on the way. */
  async waitForTrialRun(timeout = HermesDriver.TURN_TIMEOUT): Promise<void> {
    const library = this.app.library
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      assertModelNotRunaway()
      if (await this.app.downloads.isOpen()) {
        const outcome = await this.app.downloads.resolve(deadline - Date.now())
        test.skip(outcome === 'blocked', 'A model this run needs is gated without HF access')
        continue
      }
      const running = await library.trialStopButton
        .or(library.trialRun.getByRole('region', { name: 'Downloading models' }))
        .first()
        .isVisible()
        .catch(() => false)
      if (!running) return
      await this.app.main.pause()
    }
    throw new Error(`The Trial Run did not finish within ${timeout}ms`)
  }

  /** The last turn's reply is on screen and rendered cleanly. */
  async expectReply(): Promise<string> {
    await this.app.main.waitForAssistantAnswer(MainPage.TEXT_TIMEOUT)
    await this.app.main.assertWellFormedResponse()
    const text = await this.app.main.lastAssistantText()
    expect(text, 'the Hermes turn should end in a text reply').not.toEqual('')
    return text
  }

  /** Workspace folder of the most recently active Session, i.e. the one this test drives. */
  async workspaceDir(): Promise<string> {
    const listed = await this.page.evaluate(() => window.electronAPI.sessions.list())
    expect(listed.success, 'sessions:list should answer').toBe(true)
    const sessions = (listed as { sessions: SessionSummary[] }).sessions
    const latest = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)[0]
    const folders = latest?.folderList
    const workspace = folders?.folders.find((folder) => folder.id === folders.workspaceId)
    expect(workspace, 'the open Session should have a Workspace folder').toBeTruthy()
    return workspace!.hostPath
  }
}
