import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/user-data', isPackaged: false } }))

const { USER_DATA_ROOT_ENV, getAgentSessionsDir, getGamesDir, getMediaDir, getPreferencesFile } =
  await import('../../persist/userDataPaths')

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('userDataPaths', () => {
  it('keeps the library in Documents\\AI-Playground on Windows', () => {
    vi.stubEnv(USER_DATA_ROOT_ENV, '')
    vi.stubEnv('USERPROFILE', path.join('C:', 'Users', 'me'))
    const root = path.join('C:', 'Users', 'me', 'Documents', 'AI-Playground')

    expect(getMediaDir()).toBe(path.join(root, 'media'))
    expect(getPreferencesFile()).toBe(path.join(root, 'preferences.json'))
  })

  // e2e runs on its own root, so a dev session's preferences and Sessions never reach a test.
  it('moves every kernel-owned file under the override root', () => {
    const root = path.join('D:', 'e2e', 'AI-Playground')
    vi.stubEnv(USER_DATA_ROOT_ENV, root)
    vi.stubEnv('USERPROFILE', path.join('C:', 'Users', 'me'))

    expect(getMediaDir()).toBe(path.join(root, 'media'))
    expect(getGamesDir()).toBe(path.join(root, 'games'))
    expect(getAgentSessionsDir()).toBe(path.join(root, 'agent-sessions'))
    expect(getPreferencesFile()).toBe(path.join(root, 'preferences.json'))
  })
})
