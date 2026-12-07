import net from 'node:net'
import { BrowserWindow, session } from 'electron'
import { appLoggerInstance } from '../observability/logger'
import { typedSend } from '../kernel/typedIpc'

const appLogger = appLoggerInstance

// A single, reusable browser window the chat LLM drives via the `webBrowser:*`
// IPC channels. It is hidden by default (the model browses in the background)
// and can be revealed on demand from the renderer. The window uses an isolated,
// sandboxed session so its cookies/storage never mix with the AI Playground app.

export type WebPageLink = {
  index: number
  text: string
  href: string
}

export type WebPageSnapshot = {
  title: string
  url: string
  text: string
  links: WebPageLink[]
  /** Text fields on the page, each with a selector the `type` interaction takes. */
  fields?: WebPageField[]
  images?: WebPageImage[]
}

export type WebPageField = { selector: string; label: string }

export type WebPageImage = {
  number: number
  src: string
  label: string
  width?: number
  height?: number
  preview?: true
}

export type FetchedPageImage = {
  kind: 'fetched'
  ok: boolean
  status: number
  contentType: string
  bytes: Buffer
  src: string
  pageUrl: string
}

export type PageImageFetch =
  | { kind: 'no-page'; readPages: string[] }
  | { kind: 'unknown-page'; readPages: string[] }
  | { kind: 'unknown-image'; count: number; pageUrl: string }
  | FetchedPageImage

export type PageImageFetchOptions = {
  /** A page read earlier, by its URL; the page read last when absent. */
  page?: string
  /** Reading stops one byte past this, so the caller can tell the file was larger. */
  maxBytes: number
  signal?: AbortSignal
}

export type WebBrowserState = {
  isOpen: boolean
  isVisible: boolean
  currentUrl: string
  title: string
}

export type WebBrowserInteraction =
  | { action: 'click'; linkIndex?: number; selector?: string }
  | { action: 'scroll'; selector?: string }
  | { action: 'type'; selector: string; text: string; submit?: boolean }
  | { action: 'back' }

export type WebSearchResult = {
  title: string
  url: string
  snippet: string
}

export type WebSearchResults = {
  query: string
  results: WebSearchResult[]
}

const PARTITION = 'persist:webbrowser'
// A plain Chrome UA so sites don't serve degraded markup to "Electron".
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const NAV_TIMEOUT_MS = 30_000
const CLICK_NAV_TIMEOUT_MS = 6_000
const MAX_TEXT_LENGTH = 8_000
const MAX_LINKS = 50
const MAX_FIELDS = 20
const MAX_IMAGES = 8
const MIN_IMAGE_SIDE = 150
const DEFAULT_MAX_SEARCH_RESULTS = 8
const MAX_SEARCH_RESULT_TITLE = 300
const MAX_SEARCH_RESULT_SNIPPET = 500

// Collects the page's visible text, links, text fields and main images. Kept in
// sync with the click handler so a `linkIndex` returned by `readPage` resolves
// to the same anchor when interacting.
const READ_SCRIPT = `(() => {
  const text = document.body && document.body.innerText ? document.body.innerText : ''
  const anchors = Array.from(document.querySelectorAll('a[href]'))
  const links = []
  for (const a of anchors) {
    const href = a.href
    if (!href || !/^https?:/i.test(href)) continue
    const t = (a.innerText || a.textContent || '').trim().replace(/\\s+/g, ' ')
    if (!t) continue
    links.push({ text: t.slice(0, 200), href })
    if (links.length >= ${MAX_LINKS}) break
  }
  const fields = []
  const inputs = document.querySelectorAll(
    'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea, [contenteditable=true]',
  )
  for (const el of inputs) {
    if (!el.getClientRects().length || el.disabled || el.readOnly) continue
    // Tagged so the field can be named back without guessing a selector.
    el.setAttribute('data-aipg-field', String(fields.length))
    const label = (el.labels && el.labels[0] && el.labels[0].innerText) ||
      el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.name || el.type || 'text'
    fields.push({ selector: '[data-aipg-field="' + fields.length + '"]', label: String(label).trim().slice(0, 100) })
    if (fields.length >= ${MAX_FIELDS}) break
  }
  const images = []
  const absolute = (value) => {
    const raw = String(value || '').trim()
    if (!raw) return ''
    try {
      const url = new URL(raw, location.href).href
      return /^https?:/i.test(url) ? url : ''
    } catch {
      return ''
    }
  }
  const clean = (value) => String(value || '').trim().replace(/\\s+/g, ' ').slice(0, 200)
  const addImage = (image) => {
    const same = images.find((other) => other.src === image.src)
    if (!same) return images.length < ${MAX_IMAGES} && images.push(image)
    if (!same.label) same.label = image.label
    if (!same.width) Object.assign(same, { width: image.width, height: image.height })
  }
  const meta = (property) => {
    const el = document.querySelector('meta[property="' + property + '"]')
    return el ? el.getAttribute('content') : ''
  }
  const preview = absolute(meta('og:image'))
  if (preview) images.push({ src: preview, label: clean(meta('og:image:alt')), preview: true })
  const bestSource = (img) => {
    const chosen = img.currentSrc || img.src
    const candidates = String(img.getAttribute('srcset') || '').split(/,\\s+/).map((part) => {
      const [url, descriptor = '1x'] = part.trim().split(/\\s+/)
      return { url: absolute(url), unit: descriptor.slice(-1), size: parseFloat(descriptor) || 0 }
    }).filter((c) => c.url && (c.unit === 'w' || c.unit === 'x'))
    if (!candidates.length) return absolute(chosen)
    const largest = candidates.reduce((a, b) => (b.size > a.size ? b : a))
    const current = candidates.find((c) => c.url === absolute(chosen))
    const currentSize = current ? current.size : largest.unit === 'w' ? img.naturalWidth || 0 : 1
    return absolute(largest.size > currentSize ? largest.url : chosen)
  }
  for (const img of document.querySelectorAll('img')) {
    if (!img.getClientRects().length) continue
    const rect = img.getBoundingClientRect()
    if (rect.width < ${MIN_IMAGE_SIDE} || rect.height < ${MIN_IMAGE_SIDE}) continue
    const src = bestSource(img)
    if (!src) continue
    const figure = img.closest('figure')
    const caption = figure && figure.querySelector('figcaption')
    const label = clean(img.alt) || clean(img.getAttribute('aria-label')) ||
      clean(img.getAttribute('title')) || clean(caption && caption.innerText)
    addImage({ src, label, width: Math.round(rect.width), height: Math.round(rect.height) })
  }
  return { title: document.title, url: location.href, text, links, fields, images }
})()`

let browserWin: BrowserWindow | null = null
let mainWin: BrowserWindow | null = null
let currentUrl = ''
let currentTitle = ''
type ReadPage = { url: string; images: WebPageImage[] }
let lastPage: ReadPage | null = null
// Kept so an image of an earlier page can be saved without reading that page again.
const readPages: ReadPage[] = []
const MAX_READ_PAGES = 20
// Set during app shutdown / main-window close so the window actually closes
// instead of merely hiding (see the `close` handler below).
let forceClose = false
// One hidden window cannot navigate twice. Chat tools and the web capability
// share it, and a cloud chat turn is outside the Turn Queue, so the lock lives
// here rather than in one caller.
let browserChain: Promise<unknown> = Promise.resolve()

function withBrowserLock<T>(job: () => Promise<T>): Promise<T> {
  const next = browserChain.then(job, job)
  browserChain = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

export function setWebBrowserMainWindow(win: BrowserWindow): void {
  mainWin = win
}

export function getState(): WebBrowserState {
  const open = !!(browserWin && !browserWin.isDestroyed())
  return {
    isOpen: open,
    isVisible: open ? browserWin!.isVisible() : false,
    currentUrl,
    title: currentTitle,
  }
}

function emitState(): void {
  if (mainWin && !mainWin.isDestroyed()) {
    typedSend(mainWin.webContents, 'webBrowser:stateChanged', getState())
  }
}

function normalizeUrl(url: string): string {
  const trimmed = (url ?? '').trim()
  if (!trimmed) throw new Error('No URL provided')
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  const parsed = new URL(withScheme)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL scheme: ${parsed.protocol}`)
  }
  return parsed.toString()
}

// Chat text and RAG can steer this hidden window, and Electron grants a session
// that has no handler, including media, which the main window allows for the mic.
function lockDownBrowserSession(): void {
  const ses = session.fromPartition(PARTITION)
  ses.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false)
  })
  ses.setPermissionCheckHandler(() => false)
  ses.setDevicePermissionHandler(() => false)
  ses.setDisplayMediaRequestHandler((_request, callback) => {
    callback({})
  })
}

function ensureWindow(): BrowserWindow {
  lockDownBrowserSession()
  if (browserWin && !browserWin.isDestroyed()) return browserWin

  browserWin = new BrowserWindow({
    title: 'AI Playground — Web Browser',
    show: false,
    width: 1280,
    height: 900,
    autoHideMenuBar: true,
    parent: mainWin ?? undefined,
    webPreferences: {
      partition: PARTITION,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Keep rendering/JS running while hidden so background browsing works.
      backgroundThrottling: false,
      devTools: false,
    },
  })

  const wc = browserWin.webContents
  browserWin.setMenu(null)
  wc.setUserAgent(USER_AGENT)

  // Never spawn extra windows; keep everything in this single tab.
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))

  // Restrict navigation to http(s).
  wc.on('will-navigate', (event, url) => {
    if (!/^https?:\/\//i.test(url)) {
      event.preventDefault()
      appLogger.warn(`Blocked navigation to non-http(s) URL: ${url}`, 'web-browser')
    }
  })

  wc.on('page-title-updated', (_event, title) => {
    currentTitle = title
    emitState()
  })

  browserWin.on('show', emitState)
  browserWin.on('hide', emitState)

  // The user closing the window only hides it — background browsing continues.
  // During app shutdown `forceClose` is set so it can actually close.
  browserWin.on('close', (event) => {
    if (forceClose) return
    event.preventDefault()
    browserWin?.hide()
    emitState()
  })

  browserWin.on('closed', () => {
    browserWin = null
    currentUrl = ''
    currentTitle = ''
    forgetPages()
    emitState()
  })

  return browserWin
}

function loadUrl(win: BrowserWindow, url: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const wc = win.webContents

    const cleanup = () => {
      clearTimeout(timer)
      wc.off('did-finish-load', onFinish)
      wc.off('did-fail-load', onFail)
    }
    const onFinish = () => {
      cleanup()
      resolve()
    }
    const onFail = (
      _event: Electron.Event,
      errorCode: number,
      errorDescription: string,
      _validatedURL: string,
      isMainFrame: boolean,
    ) => {
      // ERR_ABORTED (-3) fires on redirects / superseded loads; ignore it.
      if (!isMainFrame || errorCode === -3) return
      cleanup()
      reject(new Error(`Failed to load ${url}: ${errorDescription} (${errorCode})`))
    }
    // Resolve on timeout rather than reject so the model can still read whatever
    // content managed to load within the window.
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, NAV_TIMEOUT_MS)

    wc.once('did-finish-load', onFinish)
    wc.on('did-fail-load', onFail)
    wc.loadURL(url).catch((err) => {
      cleanup()
      reject(err instanceof Error ? err : new Error(String(err)))
    })
  })
}

// Waits for a navigation triggered by an interaction (e.g. a click), but
// resolves after a short timeout for SPA / in-page updates that never fire a
// full load.
function waitForPossibleNavigation(win: BrowserWindow, ms = CLICK_NAV_TIMEOUT_MS): Promise<void> {
  return new Promise<void>((resolve) => {
    const wc = win.webContents
    const finish = () => {
      clearTimeout(timer)
      wc.off('did-finish-load', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    wc.once('did-finish-load', finish)
  })
}

async function readPageNow(): Promise<WebPageSnapshot> {
  const win = ensureWindow()
  const raw = (await win.webContents.executeJavaScript(READ_SCRIPT, true)) as {
    title?: string
    url?: string
    text?: string
    links?: { text: string; href: string }[]
    fields?: WebPageField[]
    images?: Omit<WebPageImage, 'number'>[]
  }
  currentUrl = raw.url ?? currentUrl
  currentTitle = raw.title ?? currentTitle
  const links: WebPageLink[] = (raw.links ?? []).map((l, index) => ({
    index,
    text: l.text,
    href: l.href,
  }))
  const images: WebPageImage[] = (raw.images ?? []).map((image, i) => ({ ...image, number: i + 1 }))
  const text = String(raw.text ?? '').slice(0, MAX_TEXT_LENGTH)
  rememberPage({ url: currentUrl, images })
  emitState()
  return { title: currentTitle, url: currentUrl, text, links, fields: raw.fields ?? [], images }
}

const pageKey = (url: string) => {
  try {
    const parsed = new URL(normalizeUrl(url))
    parsed.hash = ''
    return parsed.toString().replace(/\/$/, '')
  } catch {
    return url.trim()
  }
}

function rememberPage(page: ReadPage): void {
  lastPage = page
  const key = pageKey(page.url)
  const earlier = readPages.findIndex((candidate) => pageKey(candidate.url) === key)
  if (earlier !== -1) readPages.splice(earlier, 1)
  if (page.images.length === 0) return
  readPages.push(page)
  if (readPages.length > MAX_READ_PAGES) readPages.shift()
}

function forgetPages(): void {
  lastPage = null
  readPages.length = 0
}

async function navigateNow(url: string): Promise<WebPageSnapshot> {
  lastPage = null
  const normalized = normalizeUrl(url)
  const win = ensureWindow()
  appLogger.info(`Navigating web browser to ${normalized}`, 'web-browser')
  await loadUrl(win, normalized)
  currentUrl = win.webContents.getURL()
  currentTitle = win.webContents.getTitle()
  emitState()
  return await readPageNow()
}

// Parses DuckDuckGo's HTML results page into clean {title, url, snippet}. The
// result links are redirect URLs (`//duckduckgo.com/l/?uddg=<real url>`), so we
// decode the `uddg` param back to the real target. Ad rows are skipped.
function buildSearchScript(maxResults: number): string {
  return `(() => {
    const out = []
    const nodes = document.querySelectorAll('.result, .web-result, .results_links')
    for (const node of nodes) {
      if (node.classList && node.classList.contains('result--ad')) continue
      const a = node.querySelector('a.result__a') || node.querySelector('h2 a') || node.querySelector('a.result__url')
      if (!a) continue
      let href = a.href
      try {
        const u = new URL(href, location.href)
        const uddg = u.searchParams.get('uddg')
        if (uddg) href = uddg
      } catch (e) {}
      if (!/^https?:/i.test(href)) continue
      const title = (a.innerText || a.textContent || '').trim().replace(/\\s+/g, ' ')
      if (!title) continue
      const snippetEl = node.querySelector('.result__snippet, .result-snippet')
      const snippet = snippetEl ? (snippetEl.innerText || snippetEl.textContent || '').trim().replace(/\\s+/g, ' ') : ''
      out.push({
        title: title.slice(0, ${MAX_SEARCH_RESULT_TITLE}),
        url: href,
        snippet: snippet.slice(0, ${MAX_SEARCH_RESULT_SNIPPET}),
      })
      if (out.length >= ${maxResults}) break
    }
    return out
  })()`
}

async function searchNow(
  query: string,
  maxResults: number = DEFAULT_MAX_SEARCH_RESULTS,
): Promise<WebSearchResults> {
  const trimmed = (query ?? '').trim()
  if (!trimmed) throw new Error('No search query provided')
  const limit = Math.max(1, Math.min(maxResults || DEFAULT_MAX_SEARCH_RESULTS, MAX_LINKS))
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(trimmed)}`
  const win = ensureWindow()
  appLogger.info(`Searching web for: ${trimmed}`, 'web-browser')
  await loadUrl(win, url)
  currentUrl = win.webContents.getURL()
  currentTitle = win.webContents.getTitle()
  const results = (await win.webContents.executeJavaScript(
    buildSearchScript(limit),
    true,
  )) as WebSearchResult[]
  emitState()
  return { query: trimmed, results: results ?? [] }
}

async function interactNow(interaction: WebBrowserInteraction): Promise<WebPageSnapshot> {
  const before = lastPage
  lastPage = null
  // Nothing was done to the page, so its image numbers still hold.
  const untouched = (message: string) => {
    lastPage = before
    return new Error(message)
  }
  const win = ensureWindow()
  const wc = win.webContents

  switch (interaction.action) {
    case 'back': {
      if (wc.navigationHistory.canGoBack()) {
        wc.navigationHistory.goBack()
        await waitForPossibleNavigation(win)
      }
      break
    }
    case 'scroll': {
      const selector = interaction.selector
      const script = selector
        ? `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (el) el.scrollIntoView({ block: 'center' }); return true })()`
        : `(() => { window.scrollBy(0, window.innerHeight); return true })()`
      await wc.executeJavaScript(script, true)
      break
    }
    case 'type': {
      // The native value setter, so frameworks that track their own input state see the change.
      const typed = (await wc.executeJavaScript(
        `(() => {
          const el = document.querySelector(${JSON.stringify(interaction.selector)})
          if (!el) return false
          el.focus()
          const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
          if (setter && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) setter.call(el, ${JSON.stringify(interaction.text)})
          else if (el.isContentEditable) el.textContent = ${JSON.stringify(interaction.text)}
          else return false
          el.dispatchEvent(new Event('input', { bubbles: true }))
          el.dispatchEvent(new Event('change', { bubbles: true }))
          if (${interaction.submit === true}) {
            const keys = { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }
            el.dispatchEvent(new KeyboardEvent('keydown', keys))
            el.dispatchEvent(new KeyboardEvent('keyup', keys))
            if (el.form) el.form.requestSubmit()
          }
          return true
        })()`,
        true,
      )) as boolean
      if (!typed) {
        throw untouched(`No text field matched selector: ${interaction.selector}`)
      }
      if (interaction.submit) await waitForPossibleNavigation(win)
      break
    }
    case 'click': {
      if (interaction.selector) {
        const clicked = (await wc.executeJavaScript(
          `(() => { const el = document.querySelector(${JSON.stringify(interaction.selector)}); if (!el) return false; el.click(); return true })()`,
          true,
        )) as boolean
        if (!clicked) {
          throw untouched(`No element matched selector: ${interaction.selector}`)
        }
        await waitForPossibleNavigation(win)
      } else if (typeof interaction.linkIndex === 'number') {
        // Resolve the same filtered anchor list `readPage` exposes, then
        // navigate to its href (robust across SPA / handler-based links).
        const href = (await wc.executeJavaScript(
          `(() => {
            const anchors = Array.from(document.querySelectorAll('a[href]')).filter((a) => {
              const t = (a.innerText || a.textContent || '').trim()
              return t && /^https?:/i.test(a.href)
            })
            const el = anchors[${interaction.linkIndex}]
            return el ? el.href : null
          })()`,
          true,
        )) as string | null
        if (!href) {
          throw untouched(`No link at index ${interaction.linkIndex}`)
        }
        return await navigateNow(href)
      } else {
        throw untouched('click requires either a linkIndex or a selector')
      }
      break
    }
  }

  return await readPageNow()
}

export function readPage(): Promise<WebPageSnapshot> {
  return withBrowserLock(() => readPageNow())
}

export function navigate(url: string): Promise<WebPageSnapshot> {
  return withBrowserLock(() => navigateNow(url))
}

export function search(
  query: string,
  maxResults: number = DEFAULT_MAX_SEARCH_RESULTS,
): Promise<WebSearchResults> {
  return withBrowserLock(() => searchNow(query, maxResults))
}

export function interact(interaction: WebBrowserInteraction): Promise<WebPageSnapshot> {
  return withBrowserLock(() => interactNow(interaction))
}

export function screenshot(): Promise<string> {
  return withBrowserLock(() => captureScreenshot())
}

async function captureScreenshot(): Promise<string> {
  const win = ensureWindow()
  const image = await win.webContents.capturePage()
  return image.toPNG().toString('base64')
}

export function fetchPageImage(
  number: number,
  options: PageImageFetchOptions,
): Promise<PageImageFetch> {
  return withBrowserLock(() => fetchPageImageNow(number, options))
}

function stoppedError(number: number): Error {
  const error = new Error(`Fetching image i${number} was stopped.`)
  error.name = 'AbortError'
  return error
}

const LOCAL_NETWORKS = (() => {
  const list = new net.BlockList()
  for (const [address, prefix] of [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.168.0.0', 16],
  ] as const) {
    list.addSubnet(address, prefix, 'ipv4')
  }
  for (const [address, prefix] of [
    ['::', 128],
    ['::1', 128],
    ['fc00::', 7],
    ['fe80::', 10],
  ] as const) {
    list.addSubnet(address, prefix, 'ipv6')
  }
  return list
})()

// The fetch carries the browser's cookies, so a page must not be able to aim it at this machine
// or the LAN. Only literal addresses are judged: there is no resolver here to ask about a name.
function isLocalNetworkHost(src: string): boolean {
  const host = new URL(src).hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  const family = net.isIP(host)
  return family !== 0 && LOCAL_NETWORKS.check(host, family === 4 ? 'ipv4' : 'ipv6')
}

// Chromium cancels a request whose Referer breaks strict-origin-when-cross-origin with
// ERR_BLOCKED_BY_CLIENT, so send what a browser would: the origin to another origin.
function referrerFor(pageUrl: string, imageUrl: string): string | undefined {
  const page = new URL(pageUrl)
  const image = new URL(imageUrl)
  if (page.protocol === 'https:' && image.protocol === 'http:') return undefined
  return page.origin === image.origin ? page.href : `${page.origin}/`
}

function pageNamed(url: string | undefined): ReadPage | undefined {
  if (url === undefined) return lastPage ?? undefined
  const key = pageKey(url)
  return readPages.findLast((candidate) => pageKey(candidate.url) === key)
}

async function fetchPageImageNow(
  number: number,
  { page: pageUrl, maxBytes, signal }: PageImageFetchOptions,
): Promise<PageImageFetch> {
  const page = pageNamed(pageUrl)
  if (!page) {
    const urls = readPages.map((candidate) => candidate.url)
    return pageUrl === undefined
      ? { kind: 'no-page', readPages: urls }
      : { kind: 'unknown-page', readPages: urls }
  }
  const image = page.images.find((candidate) => candidate.number === number)
  if (!image) return { kind: 'unknown-image', count: page.images.length, pageUrl: page.url }
  if (signal?.aborted) throw stoppedError(number)
  if (isLocalNetworkHost(image.src)) {
    throw new Error(
      `Image i${number} is on a local or private network address; it was not fetched.`,
    )
  }

  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), NAV_TIMEOUT_MS)
  const aborted = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal
  const referrer = referrerFor(page.url, image.src)
  try {
    const response = await session.fromPartition(PARTITION).fetch(image.src, {
      credentials: 'include',
      ...(referrer ? { headers: { Referer: referrer } } : {}),
      signal: aborted,
    })
    if (!response.ok) {
      appLogger.warn(
        `Page image i${number} answered HTTP ${response.status}: ${image.src} (page ${page.url})`,
        'web-browser',
      )
    }
    return {
      kind: 'fetched',
      ok: response.ok,
      status: response.status,
      contentType: response.headers.get('content-type') ?? '',
      bytes: await readAtMost(response, maxBytes + 1),
      src: image.src,
      pageUrl: page.url,
    }
  } catch (error) {
    if (signal?.aborted) throw stoppedError(number)
    const message = timeout.signal.aborted
      ? `Image i${number} (${image.src}) did not arrive within ${NAV_TIMEOUT_MS / 1000} s.`
      : `Image i${number} (${image.src}) could not be fetched: ${error instanceof Error ? error.message : String(error)}`
    appLogger.warn(`${message} (page ${page.url})`, 'web-browser')
    throw new Error(message)
  } finally {
    clearTimeout(timer)
  }
}

async function readAtMost(response: Response, limit: number): Promise<Buffer> {
  if (!response.body) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let length = 0
  while (length < limit) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(Buffer.from(value))
    length += value.length
  }
  await reader.cancel().catch(() => undefined)
  return Buffer.concat(chunks).subarray(0, limit)
}

export function show(): WebBrowserState {
  const win = ensureWindow()
  win.show()
  win.focus()
  emitState()
  return getState()
}

export function hide(): WebBrowserState {
  if (browserWin && !browserWin.isDestroyed()) {
    browserWin.hide()
    emitState()
  }
  return getState()
}

export function close(): WebBrowserState {
  destroyWebBrowser()
  return getState()
}

// Actually destroys the window (bypassing the hide-on-close behavior). Called
// on app shutdown and main-window close so the app can quit cleanly.
export function destroyWebBrowser(): void {
  if (browserWin && !browserWin.isDestroyed()) {
    forceClose = true
    browserWin.destroy()
  }
  browserWin = null
  currentUrl = ''
  currentTitle = ''
  forgetPages()
}
