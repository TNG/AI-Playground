import fs from 'fs'
import path from 'path'
import AdmZip from 'adm-zip'
import type {
  FullConfig,
  FullResult,
  Reporter,
  TestCase,
  TestError,
  TestResult,
  TestStep,
} from '@playwright/test/reporter'

// A small digest of a run, small enough to copy to another machine: `<output>/failures/` holds
// summary.md, summary.json and, per failed test, error.md with its last step screenshots, and
// `<output>/failures.zip` packs it. Each failure is written as its test ends, so a run that dies
// later keeps it. runGuideLoop.mjs reads summary.json.

const FOLDER = 'failures'
const LAST_SCREENSHOTS = 3
const OUTPUT_TAIL_LINES = 80
const FAILED = new Set<TestResult['status']>(['failed', 'timedOut', 'interrupted'])

// Errors of the Hybrid Cloud provider, not of AI Playground: tagged so they don't hide real ones.
const PROVIDER_ERRORS = [
  /is currently not available/i,
  /\b401\b.*Invalid token/i,
  /Connect Timeout Error|Request timed out/i,
  /should be offered by the Hybrid Cloud provider/,
]

export type DigestTest = {
  title: string
  file: string
  status: TestResult['status']
  durationMs: number
  failingStep?: string
  cause?: 'provider'
  error?: string
  /** The test's folder under `failures/`, when it failed. */
  folder?: string
}

export type DigestSummary = {
  status: FullResult['status'] | 'running'
  startedAt: string
  /** Errors outside any test: a global setup, a config or a worker crash. */
  errors: string[]
  tests: DigestTest[]
}

const stripAnsi = (text: string) => text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)

const errorText = (error: TestError) => stripAnsi(error.stack ?? error.message ?? '')

/** The title path of the deepest step that failed, e.g. "1c/1e. Viewport: … › expect.toBeVisible". */
function failingStep(steps: TestStep[], trail: string[] = []): string | undefined {
  const failed = steps.find((step) => step.error)
  if (!failed) return undefined
  const here = [...trail, failed.title]
  return failingStep(failed.steps, here) ?? here.join(' › ')
}

function outputTail(result: TestResult): string {
  const text = [...result.stdout, ...result.stderr].map((chunk) => chunk.toString()).join('')
  return stripAnsi(text).split('\n').slice(-OUTPUT_TAIL_LINES).join('\n')
}

function causeOf(result: TestResult): 'provider' | undefined {
  const text = result.errors.map((error) => stripAnsi(error.message ?? '')).join('\n')
  return PROVIDER_ERRORS.some((pattern) => pattern.test(text)) ? 'provider' : undefined
}

function errorMarkdown(test: TestCase, result: TestResult, entry: DigestTest): string {
  const screenshots = lastScreenshots(result)
  const traces = result.attachments.filter((a) => a.name === 'trace' && a.path)
  const trace = traces.find((a) => a.path!.endsWith('electron-trace.zip')) ?? traces[0]
  return [
    `# ${test.title}`,
    '',
    `- File: ${entry.file}`,
    `- Status: ${result.status} after ${Math.round(result.duration / 1000)} s`,
    `- Failing step: ${entry.failingStep ?? 'unknown'}`,
    ...(entry.cause ? ['- Cause: the Hybrid Cloud provider, not AI Playground'] : []),
    ...test.annotations.map((a) => `- ${a.type}: ${a.description ?? ''}`),
    ...(trace ? [`- Trace (on the machine that ran it): ${trace.path}`] : []),
    `- Screenshots here: ${screenshots.map((s) => s.name).join(' | ') || 'none'}`,
    '',
    '## Error',
    '',
    '```',
    result.errors.map(errorText).join('\n\n') || 'no error recorded',
    '```',
    '',
    `## Last ${OUTPUT_TAIL_LINES} lines of output`,
    '',
    '```',
    outputTail(result),
    '```',
    '',
  ].join('\n')
}

function lastScreenshots(result: TestResult) {
  return result.attachments
    .filter((a) => a.contentType === 'image/png' && a.path && fs.existsSync(a.path))
    .slice(-LAST_SCREENSHOTS)
}

function summaryMarkdown(summary: DigestSummary): string {
  const cell = (text = '') => text.replace(/\|/g, '\\|').replace(/\n/g, ' ')
  const counts = new Map<string, number>()
  for (const t of summary.tests) counts.set(t.status, (counts.get(t.status) ?? 0) + 1)
  return [
    `# E2E run: ${summary.status}`,
    '',
    `Started ${summary.startedAt}; ${[...counts].map(([s, n]) => `${n} ${s}`).join(', ') || 'no tests'}.`,
    '',
    ...(summary.errors.length > 0
      ? ['## Errors outside any test', '', '```', ...summary.errors, '```', '']
      : []),
    '| Test | Status | Seconds | Failing step | Cause | Error |',
    '| --- | --- | --- | --- | --- | --- |',
    ...summary.tests
      .map((t) =>
        [
          t.folder ? `[${cell(t.title)}](${encodeURI(t.folder)}/error.md)` : cell(t.title),
          t.status,
          String(Math.round(t.durationMs / 1000)),
          cell(t.failingStep),
          t.cause ?? '',
          cell(t.error),
        ].join(' | '),
      )
      .map((row) => `| ${row} |`),
    '',
  ].join('\n')
}

// Playwright constructs reporters with `new`, so this one is a class.
export default class FailureDigestReporter implements Reporter {
  private dir = ''
  private readonly taken = new Set<string>()
  private readonly summary: DigestSummary = {
    status: 'running',
    startedAt: new Date().toISOString(),
    errors: [],
    tests: [],
  }

  onBegin(config: FullConfig): void {
    const output = config.projects[0]?.outputDir ?? path.join(config.rootDir, 'test-results')
    this.dir = path.join(output, FOLDER)
  }

  onError(error: TestError): void {
    this.summary.errors.push(errorText(error))
    this.writeSummary()
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const entry: DigestTest = {
      title: test.title,
      file: path.relative(process.cwd(), test.location.file),
      status: result.status,
      durationMs: result.duration,
    }
    if (FAILED.has(result.status)) {
      entry.failingStep = failingStep(result.steps)
      entry.cause = causeOf(result)
      entry.error = stripAnsi(result.errors[0]?.message ?? '').split('\n')[0]
      entry.folder = this.writeFailure(test, result, entry)
    }
    this.summary.tests.push(entry)
    this.writeSummary()
  }

  onEnd(result: FullResult): void {
    this.summary.status = result.status
    this.writeSummary()
    const zip = new AdmZip()
    zip.addLocalFolder(this.dir, FOLDER)
    zip.writeZip(path.join(path.dirname(this.dir), `${FOLDER}.zip`))
  }

  printsToStdio(): boolean {
    return false
  }

  private writeFailure(test: TestCase, result: TestResult, entry: DigestTest): string {
    let folder = slug(test.title) || 'test'
    for (let n = 2; this.taken.has(folder); n++) folder = `${slug(test.title)}-${n}`
    this.taken.add(folder)
    const dir = path.join(this.dir, folder)
    fs.mkdirSync(dir, { recursive: true })
    lastScreenshots(result).forEach((shot, index) => {
      const name = `${index + 1}-${slug(shot.name) || 'screenshot'}.png`
      fs.copyFileSync(shot.path!, path.join(dir, name))
    })
    fs.writeFileSync(path.join(dir, 'error.md'), errorMarkdown(test, result, entry))
    return folder
  }

  // Made on first write, after Playwright has cleared the output folder for the run.
  private writeSummary(): void {
    fs.mkdirSync(this.dir, { recursive: true })
    fs.writeFileSync(path.join(this.dir, 'summary.json'), JSON.stringify(this.summary, null, 2))
    fs.writeFileSync(path.join(this.dir, 'summary.md'), summaryMarkdown(this.summary))
  }
}
