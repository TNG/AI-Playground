import fs from 'node:fs'
import path from 'node:path'
import { isSharedAllUsersInstall } from '../../kernel/aipgRoot.ts'

/**
 * Git refuses a checkout cloned by another account ("dubious ownership"), and a shared
 * install's ComfyUI, custom nodes and presets belong to whichever account set them up.
 * `safe.directory` counts only from protected config, which includes command-scope env
 * entries, and git compares it case-sensitively against the on-disk casing.
 */
export function sharedGitSafeDirectoryEnv(
  root: string,
  shared: boolean,
  baseEnv: Record<string, string | undefined> = process.env,
): Record<string, string> {
  if (!shared) return {}
  const existing = Number.parseInt(baseEnv.GIT_CONFIG_COUNT ?? '', 10)
  const index = Number.isInteger(existing) && existing > 0 ? existing : 0
  let resolved: string
  try {
    resolved = fs.realpathSync.native(root)
  } catch {
    resolved = path.resolve(root)
  }
  return {
    GIT_CONFIG_COUNT: String(index + 1),
    [`GIT_CONFIG_KEY_${index}`]: 'safe.directory',
    [`GIT_CONFIG_VALUE_${index}`]: `${resolved.replace(/\\/g, '/').replace(/\/+$/, '')}/*`,
  }
}

export const gitSafeDirectoryEnv = (root: string) =>
  sharedGitSafeDirectoryEnv(root, isSharedAllUsersInstall())
