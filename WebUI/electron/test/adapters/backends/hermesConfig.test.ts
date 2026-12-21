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

describe("Hermes' Webapp in the config", () => {
  const base = { llm: { url: 'http://127.0.0.1:1', key: 'k' }, contextLength: 131072 }

  it('turns the Webapp on at the given port, on loopback and with no public address', () => {
    expect(buildHermesConfig({ ...base, webappPort: 19234 }).webapp).toEqual({
      enabled: true,
      host: '127.0.0.1',
      port: 19234,
      public_url: '',
    })
  })

  it('leaves the Webapp out while no port is picked', () => {
    expect(buildHermesConfig(base)).not.toHaveProperty('webapp')
  })
})
