import { ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { app, BrowserWindow } from 'electron'
import getPort, { portNumbers } from 'get-port'
import type { LocalSettings } from '../../kernel/localSettings.ts'
import { GitService, LongLivedPythonApiService, createEnhancedErrorDetails } from './service.ts'
import {
  aipgBaseDir,
  ensureManagedPython,
  syncUpstreamProject,
  venvIsUsable,
  venvManagedPythonVersion,
} from '../install/uvBasedBackends/uv.ts'
import {
  killStaleProcesses,
  spawnBackend,
  terminateProcessTree,
} from '../install/processLifecycle.ts'
import { getBundledBackendVersionSync } from '../remoteUpdates.ts'
import type { HermesDashboardPhase, HermesDashboardProblem } from '@/types/agentIpc'
import {
  buildHermesConfig,
  buildHermesEnv,
  configModelDefault,
  HERMES_MIN_CONTEXT,
  HERMES_PROXY_MODEL,
  hermesConfigVersion,
  hermesGatewayBusy,
  hermesShellEnv,
  staleGatewayReason,
  type HermesEndpoint,
} from './hermesConfig.ts'

const HERMES_REMOTE = 'https://github.com/NousResearch/hermes-agent.git'
// A full patch: a minor alone reuses any managed 3.14 already installed, down to 3.14.4, whose
// SQLite 3.50.4 has the WAL-reset corruption bug Hermes warns about (3.14.9+ ship 3.53.1+).
const HERMES_PYTHON = '3.14.11'
const DASHBOARD_READY_TIMEOUT_MS = 2 * 60_000
const FRONTEND_BUILD_TIMEOUT_MS = 20 * 60_000
// Hermes waits up to 30 minutes for another build's lock before its own build starts.
const WEBAPP_BUILD_TIMEOUT_MS = 45 * 60_000
const FRONTEND_BUILD_MARKER = 'AIPG_BUILDING_HERMES_FRONTENDS'
const DASHBOARD_BUILD_LINE = 'Building web UI'
const CONFIG_WATCH_DEBOUNCE_MS = 300
const GATEWAY_HEALTH_TIMEOUT_MS = 5000
const GATEWAY_IDLE_POLL_MS = 1000
const WEBAPP_READY_TIMEOUT_MS = 2 * 60_000
const WEBAPP_POLL_MS = 500

// Hermes' own builders, so its freshness receipts decide: current builds are left alone, and a
// later change to the checkout is still rebuilt lazily by Hermes itself.
const PREPARE_FRONTENDS_SCRIPT = `
import sys
from pathlib import Path
from hermes_cli.main_web_build import _build_web_ui, _web_ui_build_needed
from hermes_cli.main_tui_launch import _find_bundled_tui, _make_tui_argv, _tui_need_rebuild
root = Path(sys.argv[1])
web, tui = root / "web", root / "ui-tui"
web_stale = (web / "package.json").exists() and _web_ui_build_needed(web)
tui_stale = _find_bundled_tui() is None and _tui_need_rebuild(tui)
if web_stale or tui_stale:
    print("${FRONTEND_BUILD_MARKER}", flush=True)
ok = not web_stale or _build_web_ui(web)
if tui_stale:
    try:
        _make_tui_argv(tui, False)
    except SystemExit:
        ok = False
sys.exit(0 if ok else 1)
`

export function hermesDashboardError(problem: HermesDashboardProblem, message: string): Error {
  return Object.assign(new Error(message), { problem })
}

export function hermesDashboardProblemOf(error: unknown): HermesDashboardProblem | undefined {
  const problem = (error as { problem?: unknown } | null)?.problem
  return typeof problem === 'string' ? (problem as HermesDashboardProblem) : undefined
}

/** Where AIPG's own endpoints are, for Hermes to call back into. Set by the integration wiring. */
export type HermesIntegrationEndpoints = { llm: HermesEndpoint; mcp?: HermesEndpoint }

export type HermesCli = { bin: string; env: NodeJS.ProcessEnv; cwd: string }

export type HermesApiAccess = { baseUrl: string; headers: Record<string, string> }

/** `missing` and `stale` bundles need `hermes webapp --build-only` (install or update). */
export type HermesWebappReadiness = 'serving' | 'starting' | 'missing' | 'stale' | 'stopped'

/** What the integration layer hears about the dashboard, which AIPG does not drive. */
export type HermesDashboardHooks = {
  /** Hermes' model picker (Webapp or dashboard) wrote another `model.default`. */
  onModelPicked?: (id: string) => void
  onDashboardRunning?: (running: boolean) => void
  /** The gateway started or stopped serving its Webapp. */
  onWebappServing?: (serving: boolean) => void
}

export type HermesRunSettings = {
  workspaceDir?: string
  contextLength?: number
  model?: string
  /** Hermes' own file and terminal toolsets, which run outside any sandbox. */
  fileTools?: boolean
  /** Hermes reads it only at startup, like `terminal.cwd`. */
  toolSearch?: boolean
}

function isOlderPython(running: string, pinned: string): boolean {
  const [a, b] = [running, pinned].map((version) => version.split('.').map(Number))
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i]
  return false
}

export class HermesBackendService extends LongLivedPythonApiService {
  readonly serviceFolder = 'hermes-agent'
  readonly serviceDir = path.resolve(path.join(aipgBaseDir, this.serviceFolder))
  readonly pythonEnvDir = path.resolve(path.join(this.serviceDir, '.venv'))
  /** Kept apart from `~/.hermes` / `%LOCALAPPDATA%\hermes`, so a Hermes the user runs themselves is never touched. */
  readonly hermesHome = path.join(app.getPath('userData'), 'hermes')
  devices: InferenceDevice[] = [{ id: '*', name: 'Auto select device', selected: true }]
  readonly git = new GitService()
  isSetUp = false
  readonly isRequired = false
  healthEndpointUrl = `${this.baseUrl}/health`

  private apiKey = randomBytes(32).toString('hex')
  private readonly dashboardToken = randomBytes(32).toString('hex')
  private endpoints: HermesIntegrationEndpoints | null = null
  private endpointProvider: (() => Promise<HermesIntegrationEndpoints>) | null = null
  private dashboard: { process: ChildProcess; url: string } | null = null
  private dashboardStarting: Promise<string> | null = null
  private dashboardGeneration = 0
  private frontendBuild: ChildProcess | null = null
  private webappBuild: ChildProcess | null = null
  private pendingToolCatalog = ''
  private gatewayToolCatalog: string | null = null
  private gatewayWorkspaceDir: string | undefined = undefined
  private gatewayToolSearch: boolean | undefined = undefined
  private runSettings: HermesRunSettings = {}
  private writtenModel: string | undefined = undefined
  private checkoutConfigVersion: number | null | undefined = undefined
  private pythonUpgradeTried = false
  private configWatcher: fs.FSWatcher | null = null
  private configWatchTimer: ReturnType<typeof setTimeout> | null = null
  /** The gateway whose run the config watcher spans: Hermes' Webapp picks models in it. */
  private configGateway: ChildProcess | null = null
  private dashboardHooks: HermesDashboardHooks = {}
  /** Once per app run: a Webapp window's origin and sign-in must survive gateway restarts. */
  private webappPort: number | undefined = undefined
  private webappServing = false
  private webappCheck: Promise<HermesWebappReadiness> | null = null

  constructor(name: BackendServiceName, port: number, win: BrowserWindow, settings: LocalSettings) {
    super(name, port, win, settings)
    void this.publishInitialSetupStatus()
  }

  get revision(): string {
    return getBundledBackendVersionSync('hermes-backend')?.version ?? 'main'
  }

  get hermesBin(): string {
    return process.platform === 'win32'
      ? path.join(this.pythonEnvDir, 'Scripts', 'hermes.exe')
      : path.join(this.pythonEnvDir, 'bin', 'hermes')
  }

  /** Bearer key for the gateway's API server; rotated on every spawn. */
  getApiKey(): string {
    return this.apiKey
  }

  /** AIPG's proxy and MCP server start lazily, the first time the gateway needs them. */
  setIntegrationProvider(provider: () => Promise<HermesIntegrationEndpoints>): void {
    this.endpointProvider = provider
  }

  setDashboardHooks(hooks: HermesDashboardHooks): void {
    this.dashboardHooks = hooks
  }

  dashboardIsRunning(): boolean {
    return this.dashboard !== null && this.dashboard.process.exitCode === null
  }

  /** The gateway's API server while it runs; undefined otherwise. */
  gatewayAccess(): HermesApiAccess | undefined {
    return this.currentStatus === 'running'
      ? { baseUrl: this.baseUrl, headers: { authorization: `Bearer ${this.apiKey}` } }
      : undefined
  }

  /** The origin of the gateway's Webapp, once its port is picked. */
  webappUrl(): string | undefined {
    return this.webappPort === undefined ? undefined : `http://127.0.0.1:${this.webappPort}`
  }

  /** The Webapp listener's REST API while the gateway serves it, as last checked. */
  webappAccess(): HermesApiAccess | undefined {
    const baseUrl = this.webappUrl()
    return this.currentStatus === 'running' && this.webappServing && baseUrl
      ? { baseUrl, headers: { 'X-Hermes-Session-Token': this.dashboardToken } }
      : undefined
  }

  /** `/api/status` answers 503 until the gateway is ready; `/` 404s with no bundle, 503s if stale. */
  async webappReadiness(): Promise<HermesWebappReadiness> {
    const baseUrl = this.webappUrl()
    if (this.currentStatus !== 'running' || !baseUrl) return 'stopped'
    const statusOf = async (pathname: string) => {
      try {
        const response = await fetch(`${baseUrl}${pathname}`, {
          signal: AbortSignal.timeout(GATEWAY_HEALTH_TIMEOUT_MS),
        })
        await response.body?.cancel()
        return response.status
      } catch {
        return undefined
      }
    }
    const status = await statusOf('/api/status')
    const root = status === undefined || status === 503 ? undefined : await statusOf('/')
    const readiness: HermesWebappReadiness =
      root === 200 ? 'serving' : root === 404 ? 'missing' : root === 503 ? 'stale' : 'starting'
    this.setWebappServing(readiness === 'serving')
    return readiness
  }

  private setWebappServing(serving: boolean): void {
    if (Boolean(this.webappServing) === serving) return
    this.webappServing = serving
    this.dashboardHooks.onWebappServing?.(serving)
  }

  /** Every start checks the Webapp in the background, so the integration hears it serve again. */
  async start(): Promise<BackendStatus> {
    const status = await super.start()
    if (status === 'running' && !this.webappServing) {
      this.webappCheck ??= this.waitForWebapp()
        .catch((): HermesWebappReadiness => 'stopped')
        .finally(() => {
          this.webappCheck = null
        })
    }
    return status
  }

  /** Polls a starting gateway until its Webapp serves or cannot; `starting` after the timeout. */
  async waitForWebapp(
    options: { timeoutMs?: number; pollMs?: number; signal?: AbortSignal } = {},
  ): Promise<HermesWebappReadiness> {
    const deadline = Date.now() + (options.timeoutMs ?? WEBAPP_READY_TIMEOUT_MS)
    for (;;) {
      const readiness = await this.webappReadiness()
      if (readiness !== 'starting' || Date.now() >= deadline) {
        if (readiness === 'missing' || readiness === 'stale') {
          this.appLogger.warn(`Hermes' Webapp bundle is ${readiness}`, this.name)
        }
        return readiness
      }
      await pause(options.pollMs ?? WEBAPP_POLL_MS, undefined, { signal: options.signal })
    }
  }

  /** The dashboard's REST API while it runs, authenticated with the token AIPG started it with. */
  dashboardAccess(): HermesApiAccess | undefined {
    return this.dashboardIsRunning() && this.dashboard
      ? { baseUrl: this.dashboard.url, headers: { 'X-Hermes-Session-Token': this.dashboardToken } }
      : undefined
  }

  /** The model Hermes' UI shows between runs; a running gateway is told at once. */
  async showModel(model: string): Promise<void> {
    this.runSettings = { ...this.runSettings, model }
    if (this.writtenModel === model || this.currentStatus !== 'running') return
    await this.resolveConfigInputs()
    if (this.endpoints) this.writeRuntimeConfig(this.runSettings)
  }

  private async resolveConfigInputs(): Promise<void> {
    if (!this.endpoints && this.endpointProvider) this.endpoints = await this.endpointProvider()
    this.webappPort ??= await getPort({ port: portNumbers(19200, 19299) })
  }

  /**
   * Anything run from Hermes' venv: besides the gateway, dashboard and build, the agents start
   * their own (browser daemon, ad-hoc servers), and on Windows any of them locks the venv.
   */
  orphanExecutableDirs(): string[] {
    return [this.pythonEnvDir]
  }

  ownedPids(): number[] {
    return [
      this.encapsulatedProcess?.pid,
      this.dashboard?.process.pid,
      this.frontendBuild?.pid,
      this.webappBuild?.pid,
    ].filter((pid): pid is number => pid !== undefined)
  }

  async serviceIsSetUp(): Promise<boolean> {
    const result = fs.existsSync(this.hermesBin) && venvIsUsable(this.pythonEnvDir)
    this.appLogger.info(`Service ${this.name} isSetUp: ${result}`, this.name)
    return result
  }

  async detectDevices(): Promise<void> {}

  async getInstalledVersion(): Promise<{ version: string } | undefined> {
    if (!fs.existsSync(path.join(this.serviceDir, '.git'))) return undefined
    try {
      const head = await this.git.run(['-C', this.serviceDir, 'rev-parse', 'HEAD'])
      // The full SHA: the wizard compares it verbatim with the pin in backend-versions.json.
      return { version: head.trim() }
    } catch {
      return undefined
    }
  }

  async *set_up(): AsyncIterable<SetupProgress> {
    this.setStatus('installing')
    let currentStep = 'start'
    try {
      yield {
        serviceName: this.name,
        step: currentStep,
        status: 'executing',
        debugMessage: 'starting to set up Hermes Agent',
      }
      await this.git.ensureInstalled()

      currentStep = 'install hermes'
      yield {
        serviceName: this.name,
        step: currentStep,
        status: 'executing',
        debugMessage: `fetching hermes-agent ${this.revision}`,
      }
      await this.checkoutPinnedRevision()

      currentStep = 'install dependencies'
      yield {
        serviceName: this.name,
        step: currentStep,
        status: 'executing',
        debugMessage: 'installing Python 3.14 and Hermes dependencies',
      }
      await this.prepareCleanPythonEnv()
      await syncUpstreamProject(this.serviceDir, { python: HERMES_PYTHON, extras: ['all'] })
      await this.updateCachedVersion()

      currentStep = 'build dashboard'
      yield {
        serviceName: this.name,
        step: currentStep,
        status: 'executing',
        debugMessage: 'building the Hermes dashboard and its chat terminal',
      }
      if (!(await this.prepareFrontends())) {
        this.appLogger.warn('Hermes frontends not prebuilt; Hermes builds them on use', this.name)
      }

      currentStep = 'build webapp'
      yield {
        serviceName: this.name,
        step: currentStep,
        status: 'executing',
        debugMessage: "building Hermes' Webapp",
      }
      await this.buildWebapp()

      this.isSetUp = true
      this.setStatus('notYetStarted')
      currentStep = 'end'
      yield {
        serviceName: this.name,
        step: currentStep,
        status: 'success',
        debugMessage: 'Hermes Agent set up completely',
      }
    } catch (e) {
      this.appLogger.warn(`Set up of Hermes Agent failed due to ${e}`, this.name, true)
      this.setStatus('installationFailed')
      yield {
        serviceName: this.name,
        step: currentStep,
        status: 'failed',
        debugMessage: `Failed to set up Hermes Agent due to ${e}`,
        errorDetails: await createEnhancedErrorDetails(e, `${currentStep} operation`),
      }
    }
  }

  private async checkoutPinnedRevision(): Promise<void> {
    const gitDir = path.join(this.serviceDir, '.git')
    if (!fs.existsSync(gitDir)) {
      fs.rmSync(this.serviceDir, { recursive: true, force: true })
      await this.git.run(['clone', '--filter=blob:none', HERMES_REMOTE, this.serviceDir])
    } else {
      await this.git.run(['-C', this.serviceDir, 'fetch', 'origin'])
    }
    await this.git.run(['-C', this.serviceDir, 'checkout', '--force', this.revision])
    this.checkoutConfigVersion = undefined
  }

  /**
   * A venv set up before the patch pin runs uv's `cpython-3.14` link, which installing the pin
   * repoints, so it moves to the pinned Python without a reinstall. Tried once per app run.
   */
  private async upgradeOutdatedPython(): Promise<void> {
    if (this.pythonUpgradeTried) return
    this.pythonUpgradeTried = true
    const running = venvManagedPythonVersion(this.pythonEnvDir)
    if (!running || !isOlderPython(running, HERMES_PYTHON)) return
    this.appLogger.info(`Hermes runs Python ${running}; installing ${HERMES_PYTHON}`, this.name)
    try {
      await ensureManagedPython(HERMES_PYTHON)
    } catch (error) {
      this.appLogger.warn(`cannot install Python ${HERMES_PYTHON}: ${error}`, this.name)
    }
  }

  /** Read from the checkout rather than pinned here, so it moves with the Hermes pin. */
  private configVersion(): number | undefined {
    if (this.checkoutConfigVersion === undefined) {
      const source = path.join(this.serviceDir, 'hermes_cli', 'config_defaults.py')
      const version = fs.existsSync(source)
        ? hermesConfigVersion(fs.readFileSync(source, 'utf-8'))
        : undefined
      if (version === undefined) {
        this.appLogger.warn(
          'no _config_version in the Hermes checkout; config.yaml unstamped',
          this.name,
        )
      }
      this.checkoutConfigVersion = version ?? null
    }
    return this.checkoutConfigVersion ?? undefined
  }

  /** Writes the next run's `config.yaml`, also used when the gateway has to start for it. */
  async prepareRun(run: HermesRunSettings): Promise<void> {
    this.runSettings = { ...run, model: run.model ?? this.runSettings.model }
    await this.resolveConfigInputs()
    this.writeRuntimeConfig(this.runSettings)
  }

  /** Rewrites `config.yaml`; its `terminal.cwd` only reaches a gateway started after this. */
  private writeRuntimeConfig(run: HermesRunSettings): void {
    if (!this.endpoints) throw new Error('Hermes integration endpoints are not configured')
    fs.mkdirSync(this.hermesHome, { recursive: true })
    const config = buildHermesConfig({
      llm: this.endpoints.llm,
      mcp: this.endpoints.mcp,
      contextLength: run.contextLength ?? HERMES_MIN_CONTEXT * 2,
      model: run.model,
      workspaceDir: run.workspaceDir,
      fileTools: run.fileTools,
      toolSearch: run.toolSearch,
      configVersion: this.configVersion(),
      webappPort: this.webappPort,
    })
    this.writtenModel = run.model ?? HERMES_PROXY_MODEL
    fs.writeFileSync(path.join(this.hermesHome, 'config.yaml'), JSON.stringify(config, null, 2))
  }

  /** Hermes' picker rewrites `config.yaml`, often by rename, so the folder is watched, not the file. */
  private watchConfig(): void {
    if (this.configWatcher) return
    try {
      this.configWatcher = fs.watch(this.hermesHome, (_event, filename) => {
        if (filename !== null && String(filename) !== 'config.yaml') return
        if (this.configWatchTimer) clearTimeout(this.configWatchTimer)
        this.configWatchTimer = setTimeout(() => {
          this.configWatchTimer = null
          this.readPickedModel()
        }, CONFIG_WATCH_DEBOUNCE_MS)
      })
    } catch (error) {
      this.appLogger.warn(`cannot watch the Hermes config: ${error}`, this.name)
    }
  }

  private unwatchConfig(): void {
    if (this.configWatchTimer) clearTimeout(this.configWatchTimer)
    this.configWatchTimer = null
    this.configWatcher?.close()
    this.configWatcher = null
    this.configGateway = null
  }

  private readPickedModel(): void {
    let text: string
    try {
      text = fs.readFileSync(path.join(this.hermesHome, 'config.yaml'), 'utf-8')
    } catch {
      return
    }
    const picked = configModelDefault(text)
    if (!picked || picked === this.writtenModel || picked === HERMES_PROXY_MODEL) return
    this.writtenModel = picked
    this.runSettings = { ...this.runSettings, model: picked }
    this.dashboardHooks.onModelPicked?.(picked)
  }

  /** The `hermes` CLI as the gateway runs it, for offline commands such as a session export. */
  cli(): HermesCli {
    return { bin: this.hermesBin, env: this.childEnv(), cwd: this.hermesHome }
  }

  /** The venv's Python as the gateway runs, for scripts that speak to it through Hermes' client. */
  python(): HermesCli {
    return { bin: this.venvPythonPath, env: this.childEnv(), cwd: this.hermesHome }
  }

  private childEnv(): NodeJS.ProcessEnv {
    const pathSep = process.platform === 'win32' ? ';' : ':'
    return {
      ...process.env,
      HERMES_HOME: this.hermesHome,
      VIRTUAL_ENV: this.pythonEnvDir,
      PATH: [
        path.join(this.pythonEnvDir, process.platform === 'win32' ? 'Scripts' : 'bin'),
        process.env.PATH,
        path.join(this.git.dir, 'cmd'),
      ].join(pathSep),
      ...hermesShellEnv(process.platform, this.git.dir, process.env.HERMES_GIT_BASH_PATH, (file) =>
        fs.existsSync(file),
      ),
      PYTHONNOUSERSITE: 'true',
      PYTHONIOENCODING: 'utf-8',
      HF_HUB_OFFLINE: '1',
    }
  }

  async spawnAPIProcess(): Promise<{
    process: ChildProcess
    didProcessExitEarlyTracker: Promise<boolean>
  }> {
    this.apiKey = randomBytes(32).toString('hex')
    this.setWebappServing(false)
    this.gatewayToolCatalog = this.pendingToolCatalog
    this.gatewayWorkspaceDir = this.runSettings.workspaceDir
    this.gatewayToolSearch = this.runSettings.toolSearch
    await this.upgradeOutdatedPython()
    await this.resolveConfigInputs()
    fs.mkdirSync(this.hermesHome, { recursive: true })
    fs.writeFileSync(path.join(this.hermesHome, '.env'), buildHermesEnv(this.port, this.apiKey))
    this.writeRuntimeConfig(this.runSettings)

    // A leftover gateway on this home holds the host lock with a stale port and key; without
    // --replace, `gateway run` attaches to it and exits 0. Gateways of other homes are never touched.
    const apiProcess = spawnBackend(this.hermesBin, ['gateway', 'run', '--replace'], {
      cwd: this.hermesHome,
      env: { ...this.childEnv(), HERMES_DASHBOARD_SESSION_TOKEN: this.dashboardToken },
    })
    const didProcessExitEarlyTracker = new Promise<boolean>((resolve) => {
      apiProcess.on('error', (error) => {
        this.appLogger.error(`encountered error of process in ${this.name} : ${error}`, this.name)
        resolve(true)
      })
      apiProcess.on('exit', () => {
        this.appLogger.error(`encountered unexpected exit in ${this.name}.`, this.name)
        if (this.configGateway === apiProcess) {
          this.unwatchConfig()
          this.setWebappServing(false)
        }
        resolve(true)
      })
    })
    this.configGateway = apiProcess
    this.watchConfig()
    return { process: apiProcess, didProcessExitEarlyTracker }
  }

  /**
   * Builds the dashboard and its chat terminal where they are stale. Unbuilt, the dashboard builds
   * its page before it listens and its chat terminal only once a browser has connected, so the page
   * shows a dead chat for minutes. False when a build failed; Hermes then retries on use.
   */
  async prepareFrontends(onBuilding?: () => void): Promise<boolean> {
    const child = spawnBackend(
      this.venvPythonPath,
      ['-c', PREPARE_FRONTENDS_SCRIPT, this.serviceDir],
      { cwd: this.serviceDir, env: this.childEnv() },
    )
    this.frontendBuild = child
    child.stdout?.on('data', (data: Buffer) => {
      const text = data.toString()
      if (text.includes(FRONTEND_BUILD_MARKER)) onBuilding?.()
      this.appLogger.info(`frontends: ${text.trim()}`, this.name)
    })
    child.stderr?.on('data', (data: Buffer) =>
      this.appLogger.warn(`frontends: ${data.toString().trim()}`, this.name),
    )
    const timeout = setTimeout(
      () => void terminateProcessTree(child, { name: this.name, appLogger: this.appLogger }),
      FRONTEND_BUILD_TIMEOUT_MS,
    )
    try {
      return await new Promise<boolean>((resolve) => {
        child.once('error', () => resolve(false))
        child.once('exit', (code) => resolve(code === 0))
      })
    } finally {
      clearTimeout(timeout)
      if (this.frontendBuild === child) this.frontendBuild = null
    }
  }

  /**
   * Builds the bundle the gateway serves as its Webapp; the gateway never builds it itself. Hermes'
   * receipt skips a current build. Downloads only Hermes' own Node tooling.
   */
  async buildWebapp(): Promise<void> {
    fs.mkdirSync(this.hermesHome, { recursive: true })
    const child = spawnBackend(this.hermesBin, ['webapp', '--build-only'], {
      cwd: this.hermesHome,
      env: this.childEnv(),
    })
    this.webappBuild = child
    let lastLine = ''
    const log = (data: Buffer, level: 'info' | 'warn') => {
      const text = data.toString().trim()
      if (!text) return
      lastLine = text.split('\n').at(-1) ?? lastLine
      this.appLogger[level](`webapp build: ${text}`, this.name)
    }
    child.stdout?.on('data', (data: Buffer) => log(data, 'info'))
    child.stderr?.on('data', (data: Buffer) => log(data, 'warn'))
    const timeout = setTimeout(
      () => void terminateProcessTree(child, { name: this.name, appLogger: this.appLogger }),
      WEBAPP_BUILD_TIMEOUT_MS,
    )
    try {
      const outcome = await new Promise<string | null>((resolve) => {
        child.once('error', (error) => resolve(String(error)))
        child.once('exit', (code) => resolve(code === 0 ? null : `exit code ${code}`))
      })
      if (outcome !== null) {
        throw new Error(
          `Hermes' Webapp build failed (${outcome})${lastLine ? `: ${lastLine}` : ''}`,
        )
      }
    } finally {
      clearTimeout(timeout)
      if (this.webappBuild === child) this.webappBuild = null
    }
  }

  /** Starts `hermes dashboard` on first use, telling the first caller what it waits on. */
  async ensureDashboard(onPhase?: (phase: HermesDashboardPhase) => void): Promise<string> {
    if (this.dashboard && this.dashboard.process.exitCode === null) return this.dashboard.url
    this.dashboardStarting ??= this.startDashboard(onPhase).finally(() => {
      this.dashboardStarting = null
    })
    return this.dashboardStarting
  }

  private async startDashboard(onPhase?: (phase: HermesDashboardPhase) => void): Promise<string> {
    const generation = this.dashboardGeneration
    const throwIfStopped = () => {
      if (generation !== this.dashboardGeneration) {
        throw hermesDashboardError('stopped', 'Hermes was stopped while its dashboard started')
      }
    }
    if (!(await this.serviceIsSetUp())) {
      throw hermesDashboardError('not-installed', 'Hermes Agent is not installed')
    }
    // A dashboard that finds no gateway launches its own, detached and outside AIPG's control,
    // which keeps the endpoints of the app run it started in and serves stale tools forever.
    if (this.currentStatus !== 'running') {
      onPhase?.('gateway')
      if ((await this.start()) !== 'running') {
        throw hermesDashboardError('gateway', 'Hermes gateway did not start')
      }
    }
    const prebuilt = await this.prepareFrontends()
    throwIfStopped()
    if (!prebuilt) {
      this.appLogger.warn('Hermes frontends not prebuilt; the dashboard builds them', this.name)
    }
    await this.resolveConfigInputs()
    this.writeRuntimeConfig(this.runSettings)
    const port = await getPort({ port: portNumbers(19100, 19199) })
    throwIfStopped()
    const url = `http://127.0.0.1:${port}`
    const child = spawnBackend(
      this.hermesBin,
      ['dashboard', '--no-open', '--host', '127.0.0.1', '--port', String(port)],
      {
        cwd: this.hermesHome,
        env: { ...this.childEnv(), HERMES_DASHBOARD_SESSION_TOKEN: this.dashboardToken },
      },
    )
    let deadline = Date.now() + DASHBOARD_READY_TIMEOUT_MS
    child.stdout?.on('data', (data: Buffer) => {
      const text = data.toString()
      if (text.includes(DASHBOARD_BUILD_LINE) && this.dashboard?.process === child) {
        deadline = Date.now() + FRONTEND_BUILD_TIMEOUT_MS
      }
      this.appLogger.info(`dashboard: ${text.trim()}`, this.name)
    })
    child.stderr?.on('data', (data: Buffer) =>
      this.appLogger.warn(`dashboard: ${data.toString().trim()}`, this.name),
    )
    this.dashboard = { process: child, url }
    child.once('exit', () => {
      if (this.dashboard?.process !== child) return
      this.dashboard = null
      this.dashboardHooks.onDashboardRunning?.(false)
    })
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw hermesDashboardError('exited', 'Hermes dashboard exited during startup')
      }
      try {
        if ((await fetch(url, { signal: AbortSignal.timeout(2000) })).ok) {
          this.dashboardHooks.onDashboardRunning?.(true)
          return url
        }
      } catch {
        // not listening yet
      }
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
    await this.stopDashboard()
    throw hermesDashboardError('timeout', 'Hermes dashboard did not start in time')
  }

  private async stopDashboard(): Promise<void> {
    const dashboard = this.dashboard
    this.dashboard = null
    if (dashboard) {
      this.dashboardHooks.onDashboardRunning?.(false)
      await terminateProcessTree(dashboard.process, { name: this.name, appLogger: this.appLogger })
    }
  }

  private async gatewayIsBusy(): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseUrl}/health/detailed`, {
        headers: { authorization: `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(GATEWAY_HEALTH_TIMEOUT_MS),
      })
      return response.ok && hermesGatewayBusy(await response.json())
    } catch {
      // A gateway that cannot answer is gone or wedged; neither has work worth waiting for.
      return false
    }
  }

  /** Resolves once the running gateway has no work in flight, which a restart would kill. */
  private async waitForIdleGateway(signal?: AbortSignal, onWaiting?: () => void): Promise<void> {
    let waiting = false
    while (this.currentStatus === 'running' && (await this.gatewayIsBusy())) {
      if (!waiting) {
        waiting = true
        this.appLogger.info('Waiting for the Hermes gateway to finish its work', this.name)
        onWaiting?.()
      }
      await pause(GATEWAY_IDLE_POLL_MS, undefined, { signal })
    }
  }

  /** Follows a Workspace rename, so a gateway started before the next run opens the folder. */
  followWorkspaceRename(from: string, to: string): void {
    const dir = this.runSettings.workspaceDir
    if (!dir) return
    const relative = path.relative(path.resolve(from), path.resolve(dir))
    if (relative.startsWith('..') || path.isAbsolute(relative)) return
    this.runSettings = { ...this.runSettings, workspaceDir: path.join(path.resolve(to), relative) }
    if (this.endpoints) this.writeRuntimeConfig(this.runSettings)
  }

  /**
   * Starts the gateway for the run {@link prepareRun} set up, restarting one that serves another
   * tool set or folder: Hermes discovers MCP tools and reads `terminal.cwd` only at startup. A
   * restart first waits for the gateway's own work, such as a dashboard chat or post-turn review.
   */
  async startForRun(
    catalog: string,
    hooks: { signal?: AbortSignal; onWaiting?: () => void; onStarting?: () => void } = {},
  ): Promise<BackendStatus> {
    const { signal, onWaiting, onStarting } = hooks
    const stale = staleGatewayReason(
      {
        toolCatalog: this.gatewayToolCatalog,
        workspaceDir: this.gatewayWorkspaceDir,
        toolSearch: this.gatewayToolSearch,
      },
      {
        toolCatalog: catalog,
        workspaceDir: this.runSettings.workspaceDir,
        toolSearch: this.runSettings.toolSearch,
      },
    )
    if (this.currentStatus === 'running' && stale) {
      this.appLogger.info(`The ${stale} changed; restarting the Hermes gateway`, this.name)
      await this.waitForIdleGateway(signal, onWaiting)
      onStarting?.()
      await super.stop()
    } else if (this.currentStatus !== 'running') {
      onStarting?.()
    }
    this.pendingToolCatalog = catalog
    return this.start()
  }

  async stop(): Promise<BackendStatus> {
    this.dashboardGeneration += 1
    for (const build of [this.frontendBuild, this.webappBuild]) {
      if (build) await terminateProcessTree(build, { name: this.name, appLogger: this.appLogger })
    }
    await this.stopDashboard()
    const status = await super.stop()
    this.unwatchConfig()
    this.setWebappServing(false)
    await killStaleProcesses(
      [{ name: this.name, label: 'venv', executableDirs: this.orphanExecutableDirs() }],
      { excludePids: this.ownedPids(), appLogger: this.appLogger },
    )
    return status
  }
}
