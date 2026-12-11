import { createHash } from 'node:crypto'
import { fillTemplate } from '@/lib/fillTemplate'
import type { OverviewChrome, OverviewChromeKey } from '@/types/overviewChrome'
import {
  OVERVIEW_WORK_COUNT_ORDER,
  type OverviewWorkCountCategory,
  type OverviewWorkCounts,
} from './overviewCounts'
import type { OverviewWindow } from './overviewRange'

// The page: fixed template, code-owned layout, every interpolation escaped.

export type OverviewSection = {
  title: string
  summary: string
  /** The Session's whole work, folded by code; zero categories are left off the line. */
  counts: OverviewWorkCounts
  /** A ready `data:image/…` URI, downscaled by the tool that read the file. */
  picture?: string
  /** What the Session worked on, as an emoji; the renderer only places it. */
  icon?: string
}

export type OverviewDocument = {
  window: OverviewWindow
  /** The language the chrome strings were resolved for. */
  locale: string
  /** The query's order: the Session active most recently first. */
  sessions: OverviewSection[]
  /** Titles of active included Sessions with no usable summary to show. */
  omitted?: string[]
  /** Titles of cards whose summary stops before their newest History Entry. */
  behind?: string[]
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ESCAPES[character])
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** Local calendar date, the one the file name uses. */
export function overviewDate(ms: number): string {
  const date = new Date(ms)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function overviewClock(ms: number): string {
  const date = new Date(ms)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function overviewStamp(ms: number): string {
  const date = new Date(ms)
  return `${pad(date.getHours())}${pad(date.getMinutes())}`
}

function overviewDateTime(ms: number): string {
  return `${overviewDate(ms)} ${overviewClock(ms)}`
}

/** A date alone only when the bound is local midnight; otherwise the exact time too. */
function overviewBoundary(ms: number): string {
  const midnight = new Date(ms)
  midnight.setHours(0, 0, 0, 0)
  return midnight.getTime() === ms ? overviewDate(ms) : `${overviewDate(ms)}_${overviewStamp(ms)}`
}

export function overviewFileName(window: OverviewWindow): string {
  return `overview-${overviewBoundary(window.from)}..${overviewBoundary(window.to)}.html`
}

function chromeHtml(
  chrome: OverviewChrome,
  key: OverviewChromeKey,
  values: Record<string, string | number> = {},
): string {
  const escaped = Object.fromEntries(
    Object.entries(values).map(([name, value]) => [name, escapeHtml(String(value))]),
  )
  return fillTemplate(chrome.strings[key], escaped)
}

/** A footnote naming Sessions by Title; the Titles are escaped by `chromeHtml`. */
function footnote(
  chrome: OverviewChrome,
  key: OverviewChromeKey,
  titles: readonly string[] | undefined,
  kind: 'omitted' | 'behind',
  locale: string,
): string {
  if (!titles || titles.length === 0) return ''
  const sessions = new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(
    titles,
  )
  return `<p class="note ${kind}">${chromeHtml(chrome, key, { sessions })}</p>\n`
}

const COUNT_LABEL_KEY: Record<OverviewWorkCountCategory, OverviewChromeKey> = {
  images: 'OVERVIEW_COUNT_IMAGES',
  videos: 'OVERVIEW_COUNT_VIDEOS',
  models3d: 'OVERVIEW_COUNT_MODELS_3D',
  audio: 'OVERVIEW_COUNT_AUDIO',
  transcriptions: 'OVERVIEW_COUNT_TRANSCRIPTIONS',
  agentRuns: 'OVERVIEW_COUNT_AGENT_RUNS',
}

/** One label and bare number per non-zero category, in the code-owned order. */
function countsHtml(counts: OverviewWorkCounts, chrome: OverviewChrome): string {
  const parts = OVERVIEW_WORK_COUNT_ORDER.filter((category) => counts[category] > 0).map(
    (category) =>
      `<span class="count"><span class="count-label">` +
      `${escapeHtml(chrome.strings[COUNT_LABEL_KEY[category]])}</span>` +
      `<span class="count-value">${counts[category]}</span></span>`,
  )
  return parts.length > 0 ? `<div class="counts">${parts.join('')}</div>\n` : ''
}

function sessionCard(session: OverviewSection, chrome: OverviewChrome): string {
  // Only an inlined picture may reach the page: a URL scheme would not resolve
  // once the file is copied, and the CSP allows nothing but `data:`.
  const picture =
    session.picture?.startsWith('data:image/') === true
      ? `<img class="picture" src="${escapeHtml(session.picture)}" alt="">\n`
      : ''
  const icon = session.icon
    ? `<span class="icon" aria-hidden="true">${escapeHtml(session.icon)}</span>`
    : ''
  return (
    `<article class="card">\n` +
    `<header class="card-head"><p class="title">${icon}${escapeHtml(session.title)}</p></header>\n` +
    `<div class="card-body">\n<div class="text">\n` +
    `<p class="summary">${escapeHtml(session.summary)}</p>\n` +
    countsHtml(session.counts, chrome) +
    `</div>\n` +
    picture +
    `</div>\n</article>`
  )
}

const STYLE = `
:root { color-scheme: light dark; --accent: #5b4be6; --accent: light-dark(#5b4be6, #a99bff); }
:root[data-theme='light'] { color-scheme: light; }
:root[data-theme='dark'] { color-scheme: dark; }
body { margin: 0; font: 16px/1.6 system-ui, sans-serif; }
main { max-width: 68rem; margin: 0 auto; padding: 3rem 1.5rem 4rem; }
.head { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin: 0 0 2rem; }
h1 { margin: 0; font-size: 1.75rem; line-height: 1.25; font-weight: 650; letter-spacing: -.02em; color: var(--accent); }
.theme-toggle { --knob: 0rem; --sun-opacity: 1; --moon-opacity: .45; flex: none; position: relative; display: inline-flex; align-items: center; justify-content: space-between; width: 3.75rem; height: 2rem; padding: 0 .45rem; border: 1px solid rgba(127, 127, 127, .35); border-radius: 999px; background: rgba(127, 127, 127, .1); color: var(--accent); cursor: pointer; }
.theme-toggle:hover { background: rgba(127, 127, 127, .16); }
.theme-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.theme-toggle .toggle-knob { position: absolute; top: 50%; left: .2rem; width: 1.55rem; height: 1.55rem; margin-top: -.775rem; border-radius: 50%; background: color-mix(in srgb, var(--accent) 22%, transparent); transform: translateX(var(--knob)); }
.theme-toggle svg { position: relative; width: 1rem; height: 1rem; }
.theme-toggle .icon-sun { opacity: var(--sun-opacity); }
.theme-toggle .icon-moon { opacity: var(--moon-opacity); }
@media (prefers-color-scheme: dark) { .theme-toggle { --knob: 1.8rem; --sun-opacity: .45; --moon-opacity: 1; } }
:root[data-theme='light'] .theme-toggle { --knob: 0rem; --sun-opacity: 1; --moon-opacity: .45; }
:root[data-theme='dark'] .theme-toggle { --knob: 1.8rem; --sun-opacity: .45; --moon-opacity: 1; }
.cards { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-auto-rows: 1fr; gap: 1.25rem; }
.card { display: flex; flex-direction: column; min-height: 13rem; padding: 1.15rem 1.35rem 1.35rem; border: 1px solid rgba(127, 127, 127, .25); border-radius: 1rem; background: rgba(127, 127, 127, .06); background: color-mix(in srgb, var(--accent) 6%, transparent); box-shadow: 0 1px 2px rgba(0, 0, 0, .05); }
.card-head { padding-bottom: .65rem; margin-bottom: .85rem; border-bottom: 1px solid rgba(127, 127, 127, .2); }
.title { margin: 0; font-size: 1.05rem; line-height: 1.35; font-weight: 600; color: var(--accent); }
.icon { margin-right: .4rem; }
.card-body { display: flex; flex: 1; gap: 1rem; align-items: flex-start; }
.text { flex: 1; align-self: stretch; min-width: 0; display: flex; flex-direction: column; }
.picture { flex: none; width: 7.5rem; height: 7.5rem; object-fit: cover; border-radius: .65rem; background: rgba(127, 127, 127, .12); }
.summary { margin: 0 0 .85rem; opacity: .92; white-space: pre-wrap; }
.counts { display: flex; flex-wrap: wrap; gap: .35rem 1rem; margin-top: auto; font-size: .85rem; }
.count { display: inline-flex; align-items: baseline; gap: .3rem; opacity: .85; }
.count-label { opacity: .8; }
.count-value { font-weight: 650; font-variant-numeric: tabular-nums; }
.note { margin: 1.5rem 0 0; padding: .65rem .9rem; font-size: .9rem; border-left: .2rem solid rgba(127, 127, 127, .5); background: rgba(127, 127, 127, .08); }
@media (max-width: 48rem) { .cards { grid-template-columns: minmax(0, 1fr); } }
@media print { .theme-toggle { display: none; } .cards { display: block; } .card { break-inside: avoid; margin-bottom: 1rem; } }
`

// Reads and writes no storage, and is the only script the CSP admits.
const THEME_SCRIPT = `(function () {
  var media = window.matchMedia('(prefers-color-scheme: dark)');
  var root = document.documentElement;
  var toggle = document.getElementById('theme-toggle');
  var pinned = false;
  function apply(dark) {
    root.setAttribute('data-theme', dark ? 'dark' : 'light');
    if (toggle) toggle.setAttribute('aria-checked', dark ? 'true' : 'false');
  }
  apply(media.matches);
  media.addEventListener('change', function (event) {
    if (!pinned) apply(event.matches);
  });
  if (toggle) toggle.addEventListener('click', function () {
    pinned = true;
    apply(root.getAttribute('data-theme') !== 'dark');
  });
})();
`

function themeHash(): string {
  return createHash('sha256').update(THEME_SCRIPT).digest('base64')
}

export function renderOverviewHtml(overview: OverviewDocument, chrome: OverviewChrome): string {
  const from = overviewDateTime(overview.window.from)
  const to = overviewDateTime(overview.window.to)
  const title = chromeHtml(chrome, 'OVERVIEW_PAGE_TITLE', { from, to })
  const themeLabel = chromeHtml(chrome, 'OVERVIEW_THEME_DARK')
  const footnotes =
    footnote(chrome, 'OVERVIEW_OMITTED_NOTE', overview.omitted, 'omitted', overview.locale) +
    footnote(chrome, 'OVERVIEW_BEHIND_NOTE', overview.behind, 'behind', overview.locale)

  return `<!doctype html>
<html lang="${escapeHtml(overview.locale)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'sha256-${themeHash()}'">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<header class="head"><h1>${title}</h1>
<button type="button" id="theme-toggle" class="theme-toggle" role="switch" aria-checked="false" aria-label="${themeLabel}">
<span class="toggle-knob" aria-hidden="true"></span>
<svg class="icon-sun" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v2.25m6.364.386-1.591 1.591M21 12h-2.25m-.386 6.364-1.591-1.591M12 18.75V21m-4.773-4.227-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0Z"/></svg>
<svg class="icon-moon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.752 15.002A9.72 9.72 0 0 1 18 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 0 0 3 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 0 0 9.002-5.998Z"/></svg>
</button></header>
<div class="cards">
${overview.sessions.map((session) => sessionCard(session, chrome)).join('\n')}
</div>
${footnotes}</main>
<script>${THEME_SCRIPT}</script>
</body>
</html>
`
}
