import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false, getAppPath: () => '/tmp' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => {}, on: () => {} },
  net: { fetch: () => Promise.reject(new Error('no network in tests')) },
}))

// Only `exec` is faked: it answers the process-table snapshot.
const scan = vi.hoisted(() => ({ table: '' }))
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  type ExecCallback = (error: Error | null, result: { stdout: string; stderr: string }) => void
  return {
    ...actual,
    exec: (_command: string, optionsOrCallback: unknown, maybeCallback?: unknown) => {
      const callback = (
        typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback
      ) as ExecCallback
      callback(null, { stdout: scan.table, stderr: '' })
      return undefined
    },
  }
})

const { HermesBackendService } = await import('../../../adapters/backends/hermesBackendService')
const { LongLivedPythonApiService } = await import('../../../adapters/backends/service')
const { killStaleProcesses } = await import('../../../adapters/install/processLifecycle')

type Hermes = InstanceType<typeof HermesBackendService>

const onPosix = process.platform === 'win32' ? describe.skip : describe

const install = path.resolve('/opt/AI Playground/resources')
const hermesVenv = path.join(install, 'hermes-agent', '.venv')
const hermesPython = path.join(hermesVenv, 'bin', 'python')

const table = posixTable([
  [101, 1, `${hermesPython} -m browser_harness.daemon`],
  [102, 1, `${hermesPython} -m http.server 8765`],
  [103, 1, `${path.join(hermesVenv, 'bin', 'hermes')} gateway run`],
  [201, 1, `${path.join(install, 'service', '.venv', 'bin', 'python')} -m http.server 8765`],
  [202, 1, `${path.join(install, 'hermes-agent', '.venv-old', 'bin', 'python')} -m x`],
  [203, 1, '/usr/bin/python3 -m http.server 8765'],
])

function posixTable(rows: [pid: number, ppid: number, commandLine: string][]): string {
  return rows.map(([pid, ppid, commandLine]) => `${pid} ${ppid} ${commandLine}`).join('\n')
}

function hermes(): Hermes {
  // The constructor publishes a setup status and spawns nothing a test needs.
  return Object.assign(Object.create(HermesBackendService.prototype) as Hermes, {
    name: 'hermes-backend',
    pythonEnvDir: hermesVenv,
    appLogger: { info: () => {}, warn: () => {}, error: () => {} },
    dashboard: null,
    frontendBuild: null,
    encapsulatedProcess: null,
    dashboardGeneration: 0,
    unwatchConfig: () => {},
  })
}

function recordKills(): number[] {
  const killed: number[] = []
  vi.spyOn(process, 'kill').mockImplementation((pid) => {
    killed.push(Math.abs(pid as number))
    return true
  })
  return killed
}

onPosix("Hermes' venv processes", () => {
  beforeEach(() => {
    scan.table = table
    vi.spyOn(LongLivedPythonApiService.prototype, 'stop').mockResolvedValue('stopped')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('are all swept at startup, and nothing from another venv or the system', async () => {
    const killed = recordKills()

    await killStaleProcesses([{ name: 'hermes-backend', signatures: hermes().orphanSignatures() }])

    expect(killed).toEqual([101, 102, 103])
  })

  it('are all killed when Hermes stops, which uninstall and update go through', async () => {
    const killed = recordKills()

    await hermes().stop()

    expect(killed).toEqual([101, 102, 103])
  })
})
