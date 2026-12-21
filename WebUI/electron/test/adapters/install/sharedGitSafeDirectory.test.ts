import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../kernel/aipgRoot.ts', () => ({ isSharedAllUsersInstall: () => true }))

import { sharedGitSafeDirectoryEnv } from '../../../adapters/install/sharedGitSafeDirectory.ts'

describe('sharedGitSafeDirectoryEnv', () => {
  let tmp: string

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aipg-git-safe-'))
  })

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  it('adds nothing outside a shared install', () => {
    expect(sharedGitSafeDirectoryEnv(tmp, false, {})).toEqual({})
  })

  it('trusts every repository under the shared root, with forward slashes', () => {
    const root = path.join(tmp, 'AI Playground', 'resources')
    fs.mkdirSync(root, { recursive: true })
    const expected = `${fs.realpathSync.native(root).replace(/\\/g, '/')}/*`
    expect(sharedGitSafeDirectoryEnv(root, true, {})).toEqual({
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'safe.directory',
      GIT_CONFIG_VALUE_0: expected,
    })
  })

  it('appends after command-scope entries already in the environment', () => {
    const env = sharedGitSafeDirectoryEnv(tmp, true, { GIT_CONFIG_COUNT: '2' })
    expect(env.GIT_CONFIG_COUNT).toBe('3')
    expect(env.GIT_CONFIG_KEY_2).toBe('safe.directory')
    expect(env.GIT_CONFIG_VALUE_2?.endsWith('/*')).toBe(true)
  })

  it.runIf(process.platform === 'win32')('uses the on-disk casing git compares against', () => {
    const root = path.join(tmp, 'Shared Root')
    fs.mkdirSync(root)
    const env = sharedGitSafeDirectoryEnv(root.toLowerCase(), true, {})
    expect(env.GIT_CONFIG_VALUE_0).toBe(`${fs.realpathSync.native(root).replace(/\\/g, '/')}/*`)
    expect(env.GIT_CONFIG_VALUE_0).toContain('/Shared Root/*')
  })

  it('falls back to the resolved path when the root does not exist yet', () => {
    const missing = path.join(tmp, 'missing')
    expect(sharedGitSafeDirectoryEnv(missing, true, {}).GIT_CONFIG_VALUE_0).toBe(
      `${path.resolve(missing).replace(/\\/g, '/')}/*`,
    )
  })
})
