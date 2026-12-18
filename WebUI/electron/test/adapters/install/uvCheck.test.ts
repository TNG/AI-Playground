import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkBackend, checkBackendWithDetails } from '../../../adapters/install/uvBasedBackends/uv'

const { spawn, shared } = vi.hoisted(() => ({ spawn: vi.fn(), shared: vi.fn() }))
vi.mock('electron', () => ({ app: { isPackaged: true } }))
vi.mock('child_process', () => ({ spawn }))
vi.mock('../../../kernel/aipgRoot.ts', () => ({
  packagedResourcesRoot: () => 'resources',
  isSharedAllUsersInstall: shared,
}))
vi.mock('../../../observability/logger.ts', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('../../../adapters/install/uvBasedBackends/venvState.ts', () => ({
  venvIsUsable: () => true,
  venvInterpreterPath: () => 'python.exe',
}))

function reply(action: string, exitCode: number, stderr = '') {
  spawn.mockImplementationOnce(() => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    })
    queueMicrotask(() => {
      child.stdout.emit('data', Buffer.from(JSON.stringify({ sync: { action } })))
      child.stderr.emit('data', Buffer.from(stderr))
      child.emit('close', exitCode)
    })
    return child
  })
}

beforeEach(() => {
  vi.spyOn(fs.promises, 'access').mockResolvedValue(undefined)
  shared.mockReturnValue(true)
  spawn.mockReset()
})
afterEach(() => vi.restoreAllMocks())

describe('shared uv interpreter cache recovery', () => {
  it('refreshes a stale private interpreter only when the same managed check passes uncached', async () => {
    reply('replace', 1)
    reply('check', 0)
    reply('check', 0)
    reply('check', 0)
    await checkBackend('whisper-backend', 'xpu')
    await checkBackend('whisper-backend', 'xpu')

    const args = [
      'sync',
      '--check',
      '--directory',
      'resources',
      '--project',
      'whisper-backend',
      '--extra',
      'xpu',
      '--output-format',
      'json',
    ]
    expect(spawn.mock.calls.map(([, command]) => command)).toEqual([
      args,
      [...args, '--no-cache', '--offline', '--no-python-downloads'],
      [...args, '--refresh', '--no-python-downloads'],
      args,
    ])
    for (const [, , options] of spawn.mock.calls) {
      expect(options.env.UV_PYTHON_PREFERENCE).toBe('only-managed')
    }
  })

  it('returns the refreshed details to ComfyUI', async () => {
    reply('replace', 1)
    reply('check', 0)
    reply('check', 0)
    expect(await checkBackendWithDetails('ComfyUI', '.venv', undefined, 'cuda')).toMatchObject({
      action: 'check',
      exitCode: 0,
      envMismatch: false,
      needsInstallation: false,
    })
    expect(spawn).toHaveBeenCalledTimes(3)
  })

  it('keeps the original diagnostic when the interpreter really needs replacement', async () => {
    reply('replace', 1, 'original mismatch')
    reply('replace', 1, 'uncached mismatch')
    await expect(checkBackend('service')).rejects.toThrow('original mismatch')
    expect(spawn).toHaveBeenCalledTimes(2)
  })

  it('does not treat a failed refresh as successful installation', async () => {
    reply('replace', 1)
    reply('check', 0)
    reply('check', 1, 'environment changed')
    await expect(checkBackend('service')).rejects.toThrow('environment changed')
    expect(spawn).toHaveBeenCalledTimes(3)
  })

  it.each([
    ['check', 1, true],
    ['create', 1, true],
    ['replace', 2, true],
    ['replace', 1, false],
  ] as const)('does not retry %s, exit %i, shared=%s', async (action, code, isShared) => {
    shared.mockReturnValue(isShared)
    reply(action, code, 'not installed')
    await expect(checkBackend('service')).rejects.toThrow('not installed')
    expect(spawn).toHaveBeenCalledTimes(1)
  })
})
