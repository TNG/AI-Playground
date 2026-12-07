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
      description: 'The number of the image in the Images list of the page read last (i3 → 3).',
    },
    name: { type: 'string', description: 'Short file name without extension, e.g. "golf-gti".' },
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
    '   If no suitable image is listed or the save fails, take a screenshot with webScreenshot',
    '   and tell the user it is a picture of the page.',
    '6. Answer from what you read, and name the source URLs. If the content is to be kept, write',
    '   it into a file in the workspace.',
    'Never invent page content; if a page fails to load, say so and try another source.',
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
    ...(image.width > 0 && image.height > 0 ? [`${image.width}×${image.height}`] : []),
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

type ImageType = { ext: string; matches: (bytes: Buffer) => boolean }

const startsWith = (bytes: Buffer, magic: string, at = 0) =>
  bytes.subarray(at, at + magic.length).equals(Buffer.from(magic, 'latin1'))

const SVG_START = /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg[\s>]/i

function isAvif(bytes: Buffer): boolean {
  if (!startsWith(bytes, 'ftyp', 4)) return false
  const boxEnd = Math.min(bytes.readUInt32BE(0), bytes.length)
  for (let at = 8; at + 4 <= boxEnd; at += 4) {
    if (at === 12) continue
    if (startsWith(bytes, 'avif', at) || startsWith(bytes, 'avis', at)) return true
  }
  return false
}

const IMAGE_TYPES: ImageType[] = [
  { ext: 'jpg', matches: (bytes) => startsWith(bytes, '\xff\xd8\xff') },
  { ext: 'png', matches: (bytes) => startsWith(bytes, '\x89PNG\r\n\x1a\n') },
  { ext: 'gif', matches: (bytes) => startsWith(bytes, 'GIF87a') || startsWith(bytes, 'GIF89a') },
  { ext: 'webp', matches: (bytes) => startsWith(bytes, 'RIFF') && startsWith(bytes, 'WEBP', 8) },
  { ext: 'avif', matches: (bytes) => bytes.length >= 12 && isAvif(bytes) },
  {
    ext: 'svg',
    matches: (bytes) =>
      SVG_START.test(
        bytes
          .subarray(0, 4096)
          .toString('utf8')
          .replace(/^\uFEFF/, ''),
      ),
  },
]

const imageExtensionOf = (bytes: Buffer) => IMAGE_TYPES.find((type) => type.matches(bytes))?.ext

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
    return `Image i${number} is larger than 20 MB; nothing was saved.`
  }
  if (!imageExtensionOf(image.bytes)) {
    return (
      `Image i${number} is not an image file (the site sent ` +
      `${image.contentType || 'no content type'}); nothing was saved.`
    )
  }
  return undefined
}

async function savePageImage(
  host: CapabilityHost,
  toolCallId: string,
  params: unknown,
  signal: AbortSignal | undefined,
) {
  const { image, name } = (params ?? {}) as { image?: unknown; name?: unknown }
  const number = Number(image)
  const fail = (message: string) => textResult(`Error: ${message}`)
  let fetched
  try {
    fetched = await fetchPageImage(number, { maxBytes: MAX_IMAGE_BYTES, signal })
  } catch (error) {
    if (signal?.aborted) throw error
    return fail(error instanceof Error ? error.message : String(error))
  }
  if (fetched.kind === 'no-page') {
    return fail(`No page has been read yet. Read the page with ${WEB_FETCH_TOOL} first.`)
  }
  if (fetched.kind === 'unknown-image') {
    return fail(
      fetched.count === 0
        ? 'The page read last lists no images.'
        : `The page read last has no image i${number}; its Images list runs from i1 to ` +
            `i${fetched.count}.`,
    )
  }
  const refusal = refusalOf(number, fetched)
  if (refusal) return fail(refusal)

  const dir = path.join(host.workspaceDir, IMAGES_DIR)
  await fs.promises.mkdir(dir, { recursive: true })
  const fileName = await freeName(
    dir,
    `${slugOf(typeof name === 'string' ? name : '')}.${imageExtensionOf(fetched.bytes)}`,
  )
  await fs.promises.writeFile(path.join(dir, fileName), fetched.bytes, { flag: 'wx' })
  const relativePath = `${IMAGES_DIR}/${fileName}`
  return screenshotToolResult(host, toolCallId, {
    text:
      `Saved image i${number} to ${relativePath} (from the page ${fetched.pageUrl}). ` +
      'Reference it by that workspace path.',
    screenshotPath: relativePath,
  })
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
        'Saves one image from the page you fetched last (by its number in the Images list) into ' +
        'the workspace and returns its path and the page it came from. This is what a request ' +
        "for 'a screenshot of the car' or 'a picture of the movie' usually means: the actual " +
        'photo, not a picture of the page. You cannot see the image yourself — choose it by its ' +
        'label.',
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
