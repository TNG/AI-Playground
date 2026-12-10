import { ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow } from 'electron'
import getPort, { portNumbers } from 'get-port'
import type { LocalSettings } from '../../kernel/localSettings.ts'
import { GitService, LongLivedPythonApiService, createEnhancedErrorDetails } from './service.ts'
import { aipgBaseDir, syncUpstreamProject, venvIsUsable } from '../install/uvBasedBackends/uv.ts'
import {
  spawnBackend,
  terminateProcessTree,
  type ProcessSignature,
} from '../install/processLifecycle.ts'
import { getBundledBackendVersionSync } from '../remoteUpdates.ts'
import { removeLabelledContainers } from '../containerRuntime.ts'
import type { HermesDashboardPhase, HermesDashboardProblem } from '@/types/agentIpc'
import {
  buildHermesConfig,
  buildHermesEnv,
  configModelDefault,
  HERMES_MIN_CONTEXT,
  HERMES_PROXY_MODEL,
  hermesShellEnv,
  staleGatewayReason,
  type HermesEndpoint,
} from './hermesConfig.ts'

const HERMES_REMOTE = 'https://github.com/NousResearch/hermes-agent.git'
const HERMES_PYTHON = '3.14'
const DASHBOARD_READY_TIMEOUT_MS = 2 * 60_000
const FRONTEND_BUILD_TIMEOUT_MS = 20 * 60_000
const FRONTEND_BUILD_MARKER = 'AIPG_BUILDING_HERMES_FRONTENDS'
const DASHBOARD_BUILD_LINE = 'Building web UI'
const CONFIG_WATCH_DEBOUNCE_MS = 300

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

export type HermesApiAccess = { baseUrl: string; headers: Record<string, string> }

/** What the integration layer hears about the dashboard, which AIPG does not drive. */
export type HermesDashboardHooks = {
  /** The dashboard's model picker wrote another `model.default`. */
  onModelPicked?: (id: string) => void
  onDashboardRunning?: (running: boolean) => void
}

/** The container Hermes' tools run in, resolved by the integration layer. */
export type HermesSandboxPlan = {
  volumes: string[]
  cwd: string
  image?: string
  /** Changes exactly when a running process's container can no longer serve. */
  fingerprint: string
  /** The CLI found for it, handed to Hermes so both use the same runtime. */
  binary?: string
}

/**
 * The sandbox to use now: null runs the tools on the host. Given the plan in use, it returns that
 * plan while the setting stays on; throws when the setting is on but no runtime answers.
 */
export type HermesSandboxProvider = (
  current: HermesSandboxPlan | null | undefined,
) => Promise<HermesSandboxPlan | null>

export type HermesRunSettings = {
  workspaceDir?: string
  contextLength?: number
  model?: string
  /** Hermes' own file and terminal toolsets, which run outside any sandbox. */
  fileTools?: boolean
  /** Hermes reads it only at startup, like `terminal.cwd`. */
  toolSearch?: boolean
  /** Undefined until a turn or the dashboard resolved it; null runs the tools on the host. */
  sandbox?: HermesSandboxPlan | null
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
  private pendingToolCatalog = ''
  private gatewayToolCatalog: string | null = null
  private gatewayWorkspaceDir: string | undefined = undefined
  private gatewayToolSearch: boolean | undefined = undefined
  private gatewaySandbox: string | null = null
  private dashboardSandbox: string | null = null
  private sandboxProvider: HermesSandboxProvider = async () => null
  private sandboxBinary: string | undefined = undefined
  /** Marks this home's tool containers; another Hermes on the machine has other labels. */
  readonly containerLabel = `aipg-hermes=${homeDigest(this.hermesHome)}`
  private runSettings: HermesRunSettings = {}
  private writtenModel: string | undefined = undefined
  private configWatcher: fs.FSWatcher | null = null
  private configWatchTimer: ReturnType<typeof setTimeout> | null = null
  private dashboardHooks: HermesDashboardHooks = {}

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

  setSandboxProvider(provider: HermesSandboxProvider): void {
    this.sandboxProvider = provider
  }

  /** The sandbox in use now, remembered for the next config write. */
  private async resolveSandbox(): Promise<HermesSandboxPlan | null> {
    const sandbox = await this.sandboxProvider(this.runSettings.sandbox)
    this.runSettings = { ...this.runSettings, sandbox }
    if (sandbox?.binary) this.sandboxBinary = sandbox.binary
    return sandbox
  }

  /** Removes this home's tool containers; only once neither Hermes process can be using them. */
  private async removeContainers(): Promise<void> {
    if (this.currentStatus === 'running' || this.dashboardIsRunning()) return
    if (!this.sandboxBinary) return
    try {
      const removed = await removeLabelledContainers(this.containerLabel, this.sandboxBinary)
      if (removed > 0) this.appLogger.info(`removed ${removed} Hermes tool container(s)`, this.name)
    } catch (error) {
      this.appLogger.warn(`cannot remove Hermes tool containers: ${error}`, this.name)
    }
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

  /** The dashboard's REST API while it runs, authenticated with the token AIPG started it with. */
  dashboardAccess(): HermesApiAccess | undefined {
    return this.dashboardIsRunning() && this.dashboard
      ? { baseUrl: this.dashboard.url, headers: { 'X-Hermes-Session-Token': this.dashboardToken } }
      : undefined
  }

  /** The model the dashboard shows between runs; a running dashboard is told at once. */
  async showModel(model: string): Promise<void> {
    this.runSettings = { ...this.runSettings, model }
    if (this.writtenModel === model || !this.dashboardIsRunning()) return
    await this.resolveEndpoints()
    if (this.endpoints) this.writeRuntimeConfig(this.runSettings)
  }

  private async resolveEndpoints(): Promise<void> {
    if (!this.endpoints && this.endpointProvider) this.endpoints = await this.endpointProvider()
  }

  orphanSignatures(): ProcessSignature[] {
    return [
      [this.hermesBin, 'gateway'],
      [this.hermesBin, 'dashboard'],
      // The one a dashboard launches itself, detached, when it finds no gateway running.
      [this.pythonEnvDir, 'hermes_cli.main', 'gateway'],
      [this.venvPythonPath, FRONTEND_BUILD_MARKER],
    ]
  }

  ownedPids(): number[] {
    return [
      this.encapsulatedProcess?.pid,
      this.dashboard?.process.pid,
      this.frontendBuild?.pid,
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
  }

  /** Writes the next run's `config.yaml`, also used when the gateway has to start for it. */
  async prepareRun(run: HermesRunSettings): Promise<void> {
    this.runSettings = { ...run, model: run.model ?? this.runSettings.model }
    if (run.sandbox?.binary) this.sandboxBinary = run.sandbox.binary
    await this.resolveEndpoints()
    this.writeRuntimeConfig(this.runSettings)
  }

  /** A running dashboard reads its mounts only at startup, so a new set needs a new process. */
  private async restartDashboard(): Promise<void> {
    this.appLogger.info('The tool sandbox changed; restarting the Hermes dashboard', this.name)
    await this.stopDashboard()
    try {
      await this.ensureDashboard()
    } catch (error) {
      this.appLogger.warn(`Hermes dashboard did not restart: ${error}`, this.name)
    }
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
      ...(run.sandbox
        ? {
            sandbox: {
              volumes: run.sandbox.volumes,
              cwd: run.sandbox.cwd,
              ...(run.sandbox.image ? { image: run.sandbox.image } : {}),
              label: this.containerLabel,
            },
          }
        : {}),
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
      ...(this.sandboxBinary ? { HERMES_DOCKER_BINARY: this.sandboxBinary } : {}),
    }
  }

  async spawnAPIProcess(): Promise<{
    process: ChildProcess
    didProcessExitEarlyTracker: Promise<boolean>
  }> {
    this.apiKey = randomBytes(32).toString('hex')
    this.gatewayToolCatalog = this.pendingToolCatalog
    this.gatewayWorkspaceDir = this.runSettings.workspaceDir
    this.gatewayToolSearch = this.runSettings.toolSearch
    const sandbox = await this.resolveSandbox()
    this.gatewaySandbox = fingerprintOf(sandbox)
    if (sandbox) await this.removeContainers()
    await this.resolveEndpoints()
    fs.mkdirSync(this.hermesHome, { recursive: true })
    fs.writeFileSync(path.join(this.hermesHome, '.env'), buildHermesEnv(this.port, this.apiKey))
    this.writeRuntimeConfig(this.runSettings)

    // A leftover gateway on this home holds the host lock with a stale port and key; without
    // --replace, `gateway run` attaches to it and exits 0. Gateways of other homes are never touched.
    const apiProcess = spawnBackend(this.hermesBin, ['gateway', 'run', '--replace'], {
      cwd: this.hermesHome,
      env: this.childEnv(),
    })
    const didProcessExitEarlyTracker = new Promise<boolean>((resolve) => {
      apiProcess.on('error', (error) => {
        this.appLogger.error(`encountered error of process in ${this.name} : ${error}`, this.name)
        resolve(true)
      })
      apiProcess.on('exit', () => {
        this.appLogger.error(`encountered unexpected exit in ${this.name}.`, this.name)
        resolve(true)
      })
    })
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

  /** Starts `hermes dashboard` on first use, telling the first caller what it waits on. */
  async ensureDashboard(onPhase?: (phase: HermesDashboardPhase) => void): Promise<string> {
    if (this.dashboard && this.dashboard.process.exitCode === null && !this.dashboardStarting) {
      const sandbox = await this.resolveSandbox().catch((error: unknown) => {
        throw sandboxProblem(error)
      })
      if (fingerprintOf(sandbox) === this.dashboardSandbox) return this.dashboard.url
      this.appLogger.info('The tool sandbox changed; restarting the Hermes dashboard', this.name)
      await this.stopDashboard()
    }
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
    const sandbox = await this.resolveSandbox().catch((error: unknown) => {
      throw sandboxProblem(error)
    })
    throwIfStopped()
    // A dashboard that finds no gateway launches its own, detached and outside AIPG's control,
    // which keeps the endpoints of the app run it started in and serves stale tools forever.
    if (this.currentStatus !== 'running') {
      onPhase?.('gateway')
      if ((await this.start()) !== 'running') {
        throw hermesDashboardError('gateway', 'Hermes gateway did not start')
      }
    }
    onPhase?.('server')
    const prebuilt = await this.prepareFrontends(() => onPhase?.('build'))
    throwIfStopped()
    if (!prebuilt) {
      this.appLogger.warn('Hermes frontends not prebuilt; the dashboard builds them', this.name)
    }
    onPhase?.('server')
    await this.resolveEndpoints()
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
        onPhase?.('build')
      }
      this.appLogger.info(`dashboard: ${text.trim()}`, this.name)
    })
    child.stderr?.on('data', (data: Buffer) =>
      this.appLogger.warn(`dashboard: ${data.toString().trim()}`, this.name),
    )
    this.dashboard = { process: child, url }
    this.dashboardSandbox = fingerprintOf(sandbox)
    child.once('exit', () => {
      if (this.dashboard?.process !== child) return
      this.dashboard = null
      this.unwatchConfig()
      this.dashboardHooks.onDashboardRunning?.(false)
    })
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw hermesDashboardError('exited', 'Hermes dashboard exited during startup')
      }
      try {
        if ((await fetch(url, { signal: AbortSignal.timeout(2000) })).ok) {
          this.watchConfig()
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
    this.unwatchConfig()
    if (dashboard) {
      this.dashboardHooks.onDashboardRunning?.(false)
      await terminateProcessTree(dashboard.process, { name: this.name, appLogger: this.appLogger })
      this.dashboardSandbox = null
      await this.removeContainers()
    }
  }

  /**
   * Starts the gateway for the run {@link prepareRun} set up, restarting one that serves another
   * tool set or folder: Hermes discovers MCP tools and reads `terminal.cwd` only at startup.
   */
  async startForRun(catalog: string, onStarting?: () => void): Promise<BackendStatus> {
    const stale = staleGatewayReason(
      {
        toolCatalog: this.gatewayToolCatalog,
        workspaceDir: this.gatewayWorkspaceDir,
        toolSearch: this.gatewayToolSearch,
        sandbox: this.gatewaySandbox,
      },
      {
        toolCatalog: catalog,
        workspaceDir: this.runSettings.workspaceDir,
        toolSearch: this.runSettings.toolSearch,
        sandbox: fingerprintOf(this.runSettings.sandbox),
      },
    )
    if (this.currentStatus === 'running' && stale) {
      this.appLogger.info(`The ${stale} changed; restarting the Hermes gateway`, this.name)
      onStarting?.()
      await super.stop()
      await this.removeContainers()
    } else if (this.currentStatus !== 'running') {
      onStarting?.()
    }
    this.pendingToolCatalog = catalog
    const status = await this.start()
    const dashboardStale = this.dashboardSandbox !== fingerprintOf(this.runSettings.sandbox)
    if (status === 'running' && this.dashboardIsRunning() && dashboardStale) {
      void this.restartDashboard()
    }
    return status
  }

  async stop(): Promise<BackendStatus> {
    this.dashboardGeneration += 1
    const build = this.frontendBuild
    if (build) await terminateProcessTree(build, { name: this.name, appLogger: this.appLogger })
    await this.stopDashboard()
    const status = await super.stop()
    await this.removeContainers()
    return status
  }
}

function fingerprintOf(sandbox: HermesSandboxPlan | null | undefined): string | null {
  return sandbox?.fingerprint ?? null
}

function homeDigest(hermesHome: string): string {
  return createHash('sha256').update(hermesHome).digest('hex').slice(0, 12)
}

function sandboxProblem(error: unknown): Error {
  return hermesDashboardError('sandbox', error instanceof Error ? error.message : String(error))
}
