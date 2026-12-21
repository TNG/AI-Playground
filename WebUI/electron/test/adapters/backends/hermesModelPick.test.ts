import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false, getAppPath: () => '/tmp' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => {}, on: () => {} },
  net: { fetch: () => Promise.reject(new Error('no network in tests')) },
}))

type FakeChild = EventEmitter & { pid: number; exitCode: number | null }
const gateways = vi.hoisted(() => ({ list: [] as FakeChild[] }))
vi.mock('../../../adapters/install/processLifecycle.ts', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../adapters/install/processLifecycle.ts')>()
  const { EventEmitter } = await import('node:events')
  return {
    ...actual,
    spawnBackend: () => {
      const child = Object.assign(new EventEmitter(), { pid: 4242, exitCode: null })
      gateways.list.push(child)
      return child
    },
    terminateProcessTree: async (child: FakeChild) => {
      child.exitCode = 0
      child.emit('exit', 0)
    },
  }
})

const { HermesBackendService } = await import('../../../adapters/backends/hermesBackendService')

type Hermes = InstanceType<typeof HermesBackendService>

// Longer than the service's debounce, so a pick it would report has been reported.
const SETTLE_MS = 600

let home: string
let picks: string[]

function hermes(): Hermes {
  // The constructor publishes a setup status and spawns nothing a test needs.
  const service: Hermes = Object.assign(Object.create(HermesBackendService.prototype) as Hermes, {
    name: 'hermes-backend',
    hermesHome: home,
    appLogger: { info: () => {}, warn: () => {}, error: () => {} },
    endpoints: { llm: { url: 'http://127.0.0.1:1', key: 'k' } },
    endpointProvider: null,
    checkoutConfigVersion: null,
    runSettings: {},
    currentStatus: 'notYetStarted',
    port: 55001,
    pythonEnvDir: path.join(home, '.venv'),
    serviceDir: home,
    git: { dir: path.join(home, 'git') },
    pythonUpgradeTried: true,
    dashboardToken: 'session-token',
    dashboard: null,
    dashboardGeneration: 0,
    frontendBuild: null,
    webappBuild: null,
    configWatcher: null,
    configWatchTimer: null,
    webappPort: 19200,
  })
  service.setDashboardHooks({ onModelPicked: (id) => picks.push(id) })
  return service
}

async function runningGateway(model?: string): Promise<Hermes> {
  const service = hermes()
  await service.prepareRun({ model })
  await service.spawnAPIProcess()
  service.currentStatus = 'running'
  return service
}

/** Hermes' picker saves `model.default` by writing a new file over the old one. */
function pickInWebapp(model: string): void {
  const file = path.join(home, 'config.yaml')
  fs.writeFileSync(`${file}.tmp`, `model: {default: '${model}', provider: 'custom:x'}\n`)
  fs.renameSync(`${file}.tmp`, file)
}

function writtenModel(): string {
  return JSON.parse(fs.readFileSync(path.join(home, 'config.yaml'), 'utf-8')).model.default
}

const settle = () => new Promise((resolve) => setTimeout(resolve, SETTLE_MS))

beforeEach(() => {
  gateways.list = []
  picks = []
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-pick-'))
})

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
})

describe("a model picked in Hermes' Webapp", () => {
  it('is reported while the gateway runs, with no dashboard', async () => {
    const service = await runningGateway('llamaCPP/a.gguf')
    pickInWebapp('llamaCPP/b.gguf')
    await vi.waitFor(() => expect(picks).toEqual(['llamaCPP/b.gguf']), { timeout: 3000 })
    await service.stop()
  })

  it('is not reported once the gateway is stopped or has exited', async () => {
    const stopped = await runningGateway('llamaCPP/a.gguf')
    await stopped.stop()
    pickInWebapp('llamaCPP/b.gguf')
    await settle()

    const exited = await runningGateway('llamaCPP/a.gguf')
    gateways.list.at(-1)?.emit('exit', 1)
    pickInWebapp('llamaCPP/c.gguf')
    await settle()
    expect(picks).toEqual([])
    await exited.stop()
  })
})

describe("AI Playground's own model writes while the gateway runs", () => {
  it('are not mistaken for a pick', async () => {
    const service = await runningGateway('llamaCPP/a.gguf')
    await service.prepareRun({ model: 'llamaCPP/b.gguf' })
    await service.showModel('llamaCPP/c.gguf')
    await settle()
    expect(picks).toEqual([])
    await service.stop()
  })

  it('show the Session model in the Webapp at once', async () => {
    const service = await runningGateway('llamaCPP/a.gguf')
    await service.showModel('llamaCPP/b.gguf')
    expect(writtenModel()).toBe('llamaCPP/b.gguf')
    await service.stop()
  })
})
