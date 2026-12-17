import fs from 'fs'
import path from 'path'
import { type Locator, type Page, test, expect } from '@playwright/test'
import type { AppDriver } from '../appDriver'
import { LLAMACPP } from '../chatBackend'
import { onSmallGpu } from '../hardware'
import { HARNESS_CHAT_PRESET } from '@/lib/harnessChatPreset'
import { HYBRID_CLOUD_NAME } from '@/lib/cloudModeName'

// The exercises of the AI Playground 4.0 alpha Quick Start Guide (AIPG-Agent-Box-GettingStarted.pdf),
// driven the way the guide tells a user to. The guide targets an Intel Arc box; on a GPU known
// to be below 16 GB the same flows run on the models that fit there, so they still run at all.

/** A local chat model (by its picker label) with the window and token output it runs at. */
export type LocalInferencing = {
  kind: 'local'
  model: string
  contextSize: number
  maxTokens: number
}

/** A Hybrid Cloud model id, on a provider set up by `npm run e2e:hybrid:setup`; the provider sets the window. */
export type HybridInferencing = {
  kind: 'hybrid'
  /** The provider's name; the selected one when absent. */
  provider?: string
  model: string
  maxTokens: number
}

export type GuideInferencing = LocalInferencing | HybridInferencing

export type GuideProfile = {
  name: string
  /** Exercise 1's Session, on Hermes. */
  hermes: GuideInferencing
  /** Exercise 2's Agent. */
  agent: GuideInferencing
  imagePreset: string
  editPreset: string
}

/** Exercise 2's Agent. */
export const GUIDE_MODEL: LocalInferencing = {
  kind: 'local',
  model: 'Qwen3.6-35B-A3B · UD-Q3_K_XL',
  contextSize: 132_000,
  maxTokens: 16_000,
}

const AS_WRITTEN: GuideProfile = {
  name: 'as written in the guide',
  hermes: { ...GUIDE_MODEL, model: 'Qwen4-35B-A3B · UD-Q3_K_XL' },
  agent: GUIDE_MODEL,
  imagePreset: 'Pro 2 Image',
  editPreset: 'Edit by Prompt 2',
}

// Hermes needs a 64k window, beside which only the 4B fits under 16 GB (hermesDriver.ts).
const SMALL_GPU: GuideProfile = {
  name: 'small GPU',
  hermes: { kind: 'local', model: 'Qwen3.5-4B · Q4_K_M', contextSize: 65_536, maxTokens: 16_000 },
  agent: GUIDE_MODEL,
  imagePreset: 'Draft Image',
  editPreset: 'Dummy Edit (test)',
}

/** `E2E_HYBRID_MODEL` runs every guide LLM on Hybrid Cloud, so a run takes minutes, not hours. */
export function hybridInferencing(): HybridInferencing | undefined {
  const model = process.env.E2E_HYBRID_MODEL?.trim()
  if (!model) return undefined
  const provider = process.env.E2E_HYBRID_PROVIDER?.trim() || undefined
  return { kind: 'hybrid', provider, model, maxTokens: 16_000 }
}

export function guideProfile(): GuideProfile {
  const local = onSmallGpu() ? SMALL_GPU : AS_WRITTEN
  const hybrid = hybridInferencing()
  const profile: GuideProfile = hybrid
    ? {
        ...local,
        name: `${local.name}, LLM on ${HYBRID_CLOUD_NAME}`,
        hermes: hybrid,
        agent: hybrid,
      }
    : local
  test.info().annotations.push({
    type: 'guide-profile',
    description: `${profile.name}: ${profile.hermes.model} on Hermes, ${profile.imagePreset}, ${profile.editPreset}`,
  })
  return profile
}

/** Where the caller of the function asking was called from, read off the (source-mapped) stack. */
function callerLocation(): { file: string; line: number; column: number } | undefined {
  const frame = new Error().stack?.split('\n')[3]
  const match = frame?.match(/at (?:.*? \()?(.+?):(\d+):(\d+)\)?$/)
  return match ? { file: match[1], line: Number(match[2]), column: Number(match[3]) } : undefined
}

/**
 * A guide step, ending with a screenshot of every open window of the app, attached to the step,
 * whether it passed or not: a trace of an Electron app shows no UI. The step is located at its
 * line in the spec, not here, and is also a group in the Electron trace, which has no steps.
 */
export async function guideStep<T>(
  window: Page,
  title: string,
  body: () => Promise<T>,
): Promise<T> {
  const location = callerLocation()
  return test.step(
    title,
    async () => {
      const tracing = window.context().tracing
      const grouped = await tracing.group(title, { location }).then(
        () => true,
        () => false,
      )
      try {
        return await body()
      } finally {
        await screenshotEveryWindow(window, title)
        if (grouped) await tracing.groupEnd().catch(() => {})
      }
    },
    { location },
  )
}

async function screenshotEveryWindow(window: Page, title: string): Promise<void> {
  const open = window
    .context()
    .pages()
    .filter((page) => !page.isClosed())
  const info = test.info()
  const step = String(info.attachments.length).padStart(3, '0')
  for (const [index, page] of open.entries()) {
    // A file, not a body: the JSON report would inline every screenshot as base64.
    const file = info.outputPath(`step-${step}-window-${index + 1}.png`)
    const shot = await page.screenshot({ path: file }).catch(() => undefined)
    if (!shot) continue
    const name = open.length > 1 ? `${title} (window ${index + 1})` : title
    await info.attach(name, { path: file, contentType: 'image/png' })
    // attach copies it into attachments/
    fs.rmSync(file, { force: true })
  }
}

/** "Click New Session from Session Panel", and let its switch to Assistant land. */
export async function startGuideSession(app: AppDriver): Promise<void> {
  await app.shell.ensureSettingsClosed()
  await app.shell.startNewSession()
  await expect(app.main.assistantResponses).toHaveCount(0)
  await expect(app.main.activePresetIndicator(HARNESS_CHAT_PRESET)).toBeVisible({
    timeout: 30_000,
  })
}

/** The guide's Inferencing settings, as a step title. */
export function inferencingTitle(inferencing: GuideInferencing): string {
  if (inferencing.kind === 'hybrid') {
    const provider = inferencing.provider ? `${inferencing.provider}, ` : ''
    return `${HYBRID_CLOUD_NAME}, ${provider}${inferencing.model}, ${inferencing.maxTokens} output tokens`
  }
  return (
    `llama.cpp, ${inferencing.model}, Arc GPU, ${inferencing.contextSize} context, ` +
    `${inferencing.maxTokens} output tokens`
  )
}

/**
 * Select a Hybrid Cloud provider in the open Session's Inferencing tab, which selects it for the
 * whole app. An Agent's own Provider pick does not reach its model picker, which lists the
 * selected provider's models, so this comes before the Agent's Inferencing tab.
 */
export async function selectHybridProvider(app: AppDriver, provider: string): Promise<void> {
  await app.settings.open('Inferencing')
  await app.settings.selectBackend(HYBRID_CLOUD_NAME)
  await app.settings.selectProvider(provider)
  await app.settings.close()
}

/**
 * The guide's Inferencing tab: Llama.cpp, the model, the Arc GPU, its context and token output.
 * In the open Session's tab by default, or in `panel` (an Agent's, in the Agent Library). Returns
 * the context size the tab settled on, or undefined on Hybrid Cloud, whose provider sets it.
 */
export async function setGuideInferencing(
  app: AppDriver,
  inferencing: GuideInferencing,
  panel?: Locator,
): Promise<number | undefined> {
  if (inferencing.kind === 'hybrid') {
    await app.settings.selectBackend(HYBRID_CLOUD_NAME, panel)
    if (inferencing.provider) await app.settings.selectProvider(inferencing.provider, panel)
    await app.settings.selectCloudModel(inferencing.model, panel)
    await app.settings.setMaxTokens(inferencing.maxTokens, panel)
    return undefined
  }
  const offered = await app.settings.availableBackends(panel)
  if (offered.length > 0) {
    expect(offered, 'the guide runs on llama.cpp').toContain(LLAMACPP.label)
    await app.settings.selectBackend(LLAMACPP.label, panel)
  }
  await app.settings.selectModel(inferencing.model, panel)
  if (!(await app.settings.selectDeviceContaining('Arc', panel))) {
    test.info().annotations.push({ type: 'device', description: 'no Arc GPU; default device' })
  }
  expect(await app.settings.setContextSize(inferencing.contextSize, panel)).toBe(true)
  const context = await app.settings.contextSize(panel)
  test.info().annotations.push({ type: 'context-size', description: String(context) })
  await app.settings.setMaxTokens(inferencing.maxTokens, panel)
  return context
}

/** Every file under `dir` (recursively) whose extension is one of `extensions`. */
export function filesIn(dir: string, extensions: readonly string[]): string[] {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => extensions.includes(path.extname(file).toLowerCase()))
}
