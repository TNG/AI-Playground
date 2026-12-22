import { describe, expect, it } from 'vitest'
import {
  buildHermesConfig,
  hermesShellEnv,
  settleHermesWelcomeSplash,
} from '../../../adapters/backends/hermesConfig'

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

describe("Hermes' first-time splash", () => {
  const LEDGER = 'hermes.desktop.guidance.v1'
  const settle = (text: string | undefined) => settleHermesWelcomeSplash(text, () => 'g-new')
  const ledgerOf = (text: string | undefined) =>
    JSON.parse(JSON.parse(text!).values[LEDGER]) as Record<string, unknown>

  it('creates the store with the splash settled when Hermes has none yet', () => {
    const written = JSON.parse(settle(undefined)!)
    expect(written).toMatchObject({ version: 1, revision: 1, generation: 'g-new' })
    expect(ledgerOf(settle(undefined))).toEqual({ firstTimeSplash: 'not_applicable' })
  })

  it("keeps the store's other preferences, marks and generation, and moves its revision", () => {
    const text = JSON.stringify({
      version: 1,
      revision: 7,
      generation: 'g-old',
      values: {
        'hermes-desktop-theme-v2': 'dark',
        [LEDGER]: JSON.stringify({ renameSplash: 'not_applicable' }),
      },
    })
    const written = JSON.parse(settle(text)!)
    expect(written).toMatchObject({ revision: 8, generation: 'g-old' })
    expect(written.values['hermes-desktop-theme-v2']).toBe('dark')
    expect(ledgerOf(settle(text))).toEqual({
      renameSplash: 'not_applicable',
      firstTimeSplash: 'not_applicable',
    })
  })

  it.each(['seen', 'not_applicable'])('changes nothing once the splash is %s', (mark) => {
    const values = { [LEDGER]: JSON.stringify({ firstTimeSplash: mark }) }
    expect(settle(JSON.stringify({ version: 1, revision: 3, values }))).toBeUndefined()
  })

  it('leaves a store it cannot read to Hermes', () => {
    expect(settle('{not json')).toBeUndefined()
  })

  it('reads a store Hermes wrote with a byte-order mark', () => {
    expect(ledgerOf(settle('﻿{"version":1,"revision":2,"values":{}}'))).toEqual({
      firstTimeSplash: 'not_applicable',
    })
  })
})
