import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  containerRuntimeStatus,
  findContainerRuntime,
  removeLabelledContainers,
} from '../../adapters/containerRuntime'

const linux = (files: string[], env: Record<string, string> = {}) => ({
  env: { PATH: ['/usr/local/bin', '/usr/bin'].join(path.delimiter), ...env },
  platform: 'linux' as const,
  isFile: (file: string) => files.includes(file),
})

describe('finding the container runtime', () => {
  it('takes HERMES_DOCKER_BINARY first, as Hermes does', () => {
    const deps = linux(['/opt/podman/bin/podman', '/usr/bin/docker'], {
      HERMES_DOCKER_BINARY: '/opt/podman/bin/podman',
    })
    expect(findContainerRuntime(deps)).toBe('/opt/podman/bin/podman')
  })

  it('prefers docker on PATH, then podman', () => {
    expect(findContainerRuntime(linux(['/usr/bin/docker', '/usr/bin/podman']))).toBe(
      '/usr/bin/docker',
    )
    expect(findContainerRuntime(linux(['/usr/bin/podman']))).toBe('/usr/bin/podman')
  })

  it("finds Homebrew's docker on a Mac whose app was not started from a shell", () => {
    const mac = {
      env: { PATH: '/usr/bin' },
      platform: 'darwin' as const,
      isFile: (file: string) => file === '/opt/homebrew/bin/docker',
    }
    expect(findContainerRuntime(mac)).toBe('/opt/homebrew/bin/docker')
  })

  it('finds nothing when no CLI is installed', () => {
    expect(findContainerRuntime(linux([]))).toBe(null)
  })
})

describe('whether the runtime answers', () => {
  it('is ready when `docker info` succeeds', async () => {
    const exec = vi.fn(async () => '27.3.1\n')
    expect(await containerRuntimeStatus('/usr/bin/docker', exec)).toEqual({
      ready: true,
      binary: '/usr/bin/docker',
    })
    expect(exec).toHaveBeenCalledWith(
      '/usr/bin/docker',
      ['info', '--format', '{{.ServerVersion}}'],
      expect.any(Number),
    )
  })

  it('is not ready when the daemon or the Colima VM is down', async () => {
    const exec = vi.fn(async () => {
      throw new Error('Cannot connect to the Docker daemon at unix:///Users/me/.colima/docker.sock')
    })
    expect(await containerRuntimeStatus('/opt/homebrew/bin/docker', exec)).toEqual({
      ready: false,
      binary: '/opt/homebrew/bin/docker',
      reason: 'Cannot connect to the Docker daemon at unix:///Users/me/.colima/docker.sock',
    })
  })

  it('is not ready without a CLI', async () => {
    expect(await containerRuntimeStatus(null)).toMatchObject({ ready: false, binary: null })
  })
})

describe('removing the containers of one Hermes home', () => {
  it('removes exactly the labelled containers', async () => {
    const listing = 'abc\ndef\n'
    const exec = vi.fn(async (_binary: string, args: string[]) => (args[0] === 'ps' ? listing : ''))
    expect(await removeLabelledContainers('aipg-hermes=123', '/usr/bin/docker', exec)).toBe(2)
    expect(exec).toHaveBeenNthCalledWith(
      1,
      '/usr/bin/docker',
      ['ps', '-aq', '--filter', 'label=aipg-hermes=123'],
      expect.any(Number),
    )
    expect(exec).toHaveBeenNthCalledWith(
      2,
      '/usr/bin/docker',
      ['rm', '-f', 'abc', 'def'],
      expect.any(Number),
    )
  })

  it('runs nothing more when none are left', async () => {
    const exec = vi.fn(async () => '')
    expect(await removeLabelledContainers('aipg-hermes=123', '/usr/bin/docker', exec)).toBe(0)
    expect(exec).toHaveBeenCalledTimes(1)
  })
})
