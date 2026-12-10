import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

// The Docker-compatible CLI Hermes runs its sandboxed tools through (Docker, Podman, or Colima's
// docker context on macOS). Found the way Hermes finds it, so both talk to the same runtime.

const MAC_DOCKER_PATHS = [
  '/usr/local/bin/docker',
  '/opt/homebrew/bin/docker',
  '/Applications/Docker.app/Contents/Resources/bin/docker',
]
const INFO_TIMEOUT_MS = 10_000
const CLEANUP_TIMEOUT_MS = 30_000

type FindDeps = {
  env: Record<string, string | undefined>
  platform: NodeJS.Platform
  isFile: (file: string) => boolean
}

const isExecutableFile = (file: string): boolean => {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function onPath(name: string, deps: FindDeps): string | null {
  const names = deps.platform === 'win32' ? [`${name}.exe`, name] : [name]
  for (const dir of (deps.env.PATH ?? '').split(path.delimiter).filter(Boolean)) {
    for (const candidate of names) {
      const file = path.join(dir, candidate)
      if (deps.isFile(file)) return file
    }
  }
  return null
}

/** `HERMES_DOCKER_BINARY`, `docker` then `podman` on PATH, then the macOS install locations. */
export function findContainerRuntime(
  deps: FindDeps = { env: process.env, platform: process.platform, isFile: isExecutableFile },
): string | null {
  const override = deps.env.HERMES_DOCKER_BINARY
  if (override && deps.isFile(override)) return override
  const found = onPath('docker', deps) ?? onPath('podman', deps)
  if (found) return found
  if (deps.platform !== 'darwin') return null
  return MAC_DOCKER_PATHS.find((file) => deps.isFile(file)) ?? null
}

type Run = (binary: string, args: string[], timeoutMs: number) => Promise<string>

const run: Run = (binary, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(binary, args, { timeout: timeoutMs, windowsHide: true }, (error, stdout, stderr) => {
      if (error) reject(new Error(String(stderr).trim() || error.message))
      else resolve(String(stdout))
    })
  })

export type ContainerRuntimeStatus =
  { ready: true; binary: string } | { ready: false; binary: string | null; reason: string }

/** Whether a runtime is installed and its daemon (or Colima VM) answers. */
export async function containerRuntimeStatus(
  binary: string | null = findContainerRuntime(),
  exec: Run = run,
): Promise<ContainerRuntimeStatus> {
  if (!binary) return { ready: false, binary: null, reason: 'no docker or podman CLI found' }
  try {
    await exec(binary, ['info', '--format', '{{.ServerVersion}}'], INFO_TIMEOUT_MS)
    return { ready: true, binary }
  } catch (error) {
    return { ready: false, binary, reason: error instanceof Error ? error.message : String(error) }
  }
}

/** Force-removes every container carrying `label` (`key=value`); the number removed. */
export async function removeLabelledContainers(
  label: string,
  binary: string | null = findContainerRuntime(),
  exec: Run = run,
): Promise<number> {
  if (!binary) return 0
  const listed = await exec(binary, ['ps', '-aq', '--filter', `label=${label}`], CLEANUP_TIMEOUT_MS)
  const ids = listed.split(/\s+/).filter(Boolean)
  if (ids.length === 0) return 0
  await exec(binary, ['rm', '-f', ...ids], CLEANUP_TIMEOUT_MS)
  return ids.length
}
