import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: class {}, app: { getPath: () => '' } }))
vi.mock('../../agent/piRuntime.ts', () => ({
  loadPi: async () => ({ defineTool: (definition: unknown) => definition }),
}))

const search = vi.fn()
const navigate = vi.fn()
const interact = vi.fn()
const fetchPageImage = vi.fn()
vi.mock('../../adapters/webBrowserManager.ts', () => ({
  search,
  navigate,
  interact,
  fetchPageImage,
}))
vi.mock('../../observability/logger.ts', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { onGeneratedMedia } = await import('../../agent/generatedMedia.ts')
const { webCapability, WEB_FETCH_TOOL, WEB_INTERACT_TOOL, WEB_SAVE_IMAGE_TOOL, WEB_SEARCH_TOOL } =
  await import('../../agent/capabilities/web.ts')

type Tool = {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute: (
    id: string,
    params: unknown,
    signal?: AbortSignal,
  ) => Promise<{ content: { text: string }[]; details?: unknown }>
}

const tempDirs: string[] = []

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function tools(host: Record<string, unknown> = {}): Promise<Record<string, Tool>> {
  const built = (await webCapability.buildTools?.({
    sessionId: 'web-session',
    workspaceDir: tempDir('aipg-web-'),
    toolSpecs: [],
    ...host,
  } as never)) as unknown as Tool[]
  return Object.fromEntries(built.map((tool) => [tool.name, tool]))
}

const text = (result: { content: { text: string }[] }) => result.content[0].text

describe('the web capability', () => {
  it('searches through the shared web browser and lists the results', async () => {
    search.mockResolvedValueOnce({
      query: 'bbc news',
      results: [{ title: 'BBC News', url: 'https://www.bbc.com/news', snippet: 'Latest' }],
    })
    const result = await (await tools())[WEB_SEARCH_TOOL].execute('t1', { query: 'bbc news' })
    expect(search).toHaveBeenCalledWith('bbc news', undefined)
    expect(text(result)).toContain('[1] BBC News — https://www.bbc.com/news')
  })

  it('returns the readable text and links of a fetched page', async () => {
    navigate.mockResolvedValueOnce({
      title: 'Home - BBC News',
      url: 'https://www.bbc.com/news',
      text: 'Headline one',
      links: [{ index: 0, text: 'World', href: 'https://www.bbc.com/news/world' }],
    })
    const result = await (
      await tools()
    )[WEB_FETCH_TOOL].execute('t2', {
      url: 'https://www.bbc.com/news',
    })
    expect(text(result)).toContain('Headline one')
    expect(text(result)).toContain('[0] World — https://www.bbc.com/news/world')
  })

  it('reports a failed load to the model instead of throwing', async () => {
    navigate.mockRejectedValueOnce(new Error('ERR_NAME_NOT_RESOLVED'))
    const result = await (await tools())[WEB_FETCH_TOOL].execute('t3', { url: 'https://nope' })
    expect(text(result)).toBe('Error: ERR_NAME_NOT_RESOLVED')
  })

  it('hands each fetch to the shared browser, which serializes the window', async () => {
    navigate.mockClear()
    navigate.mockResolvedValue({ title: '', url: 'https://example.com', text: '', links: [] })
    const fetchTool = (await tools())[WEB_FETCH_TOOL]
    await Promise.all([
      fetchTool.execute('a', { url: 'https://a.example' }),
      fetchTool.execute('b', { url: 'https://b.example' }),
    ])
    expect(navigate).toHaveBeenCalledTimes(2)
    expect(navigate).toHaveBeenCalledWith('https://a.example')
    expect(navigate).toHaveBeenCalledWith('https://b.example')
  })

  it('clicks a link of the open page by its number and returns the page it led to', async () => {
    interact.mockResolvedValueOnce({
      title: 'World - BBC News',
      url: 'https://www.bbc.com/news/world',
      text: 'World headlines',
      links: [],
    })
    const result = await (
      await tools()
    )[WEB_INTERACT_TOOL].execute('t4', { action: 'click', linkIndex: 0 })
    expect(interact).toHaveBeenCalledWith({ action: 'click', linkIndex: 0 })
    expect(text(result)).toContain('URL: https://www.bbc.com/news/world')
    expect(text(result)).toContain('World headlines')
  })

  it('types into a field of the open page and can submit it', async () => {
    interact.mockResolvedValueOnce({
      title: 'Results',
      url: 'https://example.com/search?q=intel',
      text: 'Intel results',
      links: [],
    })
    const result = await (
      await tools()
    )[WEB_INTERACT_TOOL].execute('t5', {
      action: 'type',
      selector: 'input[name=q]',
      text: 'intel',
      submit: true,
    })
    expect(interact).toHaveBeenCalledWith({
      action: 'type',
      selector: 'input[name=q]',
      text: 'intel',
      submit: true,
    })
    expect(text(result)).toContain('Intel results')
  })

  it('lists the fields of a page with the selector to type into them', async () => {
    navigate.mockResolvedValueOnce({
      title: 'Search',
      url: 'https://example.com',
      text: '',
      links: [],
      fields: [{ selector: '#q', label: 'Search the site' }],
    })
    const result = await (await tools())[WEB_FETCH_TOOL].execute('t7', { url: 'example.com' })
    expect(text(result)).toContain('#q — Search the site')
  })

  it('appends an Images block after links and fields, numbered by image and without URLs', async () => {
    navigate.mockResolvedValueOnce({
      title: 'Box office',
      url: 'https://example.com/box-office',
      text: 'Top movies',
      links: [{ index: 0, text: 'Dune', href: 'https://example.com/dune' }],
      fields: [{ selector: '#q', label: 'Search the site' }],
      images: [
        { number: 1, src: 'https://cdn.example/og.jpg', label: '', preview: true },
        {
          number: 2,
          src: 'https://cdn.example/dune.jpg',
          label: 'Dune poster',
          width: 300,
          height: 450,
        },
        { number: 3, src: 'https://cdn.example/x.jpg', label: '', width: 640, height: 360 },
      ],
    })
    const result = await (
      await tools()
    )[WEB_FETCH_TOOL].execute('t8', { url: 'https://example.com/box-office' })

    expect(text(result)).toBe(
      [
        'Title: Box office',
        'URL: https://example.com/box-office',
        '',
        'Top movies',
        '',
        `Links (fetch one, or click it by number with ${WEB_INTERACT_TOOL}):`,
        '[0] Dune — https://example.com/dune',
        '',
        `Text fields (type into one with ${WEB_INTERACT_TOOL}):`,
        '- #q — Search the site',
        '',
        `Images (save one into the workspace by its number with ${WEB_SAVE_IMAGE_TOOL}):`,
        "[i1] (no description) (the page's preview image)",
        '[i2] Dune poster (300×450)',
        '[i3] (no description) (640×360)',
      ].join('\n'),
    )
    expect(text(result)).not.toContain('cdn.example')
  })

  it('names the page preview image and its size when both are known', async () => {
    interact.mockResolvedValueOnce({
      title: 'Car',
      url: 'https://example.com/car',
      text: '',
      links: [],
      images: [
        {
          number: 1,
          src: 'https://cdn.example/car.jpg',
          label: 'VW Golf',
          width: 800,
          height: 600,
          preview: true,
        },
      ],
    })
    const result = await (await tools())[WEB_INTERACT_TOOL].execute('t9', { action: 'back' })
    expect(text(result)).toContain("[i1] VW Golf (800×600, the page's preview image)")
  })

  it('leaves the Images block out when the page has no images', async () => {
    navigate.mockResolvedValueOnce({
      title: 'Results',
      url: 'https://example.com/results',
      text: 'Quarterly results',
      links: [{ index: 0, text: 'Q1', href: 'https://example.com/q1' }],
      fields: [{ selector: '#q', label: 'Search the site' }],
      images: [],
    })
    const result = await (
      await tools()
    )[WEB_FETCH_TOOL].execute('t10', { url: 'https://example.com/results' })
    expect(text(result)).toBe(
      [
        'Title: Results',
        'URL: https://example.com/results',
        '',
        'Quarterly results',
        '',
        `Links (fetch one, or click it by number with ${WEB_INTERACT_TOOL}):`,
        '[0] Q1 — https://example.com/q1',
        '',
        `Text fields (type into one with ${WEB_INTERACT_TOOL}):`,
        '- #q — Search the site',
      ].join('\n'),
    )
  })

  it('says in the fetch and interact descriptions that the page comes with its main images', async () => {
    const built = await tools()
    expect(WEB_SAVE_IMAGE_TOOL).toBe('web_save_image')
    expect(built[WEB_FETCH_TOOL].description).toContain('main images listed')
    expect(built[WEB_INTERACT_TOOL].description).toContain('main images listed')
  })

  it('says web_save_image is what a request for a screenshot of a thing usually means', async () => {
    const description = (await tools())[WEB_SAVE_IMAGE_TOOL].description
    expect(description).toContain('the page read last unless you name another with page')
    expect(description).toContain('good enough unless the user asked for a higher resolution')
    expect(description).toContain('returns its path and the page it came from')
    expect(description).toContain("'a screenshot of the car' or 'a picture of the movie'")
    expect(description).toContain('You cannot see the image yourself — choose it by its label')
  })

  it('teaches saving a Page Image, with a labelled Website Screenshot as the fallback', () => {
    const body = (webCapability.skills?.[0].body ?? '').replace(/\s+/g, ' ')
    expect(body).toContain(
      `To keep a picture of a thing on a page (a car, a movie, a product), save it with ` +
        `${WEB_SAVE_IMAGE_TOOL} {"image":3,"name":"..."} and reference the path it returns.`,
    )
    expect(body).toContain(
      'If no suitable image is listed or the save fails, take a Website Screenshot with ' +
        'webScreenshot when you have it and tell the user it is a picture of the page; ' +
        'otherwise say no picture was available.',
    )
  })

  it('teaches taking the listed image unless the user asked for a larger one', () => {
    const body = (webCapability.skills?.[0].body ?? '').replace(/\s+/g, ' ')
    expect(body).toContain('Save the image the page you already read lists, even a small one')
    expect(body).toContain(
      'Look elsewhere for a larger version only when the user asked for high resolution or a size.',
    )
    expect(body).toContain(
      '{"image":2,"name":"...","page":"<its URL>"}; do not read the page again',
    )
  })

  it('says web_interact never acts on a page webScreenshot opened', () => {
    const body = (webCapability.skills?.[0].body ?? '').replace(/\s+/g, ' ')
    expect(body).toContain(`${WEB_INTERACT_TOOL} never acts on a page webScreenshot opened`)
  })

  it('tells the model to finish with the sources it has, since every page fills its context', () => {
    const body = (webCapability.skills?.[0].body ?? '').replace(/\s+/g, ' ')
    expect(body).toContain('Every page you read fills your context.')
    expect(body).toContain('instead of searching for better ones the user did not ask for')
  })

  it('tells the model when a page element cannot be found', async () => {
    interact.mockRejectedValueOnce(new Error('No element matched selector: #missing'))
    const result = await (
      await tools()
    )[WEB_INTERACT_TOOL].execute('t6', { action: 'click', selector: '#missing' })
    expect(text(result)).toBe('Error: No element matched selector: #missing')
  })
})

const PAGE_URL = 'https://cars.example/golf-gti'

const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001',
  'hex',
)
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00])
const GIF = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00', 'latin1')
const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([0x24, 0, 0, 0]),
  Buffer.from('WEBPVP8 '),
  Buffer.alloc(8),
])
const AVIF = Buffer.concat([
  Buffer.from([0, 0, 0, 0x1c]),
  Buffer.from('ftypavif'),
  Buffer.from([0, 0, 0, 0]),
  Buffer.from('avifmif1miaf'),
])
const SVG = Buffer.from(
  '<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>',
)

function fetched(bytes: Buffer, contentType = 'image/jpeg', status = 200) {
  return {
    kind: 'fetched',
    ok: status >= 200 && status < 300,
    status,
    contentType,
    bytes,
    src: 'https://cdn.cars.example/golf.jpg',
    pageUrl: PAGE_URL,
  }
}

function savedIn(workspace: string): string[] {
  const dir = path.join(workspace, 'images')
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []
}

describe('saving a Page Image', () => {
  async function saveTool(host: Record<string, unknown> = {}) {
    const workspaceDir = (host.workspaceDir as string | undefined) ?? tempDir('aipg-page-image-')
    const tool = (await tools({ ...host, workspaceDir }))[WEB_SAVE_IMAGE_TOOL]
    return { tool, workspaceDir }
  }

  it('is a Web access tool that takes the image number, a name and optionally its page', async () => {
    const { tool } = await saveTool()
    expect(tool.name).toBe('web_save_image')
    expect(tool.parameters.required).toEqual(['image', 'name'])
    expect(Object.keys(tool.parameters.properties as object)).toEqual(['image', 'name', 'page'])
  })

  it('asks the browser for the page read last when no page is named', async () => {
    fetchPageImage.mockResolvedValueOnce(fetched(JPEG))
    const { tool } = await saveTool()

    await tool.execute('p1', { image: 2, name: 'poster', page: '  ' })

    expect(fetchPageImage.mock.lastCall?.[1]).not.toHaveProperty('page')
  })

  it('saves from a page read earlier when the model names it', async () => {
    fetchPageImage.mockResolvedValueOnce(fetched(JPEG))
    const { tool, workspaceDir } = await saveTool()

    await tool.execute('p2', { image: 2, name: 'poster', page: 'https://example.com/earlier' })

    expect(fetchPageImage).toHaveBeenLastCalledWith(
      2,
      expect.objectContaining({ page: 'https://example.com/earlier' }),
    )
    expect(savedIn(workspaceDir)).toEqual(['poster.jpg'])
  })

  it('lists the pages it can save from when the named one was never read', async () => {
    fetchPageImage.mockResolvedValueOnce({
      kind: 'unknown-page',
      readPages: ['https://a.example/', 'https://b.example/'],
    })
    const { tool } = await saveTool()

    const result = await tool.execute('p3', { image: 1, name: 'x', page: 'https://c.example/' })

    expect(text(result)).toBe(
      'Error: That page has not been read. Pages whose images can be saved:\n' +
        '- https://a.example/\n- https://b.example/',
    )
  })

  it('names the pages read earlier when the last web action left no page', async () => {
    fetchPageImage.mockResolvedValueOnce({ kind: 'no-page', readPages: ['https://a.example/'] })
    const { tool } = await saveTool()

    const result = await tool.execute('p4', { image: 1, name: 'x' })

    expect(text(result)).toBe(
      'Error: The last web action did not end on a readable page. Name the page to save from ' +
        'with page:\n- https://a.example/',
    )
  })

  it('saves the bytes under images/ with the type they really are, and names path and page', async () => {
    fetchPageImage.mockResolvedValueOnce(fetched(PNG, 'image/jpeg'))
    const { tool, workspaceDir } = await saveTool()

    const result = await tool.execute('s1', { image: 2, name: 'golf' })

    expect(fetchPageImage).toHaveBeenLastCalledWith(2, expect.anything())
    expect(savedIn(workspaceDir)).toEqual(['golf.png'])
    expect(fs.readFileSync(path.join(workspaceDir, 'images', 'golf.png'))).toEqual(PNG)
    expect(text(result)).toContain('images/golf.png')
    expect(text(result)).toContain(PAGE_URL)
  })

  it.each([
    ['JPEG', JPEG, 'jpg'],
    ['GIF', GIF, 'gif'],
    ['WebP', WEBP, 'webp'],
    ['AVIF', AVIF, 'avif'],
  ])('detects %s from its bytes', async (_type, bytes, ext) => {
    fetchPageImage.mockResolvedValueOnce(fetched(bytes, 'application/octet-stream'))
    const { tool, workspaceDir } = await saveTool()

    await tool.execute('s2', { image: 1, name: 'poster' })

    expect(savedIn(workspaceDir)).toEqual([`poster.${ext}`])
  })

  it('reduces the name to a safe slug', async () => {
    fetchPageImage.mockResolvedValueOnce(fetched(JPEG))
    const { tool, workspaceDir } = await saveTool()

    const result = await tool.execute('s3', { image: 1, name: '../.. /VW Golf GTI (2019)!.jpg' })

    expect(savedIn(workspaceDir)).toEqual(['vw-golf-gti-2019-jpg.jpg'])
    expect(text(result)).toContain('images/vw-golf-gti-2019-jpg.jpg')
    expect(fs.readdirSync(workspaceDir)).toEqual(['images'])
  })

  it('names the file "image" when nothing is left of the name', async () => {
    fetchPageImage.mockResolvedValueOnce(fetched(JPEG))
    const { tool, workspaceDir } = await saveTool()

    await tool.execute('s4', { image: 1, name: '../..' })

    expect(savedIn(workspaceDir)).toEqual(['image.jpg'])
  })

  it('never overwrites a file: a taken name gets the next free variant', async () => {
    const { tool, workspaceDir } = await saveTool()
    fs.mkdirSync(path.join(workspaceDir, 'images'))
    fs.writeFileSync(path.join(workspaceDir, 'images', 'golf.jpg'), 'first run')
    fetchPageImage.mockResolvedValueOnce(fetched(JPEG))

    const result = await tool.execute('s5', { image: 1, name: 'golf' })

    expect(savedIn(workspaceDir)).toEqual(['golf-1.jpg', 'golf.jpg'])
    expect(fs.readFileSync(path.join(workspaceDir, 'images', 'golf.jpg'), 'utf8')).toBe('first run')
    expect(text(result)).toContain('images/golf-1.jpg')
  })

  it.each([
    ['an HTML page', Buffer.from('<!doctype html><html><body>Blocked</body></html>'), 'text/html'],
    ['plain text', Buffer.from('Access denied'), 'image/jpeg'],
    ['a script', Buffer.from('alert(1)'), 'application/javascript'],
    ['XML', Buffer.from('<?xml version="1.0"?><rss></rss>'), 'application/rss+xml'],
    ['SVG, which could run script when opened', SVG, 'image/svg+xml'],
  ])('refuses %s and writes nothing', async (_what, bytes, contentType) => {
    fetchPageImage.mockResolvedValueOnce(fetched(bytes, contentType))
    const { tool, workspaceDir } = await saveTool()

    const result = await tool.execute('s6', { image: 1, name: 'golf' })

    expect(text(result)).toMatch(/^Error: .*not an image/)
    expect(text(result)).toContain(contentType)
    expect(savedIn(workspaceDir)).toEqual([])
    expect(result.details).toBeUndefined()
  })

  it('reads at most 20 MB and refuses a larger file, writing nothing', async () => {
    const cap = 20 * 1024 * 1024
    fetchPageImage.mockResolvedValueOnce(fetched(Buffer.concat([JPEG, Buffer.alloc(cap)])))
    const { tool, workspaceDir } = await saveTool()

    const result = await tool.execute('s7', { image: 1, name: 'huge' })

    expect(fetchPageImage).toHaveBeenLastCalledWith(1, expect.objectContaining({ maxBytes: cap }))
    expect(text(result)).toMatch(/^Error: .*larger than 20 MB/)
    expect(savedIn(workspaceDir)).toEqual([])
  })

  it('tells the model to fetch a page first when none has been read', async () => {
    fetchPageImage.mockResolvedValueOnce({ kind: 'no-page', readPages: [] })
    const { tool } = await saveTool()

    const result = await tool.execute('s8', { image: 1, name: 'golf' })

    expect(text(result)).toMatch(/^Error: No page has been read yet/)
    expect(text(result)).toContain(WEB_FETCH_TOOL)
  })

  it('names the images the page offers when the number is unknown', async () => {
    fetchPageImage.mockResolvedValueOnce({ kind: 'unknown-image', count: 3, pageUrl: PAGE_URL })
    const { tool, workspaceDir } = await saveTool()

    const result = await tool.execute('s9', { image: 7, name: 'golf' })

    expect(text(result)).toBe(
      `Error: The page ${PAGE_URL} has no image i7; its Images list runs from i1 to i3.`,
    )
    expect(savedIn(workspaceDir)).toEqual([])
  })

  it('says so when the page lists no images', async () => {
    fetchPageImage.mockResolvedValueOnce({ kind: 'unknown-image', count: 0, pageUrl: PAGE_URL })
    const { tool } = await saveTool()

    const result = await tool.execute('s10', { image: 1, name: 'golf' })

    expect(text(result)).toBe(`Error: The page ${PAGE_URL} lists no images.`)
  })

  it('reports an HTTP failure with its status and writes nothing', async () => {
    fetchPageImage.mockResolvedValueOnce(fetched(Buffer.from('Forbidden'), 'text/html', 403))
    const { tool, workspaceDir } = await saveTool()

    const result = await tool.execute('s11', { image: 2, name: 'golf' })

    expect(text(result)).toBe('Error: The site refused image i2 (HTTP 403).')
    expect(savedIn(workspaceDir)).toEqual([])
  })

  it('reports a failed or timed-out fetch as tool text', async () => {
    fetchPageImage.mockRejectedValueOnce(new Error('Image i2 did not arrive within 30 s.'))
    const { tool } = await saveTool()

    const result = await tool.execute('s12', { image: 2, name: 'golf' })

    expect(text(result)).toBe('Error: Image i2 did not arrive within 30 s.')
  })

  it('hands Stop to the fetch and ends the call when it is pressed', async () => {
    const controller = new AbortController()
    fetchPageImage.mockImplementationOnce(async (_n: number, options: { signal?: AbortSignal }) => {
      expect(options.signal).toBe(controller.signal)
      controller.abort()
      const stopped = new Error('web_save_image was stopped.')
      stopped.name = 'AbortError'
      throw stopped
    })
    const { tool, workspaceDir } = await saveTool()

    await expect(
      tool.execute('s13', { image: 2, name: 'golf' }, controller.signal),
    ).rejects.toThrow('stopped')
    expect(savedIn(workspaceDir)).toEqual([])
  })

  it.each([['three'], [0], [-1], [1.5], [undefined]])(
    'refuses image %s, naming the valid numbers, without fetching',
    async (image) => {
      fetchPageImage.mockClear()
      const { tool, workspaceDir } = await saveTool()

      const result = await tool.execute('s16', { image, name: 'golf' })

      expect(text(result)).toBe(
        'Error: image must be the number of an image in the Images list: a whole number from 1 up ' +
          '(i3 → 3).',
      )
      expect(fetchPageImage).not.toHaveBeenCalled()
      expect(savedIn(workspaceDir)).toEqual([])
    },
  )

  it('takes an image number sent as text', async () => {
    fetchPageImage.mockResolvedValueOnce(fetched(JPEG))
    const { tool } = await saveTool()

    await tool.execute('s22', { image: '2', name: 'golf' })

    expect(fetchPageImage).toHaveBeenLastCalledWith(2, expect.anything())
  })

  it('gives two parallel saves of the same name a file each', async () => {
    fetchPageImage.mockResolvedValue(fetched(JPEG))
    const { tool, workspaceDir } = await saveTool()

    const results = await Promise.all([
      tool.execute('s17', { image: 1, name: 'golf' }),
      tool.execute('s18', { image: 1, name: 'golf' }),
    ])
    fetchPageImage.mockReset()

    expect(savedIn(workspaceDir)).toEqual(['golf-1.jpg', 'golf.jpg'])
    expect(results.map(text).every((t) => t.startsWith('Saved image i1'))).toBe(true)
  })

  it('reports a workspace it cannot write to as tool text', async () => {
    const { tool, workspaceDir } = await saveTool()
    fs.writeFileSync(path.join(workspaceDir, 'images'), 'not a folder')
    fetchPageImage.mockResolvedValueOnce(fetched(JPEG))

    const result = await tool.execute('s19', { image: 1, name: 'golf' })

    expect(text(result)).toMatch(/^Error: Could not save image i1: /)
  })

  it('removes a partly written file when the write fails', async () => {
    const { tool, workspaceDir } = await saveTool()
    fetchPageImage.mockResolvedValueOnce(fetched(JPEG))
    const write = vi
      .spyOn(fs.promises, 'writeFile')
      .mockImplementationOnce(async (file, _data, options) => {
        fs.writeFileSync(file as string, 'partial', options as fs.WriteFileOptions)
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
      })

    try {
      const result = await tool.execute('s20', { image: 1, name: 'golf' })

      expect(text(result)).toBe('Error: Could not save image i1: ENOSPC: no space left on device')
      expect(savedIn(workspaceDir)).toEqual([])
    } finally {
      write.mockRestore()
    }
  })

  it('still reports the saved file when showing it to the user fails', async () => {
    fetchPageImage.mockResolvedValueOnce(fetched(JPEG))
    const stop = onGeneratedMedia(() => {
      throw new Error('listener broke')
    })
    const { tool, workspaceDir } = await saveTool()

    try {
      const result = await tool.execute('s21', { image: 1, name: 'golf' })

      expect(savedIn(workspaceDir)).toEqual(['golf.jpg'])
      expect(text(result)).toContain('Saved image i1 to images/golf.jpg')
    } finally {
      stop()
    }
  })

  it('shows the saved image in a Session as an image Artifact with its workspace path', async () => {
    fetchPageImage.mockResolvedValueOnce(fetched(JPEG))
    const { tool } = await saveTool({
      sessionMedia: { sessionRef: 'session-1', workspace: 'files', folderId: 'folder-1' },
    })

    const result = await tool.execute('s14', { image: 1, name: 'golf' })

    expect(result.details).toEqual({
      items: [
        expect.objectContaining({
          id: 'screenshot-s14',
          type: 'image',
          state: 'done',
          workspacePath: 'images/golf.jpg',
          imageUrl: 'aipg-media://folders/session-1/folder-1/images/golf.jpg',
        }),
      ],
    })
  })

  it('keeps no Artifact for an image saved in the games library', async () => {
    const originalHome = process.env.HOME
    const originalUserProfile = process.env.USERPROFILE
    const home = tempDir('aipg-page-image-home-')
    delete process.env.USERPROFILE
    process.env.HOME = home
    try {
      const workspaceDir = path.join(home, 'AI-Playground', 'games', 'Car Racer')
      fs.mkdirSync(workspaceDir, { recursive: true })
      fetchPageImage.mockResolvedValueOnce(fetched(JPEG))
      const { tool } = await saveTool({
        workspaceDir,
        sessionMedia: { sessionRef: 'session-1', workspace: 'files', folderId: 'folder-1' },
      })

      const result = await tool.execute('s15', { image: 1, name: 'golf' })

      expect(savedIn(workspaceDir)).toEqual(['golf.jpg'])
      expect(result.details).toBeUndefined()
    } finally {
      process.env.HOME = originalHome
      if (originalUserProfile === undefined) delete process.env.USERPROFILE
      else process.env.USERPROFILE = originalUserProfile
    }
  })
})
