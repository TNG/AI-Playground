import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false, getAppPath: () => '/tmp' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => {}, on: () => {} },
  net: { fetch: () => Promise.reject(new Error('no network in tests')) },
}))

type Spawned = { bin: string; args: string[]; env: NodeJS.ProcessEnv; exitCode: number }
const spawns = vi.hoisted(() => ({ list: [] as Spawned[], exitCode: 0 }))
vi.mock('../../../adapters/install/processLifecycle.ts', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../adapters/install/processLifecycle.ts')>()
  const { EventEmitter } = await import('node:events')
  return {
    ...actual,
    spawnBackend: (bin: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
      const exitCode = spawns.exitCode
      spawns.list.push({ bin, args, env: options.env, exitCode })
      const child = Object.assign(new EventEmitter(), { pid: 4242, exitCode: null })
      setImmediate(() => child.emit('exit', exitCode))
      return child
    },
  }
})

vi.mock('../../../adapters/install/uvBasedBackends/uv.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../adapters/install/uvBasedBackends/uv.ts')>()),
  syncUpstreamProject: async () => {},
}))

const { HermesBackendService } = await import('../../../adapters/backends/hermesBackendService')

type Hermes = InstanceType<typeof HermesBackendService>

let home: string

function hermes(): Hermes {
  // The constructor publishes a setup status and spawns nothing a test needs.
  return Object.assign(Object.create(HermesBackendService.prototype) as Hermes, {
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
    dashboardHooks: {},
  })
}

function writtenWebapp(): { port: number; host: string; public_url: string } {
  return JSON.parse(fs.readFileSync(path.join(home, 'config.yaml'), 'utf-8')).webapp
}

beforeEach(() => {
  spawns.list = []
  spawns.exitCode = 0
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-webapp-'))
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

describe("the gateway's Webapp port", () => {
  it('is picked in its own range before the first gateway start', async () => {
    const service = hermes()
    await service.prepareRun({ workspaceDir: path.resolve('/sessions/one') })
    const { port } = writtenWebapp()
    expect(port).toBeGreaterThanOrEqual(19200)
    expect(port).toBeLessThanOrEqual(19299)
    expect(service.webappUrl()).toBe(`http://127.0.0.1:${port}`)
  })

  it('stays the same for every gateway of the app run, so a Webapp window keeps its sign-in', async () => {
    const service = hermes()
    await service.prepareRun({ workspaceDir: path.resolve('/sessions/one'), model: 'llamaCPP/a' })
    const first = writtenWebapp().port
    await service.prepareRun({ workspaceDir: path.resolve('/sessions/two'), model: 'llamaCPP/b' })
    expect(writtenWebapp().port).toBe(first)
  })
})

describe("the gateway's Webapp sign-in", () => {
  it('gives the gateway the session token AI Playground calls the Webapp with', async () => {
    await hermes().spawnAPIProcess()
    const gateway = spawns.list.find((spawn) => spawn.args.includes('gateway'))
    expect(gateway?.env.HERMES_DASHBOARD_SESSION_TOKEN).toBe('session-token')
  })
})

describe("building the gateway's Webapp", () => {
  it("runs Hermes' own build against AI Playground's Hermes home", async () => {
    const service = hermes()
    await service.buildWebapp()
    expect(spawns.list).toHaveLength(1)
    expect(spawns.list[0].bin).toBe(service.hermesBin)
    expect(spawns.list[0].args).toEqual(['webapp', '--build-only'])
    expect(spawns.list[0].env.HERMES_HOME).toBe(home)
    expect(spawns.list[0].env.HF_HUB_OFFLINE).toBe('1')
  })

  it('fails with a clear error when the build fails', async () => {
    spawns.exitCode = 1
    await expect(hermes().buildWebapp()).rejects.toThrow(/Webapp build failed/)
  })

  it('is the only frontend the install builds: no dashboard, no chat terminal', async () => {
    const installSteps: object = {
      git: { dir: path.join(home, 'git'), ensureInstalled: async () => {}, run: async () => '' },
      checkoutPinnedRevision: async () => {},
      prepareCleanPythonEnv: async () => {},
      updateCachedVersion: async () => {},
      setStatus: () => {},
    }
    const service = Object.assign(hermes(), installSteps)
    const steps: string[] = []
    for await (const progress of service.set_up()) steps.push(progress.step)
    expect(steps.at(-1)).toBe('end')
    expect(steps).not.toContain('build dashboard')
    expect(spawns.list.map((spawn) => spawn.args)).toEqual([['webapp', '--build-only']])
  })
})

describe('whether the gateway serves its Webapp', () => {
  let answers: { status: number | 'down'; root: number }

  async function runningGateway(): Promise<Hermes> {
    const service = hermes()
    await service.prepareRun({})
    service.currentStatus = 'running'
    return service
  }

  beforeEach(() => {
    answers = { status: 200, root: 200 }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input))
        if (answers.status === 'down') throw new TypeError('fetch failed')
        if (url.pathname === '/api/status') {
          return new Response('{}', { status: answers.status })
        }
        if (url.pathname === '/') return new Response('<html></html>', { status: answers.root })
        return new Response('', { status: 404 })
      }),
    )
  })

  afterEach(() => vi.unstubAllGlobals())

  it('serves once the gateway is ready and the page answers, and then offers its REST API', async () => {
    const service = await runningGateway()
    expect(service.webappAccess()).toBeUndefined()
    expect(await service.webappReadiness()).toBe('serving')
    expect(service.webappAccess()).toEqual({
      baseUrl: service.webappUrl(),
      headers: { 'X-Hermes-Session-Token': 'session-token' },
    })
  })

  it('is starting while the gateway is not ready or not listening yet', async () => {
    const service = await runningGateway()
    answers = { status: 503, root: 503 }
    expect(await service.webappReadiness()).toBe('starting')
    answers = { status: 'down', root: 200 }
    expect(await service.webappReadiness()).toBe('starting')
    expect(service.webappAccess()).toBeUndefined()
  })

  it('reports a missing or stale bundle instead of serving it', async () => {
    const service = await runningGateway()
    answers = { status: 200, root: 404 }
    expect(await service.webappReadiness()).toBe('missing')
    answers = { status: 200, root: 503 }
    expect(await service.webappReadiness()).toBe('stale')
    expect(service.webappAccess()).toBeUndefined()
  })

  it('is stopped without a running gateway', async () => {
    const service = hermes()
    expect(await service.webappReadiness()).toBe('stopped')
    expect(service.webappAccess()).toBeUndefined()
  })

  it('needs a new check after the gateway restarts', async () => {
    const service = await runningGateway()
    await service.webappReadiness()
    await service.spawnAPIProcess()
    expect(service.webappAccess()).toBeUndefined()
  })

  it('waits for a starting gateway, but not for a bundle that will not appear', async () => {
    const service = await runningGateway()
    answers = { status: 503, root: 503 }
    const waiting = service.waitForWebapp({ pollMs: 5 })
    setTimeout(() => (answers = { status: 200, root: 200 }), 20)
    expect(await waiting).toBe('serving')
    answers = { status: 200, root: 404 }
    expect(await service.waitForWebapp({ pollMs: 5 })).toBe('missing')
  })

  it('gives up as starting when the gateway never gets ready', async () => {
    const service = await runningGateway()
    answers = { status: 503, root: 503 }
    expect(await service.waitForWebapp({ pollMs: 5, timeoutMs: 30 })).toBe('starting')
  })
})

describe('telling the integration whether the Webapp serves', () => {
  let serving: boolean[]

  async function watchedGateway(): Promise<Hermes> {
    const service = hermes()
    serving = []
    service.setDashboardHooks({ onWebappServing: (value) => serving.push(value) })
    await service.prepareRun({})
    service.currentStatus = 'running'
    return service
  }

  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 200 })),
    )
  })

  afterEach(() => vi.unstubAllGlobals())

  it('says so once when a check finds it serving, and again only when that changes', async () => {
    const service = await watchedGateway()
    await service.webappReadiness()
    await service.webappReadiness()
    vi.mocked(fetch).mockResolvedValue(new Response('', { status: 503 }))
    await service.webappReadiness()
    expect(serving).toEqual([true, false])
  })

  it('says it stopped serving when the gateway restarts or stops', async () => {
    const service = await watchedGateway()
    await service.webappReadiness()
    await service.spawnAPIProcess()
    expect(serving).toEqual([true, false])
    await service.webappReadiness()
    vi.spyOn(Object.getPrototypeOf(HermesBackendService.prototype), 'stop').mockResolvedValue(
      'stopped',
    )
    await service.stop()
    expect(serving).toEqual([true, false, true, false])
  })

  it('checks the Webapp whenever the gateway is started, so the mirror follows a restart', async () => {
    const service = await watchedGateway()
    vi.spyOn(Object.getPrototypeOf(HermesBackendService.prototype), 'start').mockResolvedValue(
      'running',
    )
    expect(await service.start()).toBe('running')
    await vi.waitFor(() => expect(serving).toEqual([true]))
  })
})
