import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const dirs = vi.hoisted(() => ({ real: '', demo: '' }))

vi.mock('../../persist/userDataPaths.ts', () => ({
  getSessionsDir: () => dirs.real,
  getLegacySessionsDir: () => dirs.real,
  getAppWorkspacesDir: () => `${dirs.real}-workspaces`,
  getSessionsDemoDir: () => dirs.demo,
  getLegacySessionsDemoDir: () => dirs.demo,
  getAppWorkspacesDemoDir: () => `${dirs.demo}-workspaces`,
}))

vi.mock('../../observability/logger', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { createSession, resetSessionsForTest, setSessionDeps } =
  await import('../../session/sessions')
const {
  presetSettingsFor,
  readSelectedPreset,
  readSessionSettings,
  rewriteSessionDevicePicks,
  writePresetSettings,
  writeSelectedPreset,
} = await import('../../session/sessionSettings')

async function settingsOnDisk(id: string): Promise<unknown> {
  const file = JSON.parse(await fs.readFile(path.join(dirs.real, id, 'session.json'), 'utf8'))
  return file.settings
}

beforeAll(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aipg-session-settings-'))
  dirs.real = path.join(root, 'sessions')
  dirs.demo = path.join(root, 'sessions-demo')
})

beforeEach(() => {
  setSessionDeps({ isDemoMode: () => false })
})

afterEach(async () => {
  resetSessionsForTest()
  await fs.rm(dirs.real, { recursive: true, force: true })
})

describe('Session Settings', () => {
  it('copies the Default Settings into the Session on first read', async () => {
    const session = await createSession()

    const bag = await presetSettingsFor(session.id, 'Image Gen', 'Image Gen', { seed: 7 })

    expect(bag).toEqual({ values: { seed: 7 }, fromDefaults: true })
    expect(await settingsOnDisk(session.id)).toEqual({
      'Image Gen': { bags: { 'Image Gen': { values: { seed: 7 }, fromDefaults: true } } },
    })
  })

  it("returns the Session's copy on later reads, not the current defaults", async () => {
    const session = await createSession()
    await presetSettingsFor(session.id, 'Image Gen', 'Image Gen', { seed: 7 })

    const later = await presetSettingsFor(session.id, 'Image Gen', 'Image Gen', { seed: 99 })

    expect(later.values).toEqual({ seed: 7 })
  })

  it('keeps each Session to its own settings', async () => {
    const first = await createSession()
    const second = await createSession()
    await writePresetSettings(first.id, 'Image Gen', {
      variant: 'Fast',
      bags: { 'Image Gen:Fast': { values: { seed: 1 }, fromDefaults: false } },
    })

    expect(await readSessionSettings(second.id)).toEqual({})
    expect(
      (await presetSettingsFor(second.id, 'Image Gen', 'Image Gen:Fast', { seed: 5 })).values,
    ).toEqual({ seed: 5 })
    expect((await readSessionSettings(first.id))['Image Gen']).toEqual({
      variant: 'Fast',
      bags: { 'Image Gen:Fast': { values: { seed: 1 }, fromDefaults: false } },
    })
  })

  it('gives a new Session the saved defaults while older Sessions keep their copy', async () => {
    const old = await createSession()
    await presetSettingsFor(old.id, 'Chat', 'Chat', { temperature: 0.7 })

    const savedAsDefault = { temperature: 0.2 }
    const fresh = await createSession()

    expect((await presetSettingsFor(fresh.id, 'Chat', 'Chat', savedAsDefault)).values).toEqual({
      temperature: 0.2,
    })
    expect((await presetSettingsFor(old.id, 'Chat', 'Chat', savedAsDefault)).values).toEqual({
      temperature: 0.7,
    })
  })

  it('takes the Default Settings again once a reset dropped the bag', async () => {
    const session = await createSession()
    await writePresetSettings(session.id, 'Chat', {
      bags: { Chat: { values: { temperature: 1 }, fromDefaults: false } },
    })

    await writePresetSettings(session.id, 'Chat', { bags: {} })

    expect(await presetSettingsFor(session.id, 'Chat', 'Chat', { temperature: 0.3 })).toEqual({
      values: { temperature: 0.3 },
      fromDefaults: true,
    })
  })

  it('drops an unreadable entry instead of failing the whole Session', async () => {
    const session = await createSession()
    await writePresetSettings(session.id, 'Chat', {
      bags: { Chat: { values: { temperature: 1 }, fromDefaults: false } },
    })
    const file = path.join(dirs.real, session.id, 'session.json')
    const json = JSON.parse(await fs.readFile(file, 'utf8'))
    await fs.writeFile(file, JSON.stringify({ ...json, settings: { ...json.settings, Bad: 'x' } }))

    expect(Object.keys(await readSessionSettings(session.id))).toEqual(['Chat'])
  })

  it('keeps the Session selected preset beside the bags, and it never reads as one', async () => {
    const session = await createSession()
    await writeSelectedPreset(session.id, { preset: 'Image Gen', variant: 'Fast' })

    expect(await readSelectedPreset(session.id)).toEqual({ preset: 'Image Gen', variant: 'Fast' })
    expect(await readSessionSettings(session.id)).toEqual({})
    expect(Object.keys((await settingsOnDisk(session.id)) as Record<string, unknown>)).toEqual([
      '__selectedPreset__',
    ])
  })

  it('a preset picked without a variant stays one, and null clears the selection', async () => {
    const session = await createSession()

    await writeSelectedPreset(session.id, { preset: 'Assistant' })
    expect(await readSelectedPreset(session.id)).toEqual({ preset: 'Assistant' })

    await writeSelectedPreset(session.id, null)
    expect(await readSelectedPreset(session.id)).toBeNull()
    expect(await settingsOnDisk(session.id)).toEqual({})
  })

  it('a bag write keeps the selection, and a selection write keeps the bags', async () => {
    const session = await createSession()
    await writeSelectedPreset(session.id, { preset: 'Assistant' })

    await writePresetSettings(session.id, 'Chat', {
      bags: { Chat: { values: { temperature: 1 }, fromDefaults: false } },
    })
    await writeSelectedPreset(session.id, { preset: 'Image Gen' })

    expect(await readSelectedPreset(session.id)).toEqual({ preset: 'Image Gen' })
    expect(await readSessionSettings(session.id)).toEqual({
      Chat: { bags: { Chat: { values: { temperature: 1 }, fromDefaults: false } } },
    })
  })

  it('drops an unreadable selection instead of failing the whole Session', async () => {
    const session = await createSession()
    const file = path.join(dirs.real, session.id, 'session.json')
    const json = JSON.parse(await fs.readFile(file, 'utf8'))
    await fs.writeFile(
      file,
      JSON.stringify({
        ...json,
        settings: { ...json.settings, __selectedPreset__: { preset: '' } },
      }),
    )

    expect(await readSelectedPreset(session.id)).toBeNull()
    expect(await readSessionSettings(session.id)).toEqual({})
  })
})

describe('rewriteSessionDevicePicks (the default-GPU override)', () => {
  const picks = {
    'llamacpp-backend': { id: 'GPU.1', uuid: 'new-uuid' },
    'openvino-backend': { id: 'GPU.1', uuid: 'new-uuid' },
    'comfyui-backend': { id: 'GPU.1', uuid: 'new-uuid' },
  }

  it('replaces the named services in a chat or agent bag and a ComfyUI bag', async () => {
    const session = await createSession()
    await writePresetSettings(session.id, 'Assistant', {
      bags: {
        Assistant: {
          values: {
            devices: {
              'llamacpp-backend': { id: 'GPU.0', uuid: 'old-uuid' },
              'whisper-backend': { id: 'NPU', uuid: null },
            },
          },
          fromDefaults: false,
        },
      },
    })
    await writePresetSettings(session.id, 'Image Gen', {
      bags: {
        'Image Gen': {
          values: {
            settings: { devices: { 'comfyui-backend': { id: 'GPU.0', uuid: 'old-uuid' } } },
            inputs: {},
          },
          fromDefaults: true,
        },
      },
    })

    await rewriteSessionDevicePicks(picks)

    expect(await readSessionSettings(session.id)).toEqual({
      Assistant: {
        bags: {
          Assistant: {
            values: {
              devices: {
                'llamacpp-backend': { id: 'GPU.1', uuid: 'new-uuid' },
                'whisper-backend': { id: 'NPU', uuid: null },
              },
            },
            fromDefaults: false,
          },
        },
      },
      'Image Gen': {
        bags: {
          'Image Gen': {
            values: {
              settings: { devices: { 'comfyui-backend': { id: 'GPU.1', uuid: 'new-uuid' } } },
              inputs: {},
            },
            fromDefaults: true,
          },
        },
      },
    })
  })

  it('adds no pick a Session never made and leaves bags without devices alone', async () => {
    const session = await createSession()
    await writePresetSettings(session.id, 'Chat', {
      bags: {
        Chat: { values: { temperature: 0.7 }, fromDefaults: false },
        Pinned: {
          values: { devices: { 'llamacpp-backend': { id: 'GPU.0', uuid: 'old' } } },
          fromDefaults: true,
        },
      },
    })

    await rewriteSessionDevicePicks({
      'llamacpp-backend': { id: 'GPU.1', uuid: 'new-uuid' },
    })

    const entry = (await readSessionSettings(session.id)).Chat
    expect(entry.bags.Chat.values).toEqual({ temperature: 0.7 })
    expect(entry.bags.Pinned).toEqual({
      values: { devices: { 'llamacpp-backend': { id: 'GPU.1', uuid: 'new-uuid' } } },
      fromDefaults: true,
    })
  })

  it('keeps the selected preset and leaves a Session without settings untouched', async () => {
    const withSelection = await createSession()
    const bare = await createSession()
    await writeSelectedPreset(withSelection.id, { preset: 'Chat' })

    await rewriteSessionDevicePicks(picks)

    expect(await readSelectedPreset(withSelection.id)).toEqual({ preset: 'Chat' })
    expect(await readSessionSettings(withSelection.id)).toEqual({})
    expect(await readSessionSettings(bare.id)).toEqual({})
  })

  it('skips an unreadable Session instead of failing the sweep', async () => {
    const broken = await createSession()
    const healthy = await createSession()
    await writePresetSettings(healthy.id, 'Chat', {
      bags: {
        Chat: {
          values: { devices: { 'llamacpp-backend': { id: 'GPU.0', uuid: 'old' } } },
          fromDefaults: false,
        },
      },
    })
    const file = path.join(dirs.real, broken.id, 'session.json')
    await fs.writeFile(file, '{not json')

    await expect(rewriteSessionDevicePicks(picks)).resolves.toBeUndefined()

    const entry = (await readSessionSettings(healthy.id)).Chat
    expect(entry.bags.Chat.values).toEqual({
      devices: { 'llamacpp-backend': { id: 'GPU.1', uuid: 'new-uuid' } },
    })
  })
})
