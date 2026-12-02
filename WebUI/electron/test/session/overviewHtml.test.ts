import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { OVERVIEW_CHROME_KEYS, type OverviewChrome } from '@/types/overviewChrome'
import {
  overviewFileName,
  renderOverviewHtml,
  type OverviewDocument,
  type OverviewSection,
} from '../../session/overviewHtml'
import { OVERVIEW_WORK_COUNT_ORDER, type OverviewWorkCounts } from '../../session/overviewCounts'
import { scriptBodies } from '../overviewFixtures'

// The fixtures module reaches the session layer, which reads Electron's app paths.
vi.mock('electron', () => ({ app: { isPackaged: false } }))

// The Overview page is produced by code, never by the model: one resolved Overview
// in, a self-contained HTML string out. One card per Session — its type icon, Title
// and stored Overview Summary — and nothing about the turns behind them.

const FROM = new Date(2026, 10, 22).getTime()
const TO = new Date(2026, 10, 25).getTime()
const HOUR = 60 * 60 * 1000

const localeDir = fileURLToPath(new URL('../../../src/assets/i18n', import.meta.url))

const readLocale = (file: string): Record<string, string> =>
  JSON.parse(fs.readFileSync(path.join(localeDir, file), 'utf8')) as Record<string, string>

const chromeOf = (locale: string, strings: Record<string, string>): OverviewChrome => ({
  locale,
  strings: Object.fromEntries(
    OVERVIEW_CHROME_KEYS.map((key) => {
      const value = strings[key]
      if (typeof value !== 'string') throw new Error(`missing chrome string ${key}`)
      return [key, value]
    }),
  ) as OverviewChrome['strings'],
})

const english = chromeOf('en-US', readLocale('en-US.json'))

function section(overrides: Partial<OverviewSection>): OverviewSection {
  return {
    title: 'A Session',
    summary: 'It did a thing.',
    counts: counts(),
    ...overrides,
  }
}

function counts(overrides: Partial<OverviewWorkCounts> = {}): OverviewWorkCounts {
  return {
    images: 0,
    videos: 0,
    models3d: 0,
    audio: 0,
    transcriptions: 0,
    agentRuns: 0,
    ...overrides,
  }
}

function documentOf(sessions: OverviewSection[], overrides: Partial<OverviewDocument> = {}) {
  return {
    window: { from: FROM, to: TO },
    locale: 'en-US',
    sessions,
    ...overrides,
  } satisfies OverviewDocument
}

function notes(html: string): string {
  return (html.match(/<p class="note[\s\S]*?<\/p>/g) ?? []).join('\n')
}

describe('overview HTML renderer', () => {
  it('renders one card per Session with its Title and summary, in the order given', () => {
    const html = renderOverviewHtml(
      documentOf([
        section({ title: 'Beta', summary: 'Beta built the asteroid field.' }),
        section({ title: 'Alpha', summary: 'Alpha tuned the collision boxes.' }),
      ]),
      english,
    )

    expect(html).toContain('<div class="cards">')
    expect(html.match(/<article class="card">/g)).toHaveLength(2)
    expect(html).toContain('<p class="title">Beta</p>')
    expect(html).toContain('<p class="summary">Beta built the asteroid field.</p>')
    expect(html).toContain('<p class="title">Alpha</p>')
    expect(html).toContain('<p class="summary">Alpha tuned the collision boxes.</p>')
    expect(html.indexOf('Beta')).toBeLessThan(html.indexOf('Alpha'))

    const reversed = renderOverviewHtml(
      documentOf([section({ title: 'Alpha' }), section({ title: 'Beta' })]),
      english,
    )
    expect(reversed.indexOf('Alpha')).toBeLessThan(reversed.indexOf('Beta'))
  })

  it('shows no prompt, response, turn, day, preset or count text', () => {
    const html = renderOverviewHtml(
      documentOf([section({ title: 'Work', summary: 'A few sentences of summary.' })]),
      english,
    )

    expect(html).not.toContain('<ol')
    expect(html).not.toContain('class="turn"')
    expect(html).not.toContain('class="prompt"')
    expect(html).not.toContain('class="response"')
    expect(html).not.toContain('class="status"')
    expect(html).not.toContain('turns in range')
    expect(html).not.toContain('By day')
  })

  it('places the Session icon beside its Title and has no subtitle', () => {
    const html = renderOverviewHtml(documentOf([section({ title: 'Art', icon: '🎨' })]), english)

    expect(html).toContain(
      '<p class="title"><span class="icon" aria-hidden="true">🎨</span>Art</p>',
    )
    expect(html).not.toContain('class="subtitle"')
  })

  it('heads the page "Sessions active …" and states the window in the document title', () => {
    const html = renderOverviewHtml(documentOf([section({})]), english)

    expect(html).toContain('<title>Sessions active 2026-11-22 00:00 to 2026-11-25 00:00</title>')
    expect(html).toContain('<h1>Sessions active 2026-11-22 00:00 to 2026-11-25 00:00</h1>')
    expect(html.match(/<h1>/g)).toHaveLength(1)
  })

  it('puts a localized dark-mode switch in the header beside the title', () => {
    const html = renderOverviewHtml(documentOf([section({})]), english)

    const header = html.match(/<header class="head">[\s\S]*?<\/header>/)?.[0] ?? ''
    expect(header).toContain('role="switch"')
    expect(header).toContain('type="button"')
    expect(header).toContain(`aria-label="${english.strings.OVERVIEW_THEME_DARK}"`)
    expect(header).toMatch(/aria-checked="(true|false)"/)

    // Title on the left, switch on the right: the control follows the heading.
    expect(header.indexOf('<h1>')).toBeLessThan(header.indexOf('role="switch"'))
  })

  it('draws a two-position sun/moon toggle hidden from the accessibility tree', () => {
    const html = renderOverviewHtml(documentOf([section({})]), english)

    expect(html).toContain('class="toggle-knob" aria-hidden="true"')
    expect(html).toMatch(/<svg class="icon-sun"[^>]*aria-hidden="true"/)
    expect(html).toMatch(/<svg class="icon-moon"[^>]*aria-hidden="true"/)
    // One source for the knob position and the icon emphasis, driven by the scheme in effect.
    expect(html).toMatch(/\.theme-toggle \.icon-sun\s*\{\s*opacity:\s*var\(--sun-opacity\)/)
    expect(html).toMatch(/\.theme-toggle \.icon-moon\s*\{\s*opacity:\s*var\(--moon-opacity\)/)
    expect(html).toContain('--knob: 0rem')
    expect(html).toContain('--knob: 1.8rem')
  })

  it('pins the scheme from data-theme and takes the accent from light-dark', () => {
    const html = renderOverviewHtml(documentOf([section({})]), english)

    expect(html).toContain(":root[data-theme='light'] { color-scheme: light; }")
    expect(html).toContain(":root[data-theme='dark'] { color-scheme: dark; }")
    expect(html).toContain('--accent: #5b4be6;')
    expect(html).toContain('--accent: light-dark(#5b4be6, #a99bff)')
    expect(html).not.toMatch(/@media \(prefers-color-scheme: dark\) \{ :root \{ --accent/)
  })

  it('hides the switch when the page is printed', () => {
    const html = renderOverviewHtml(documentOf([section({})]), english)

    expect(html).toMatch(/@media print[\s\S]*?\.theme-toggle\s*\{[^}]*display:\s*none/)
  })

  it('admits exactly the shipped theme script by hash', () => {
    const html = renderOverviewHtml(documentOf([section({})]), english)

    const scripts = scriptBodies(html)
    expect(scripts).toHaveLength(1)
    const hash = createHash('sha256').update(scripts[0]).digest('base64')

    const csp =
      html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/)?.[1] ?? ''
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("style-src 'unsafe-inline'")
    expect(csp).toContain('img-src data:')
    expect(csp).toContain(`script-src 'sha256-${hash}'`)
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/)
  })

  it('mirrors the OS theme until the switch is clicked, then pins the choice', () => {
    const html = renderOverviewHtml(documentOf([section({})]), english)
    const script = scriptBodies(html)[0]

    expect(script).toContain('prefers-color-scheme')
    expect(script).toContain('matchMedia')
    expect(script).toContain("addEventListener('change'")
    // The switch is wired: a click pins the theme and the change listener stops following the OS.
    expect(script).toContain("addEventListener('click'")
    expect(script).toMatch(/pinned/)
    expect(script).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/)
  })

  it('escapes every interpolated string and admits only the fixed theme script', () => {
    const html = renderOverviewHtml(
      documentOf([
        section({
          title: '<img src=x onerror="alert(1)"> & "quoted"',
          summary: '<script>alert(1)</script></p><b>"quoted"</b>',
        }),
      ]),
      english,
    )

    expect(scriptBodies(html)).toHaveLength(1)
    expect(html).not.toContain('<img src=x')
    expect(html).not.toContain('<b>')
    expect(html).toContain(
      '&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &quot;quoted&quot;',
    )
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;&lt;/p&gt;&lt;b&gt;')
  })

  it('renders a Session with no picture normally, with no placeholder', () => {
    const html = renderOverviewHtml(
      documentOf([section({ title: 'Plain', summary: 'No picture here.' })]),
      english,
    )

    expect(html).toContain('<p class="title">Plain</p>')
    expect(html).toContain('<p class="summary">No picture here.</p>')
    expect(html).not.toMatch(/<img\b/)
  })

  it('renders one label and bare number per non-zero work count, in a stable order', () => {
    const html = renderOverviewHtml(
      documentOf([
        section({
          counts: counts({ images: 4, transcriptions: 2, agentRuns: 1 }),
        }),
      ]),
      english,
    )

    expect(html).toContain('<div class="counts">')
    expect(html).toContain('<span class="count-label">Images</span>')
    expect(html).toContain('<span class="count-value">4</span>')
    expect(html).toContain('<span class="count-label">Transcriptions</span>')
    expect(html).toContain('<span class="count-value">2</span>')
    expect(html).toContain('<span class="count-label">Agent runs</span>')
    expect(html).toContain('<span class="count-value">1</span>')

    // Absent categories are not printed as zero.
    expect(html).not.toContain('Videos')
    expect(html).not.toContain('3D models')
    expect(html).not.toContain('Audio clips')

    const order = ['Images', 'Transcriptions', 'Agent runs']
    const positions = order.map((label) => html.indexOf(`>${label}<`))
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
  })

  it('keeps the category order whatever order the counts were set in', () => {
    const html = renderOverviewHtml(
      documentOf([section({ counts: counts({ images: 1, videos: 1 }) })]),
      english,
    )

    expect(OVERVIEW_WORK_COUNT_ORDER).toEqual([
      'images',
      'videos',
      'models3d',
      'audio',
      'transcriptions',
      'agentRuns',
    ])
    expect(html.indexOf('>Images<')).toBeLessThan(html.indexOf('>Videos<'))
  })

  it('leaves the work-counts line off entirely when every count is zero', () => {
    const html = renderOverviewHtml(documentOf([section({ counts: counts() })]), english)

    expect(html).not.toContain('class="counts"')
    expect(html).not.toContain('Images')
  })

  it('inserts a work-count label containing markup as escaped text', () => {
    const chrome: OverviewChrome = {
      ...english,
      strings: { ...english.strings, OVERVIEW_COUNT_IMAGES: 'Bilder <b>4</b>' },
    }

    const html = renderOverviewHtml(
      documentOf([section({ counts: counts({ images: 1 }) })]),
      chrome,
    )

    expect(html).toContain('Bilder &lt;b&gt;4&lt;/b&gt;')
    expect(html).not.toContain('<b>4</b>')
  })

  it('footnotes omitted Sessions by Title, with the strings escaped', () => {
    const html = renderOverviewHtml(
      documentOf([section({ title: 'Kept', summary: 'Kept work.' })], {
        omitted: ['No <b>summary</b> & "quoted"'],
      }),
      english,
    )

    expect(html).toContain('<article class="card">')
    expect(html).toContain('<p class="note omitted">')
    expect(notes(html)).toContain('No &lt;b&gt;summary&lt;/b&gt; &amp; &quot;quoted&quot;')
    expect(html).not.toContain('<b>summary</b>')
    expect(html).not.toMatch(/\{sessions\}/)
  })

  it('footnotes behind Sessions by Title, with the strings escaped', () => {
    const html = renderOverviewHtml(
      documentOf([section({ title: 'Behind', summary: 'Older account.' })], {
        behind: ['Behind <script>alert(1)</script>'],
      }),
      english,
    )

    expect(html).toContain('<p class="note behind">')
    expect(notes(html)).toContain('Behind &lt;script&gt;alert(1)&lt;/script&gt;')
    expect(scriptBodies(html)).toHaveLength(1)
    expect(html).not.toMatch(/\{sessions\}/)
  })

  it('names a day range by date and a rolling range by its exact time', () => {
    const day = {
      from: new Date(2026, 10, 23).getTime(),
      to: new Date(2026, 10, 24).getTime(),
    }
    expect(overviewFileName(day)).toBe('overview-2026-11-23..2026-11-24.html')

    const rolling = {
      from: new Date(2026, 10, 23, 10, 0).getTime(),
      to: new Date(2026, 10, 24, 10, 0).getTime(),
    }
    expect(overviewFileName(rolling)).toBe('overview-2026-11-23_1000..2026-11-24_1000.html')

    const later = { from: rolling.from + 2 * HOUR, to: rolling.to + 2 * HOUR }
    expect(overviewFileName(later)).not.toBe(overviewFileName(rolling))
    expect(overviewFileName(later)).toBe('overview-2026-11-23_1200..2026-11-24_1200.html')
  })

  it('resolves every placeholder in every locale', () => {
    const locales = fs
      .readdirSync(localeDir)
      .filter((file) => file.endsWith('.json'))
      .sort()
    expect(locales.length).toBe(13)

    for (const file of locales) {
      const locale = file.replace(/\.json$/, '')
      const chrome = chromeOf(locale, readLocale(file))
      const html = renderOverviewHtml(
        documentOf(
          [
            section({
              title: 'A Session',
              summary: 'A summary.',
              counts: counts({
                images: 1,
                videos: 1,
                models3d: 1,
                audio: 1,
                transcriptions: 1,
                agentRuns: 1,
              }),
            }),
          ],
          {
            locale,
            omitted: ['An Omitted Session'],
            behind: ['A Behind Session'],
          },
        ),
        chrome,
      )

      expect(html).toContain(`<html lang="${locale}">`)
      // A visible `{count}` means a translation dropped a placeholder or the
      // renderer never resolved a key.
      expect(html).not.toMatch(/\{[a-zA-Z]+\}/)
      expect(scriptBodies(html)).toHaveLength(1)
      // The new chrome string is resolved into the page in this locale.
      expect(html).toContain(chrome.strings.OVERVIEW_THEME_DARK)

      // The locale's own words are in the page, not the key that named them.
      for (const key of OVERVIEW_CHROME_KEYS) {
        const parts = chrome.strings[key]
          .split(/\{\w+\}/)
          .map((part) => part.trim())
          .filter((part) => part.length > 2)
        for (const part of parts) expect(html).toContain(part)
      }
    }
  })

  it('renders no footnotes when nothing is omitted or behind', () => {
    const html = renderOverviewHtml(documentOf([section({})]), english)

    expect(html).not.toContain('class="note"')
  })

  it('has the two footnote strings in every locale, with the same placeholders', () => {
    const placeholderSet = (value: string): string[] =>
      [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()
    const files = fs
      .readdirSync(localeDir)
      .filter((file) => file.endsWith('.json'))
      .sort()
    expect(files.length).toBe(13)
    const englishLocale = readLocale('en-US.json')

    for (const key of ['OVERVIEW_OMITTED_NOTE', 'OVERVIEW_BEHIND_NOTE'] as const) {
      expect(typeof englishLocale[key]).toBe('string')
      for (const file of files) {
        const locale = readLocale(file)
        expect(typeof locale[key], `${file} ${key}`).toBe('string')
        expect(placeholderSet(locale[key]), `${file} ${key}`).toEqual(
          placeholderSet(englishLocale[key]),
        )
        expect(placeholderSet(locale[key]), `${file} ${key}`).toEqual(['sessions'])
      }
    }
  })
})
