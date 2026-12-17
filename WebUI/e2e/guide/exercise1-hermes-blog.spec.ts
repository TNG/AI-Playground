import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { type ElectronApplication, type Page } from '@playwright/test'
import { test, expect } from '../fixtures'
import type { AppDriver } from '../appDriver'
import {
  captureOpenedPaths,
  captureOpenedUrls,
  expectDashboardChatLive,
  nextDashboardTurnEnd,
  openedPaths,
  openedUrls,
  sendDashboardPrompt,
} from '../hermesDashboard'
import {
  filesIn,
  guideProfile,
  inferencingTitle,
  setGuideInferencing,
  guideStep,
  startGuideSession,
} from './guideProfile'

// Exercise 1 of the Getting Started guide: Hermes builds a blog page from a prompt sent in AI
// Playground, then a prompt typed in the Hermes dashboard adds a title image made with the
// Session's one image preset. The page and the image are files in the Session's Workspace.

const BLOG_PROMPT =
  'Build a webpage in the style of modern tech blog that summarizes recent AI news from the ' +
  'last week. Make the entire page local with images and site sources'

// The guide's prompt never asks for the image to go into the page, yet its review expects it at
// the top of the blog, and Hermes only generates it; the last sentence is the test's, not the PDF's.
const titleImagePrompt = (preset: string) =>
  "Read over this blog post and I'd like to create a visually impactful title image for it " +
  'that reflects the information and news happening in AI. Think as a designer and imagine ' +
  'what would be a visually impactful image for this post. Write out a details description ' +
  `for the image. Then use ${preset} to generate this at 16:9 ratio. ` +
  'Then add it as the title image at the top of the blog page.'

/** Hermes refuses a smaller window (HERMES_MIN_CONTEXT). */
const HERMES_MIN_CONTEXT = 65_536
const DASHBOARD_START = 5 * 60_000
const CHAT_LIVE = 90_000
const BLOG_TIMEOUT = 60 * 60_000
const TITLE_IMAGE_TIMEOUT = 45 * 60_000
const MIRROR_TIMEOUT = 5 * 60_000
const AFTER_TURN_GRACE = 30_000

const HTML = ['.html', '.htm']
const IMAGES = ['.png', '.jpg', '.jpeg', '.webp']

/** Click "Open Hermes" and load the dashboard's chat at the URL it opened. */
async function openHermes(app: AppDriver, electronApp: ElectronApplication): Promise<Page> {
  const opened = (await openedUrls(electronApp)).length
  await app.settings.open('Attributes')
  await app.hermes.harness.openDashboardButton.click()
  await expect(app.hermes.harness.openDashboardButton).toBeEnabled({ timeout: DASHBOARD_START })
  await expect.poll(async () => (await openedUrls(electronApp)).length).toBe(opened + 1)
  const url = (await openedUrls(electronApp))[opened]
  return expectDashboardChatLive(electronApp, url, CHAT_LIVE)
}

const newestFirst = (files: string[]) =>
  files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)

/**
 * The blog page: the Workspace's `index.html`, else its newest top-level HTML file, else the
 * newest anywhere. Hermes leaves scratch pages in subfolders, e.g. to test image paths.
 */
function blogPage(workspace: string): string | undefined {
  const pages = filesIn(workspace, HTML)
  const topLevel = pages.filter((page) => path.dirname(page) === workspace)
  return (
    topLevel.find((page) => path.basename(page).toLowerCase() === 'index.html') ??
    newestFirst(topLevel)[0] ??
    newestFirst(pages)[0]
  )
}

/** Each image in the Workspace by canonical path, with its modification time. */
function imageStamps(workspace: string): Map<string, number> {
  return new Map(
    filesIn(workspace, IMAGES).map((file) => [canonical(file)!, fs.statSync(file).mtimeMs]),
  )
}

/** Images added since `before`, or rewritten in place: Hermes may overwrite an existing one. */
function newImages(workspace: string, before: Map<string, number>): string[] {
  return [...imageStamps(workspace)]
    .filter(([file, mtime]) => before.get(file) !== mtime)
    .map(([file]) => file)
}

/** The `src` of every `<img>` in `html`. */
function imageSources(html: string): string[] {
  return [...html.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)].map((match) => match[1])
}

/** Every CSS `url(...)` in `text`, e.g. a `background-image`. */
function cssUrls(text: string): string[] {
  return [...text.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi)].map((match) => match[2])
}

/** A reference as a file path: `file:` URLs converted, other URLs dropped, paths resolved. */
function referencedFile(dir: string, ref: string): string | undefined {
  if (/^file:/i.test(ref)) {
    try {
      return fileURLToPath(ref)
    } catch {
      return undefined
    }
  }
  // Two letters at least, so a Windows drive path is not taken for a URL scheme.
  if (/^([a-z][a-z\d+.-]+:|\/\/)/i.test(ref)) return undefined
  return path.resolve(dir, decodeURI(ref.split(/[?#]/)[0]))
}

/**
 * The page's links to its sources: a web page, or a copy saved beside it, since the guide asks
 * for "site sources" to be local too. Anchors, stylesheets and images are not sources.
 */
function citedSources(page: string): string[] {
  const dir = path.dirname(page)
  const html = fs.readFileSync(page, 'utf8')
  return [...html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi)]
    .map((match) => match[1])
    .filter((href) => {
      if (/^https?:/i.test(href)) return true
      if (href.startsWith('#')) return false
      const file = referencedFile(dir, href)
      if (!file || ['.css', ...IMAGES].includes(path.extname(file).toLowerCase())) return false
      return fs.existsSync(file)
    })
}

/** The canonical path of an existing file, so two spellings of one file compare equal. */
function canonical(file: string): string | undefined {
  return fs.existsSync(file) ? fs.realpathSync.native(file) : undefined
}

/** The files a page displays as images: `<img>` and CSS, inline or in a linked stylesheet. */
function displayedImageFiles(page: string): string[] {
  const dir = path.dirname(page)
  const html = fs.readFileSync(page, 'utf8')
  const refs = [...imageSources(html), ...cssUrls(html)].map((ref) => referencedFile(dir, ref))
  const sheets = html.matchAll(/<link\b[^>]*\bhref\s*=\s*["']([^"'?#]+\.css)(?:[?#][^"']*)?["']/gi)
  for (const [, href] of sheets) {
    const sheet = referencedFile(dir, href)
    if (!sheet || !fs.existsSync(sheet)) continue
    const css = fs.readFileSync(sheet, 'utf8')
    refs.push(...cssUrls(css).map((ref) => referencedFile(path.dirname(sheet), ref)))
  }
  return refs.filter((file): file is string => file !== undefined)
}

/**
 * Copy the Workspace into the test's output, since global teardown deletes it, and describe how
 * the page refers to images: Hermes may use CSS, a `file://` URL or a path outside the Workspace.
 */
async function keepWorkspaceEvidence(
  workspace: string,
  imagesBefore?: Map<string, number>,
): Promise<string> {
  const kept = test.info().outputPath('workspace')
  fs.cpSync(workspace, kept, { recursive: true })
  const page = blogPage(workspace)
  const html = page ? fs.readFileSync(page, 'utf8') : ''
  const references = [
    ...html.matchAll(/<img\b[^>]*>|url\(\s*["']?[^"')]+["']?\s*\)|\.(png|jpe?g|webp)\b[^"'\s)]*/gi),
  ].map((match) => match[0].slice(0, 200))
  const added = imagesBefore ? newImages(workspace, imagesBefore) : undefined
  return [
    `Workspace copied to ${kept}`,
    `Blog page: ${page ?? '(none)'}`,
    `Image references in it:\n  ${references.join('\n  ') || '(none)'}`,
    ...(added ? [`New images in the Workspace:\n  ${added.join('\n  ') || '(none)'}`] : []),
  ].join('\n')
}

test.describe('Getting Started — Exercise 1: AI blog post via Hermes', { tag: '@guide' }, () => {
  test('Hermes builds a local blog page, then titles it with an image asked for in its dashboard', async ({
    app,
    window,
    electronApp,
  }) => {
    test.setTimeout(150 * 60_000)
    const profile = guideProfile()
    const image = profile.imagePreset

    await guideStep(window, 'Setup: install the backends and Hermes Agent', async () => {
      await app.installAllBackends()
      await app.hermes.ensureInstalled()
      await captureOpenedUrls(electronApp)
      await captureOpenedPaths(electronApp)
    })

    await guideStep(window, '1a. Click New Session in the Session Panel', () =>
      startGuideSession(app),
    )

    await guideStep(
      window,
      `1b-i. Inferencing tab: ${inferencingTitle(profile.hermes)}`,
      async () => {
        await app.resetPresetDefaults()
        const context = await setGuideInferencing(app, profile.hermes)
        if (context !== undefined) {
          expect(context, 'Hermes needs a 64k window').toBeGreaterThanOrEqual(HERMES_MIN_CONTEXT)
        }
      },
    )

    await guideStep(
      window,
      `1b-ii-1. Attributes tab: turn off every Media Tool but ${image}`,
      async () => {
        await app.settings.open('Attributes')
        expect(await app.tools.useOnlyWorkflows([image])).toBe(true)
      },
    )

    await guideStep(window, '1b-ii-2. Attributes tab: select Hermes as the Harness', () =>
      app.hermes.harness.select('Hermes Agent'),
    )

    await guideStep(window, '1b-ii-2/3. Click Open Hermes: its window opens on Chat', async () => {
      const dashboard = await openHermes(app, electronApp)
      await dashboard.close()
    })

    await guideStep(
      window,
      '1c/1e. Viewport: prompt the tech blog page and wait until it is done',
      async () => {
        await app.settings.close()
        await app.hermes.runTurn(BLOG_PROMPT, BLOG_TIMEOUT)
      },
    )

    const workspace = fs.realpathSync(await app.hermes.workspaceDir())

    await guideStep(
      window,
      '1f. Review: the Workspace folder from the Prompt Toolbar holds a local webpage',
      async () => {
        const errorsBefore = test.info().errors.length
        const keepEvidence = async () =>
          test.info().annotations.push({
            type: 'workspace',
            description: await keepWorkspaceEvidence(workspace),
          })
        try {
          await app.main.openWorkspaceFolder()
          await expect.poll(async () => (await openedPaths(electronApp)).length).toBeGreaterThan(0)
          const opened = (await openedPaths(electronApp)).at(-1)!
          expect(fs.realpathSync(opened), 'the toolbar should open the Workspace').toBe(workspace)

          const page = blogPage(workspace) ?? ''
          expect(page, `Hermes should have written a webpage into ${workspace}`).not.toBe('')
          const html = fs.readFileSync(page, 'utf8')
          expect
            .soft(citedSources(page), 'the page should cite its sources, online or saved locally')
            .not.toEqual([])
          for (const src of imageSources(html).filter((s) => !s.startsWith('data:'))) {
            expect.soft(src, 'the page should be entirely local').not.toMatch(/^(https?:)?\/\//i)
          }
        } catch (error) {
          await keepEvidence()
          throw error
        }
        // A soft failure does not throw, but the Workspace it found wanting is evidence too.
        if (test.info().errors.length > errorsBefore) await keepEvidence()
      },
    )

    const imagesBefore = imageStamps(workspace)
    const shownBefore = await app.main.generatedImages.count()
    let dashboard: Page | undefined
    try {
      const turnEnd = await guideStep(
        window,
        `2a. Hermes: prompt a 16:9 title image made with ${image}`,
        async () => {
          dashboard = await openHermes(app, electronApp)
          expect(dashboard.url(), 'Open Hermes should load the current Session').toContain(
            'resume=',
          )
          const turnEnd = nextDashboardTurnEnd(electronApp, TITLE_IMAGE_TIMEOUT)
          turnEnd.catch(() => {})
          await sendDashboardPrompt(dashboard, titleImagePrompt(image))
          return turnEnd
        },
      )

      await guideStep(window, '2b. Wait: the Hermes turn finishes', async () => {
        const end = await turnEnd
        expect(end.outcome, 'the dashboard turn should complete').toBe('completed')
      })

      await guideStep(
        window,
        '2c. Review: the webpage in the Workspace shows the new title image',
        async () => {
          // Only an image generated inside the Workspace during this turn counts.
          const hasNewTitleImage = () => {
            const titled = blogPage(workspace)
            if (!titled) return false
            const generated = new Set(newImages(workspace, imagesBefore))
            return displayedImageFiles(titled).some((file) =>
              generated.has(canonical(file) ?? file),
            )
          }
          try {
            await expect
              .poll(hasNewTitleImage, { timeout: AFTER_TURN_GRACE, intervals: [5_000] })
              .toBe(true)
          } catch {
            throw new Error(
              'the blog page should show a newly generated title image\n' +
                (await keepWorkspaceEvidence(workspace, imagesBefore)),
            )
          }
        },
      )
    } finally {
      await dashboard?.close()
    }

    await guideStep(
      window,
      '2b. AI Playground shows the image the Hermes turn generated',
      async () => {
        await app.settings.close()
        await expect
          .poll(() => app.main.generatedImages.count(), {
            message: 'the dashboard turn should show its image in AI Playground too',
            timeout: MIRROR_TIMEOUT,
          })
          .toBeGreaterThan(shownBefore)
      },
    )
  })
})
