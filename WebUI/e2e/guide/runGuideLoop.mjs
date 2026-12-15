#!/usr/bin/env node
// Runs the Getting Started exercises again and again, each run straight into its own folder, so a
// crash, a Ctrl+C or a rerun never overwrites or loses a finished run:
//
//   e2e-runs/<batch>/in-progress/run-007/   the run under way (sorted on the next start if orphaned)
//                    passed/run-001/         test-results (traces, screenshots), results.json, console.log
//                    failed/run-004/
//                    failures/run-004--<test>/   error.md + the last step screenshots, small enough to read
//                    summary.csv
//
// See README.md beside this file. Usage (from WebUI/): npm run e2e:guide:loop -- [--runs 50] [--prune-passed] [--batch <name>]
//                                                [-- <playwright args, default: --grep @guide>]
// --prune-passed deletes the traces and videos of passing runs, keeping their results and screenshots.
// With E2E_HYBRID_MODEL set, the exercises' LLM runs on Hybrid Cloud (npm run e2e:hybrid:setup first).

import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const WEBUI_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const RUNS_ROOT = path.join(WEBUI_DIR, 'e2e-runs')
const PLAYWRIGHT_CLI = path.join(WEBUI_DIR, 'node_modules', '@playwright', 'test', 'cli.js')
const USER_DATA_DIR = path.join(
  process.platform === 'win32'
    ? (process.env.APPDATA ?? os.homedir())
    : path.join(os.homedir(), '.config'),
  'ai-playground-e2e',
)
const HYBRID_BACKUP_DIR = `${USER_DATA_DIR}-hybrid-backup`
const LAST_SCREENSHOTS = 3
const OUTPUT_TAIL_LINES = 80
const FAILED_STATUSES = new Set(['failed', 'timedOut', 'interrupted'])

function parseArgs(argv) {
  const options = {
    runs: 1,
    prunePassed: false,
    batch: undefined,
    playwright: ['--grep', '@guide'],
  }
  const split = argv.indexOf('--')
  const own = split === -1 ? argv : argv.slice(0, split)
  if (split !== -1) options.playwright = argv.slice(split + 1)
  for (let i = 0; i < own.length; i++) {
    const arg = own[i]
    if (arg === '--runs') options.runs = Number(own[++i])
    else if (arg === '--prune-passed') options.prunePassed = true
    else if (arg === '--batch') options.batch = own[++i]
    else throw new Error(`unknown argument ${arg}`)
  }
  if (!Number.isInteger(options.runs) || options.runs < 1) throw new Error('--runs needs a count')
  return options
}

const log = (message) => console.log(`[guide-loop] ${message}`)
const stripAnsi = (text) => text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
const slug = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)
const csvCell = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`

function timestamp() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`
}

function runNumbers(batchDir) {
  return ['in-progress', 'passed', 'failed'].flatMap((bucket) => {
    const dir = path.join(batchDir, bucket)
    if (!fs.existsSync(dir)) return []
    return fs
      .readdirSync(dir)
      .map((name) => /^run-(\d+)$/.exec(name)?.[1])
      .filter(Boolean)
      .map(Number)
  })
}

// ── Before a run ─────────────────────────────────────────────────────────────

function electronRunning() {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq electron.exe', '/NH'], {
        encoding: 'utf8',
      })
      return /electron\.exe/i.test(out)
    }
    execFileSync('pgrep', ['-f', 'electron'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/** One app per userData: a leftover instance makes the next launch attach to it. */
async function waitForNoElectron() {
  for (let waited = 0; electronRunning(); waited += 5) {
    if (waited >= 120) {
      throw new Error('an Electron process is still running; close every Electron and rerun')
    }
    if (waited === 0) log('waiting for a running Electron to exit...')
    await new Promise((resolve) => setTimeout(resolve, 5_000))
  }
}

/** Puts the Hybrid Cloud provider back when the e2e userData was deleted. Never reads the key. */
function restoreHybridProvider() {
  if (!fs.existsSync(HYBRID_BACKUP_DIR)) {
    if (process.env.E2E_HYBRID_MODEL) log('no Hybrid Cloud backup; run npm run e2e:hybrid:setup')
    return
  }
  const keyFiles = fs
    .readdirSync(HYBRID_BACKUP_DIR)
    .filter((file) => /^cloud-provider-.+\.json$/.test(file))
  if (keyFiles.every((file) => fs.existsSync(path.join(USER_DATA_DIR, file)))) return
  fs.mkdirSync(USER_DATA_DIR, { recursive: true })
  for (const file of ['Local State', ...keyFiles]) {
    fs.copyFileSync(path.join(HYBRID_BACKUP_DIR, file), path.join(USER_DATA_DIR, file))
  }
  const prefsFile = path.join(USER_DATA_DIR, 'AI-Playground', 'preferences.json')
  let prefs = { schemaVersion: 1, sections: {} }
  try {
    prefs = JSON.parse(fs.readFileSync(prefsFile, 'utf8'))
  } catch {
    // absent: the app reads the sections written here
  }
  prefs.sections = prefs.sections ?? {}
  prefs.sections.cloudMode = JSON.parse(
    fs.readFileSync(path.join(HYBRID_BACKUP_DIR, 'cloudMode.json'), 'utf8'),
  )
  fs.mkdirSync(path.dirname(prefsFile), { recursive: true })
  fs.writeFileSync(prefsFile, JSON.stringify(prefs, null, 2))
  log('restored the Hybrid Cloud provider into the e2e userData')
}

// ── A run ────────────────────────────────────────────────────────────────────

function runPlaywright(runDir, playwrightArgs) {
  const consoleLog = fs.createWriteStream(path.join(runDir, 'console.log'))
  const args = [
    PLAYWRIGHT_CLI,
    'test',
    '--config',
    'playwright-e2e.config.ts',
    '--output',
    path.join(runDir, 'test-results'),
    '--reporter=list,json',
    ...playwrightArgs,
  ]
  const child = spawn(process.execPath, args, {
    cwd: WEBUI_DIR,
    env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_FILE: path.join(runDir, 'results.json') },
    stdio: ['inherit', 'pipe', 'pipe'],
  })
  for (const [stream, sink] of [
    [child.stdout, process.stdout],
    [child.stderr, process.stderr],
  ]) {
    stream.on('data', (chunk) => {
      sink.write(chunk)
      consoleLog.write(chunk)
    })
  }
  return new Promise((resolve) => {
    child.on('close', (code) => consoleLog.end(() => resolve(code)))
  })
}

// ── After a run ──────────────────────────────────────────────────────────────

function testsOf(suite, file = suite.file) {
  const own = (suite.specs ?? []).flatMap((spec) =>
    spec.tests.map((t) => ({
      title: spec.title,
      file: spec.file ?? file,
      annotations: t.annotations ?? [],
      result: t.results.at(-1),
    })),
  )
  return [...own, ...(suite.suites ?? []).flatMap((child) => testsOf(child, file))]
}

/** The title path of the deepest step that failed, e.g. "1c/1e. Viewport: … › expect.toBeVisible". */
function failingStep(steps, trail = []) {
  for (const step of steps ?? []) {
    if (!step.error) continue
    return failingStep(step.steps, [...trail, step.title]) ?? [...trail, step.title].join(' › ')
  }
  return undefined
}

function outputTail(result) {
  const text = [...(result.stdout ?? []), ...(result.stderr ?? [])]
    .map((entry) => entry.text ?? Buffer.from(entry.buffer ?? '', 'base64').toString())
    .join('')
  return stripAnsi(text).split('\n').slice(-OUTPUT_TAIL_LINES).join('\n')
}

function writeFailure(failureDir, test, finalRunDir, runDir) {
  fs.mkdirSync(failureDir, { recursive: true })
  const { result } = test
  const attachments = result?.attachments ?? []
  const screenshots = attachments
    .filter((a) => a.contentType === 'image/png' && a.path && fs.existsSync(a.path))
    .slice(-LAST_SCREENSHOTS)
  screenshots.forEach((shot, index) => {
    const name = `${index + 1}-${slug(shot.name) || 'screenshot'}.png`
    fs.copyFileSync(shot.path, path.join(failureDir, name))
  })
  const trace = attachments.find((a) => a.name === 'trace' && a.path)?.path
  const errors = (result?.errors ?? []).map((e) => stripAnsi(e.stack ?? e.message ?? ''))
  const lines = [
    `# ${test.title}`,
    '',
    `- File: ${test.file}`,
    `- Status: ${result?.status ?? 'no result'} after ${Math.round((result?.duration ?? 0) / 1000)} s`,
    `- Failing step: ${failingStep(result?.steps) ?? 'unknown'}`,
    ...test.annotations.map((a) => `- ${a.type}: ${a.description ?? ''}`),
    `- Run folder: ${finalRunDir}`,
    ...(trace ? [`- Trace: ${trace.replace(runDir, finalRunDir)}`] : []),
    `- Screenshots here: ${screenshots.map((s) => s.name).join(' | ') || 'none'}`,
    '',
    '## Error',
    '',
    '```',
    errors.join('\n\n') || 'no error recorded',
    '```',
    '',
    `## Last ${OUTPUT_TAIL_LINES} lines of output`,
    '',
    '```',
    result ? outputTail(result) : '',
    '```',
    '',
  ]
  fs.writeFileSync(path.join(failureDir, 'error.md'), lines.join('\n'))
}

function writeIncomplete(failureDir, runDir, why) {
  fs.mkdirSync(failureDir, { recursive: true })
  let tail = ''
  try {
    tail = stripAnsi(fs.readFileSync(path.join(runDir, 'console.log'), 'utf8'))
      .split('\n')
      .slice(-OUTPUT_TAIL_LINES * 2)
      .join('\n')
  } catch {
    // no console log either
  }
  fs.writeFileSync(
    path.join(failureDir, 'error.md'),
    `# Run incomplete\n\n${why}\n\n## Last lines of console.log\n\n\`\`\`\n${tail}\n\`\`\`\n`,
  )
}

function prune(dir) {
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && /\.(zip|webm)$/i.test(entry.name)) {
      fs.rmSync(path.join(entry.parentPath, entry.name))
    }
  }
}

function appendSummary(batchDir, rows) {
  const file = path.join(batchDir, 'summary.csv')
  const header = fs.existsSync(file) ? '' : 'run,test,status,duration_s,failing_step,error\n'
  fs.appendFileSync(file, header + rows.map((row) => row.map(csvCell).join(',')).join('\n') + '\n')
}

/** Sorts a finished (or orphaned) run into passed/ or failed/; returns which. */
function finalize(batchDir, runName, prunePassed) {
  const runDir = path.join(batchDir, 'in-progress', runName)
  const failuresDir = path.join(batchDir, 'failures')
  let report
  try {
    report = JSON.parse(fs.readFileSync(path.join(runDir, 'results.json'), 'utf8'))
  } catch {
    report = undefined
  }
  const tests = report ? (report.suites ?? []).flatMap((suite) => testsOf(suite)) : []
  const ran = tests.filter((t) => t.result && t.result.status !== 'skipped')
  const failed = tests.filter((t) => FAILED_STATUSES.has(t.result?.status))
  const reportErrors = (report?.errors ?? []).map((e) => stripAnsi(e.message ?? ''))
  const incomplete = !report || ran.length === 0 || reportErrors.length > 0
  const outcome = failed.length > 0 || incomplete ? 'failed' : 'passed'
  const finalRunDir = path.join(batchDir, outcome, runName)

  for (const test of failed) {
    writeFailure(
      path.join(failuresDir, `${runName}--${slug(test.title)}`),
      test,
      finalRunDir,
      runDir,
    )
  }
  if (incomplete) {
    const why = !report
      ? 'No results.json: Playwright did not finish (crash, kill, or interrupted before reporting).'
      : reportErrors.length > 0
        ? `Playwright reported errors outside any test:\n\n${reportErrors.join('\n\n')}`
        : 'No test ran (all skipped, or none matched).'
    writeIncomplete(path.join(failuresDir, `${runName}--incomplete`), runDir, why)
  }

  fs.mkdirSync(path.dirname(finalRunDir), { recursive: true })
  fs.renameSync(runDir, finalRunDir)
  if (outcome === 'passed' && prunePassed) prune(finalRunDir)

  const rows = tests.map((t) => [
    runName,
    t.title,
    t.result?.status ?? 'no result',
    Math.round((t.result?.duration ?? 0) / 1000),
    FAILED_STATUSES.has(t.result?.status) ? (failingStep(t.result.steps) ?? '') : '',
    stripAnsi(t.result?.errors?.[0]?.message ?? '').split('\n')[0],
  ])
  if (incomplete) rows.push([runName, '(run)', 'incomplete', '', '', reportErrors[0] ?? ''])
  appendSummary(batchDir, rows)
  log(`${runName}: ${outcome} → ${path.relative(WEBUI_DIR, finalRunDir)}`)
  return outcome
}

/** Runs left in in-progress/ by a crash or kill, in any batch, are sorted before anything new starts. */
function recoverOrphans(prunePassed) {
  if (!fs.existsSync(RUNS_ROOT)) return
  for (const batch of fs.readdirSync(RUNS_ROOT)) {
    const inProgress = path.join(RUNS_ROOT, batch, 'in-progress')
    if (!fs.existsSync(inProgress)) continue
    for (const runName of fs.readdirSync(inProgress)) {
      log(`sorting the orphaned ${batch}/${runName}`)
      finalize(path.join(RUNS_ROOT, batch), runName, prunePassed)
    }
  }
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const batchDir = path.join(RUNS_ROOT, options.batch ?? timestamp())
  log(
    process.env.E2E_HYBRID_MODEL
      ? `LLM on Hybrid Cloud: ${process.env.E2E_HYBRID_MODEL}`
      : 'E2E_HYBRID_MODEL is not set: the exercises run on local models',
  )
  recoverOrphans(options.prunePassed)

  let stopping = false
  process.on('SIGINT', () => {
    if (!stopping) log('stopping after this run (Playwright is shutting down the current one)...')
    stopping = true
  })

  const tally = { passed: 0, failed: 0 }
  for (let i = 0; i < options.runs && !stopping; i++) {
    await waitForNoElectron()
    restoreHybridProvider()
    const runName = `run-${String(Math.max(0, ...runNumbers(batchDir)) + 1).padStart(3, '0')}`
    const runDir = path.join(batchDir, 'in-progress', runName)
    fs.mkdirSync(runDir, { recursive: true })
    log(`${runName} (${i + 1}/${options.runs}) → ${path.relative(WEBUI_DIR, runDir)}`)
    await runPlaywright(runDir, options.playwright)
    tally[finalize(batchDir, runName, options.prunePassed)]++
  }
  log(
    `done: ${tally.passed} passed, ${tally.failed} failed — ${path.relative(WEBUI_DIR, batchDir)}`,
  )
}

main().catch((error) => {
  console.error(`[guide-loop] ${error instanceof Error ? error.message : error}`)
  process.exit(1)
})
