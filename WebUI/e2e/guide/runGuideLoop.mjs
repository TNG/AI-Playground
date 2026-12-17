#!/usr/bin/env node
// Runs the Getting Started exercises again and again, each run straight into its own folder, so a
// crash, a Ctrl+C or a rerun never overwrites or loses a finished run:
//
//   e2e-runs/<batch>/in-progress/run-007/   the run under way (sorted on the next start if orphaned)
//                    passed/run-001/         test-results (traces, screenshots, failures/ digest), console.log
//                    failed/run-004/
//                    failures/run-004--<test>/   the digest's error.md + last step screenshots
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
const DIGEST = 'failures'
const DIGEST_REPORTER = path.join(WEBUI_DIR, 'e2e', 'failureDigestReporter.ts')
const INCOMPLETE_TAIL_LINES = 160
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

/**
 * Puts back whatever part of the Hybrid Cloud provider the e2e userData lost: the key files (with
 * the Local State that decrypts them) and the provider config. Never reads the key.
 */
function restoreHybridProvider() {
  if (!fs.existsSync(HYBRID_BACKUP_DIR)) {
    if (process.env.E2E_HYBRID_MODEL) log('no Hybrid Cloud backup; run npm run e2e:hybrid:setup')
    return
  }
  const keyFiles = fs
    .readdirSync(HYBRID_BACKUP_DIR)
    .filter((file) => /^cloud-provider-.+\.json$/.test(file))
  if (keyFiles.some((file) => !fs.existsSync(path.join(USER_DATA_DIR, file)))) {
    fs.mkdirSync(USER_DATA_DIR, { recursive: true })
    for (const file of ['Local State', ...keyFiles]) {
      fs.copyFileSync(path.join(HYBRID_BACKUP_DIR, file), path.join(USER_DATA_DIR, file))
    }
    log('restored the Hybrid Cloud key into the e2e userData')
  }
  const prefsFile = path.join(USER_DATA_DIR, 'AI-Playground', 'preferences.json')
  let prefs
  try {
    prefs = JSON.parse(fs.readFileSync(prefsFile, 'utf8'))
  } catch {
    // absent or unreadable: the app would start from defaults anyway
  }
  const backup = JSON.parse(fs.readFileSync(path.join(HYBRID_BACKUP_DIR, 'cloudMode.json'), 'utf8'))
  const current = prefs?.sections?.cloudMode
  const providers = current?.providers ?? []
  const missing = (backup.providers ?? []).filter((p) => !providers.some((c) => c.id === p.id))
  if (current && missing.length === 0) return
  // A section the app rewrote since keeps its own settings; only the backed-up providers return.
  const merged = { ...backup, ...current, providers: [...providers, ...missing] }
  if (!merged.providers.some((p) => p.id === merged.selectedProviderId)) {
    merged.selectedProviderId = backup.selectedProviderId
  }
  prefs = { schemaVersion: 1, ...prefs, sections: { ...prefs?.sections, cloudMode: merged } }
  fs.mkdirSync(path.dirname(prefsFile), { recursive: true })
  fs.writeFileSync(prefsFile, JSON.stringify(prefs, null, 2))
  log('restored the Hybrid Cloud provider config into the e2e userData')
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
    `--reporter=list,${DIGEST_REPORTER}`,
    ...playwrightArgs,
  ]
  const child = spawn(process.execPath, args, {
    cwd: WEBUI_DIR,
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

/** The run's digest from failureDigestReporter.ts, or undefined when Playwright never wrote one. */
function readDigest(runDir) {
  try {
    const file = path.join(runDir, 'test-results', DIGEST, 'summary.json')
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

function runResult(digest) {
  const tests = digest?.tests ?? []
  const failed = tests.filter((t) => FAILED_STATUSES.has(t.status))
  const errors = digest?.errors ?? []
  const ran = tests.filter((t) => t.status !== 'skipped')
  const ended = digest !== undefined && digest.status !== 'running'
  const incomplete = !ended || ran.length === 0 || errors.length > 0
  return { tests, failed, errors, incomplete }
}

function writeIncomplete(failureDir, runDir, why) {
  fs.mkdirSync(failureDir, { recursive: true })
  let tail = ''
  try {
    tail = stripAnsi(fs.readFileSync(path.join(runDir, 'console.log'), 'utf8'))
      .split('\n')
      .slice(-INCOMPLETE_TAIL_LINES)
      .join('\n')
  } catch {
    // no console log either
  }
  fs.writeFileSync(
    path.join(failureDir, 'error.md'),
    `# Run incomplete\n\n${why}\n\n## Last lines of console.log\n\n\`\`\`\n${tail}\n\`\`\`\n`,
  )
}

/** Traces and videos only: the digest and its zip are what a pruned run is kept for. */
function prune(dir) {
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const digestZip = entry.name === `${DIGEST}.zip`
    if (entry.isFile() && !digestZip && /\.(zip|webm)$/i.test(entry.name)) {
      fs.rmSync(path.join(entry.parentPath, entry.name))
    }
  }
}

function summaryRows(runName, digest) {
  const { tests, errors, incomplete } = runResult(digest)
  const rows = tests.map((t) => [
    runName,
    t.title,
    t.status,
    Math.round(t.durationMs / 1000),
    t.failingStep ?? '',
    t.cause ?? '',
    t.error ?? '',
  ])
  if (incomplete) rows.push([runName, '(run)', 'incomplete', '', '', '', errors[0] ?? ''])
  return rows
}

function sortedRuns(batchDir) {
  return ['passed', 'failed']
    .flatMap((bucket) => {
      const dir = path.join(batchDir, bucket)
      if (!fs.existsSync(dir)) return []
      return fs
        .readdirSync(dir)
        .filter((name) => /^run-\d+$/.test(name))
        .map((name) => ({ name, dir: path.join(dir, name) }))
    })
    .sort((a, b) => Number(a.name.slice(4)) - Number(b.name.slice(4)))
}

/**
 * Rewrites summary.csv from the digests of every sorted run. A digest moves with its run in one
 * rename, so the next rebuild makes good a crash at any point, and rows are never doubled.
 */
function rebuildSummary(batchDir) {
  const rows = sortedRuns(batchDir).flatMap((run) => summaryRows(run.name, readDigest(run.dir)))
  const file = path.join(batchDir, 'summary.csv')
  const header = 'run,test,status,duration_s,failing_step,cause,error\n'
  const body = rows.map((row) => row.map(csvCell).join(',') + '\n').join('')
  fs.writeFileSync(`${file}.tmp`, header + body)
  fs.renameSync(`${file}.tmp`, file)
}

/** Sorts a finished (or orphaned) run into passed/ or failed/; returns which. */
function finalize(batchDir, runName, prunePassed) {
  const runDir = path.join(batchDir, 'in-progress', runName)
  const failuresDir = path.join(batchDir, 'failures')
  const digest = readDigest(runDir)
  const { failed, errors, incomplete } = runResult(digest)
  const outcome = failed.length > 0 || incomplete ? 'failed' : 'passed'
  const finalRunDir = path.join(batchDir, outcome, runName)

  for (const test of failed.filter((t) => t.folder)) {
    fs.cpSync(
      path.join(runDir, 'test-results', DIGEST, test.folder),
      path.join(failuresDir, `${runName}--${test.folder}`),
      { recursive: true },
    )
  }
  if (incomplete) {
    const why = !digest
      ? 'No digest: Playwright did not start reporting (crash or kill before the first test).'
      : digest.status === 'running'
        ? 'The run ended before Playwright finished it (crash, kill or Ctrl+C).'
        : errors.length > 0
          ? `Playwright reported errors outside any test:\n\n${errors.join('\n\n')}`
          : 'No test ran (all skipped, or none matched).'
    writeIncomplete(path.join(failuresDir, `${runName}--incomplete`), runDir, why)
  }

  fs.mkdirSync(path.dirname(finalRunDir), { recursive: true })
  fs.renameSync(runDir, finalRunDir)
  if (outcome === 'passed' && prunePassed) prune(finalRunDir)
  rebuildSummary(batchDir)
  const providerOnly =
    !incomplete && failed.length > 0 && failed.every((t) => t.cause === 'provider')
  const note = providerOnly ? ' (provider errors only)' : ''
  log(`${runName}: ${outcome}${note} → ${path.relative(WEBUI_DIR, finalRunDir)}`)
  return outcome
}

/**
 * Runs left in in-progress/ by a crash or kill, in any batch, are sorted before anything new
 * starts, and a batch's summary is rebuilt in case a crash came between a sort and its rebuild.
 * A batch from before the digest has nothing to rebuild from, so its summary is left as it is.
 */
function recoverOrphans(prunePassed) {
  if (!fs.existsSync(RUNS_ROOT)) return
  for (const batch of fs.readdirSync(RUNS_ROOT)) {
    const batchDir = path.join(RUNS_ROOT, batch)
    const inProgress = path.join(batchDir, 'in-progress')
    for (const runName of fs.existsSync(inProgress) ? fs.readdirSync(inProgress) : []) {
      log(`sorting the orphaned ${batch}/${runName}`)
      finalize(batchDir, runName, prunePassed)
    }
    if (sortedRuns(batchDir).some((run) => readDigest(run.dir))) rebuildSummary(batchDir)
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
