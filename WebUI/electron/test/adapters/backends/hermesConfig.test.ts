import { describe, expect, it } from 'vitest'
import { buildHermesConfig, hermesShellEnv } from '../../../adapters/backends/hermesConfig'

const gitDir = 'C:\\AI Playground\\resources\\portable-git'
const bundledBash = 'C:\\AI Playground\\resources\\portable-git\\bin\\bash.exe'

describe('hermesShellEnv', () => {
  it('points Hermes at the bundled bash on Windows', () => {
    expect(hermesShellEnv('win32', gitDir, undefined, (file) => file === bundledBash)).toEqual({
      HERMES_GIT_BASH_PATH: bundledBash,
    })
  })

  it('leaves Hermes to find bash itself when the bundled one is missing', () => {
    expect(hermesShellEnv('win32', gitDir, undefined, () => false)).toEqual({})
  })

  it('keeps a bash path the user already set', () => {
    expect(hermesShellEnv('win32', gitDir, 'D:\\Git\\bin\\bash.exe', () => true)).toEqual({})
  })

  it.each(['darwin', 'linux'] as const)(
    'sets nothing on %s, where bash is part of the OS',
    (os) => {
      expect(hermesShellEnv(os, '/usr/bin', undefined, () => true)).toEqual({})
    },
  )
})

describe("Hermes' terminal section", () => {
  const base = {
    llm: { url: 'http://127.0.0.1:1', key: 'k' },
    contextLength: 131072,
    workspaceDir: '/Users/me/AI-Playground/sessions/one',
  }
  const sandbox = {
    volumes: [
      '/Users/me/ws-one:/sessions/one',
      '/Users/me/Library/sessions/one/attachments:/attachments/one:ro',
    ],
    cwd: '/sessions/one',
    label: 'aipg-hermes=abc123',
  }

  it('runs the tools on the host, in the Workspace, without a sandbox', () => {
    expect(buildHermesConfig(base).terminal).toEqual({ cwd: base.workspaceDir })
  })

  it('runs them in a container that mounts only the given volumes', () => {
    expect(buildHermesConfig({ ...base, sandbox }).terminal).toEqual({
      backend: 'docker',
      cwd: '/sessions/one',
      docker_volumes: sandbox.volumes,
      docker_mount_cwd_to_workspace: false,
      docker_network: true,
      docker_run_as_host_user: true,
      docker_extra_args: ['--label', 'aipg-hermes=abc123'],
      container_persistent: false,
    })
  })

  it("uses Hermes' own image unless one is named", () => {
    const named = buildHermesConfig({ ...base, sandbox: { ...sandbox, image: 'me/sandbox:1' } })
    expect((named.terminal as Record<string, unknown>).docker_image).toBe('me/sandbox:1')
    const own = buildHermesConfig({ ...base, sandbox })
    expect(own.terminal as Record<string, unknown>).not.toHaveProperty('docker_image')
  })

  it('never writes a host path as the working directory inside the container', () => {
    const terminal = buildHermesConfig({ ...base, sandbox }).terminal as Record<string, unknown>
    expect(terminal.cwd).not.toContain('/Users/')
  })
})
