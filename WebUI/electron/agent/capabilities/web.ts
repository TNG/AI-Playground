import fs from 'node:fs'
import path from 'node:path'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import {
  fetchPageImage,
  interact,
  navigate,
  search,
  type FetchedPageImage,
  type WebBrowserInteraction,
  type WebPageImage,
  type WebPageSnapshot,
  type WebSearchResults,
} from '../../adapters/webBrowserManager.ts'
import { jsonSchemaParameters, textResult, type SkillSource } from '../piCustomTools.ts'
import { loadPi } from '../piRuntime.ts'
import { freeName } from '../../persist/fileOps.ts'
import { imageTypeOf } from '../imageBytes.ts'
import { screenshotToolResult } from './screenshotOutput.ts'
import type { AgentCapability, CapabilityHost } from './types.ts'

// ── web capability ───────────────────────────────────────────────────────────
//
// Search and read the public web through the same hidden browser window Chat's
// `searchWeb` / `browseWeb` use (adapters/webBrowserManager.ts). The `browser`
// tool of web-debug can open external pages too, but it is taught as a
// workspace debugger, so models did not reach for it to look something up.

export const WEB_SEARCH_TOOL = 'web_search'
export const WEB_FETCH_TOOL = 'web_fetch'
export const WEB_INTERACT_TOOL = 'web_interact'
export const WEB_SAVE_IMAGE_TOOL = 'web_save_image'

const MAX_LINKS = 40
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const IMAGES_DIR = 'images'
const MAX_SLUG_LENGTH = 60

const SEARCH_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    query: { type: 'string', description: 'What to search for.' },
    maxResults: { type: 'number', description: 'How many results to return (default 8).' },
  },
  required: ['query'],
}

const FETCH_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    url: { type: 'string', description: 'Full http(s) URL of the page to read.' },
  },
  required: ['url'],
}

const INTERACT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      enum: ['click', 'type', 'scroll', 'back'],
      description:
        'click: follow link `linkIndex` or click the element at `selector`; type: put `text` ' +
        'into the field at `selector` (set `submit` to press Enter); scroll: scroll down, or to ' +
        '`selector`; back: return to the previous page.',
    },
    linkIndex: { type: 'number', description: 'For click: the [number] of a listed link.' },
    selector: {
      type: 'string',
      description: 'A listed field selector, or any CSS selector, for click / type / scroll.',
    },
    text: { type: 'string', description: 'For type: the text to enter.' },
    submit: { type: 'boolean', description: 'For type: press Enter / submit the form after.' },
  },
  required: ['action'],
}

const SAVE_IMAGE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    image: {
      type: 'number',
      description: 'The number of the image in the Images list of its page (i3 → 3).',
    },
    name: { type: 'string', description: 'Short file name without extension, e.g. "golf-gti".' },
    page: {
      type: 'string',
      description:
        'The URL of a page read earlier, to save from its Images list without reading it ' +
        'again. Leave it out for the page read last.',
    },
  },
  required: ['image', 'name'],
}

const WEB_RESEARCH_SKILL: SkillSource = {
  name: 'web-research',
  description: 'Look things up on the public web: search, read the pages, cite the sources.',
  body: [
    'Use the web tools whenever the task needs current or external information (news,',
    'documentation, prices, anything after your training data):',
    `1. ${WEB_SEARCH_TOOL} {"query":"..."} — returns titles, URLs and snippets.`,
    `2. ${WEB_FETCH_TOOL} {"url":"https://..."} — returns the readable text of the page, its links`,
    '   and its main images. You may fetch a known address directly (e.g. a news front page)',
    '   without searching.',
    '3. Fetch the most relevant one to three pages; snippets alone are often outdated or cut off.',
    `4. ${WEB_INTERACT_TOOL} acts on the page fetched last: {"action":"click","linkIndex":3}`,
    '   follows a link, {"action":"type","selector":"...","text":"...","submit":true} fills a',
    '   listed field. It returns the page as it is afterwards.',
    '5. To keep a picture of a thing on a page (a car, a movie, a product), save it with',
    `   ${WEB_SAVE_IMAGE_TOOL} {"image":3,"name":"..."} and reference the path it returns.`,
    '   Save the image the page you already read lists, even a small one: a listed poster or',
    '   photo is what the user asked for. Look elsewhere for a larger version only when the',
    '   user asked for high resolution or a size. An image of a page read earlier is saved',
    '   with {"image":2,"name":"...","page":"<its URL>"}; do not read the page again for it.',
    '   If no suitable image is listed or the save fails, take a Website Screenshot with',
    '   webScreenshot when you have it and tell the user it is a picture of the page; otherwise',
    '   say no picture was available.',
    `6. ${WEB_INTERACT_TOOL} never acts on a page webScreenshot opened; that is a separate window.`,
    '7. Answer from what you read, and name the source URLs. If the content is to be kept, write',
    '   it into a file in the workspace.',
    'Never invent page content; if a page fails to load, say so and try another source.',
    'Every page you read fills your context. Finish the task with the first sources that answer',
    'it instead of searching for better ones the user did not ask for.',
  ].join('\n'),
}

export function formatSearchResults(results: WebSearchResults): string {
  if (results.results.length === 0) {
    return `No results for "${results.query}". Try other words, or fetch a known URL directly.`
  }
  const lines = [`Search results for "${results.query}":`]
  results.results.forEach((result, index) => {
    lines.push(`[${index + 1}] ${result.title} — ${result.url}`)
    if (result.snippet) lines.push(`    ${result.snippet}`)
  })
  return lines.join('\n')
}

export function formatPage(page: WebPageSnapshot): string {
  const lines = [
    `Title: ${page.title || '(untitled)'}`,
    `URL: ${page.url}`,
    '',
    page.text || '(no readable text on this page)',
  ]
  if (page.links.length > 0) {
    lines.push('', `Links (fetch one, or click it by number with ${WEB_INTERACT_TOOL}):`)
    for (const link of page.links.slice(0, MAX_LINKS)) {
      lines.push(`[${link.index}] ${link.text} — ${link.href}`)
    }
  }
  if (page.fields && page.fields.length > 0) {
    lines.push('', `Text fields (type into one with ${WEB_INTERACT_TOOL}):`)
    for (const field of page.fields) lines.push(`- ${field.selector} — ${field.label}`)
  }
  if (page.images && page.images.length > 0) {
    lines.push(
      '',
      `Images (save one into the workspace by its number with ${WEB_SAVE_IMAGE_TOOL}):`,
    )
    for (const image of page.images) lines.push(`[i${image.number}] ${imageLine(image)}`)
  }
  return lines.join('\n')
}

function imageLine(image: WebPageImage): string {
  const facts = [
    ...(image.width && image.height ? [`${image.width}×${image.height}`] : []),
    ...(image.preview ? ["the page's preview image"] : []),
  ]
  return `${image.label || '(no description)'} (${facts.join(', ')})`
}

async function failureText(job: () => Promise<string>): Promise<string> {
  try {
    return await job()
  } catch (error) {
    return `Error: ${error instanceof Error ? error.message : String(error)}`
  }
}

const SAVED_IMAGE_TYPES = new Set(['jpg', 'png', 'gif', 'webp', 'avif'])

const imageExtensionOf = (bytes: Buffer) => {
  const ext = imageTypeOf(bytes)?.ext
  return ext && SAVED_IMAGE_TYPES.has(ext) ? ext : undefined
}

function slugOf(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/^-+|-+$/g, '')
  return slug || 'image'
}

function refusalOf(number: number, image: FetchedPageImage): string | undefined {
  if (!image.ok) return `The site refused image i${number} (HTTP ${image.status}).`
  if (image.bytes.length > MAX_IMAGE_BYTES) {
    return `Image i${number} is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB; nothing was saved.`
  }
  if (!imageExtensionOf(image.bytes)) {
    return (
      `Image i${number} is not an image file (the site sent ` +
      `${image.contentType || 'no content type'}); nothing was saved.`
    )
  }
  return undefined
}

const pageList = (urls: string[]) => urls.map((url) => `- ${url}`).join('\n')

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

function imageNumberOf(image: unknown): number | undefined {
  const number = typeof image === 'string' && /^\s*\d+\s*$/.test(image) ? Number(image) : image
  return typeof number === 'number' && Number.isInteger(number) && number >= 1 ? number : undefined
}

async function writeNewFile(dir: string, baseName: string, bytes: Buffer): Promise<string> {
  for (;;) {
    const fileName = await freeName(dir, baseName)
    const target = path.join(dir, fileName)
    try {
      await fs.promises.writeFile(target, bytes, { flag: 'wx' })
      return fileName
    } catch (error) {
      // A parallel save took the name between freeName and the write.
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      await fs.promises.rm(target, { force: true })
      throw error
    }
  }
}

async function savePageImage(
  host: CapabilityHost,
  toolCallId: string,
  params: unknown,
  signal: AbortSignal | undefined,
) {
  const { image, name, page } = (params ?? {}) as {
    image?: unknown
    name?: unknown
    page?: unknown
  }
  const fail = (message: string) => textResult(`Error: ${message}`)
  const number = imageNumberOf(image)
  if (number === undefined) {
    return fail(
      'image must be the number of an image in the Images list: a whole number from 1 up (i3 → 3).',
    )
  }
  let fetched
  try {
    fetched = await fetchPageImage(number, {
      ...(typeof page === 'string' && page.trim() !== '' ? { page } : {}),
      maxBytes: MAX_IMAGE_BYTES,
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    return fail(errorText(error))
  }
  if (fetched.kind === 'no-page') {
    return fail(
      fetched.readPages.length === 0
        ? `No page has been read yet. Read the page with ${WEB_FETCH_TOOL} first.`
        : 'The last web action did not end on a readable page. Name the page to save from ' +
            `with page:\n${pageList(fetched.readPages)}`,
    )
  }
  if (fetched.kind === 'unknown-page') {
    return fail(
      fetched.readPages.length === 0
        ? `No page has been read yet. Read the page with ${WEB_FETCH_TOOL} first.`
        : `That page has not been read. Pages whose images can be saved:\n` +
            pageList(fetched.readPages),
    )
  }
  if (fetched.kind === 'unknown-image') {
    return fail(
      fetched.count === 0
        ? `The page ${fetched.pageUrl} lists no images.`
        : `The page ${fetched.pageUrl} has no image i${number}; its Images list runs from i1 ` +
            `to i${fetched.count}.`,
    )
  }
  const refusal = refusalOf(number, fetched)
  if (refusal) return fail(refusal)

  const dir = path.join(host.workspaceDir, IMAGES_DIR)
  let fileName
  try {
    await fs.promises.mkdir(dir, { recursive: true })
    fileName = await writeNewFile(
      dir,
      `${slugOf(typeof name === 'string' ? name : '')}.${imageExtensionOf(fetched.bytes)}`,
      fetched.bytes,
    )
  } catch (error) {
    return fail(`Could not save image i${number}: ${errorText(error)}`)
  }
  const relativePath = `${IMAGES_DIR}/${fileName}`
  const text =
    `Saved image i${number} to ${relativePath} (from the page ${fetched.pageUrl}). ` +
    'Reference it by that workspace path.'
  try {
    return await screenshotToolResult(host, toolCallId, { text, screenshotPath: relativePath })
  } catch {
    return textResult(text)
  }
}

async function buildWebTools(host: CapabilityHost): Promise<ToolDefinition[]> {
  const pi = await loadPi()
  return [
    pi.defineTool({
      name: WEB_SEARCH_TOOL,
      label: WEB_SEARCH_TOOL,
      description: 'Search the public web. Returns result titles, URLs and snippets.',
      parameters: jsonSchemaParameters(SEARCH_SCHEMA),
      execute: async (_toolCallId, params) => {
        const { query, maxResults } = params as { query: string; maxResults?: number }
        return textResult(
          await failureText(async () => formatSearchResults(await search(query, maxResults))),
        )
      },
    }) as ToolDefinition,
    pi.defineTool({
      name: WEB_FETCH_TOOL,
      label: WEB_FETCH_TOOL,
      description:
        'Open a public web page and return its readable text and links, with its main images ' +
        'listed by number.',
      parameters: jsonSchemaParameters(FETCH_SCHEMA),
      execute: async (_toolCallId, params) => {
        const { url } = params as { url: string }
        return textResult(await failureText(async () => formatPage(await navigate(url))))
      },
    }) as ToolDefinition,
    pi.defineTool({
      name: WEB_INTERACT_TOOL,
      label: WEB_INTERACT_TOOL,
      description:
        `Click, type or scroll on the page ${WEB_FETCH_TOOL} opened last, then return the page as ` +
        'it is afterwards, with its main images listed.',
      parameters: jsonSchemaParameters(INTERACT_SCHEMA),
      execute: async (_toolCallId, params) => {
        return textResult(
          await failureText(async () => formatPage(await interact(interactionOf(params)))),
        )
      },
    }) as ToolDefinition,
    pi.defineTool({
      name: WEB_SAVE_IMAGE_TOOL,
      label: WEB_SAVE_IMAGE_TOOL,
      description:
        'Saves one image from a page you read (by its number in the Images list; the page read ' +
        'last unless you name another with page) into the workspace and returns its path and ' +
        "the page it came from. This is what a request for 'a screenshot of the car' or 'a " +
        "picture of the movie' usually means: the actual photo, not a picture of the page. A " +
        'listed image is good enough unless the user asked for a higher resolution. You cannot ' +
        'see the image yourself — choose it by its label.',
      parameters: jsonSchemaParameters(SAVE_IMAGE_SCHEMA),
      execute: (toolCallId, params, signal) => savePageImage(host, toolCallId, params, signal),
    }) as ToolDefinition,
  ]
}

function interactionOf(params: unknown): WebBrowserInteraction {
  const { action, linkIndex, selector, text, submit } = params as Record<string, unknown>
  const target = typeof selector === 'string' && selector !== '' ? selector : undefined
  switch (action) {
    case 'click':
      return {
        action: 'click',
        ...(typeof linkIndex === 'number' ? { linkIndex } : {}),
        ...(target ? { selector: target } : {}),
      }
    case 'type':
      if (!target) throw new Error('type needs the selector of a field.')
      return {
        action: 'type',
        selector: target,
        text: typeof text === 'string' ? text : '',
        ...(submit === true ? { submit: true } : {}),
      }
    case 'scroll':
      return { action: 'scroll', ...(target ? { selector: target } : {}) }
    case 'back':
      return { action: 'back' }
    default:
      throw new Error(`Unknown action: ${String(action)}`)
  }
}

export const webCapability: AgentCapability = {
  id: 'web',
  label: 'Web access',
  summary:
    'Search the web, read public pages and click or type on them, e.g. to fetch current news ' +
    'or documentation.',
  skills: [WEB_RESEARCH_SKILL],
  buildTools: buildWebTools,
  requestable: true,
  lazyEligible: true,
}
