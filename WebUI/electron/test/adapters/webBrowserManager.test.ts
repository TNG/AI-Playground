import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The LLM drives this hidden window from chat text and RAG documents. Electron
// grants permission checks and requests on a session with no handler, so the
// persist:webbrowser partition has to deny them itself.

const sessionSpy = vi.hoisted(() => {
  const order: string[] = []
  const handlers = {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setDevicePermissionHandler: vi.fn(),
    setDisplayMediaRequestHandler: vi.fn(),
    fetch: vi.fn(),
  }
  return {
    order,
    handlers,
    fromPartition: vi.fn((partition: string) => {
      order.push(`partition:${partition}`)
      return handlers
    }),
  }
})

const created: FakeBrowserWindow[] = []

let inFlight = 0
let maxInFlight = 0
const releases: Array<() => void> = []

class FakeBrowserWindow {
  destroyed = false
  options: { webPreferences?: { partition?: string } }
  finishLoad: (() => void) | undefined
  webContents: {
    setUserAgent: ReturnType<typeof vi.fn>
    setWindowOpenHandler: ReturnType<typeof vi.fn>
    on: ReturnType<typeof vi.fn>
    off: ReturnType<typeof vi.fn>
    once: ReturnType<typeof vi.fn>
    getURL: () => string
    getTitle: () => string
    executeJavaScript: ReturnType<typeof vi.fn>
    loadURL: ReturnType<typeof vi.fn>
  }

  constructor(options: { webPreferences?: { partition?: string } }) {
    this.options = options
    this.webContents = {
      setUserAgent: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      once: vi.fn((event: string, listener: () => void) => {
        if (event === 'did-finish-load') this.finishLoad = listener
      }),
      getURL: () => 'https://example.com/',
      getTitle: () => 'Example',
      executeJavaScript: vi.fn(async () => ({
        title: 'Example',
        url: 'https://example.com/',
        text: 'hello',
        links: [],
      })),
      loadURL: vi.fn(async () => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise<void>((resolve) => {
          releases.push(() => {
            inFlight -= 1
            this.finishLoad?.()
            resolve()
          })
        })
      }),
    }
    sessionSpy.order.push('window')
    created.push(this)
  }

  isDestroyed = () => this.destroyed
  isVisible = () => false
  setMenu = vi.fn()
  on = vi.fn()
  show = vi.fn()
  focus = vi.fn()
  hide = vi.fn()
  destroy = vi.fn(() => {
    this.destroyed = true
  })
}

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp' },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  BrowserWindow: FakeBrowserWindow,
  session: { fromPartition: sessionSpy.fromPartition },
}))

vi.mock('../../observability/logger.ts', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { close, fetchPageImage, interact, navigate, readPage, show } =
  await import('../../adapters/webBrowserManager.ts')
const { appLoggerInstance } = await import('../../observability/logger.ts')

describe('web browser session permissions', () => {
  beforeEach(() => {
    close()
    created.length = 0
    sessionSpy.order.length = 0
    sessionSpy.fromPartition.mockClear()
    sessionSpy.handlers.setPermissionRequestHandler.mockClear()
    sessionSpy.handlers.setPermissionCheckHandler.mockClear()
    sessionSpy.handlers.setDevicePermissionHandler.mockClear()
    sessionSpy.handlers.setDisplayMediaRequestHandler.mockClear()
  })

  it('locks the partition down before the window is created', () => {
    show()

    expect(sessionSpy.fromPartition).toHaveBeenCalledWith('persist:webbrowser')
    const partitionAt = sessionSpy.order.indexOf('partition:persist:webbrowser')
    const windowAt = sessionSpy.order.indexOf('window')
    expect(partitionAt).toBeGreaterThanOrEqual(0)
    expect(partitionAt).toBeLessThan(windowAt)
    expect(created).toHaveLength(1)
    expect(created[0].options.webPreferences?.partition).toBe('persist:webbrowser')
  })

  it('denies permission requests', () => {
    show()
    const request = sessionSpy.handlers.setPermissionRequestHandler.mock.calls[0][0] as (
      webContents: null,
      permission: string,
      callback: (granted: boolean) => void,
    ) => void

    const media = vi.fn()
    const geo = vi.fn()
    request(null, 'media', media)
    request(null, 'geolocation', geo)

    expect(media).toHaveBeenCalledWith(false)
    expect(geo).toHaveBeenCalledWith(false)
  })

  it('denies permission checks for media, location, notifications, and clipboard', () => {
    show()
    const check = sessionSpy.handlers.setPermissionCheckHandler.mock.calls[0][0] as (
      webContents: null,
      permission: string,
      origin: string,
      details: { mediaType?: string },
    ) => boolean

    expect(check(null, 'media', 'https://evil.example', { mediaType: 'audio' })).toBe(false)
    expect(check(null, 'media', 'https://evil.example', { mediaType: 'video' })).toBe(false)
    expect(check(null, 'geolocation', 'https://evil.example', {})).toBe(false)
    expect(check(null, 'notifications', 'https://evil.example', {})).toBe(false)
    expect(check(null, 'clipboard-read', 'https://evil.example', {})).toBe(false)
  })

  it('denies device access and screen capture', () => {
    show()
    const device = sessionSpy.handlers.setDevicePermissionHandler.mock.calls[0][0] as (details: {
      deviceType: string
    }) => boolean
    const display = sessionSpy.handlers.setDisplayMediaRequestHandler.mock.calls[0][0] as (
      request: unknown,
      callback: (streams: Record<string, never>) => void,
    ) => void
    const streams = vi.fn()

    expect(device({ deviceType: 'usb' })).toBe(false)
    display({}, streams)
    expect(streams).toHaveBeenCalledWith({})
  })

  it('re-applies the lockdown when the window is reused', () => {
    show()
    show()

    expect(created).toHaveLength(1)
    expect(sessionSpy.fromPartition).toHaveBeenCalledTimes(2)
    expect(sessionSpy.handlers.setPermissionCheckHandler).toHaveBeenCalledTimes(2)
  })
})

describe('one window, one navigation at a time', () => {
  beforeEach(() => {
    close()
    created.length = 0
    inFlight = 0
    maxInFlight = 0
    releases.length = 0
  })

  it('does not start a second navigation until the first has finished', async () => {
    const first = navigate('https://one.example')
    const second = navigate('https://two.example')
    await vi.waitFor(() => expect(created[0]?.webContents.loadURL).toHaveBeenCalledTimes(1))
    expect(inFlight).toBe(1)

    releases[0]?.()
    await vi.waitFor(() => expect(created[0]?.webContents.loadURL).toHaveBeenCalledTimes(2))
    expect(maxInFlight).toBe(1)

    releases[1]?.()
    await Promise.all([first, second])
    expect(maxInFlight).toBe(1)
  })
})

// Runs the real READ_SCRIPT against a small DOM stand-in, the way the window
// would, so the collected page shape is asserted end to end.
function fakeAnchor(href: string, text: string) {
  return { href, innerText: text, textContent: text }
}

function fakeField(label: string) {
  return {
    labels: [{ innerText: label }],
    getAttribute: () => null,
    name: '',
    type: 'text',
    disabled: false,
    readOnly: false,
    getClientRects: () => [{}],
    setAttribute: () => {},
  }
}

type FakeImageSpec = {
  src: string
  currentSrc?: string
  srcset?: string
  alt?: string
  ariaLabel?: string
  title?: string
  caption?: string
  width: number
  height: number
  naturalWidth?: number
  visible?: boolean
}

function fakeImage(spec: FakeImageSpec) {
  const visible = spec.visible ?? true
  const figure = spec.caption
    ? { querySelector: (s: string) => (s === 'figcaption' ? { innerText: spec.caption } : null) }
    : null
  return {
    src: spec.src,
    currentSrc: spec.currentSrc ?? spec.src,
    alt: spec.alt ?? '',
    naturalWidth: spec.naturalWidth ?? spec.width,
    getClientRects: () => (visible ? [{}] : []),
    getBoundingClientRect: () => ({ width: spec.width, height: spec.height }),
    getAttribute: (name: string) => {
      if (name === 'aria-label') return spec.ariaLabel ?? null
      if (name === 'title') return spec.title ?? null
      if (name === 'srcset') return spec.srcset ?? null
      return null
    },
    closest: (selector: string) => (selector === 'figure' ? figure : null),
  }
}

type FakePage = { images?: ReturnType<typeof fakeImage>[]; meta?: Record<string, string> }

function fakeDocument(page: FakePage = {}) {
  return {
    title: 'Example',
    body: { innerText: 'hello world' },
    querySelector: (selector: string) => {
      const property = /^meta\[property="([^"]+)"\]$/.exec(selector)?.[1]
      const content = property ? page.meta?.[property] : undefined
      return content === undefined ? null : { getAttribute: () => content }
    },
    querySelectorAll: (selector: string) => {
      if (selector === 'img') return page.images ?? []
      return selector.startsWith('a[')
        ? [
            fakeAnchor('https://example.com/first', 'First'),
            fakeAnchor('javascript:void(0)', 'Ignored'),
            fakeAnchor('https://example.com/second', 'Second'),
          ]
        : [fakeField('Search the site')]
    },
  }
}

describe('the readable page', () => {
  beforeEach(() => {
    close()
    created.length = 0
  })

  async function readWith(page: FakePage = {}) {
    await readPage()
    created[0].webContents.executeJavaScript.mockImplementation(async (script: string) =>
      new Function('document', 'location', `return ${script}`)(fakeDocument(page), {
        href: 'https://example.com/page',
      }),
    )
    return readPage()
  }

  it('collects the title, URL, text, numbered links and fields', async () => {
    const snapshot = await readWith()

    expect(snapshot.title).toBe('Example')
    expect(snapshot.url).toBe('https://example.com/page')
    expect(snapshot.text).toBe('hello world')
    expect(snapshot.links).toEqual([
      { index: 0, text: 'First', href: 'https://example.com/first' },
      { index: 1, text: 'Second', href: 'https://example.com/second' },
    ])
    expect(snapshot.fields).toEqual([
      { selector: '[data-aipg-field="0"]', label: 'Search the site' },
    ])
    expect(snapshot.images).toEqual([])
  })

  it('lists visible http(s) images shown at least 150×150, numbered from 1', async () => {
    const snapshot = await readWith({
      images: [
        fakeImage({
          src: 'https://cdn.example/poster.jpg',
          alt: 'Dune poster',
          width: 300,
          height: 450,
        }),
        fakeImage({ src: 'https://cdn.example/icon.png', alt: 'Icon', width: 149, height: 300 }),
        fakeImage({ src: 'https://cdn.example/strip.png', alt: 'Strip', width: 600, height: 40 }),
        fakeImage({ src: 'data:image/png;base64,AAAA', alt: 'Inline', width: 400, height: 400 }),
        fakeImage({ src: 'blob:https://example.com/1', alt: 'Blob', width: 400, height: 400 }),
        fakeImage({ src: 'ftp://example.com/a.jpg', alt: 'Ftp', width: 400, height: 400 }),
        fakeImage({
          src: 'https://cdn.example/hidden.jpg',
          alt: 'Hidden',
          width: 400,
          height: 400,
          visible: false,
        }),
        fakeImage({ src: 'https://cdn.example/car.jpg', alt: 'Golf', width: 150.4, height: 150 }),
      ],
    })

    expect(snapshot.images).toEqual([
      {
        number: 1,
        src: 'https://cdn.example/poster.jpg',
        label: 'Dune poster',
        width: 300,
        height: 450,
      },
      { number: 2, src: 'https://cdn.example/car.jpg', label: 'Golf', width: 150, height: 150 },
    ])
  })

  it('lists the preview image first, absolute, and drops it where the page shows it again', async () => {
    const snapshot = await readWith({
      meta: { 'og:image': '/media/preview.jpg' },
      images: [
        fakeImage({
          src: 'https://cdn.example/a.jpg',
          alt: 'First photo',
          width: 200,
          height: 200,
        }),
        fakeImage({
          src: 'https://example.com/media/preview.jpg',
          alt: 'The preview again',
          width: 400,
          height: 300,
        }),
        fakeImage({
          src: 'https://cdn.example/a.jpg',
          alt: 'First again',
          width: 200,
          height: 200,
        }),
      ],
    })

    expect(snapshot.images?.map((image) => image.src)).toEqual([
      'https://example.com/media/preview.jpg',
      'https://cdn.example/a.jpg',
    ])
    expect(snapshot.images?.[0]).toMatchObject({ number: 1, preview: true })
    expect(snapshot.images?.[1]).toMatchObject({ number: 2, label: 'First photo' })
  })

  it("takes the preview image's label and size from the image showing it on the page", async () => {
    const snapshot = await readWith({
      meta: { 'og:image': 'https://example.com/poster.jpg' },
      images: [
        fakeImage({
          src: 'https://example.com/poster.jpg',
          alt: 'Poster',
          width: 300,
          height: 450,
        }),
      ],
    })

    expect(snapshot.images).toEqual([
      {
        number: 1,
        src: 'https://example.com/poster.jpg',
        label: 'Poster',
        width: 300,
        height: 450,
        preview: true,
      },
    ])
  })

  it('labels the preview image with og:image:alt and leaves a non-http preview out', async () => {
    const labelled = await readWith({
      meta: { 'og:image': 'https://example.com/p.jpg', 'og:image:alt': 'Movie still' },
    })
    expect(labelled.images).toEqual([
      {
        number: 1,
        src: 'https://example.com/p.jpg',
        label: 'Movie still',
        preview: true,
      },
    ])

    const inline = await readWith({ meta: { 'og:image': 'data:image/png;base64,AAAA' } })
    expect(inline.images).toEqual([])
  })

  it('uses the source the browser chose, or the largest srcset candidate when larger', async () => {
    const snapshot = await readWith({
      images: [
        fakeImage({
          src: 'https://cdn.example/small.jpg',
          currentSrc: 'https://cdn.example/medium.jpg',
          srcset: 'small.jpg 400w, medium.jpg 800w, https://cdn.example/large.jpg 1600w',
          alt: 'Wide',
          width: 400,
          height: 300,
        }),
        fakeImage({
          src: 'https://cdn.example/one.jpg',
          currentSrc: 'https://cdn.example/two.jpg',
          srcset: 'https://cdn.example/one.jpg 1x, https://cdn.example/two.jpg 2x',
          alt: 'Dense',
          width: 200,
          height: 200,
        }),
        fakeImage({
          src: 'https://cdn.example/fallback.jpg',
          srcset: '/img/x2.jpg 2x',
          alt: 'Fallback',
          width: 200,
          height: 200,
        }),
      ],
    })

    expect(snapshot.images?.map((image) => image.src)).toEqual([
      'https://cdn.example/large.jpg',
      'https://cdn.example/two.jpg',
      'https://example.com/img/x2.jpg',
    ])
  })

  it('labels an image by alt, aria-label, title, then its figure caption, or leaves it empty', async () => {
    const at = (n: number) => `https://cdn.example/${n}.jpg`
    const snapshot = await readWith({
      images: [
        fakeImage({ src: at(1), alt: ' Alt text ', ariaLabel: 'No', width: 200, height: 200 }),
        fakeImage({ src: at(2), alt: '  ', ariaLabel: 'Aria label', width: 200, height: 200 }),
        fakeImage({ src: at(3), title: 'Title text', caption: 'No', width: 200, height: 200 }),
        fakeImage({ src: at(4), caption: '  Golf GTI,\n 2019  ', width: 200, height: 200 }),
        fakeImage({ src: at(5), width: 200, height: 200 }),
      ],
    })

    expect(snapshot.images?.map((image) => image.label)).toEqual([
      'Alt text',
      'Aria label',
      'Title text',
      'Golf GTI, 2019',
      '',
    ])
  })

  it('lists at most 8 images, in document order', async () => {
    const snapshot = await readWith({
      images: Array.from({ length: 12 }, (_, i) =>
        fakeImage({
          src: `https://cdn.example/${i}.jpg`,
          alt: `Image ${i}`,
          width: 200,
          height: 200,
        }),
      ),
    })

    expect(snapshot.images?.map((image) => image.label)).toEqual(
      Array.from({ length: 8 }, (_, i) => `Image ${i}`),
    )
  })
})

describe("fetching a listed image's bytes", () => {
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])

  beforeEach(() => {
    close()
    created.length = 0
    sessionSpy.handlers.fetch.mockReset()
  })

  async function readPageWithImages(
    sources = ['https://cdn.example/a.jpg', 'https://cdn.example/b.jpg'],
    href = 'https://example.com/page',
  ) {
    if (created.length === 0) await readPage()
    created[0].webContents.executeJavaScript.mockImplementation(async (script: string) =>
      new Function('document', 'location', `return ${script}`)(
        fakeDocument({
          images: sources.map((src, i) =>
            fakeImage({ src, alt: String.fromCharCode(65 + i), width: 300, height: 300 }),
          ),
        }),
        { href },
      ),
    )
    await readPage()
  }

  it('says no page has been read when the window has read none', async () => {
    expect(await fetchPageImage(1, { maxBytes: 100 })).toEqual({ kind: 'no-page', readPages: [] })
    expect(sessionSpy.handlers.fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['another origin gets only the origin', 'https://cdn.example/a.jpg', 'https://example.com/'],
    ['the same origin gets the page', 'https://example.com/img/a.jpg', 'https://example.com/page'],
    ['an http image from an https page gets none', 'http://cdn.example/a.jpg', undefined],
  ])('sends the referer a browser would: %s', async (_case, src, referer) => {
    await readPageWithImages([src])
    sessionSpy.handlers.fetch.mockResolvedValueOnce(new Response(JPEG))

    await fetchPageImage(1, { maxBytes: 100 })

    const init = sessionSpy.handlers.fetch.mock.lastCall?.[1]
    expect(init?.headers?.Referer).toBe(referer)
  })

  it('fetches the image through the browser session, with cookies and the page as referer', async () => {
    await readPageWithImages()
    sessionSpy.handlers.fetch.mockResolvedValueOnce(
      new Response(JPEG, { status: 200, headers: { 'content-type': 'image/jpeg' } }),
    )

    const result = await fetchPageImage(2, { maxBytes: 100 })

    expect(sessionSpy.fromPartition).toHaveBeenLastCalledWith('persist:webbrowser')
    expect(sessionSpy.handlers.fetch).toHaveBeenCalledWith(
      'https://cdn.example/b.jpg',
      expect.objectContaining({
        credentials: 'include',
        headers: { Referer: 'https://example.com/' },
      }),
    )
    expect(result).toEqual({
      kind: 'fetched',
      ok: true,
      status: 200,
      contentType: 'image/jpeg',
      bytes: JPEG,
      src: 'https://cdn.example/b.jpg',
      pageUrl: 'https://example.com/page',
    })
  })

  it('hands back an HTTP failure as it came, without judging it', async () => {
    await readPageWithImages()
    sessionSpy.handlers.fetch.mockResolvedValueOnce(
      new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/html' } }),
    )

    const result = await fetchPageImage(1, { maxBytes: 100 })

    expect(result).toMatchObject({ kind: 'fetched', ok: false, status: 403 })
  })

  it('names how many images the page lists when the number is not one of them', async () => {
    await readPageWithImages()

    expect(await fetchPageImage(3, { maxBytes: 100 })).toEqual({
      kind: 'unknown-image',
      count: 2,
      pageUrl: 'https://example.com/page',
    })
    expect(sessionSpy.handlers.fetch).not.toHaveBeenCalled()
  })

  it('forgets the page when the window is closed', async () => {
    await readPageWithImages()
    close()

    expect(await fetchPageImage(1, { maxBytes: 100 })).toEqual({ kind: 'no-page', readPages: [] })
  })

  it('forgets the page when a navigation to another one fails', async () => {
    await readPageWithImages()
    created[0].webContents.loadURL.mockRejectedValueOnce(new Error('ERR_NAME_NOT_RESOLVED'))

    await expect(navigate('https://nope.example')).rejects.toThrow('ERR_NAME_NOT_RESOLVED')

    expect(await fetchPageImage(1, { maxBytes: 100 })).toEqual({
      kind: 'no-page',
      readPages: ['https://example.com/page'],
    })
  })

  it('forgets the page when an interaction with it fails after acting on it', async () => {
    await readPageWithImages()
    created[0].webContents.executeJavaScript.mockRejectedValueOnce(new Error('page crashed'))

    await expect(interact({ action: 'scroll' })).rejects.toThrow('page crashed')

    expect(await fetchPageImage(1, { maxBytes: 100 })).toMatchObject({ kind: 'no-page' })
  })

  it.each([
    ['a click on a selector that matches nothing', { action: 'click', selector: '#missing' }],
    ['typing into a field that is not there', { action: 'type', selector: '#nope', text: 'x' }],
  ] as const)('keeps the page when %s left it untouched', async (_what, interaction) => {
    await readPageWithImages()
    created[0].webContents.executeJavaScript.mockResolvedValueOnce(false)
    sessionSpy.handlers.fetch.mockResolvedValueOnce(new Response(JPEG))

    await expect(interact(interaction)).rejects.toThrow('#')

    await expect(fetchPageImage(1, { maxBytes: 100 })).resolves.toMatchObject({
      kind: 'fetched',
      pageUrl: 'https://example.com/page',
    })
  })

  it('saves from a page read earlier, by its URL, with that page as referer', async () => {
    await readPageWithImages(['https://cdn.example/first.jpg'], 'https://example.com/first')
    await readPageWithImages(['https://cdn.example/second.jpg'], 'https://example.com/second')
    sessionSpy.handlers.fetch.mockResolvedValueOnce(new Response(JPEG))

    const result = await fetchPageImage(1, { page: 'example.com/first/#top', maxBytes: 100 })

    expect(sessionSpy.handlers.fetch).toHaveBeenCalledWith(
      'https://cdn.example/first.jpg',
      expect.objectContaining({ headers: { Referer: 'https://example.com/' } }),
    )
    expect(result).toMatchObject({ kind: 'fetched', pageUrl: 'https://example.com/first' })
  })

  it('names the pages it remembers when asked for one it never read', async () => {
    await readPageWithImages(['https://cdn.example/a.jpg'], 'https://example.com/first')

    expect(await fetchPageImage(1, { page: 'https://elsewhere.example/', maxBytes: 100 })).toEqual({
      kind: 'unknown-page',
      readPages: ['https://example.com/first'],
    })
    expect(sessionSpy.handlers.fetch).not.toHaveBeenCalled()
  })

  it('takes the latest reading of a page that was read again', async () => {
    await readPageWithImages(['https://cdn.example/old.jpg'], 'https://example.com/first')
    await readPageWithImages(['https://cdn.example/other.jpg'], 'https://example.com/second')
    await readPageWithImages(['https://cdn.example/new.jpg'], 'https://example.com/first')
    sessionSpy.handlers.fetch.mockResolvedValueOnce(new Response(JPEG))

    await fetchPageImage(1, { page: 'https://example.com/first', maxBytes: 100 })

    expect(sessionSpy.handlers.fetch).toHaveBeenCalledWith(
      'https://cdn.example/new.jpg',
      expect.anything(),
    )
  })

  it('remembers the last 20 pages read', async () => {
    for (let i = 0; i < 21; i++) {
      await readPageWithImages([`https://cdn.example/${i}.jpg`], `https://example.com/${i}`)
    }

    expect(await fetchPageImage(1, { page: 'https://example.com/0', maxBytes: 100 })).toMatchObject(
      { kind: 'unknown-page' },
    )
    const remembered = await fetchPageImage(1, { page: 'https://example.com/999', maxBytes: 100 })
    expect(remembered.kind === 'unknown-page' && remembered.readPages).toHaveLength(20)
  })

  it.each([
    'http://localhost/a.jpg',
    'http://shop.localhost/a.jpg',
    'http://127.0.0.1/a.jpg',
    'http://10.1.2.3/a.jpg',
    'http://172.16.0.1/a.jpg',
    'http://172.31.255.255/a.jpg',
    'http://192.168.1.1/a.jpg',
    'http://169.254.169.254/latest/meta-data',
    'http://0.0.0.0/a.jpg',
    'http://[::1]/a.jpg',
    'http://[fe80::1]/a.jpg',
    'http://[fd00::1]/a.jpg',
    'http://[::ffff:192.168.1.1]/a.jpg',
  ])('refuses to fetch an image on a local or private address: %s', async (src) => {
    await readPageWithImages([src])

    await expect(fetchPageImage(1, { maxBytes: 100 })).rejects.toThrow(
      'Image i1 is on a local or private network address',
    )
    expect(sessionSpy.handlers.fetch).not.toHaveBeenCalled()
  })

  it.each(['https://172.32.0.1/a.jpg', 'https://11.0.0.1/a.jpg', 'https://[2001:db8::1]/a.jpg'])(
    'fetches an image on a public address: %s',
    async (src) => {
      await readPageWithImages([src])
      sessionSpy.handlers.fetch.mockResolvedValueOnce(new Response(JPEG))

      await expect(fetchPageImage(1, { maxBytes: 100 })).resolves.toMatchObject({ ok: true })
    },
  )

  it('names and logs the image URL when the fetch fails', async () => {
    await readPageWithImages()
    sessionSpy.handlers.fetch.mockRejectedValueOnce(new Error('net::ERR_BLOCKED_BY_CLIENT'))

    await expect(fetchPageImage(2, { maxBytes: 100 })).rejects.toThrow(
      'Image i2 (https://cdn.example/b.jpg) could not be fetched: net::ERR_BLOCKED_BY_CLIENT',
    )
    expect(appLoggerInstance.warn).toHaveBeenLastCalledWith(
      expect.stringContaining(
        'https://cdn.example/b.jpg) could not be fetched: ' +
          'net::ERR_BLOCKED_BY_CLIENT (page https://example.com/page)',
      ),
      'web-browser',
    )
  })

  it('logs the image URL when the site refuses it', async () => {
    await readPageWithImages()
    sessionSpy.handlers.fetch.mockResolvedValueOnce(new Response('no', { status: 403 }))

    await expect(fetchPageImage(1, { maxBytes: 100 })).resolves.toMatchObject({ ok: false })
    expect(appLoggerInstance.warn).toHaveBeenLastCalledWith(
      'Page image i1 answered HTTP 403: https://cdn.example/a.jpg (page https://example.com/page)',
      'web-browser',
    )
  })

  it('stops reading one byte past the cap', async () => {
    await readPageWithImages()
    sessionSpy.handlers.fetch.mockResolvedValueOnce(new Response(Buffer.alloc(5000)))

    const result = await fetchPageImage(1, { maxBytes: 100 })

    expect(result.kind === 'fetched' && result.bytes.length).toBe(101)
  })

  describe('time limit and Stop', () => {
    function fetchUntilAborted() {
      sessionSpy.handlers.fetch.mockImplementationOnce(
        (_url: string, init: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(new Error('aborted')))
          }),
      )
    }

    afterEach(() => {
      vi.useRealTimers()
    })

    it('gives up on an image that has not arrived after 30 s', async () => {
      await readPageWithImages()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      fetchUntilAborted()

      const pending = fetchPageImage(2, { maxBytes: 100 })
      const settled = expect(pending).rejects.toThrow(
        'Image i2 (https://cdn.example/b.jpg) did not arrive within 30 s.',
      )
      await vi.advanceTimersByTimeAsync(30_000)
      await settled
    })

    it('ends with an AbortError when Stop is pressed', async () => {
      await readPageWithImages()
      fetchUntilAborted()
      const controller = new AbortController()

      const pending = fetchPageImage(2, { maxBytes: 100, signal: controller.signal })
      await vi.waitFor(() => expect(sessionSpy.handlers.fetch).toHaveBeenCalled())
      controller.abort()

      await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    })

    it('does not start when Stop was pressed before the call', async () => {
      await readPageWithImages()
      const controller = new AbortController()
      controller.abort()

      await expect(
        fetchPageImage(2, { maxBytes: 100, signal: controller.signal }),
      ).rejects.toMatchObject({ name: 'AbortError' })
      expect(sessionSpy.handlers.fetch).not.toHaveBeenCalled()
    })
  })
})
