import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { getStoredPreferredDevice, setStoredPreferredDevice } from '@/lib/preferredDevice'

// The preset a reopened Session starts on (ADR-0004): the prompt bar's own pick outranks
// the last turn's, and boot or the delete fallback restores it the way an explicit open does.

const sessionsMock = vi.hoisted(() => ({
  openSessionId: null as string | null,
  lastOpenedPreset: null as { preset: string; variant?: string } | null,
  sessions: {} as Record<string, { pickedAgentId?: string }>,
  openTurn: null,
  turns: {},
  unseen: {},
  open: vi.fn(),
  remove: vi.fn(),
  pickAgent: vi.fn(),
  create: vi.fn(),
}))

const sessionSettingsMock = vi.hoisted(() => ({
  selectedPreset: null as { preset: string; variant?: string } | null,
  whenLoaded: vi.fn(async () => {}),
  selectedPresetOf: vi.fn(async () => null),
}))

const presetsMock = vi.hoisted(() => ({
  presets: [
    { type: 'chat', name: 'Assistant' },
    { type: 'chat', name: 'Chat' },
    { type: 'comfy', name: 'Image', variants: [{ name: 'Fast' }, { name: 'Quality' }] },
  ],
  activePresetName: null as string | null,
  activeVariantName: {} as Record<string, string>,
}))

const switchingMock = vi.hoisted(() => ({ switchPreset: vi.fn(), isSwitching: false }))
const promptBarSwitchTo = vi.hoisted(() => vi.fn(async () => {}))

vi.mock('@/assets/js/store/sessions', () => ({ useSessions: () => sessionsMock }))
vi.mock('@/assets/js/store/sessionSettings', () => ({
  useSessionSettings: () => sessionSettingsMock,
}))
vi.mock('@/assets/js/store/presets', () => ({ usePresets: () => presetsMock }))
vi.mock('@/assets/js/store/presetSwitching', () => ({ usePresetSwitching: () => switchingMock }))
vi.mock('@/assets/js/store/agentMode', () => ({
  useAgentMode: () => ({ sessions: {}, unseenTurns: {}, sessionTurns: {}, stopSession: vi.fn() }),
}))
vi.mock('@/assets/js/store/artifactRuns', () => ({
  useArtifactRuns: () => ({ state: { runs: {} }, queuePositions: {} }),
}))
vi.mock('@/assets/js/store/sessionAudio', () => ({ useSessionAudio: () => ({ cancel: vi.fn() }) }))
vi.mock('@/assets/js/store/sessionFiles', () => ({
  useSessionFiles: () => ({ refresh: vi.fn(async () => {}) }),
}))
vi.mock('@/assets/js/store/sessionTabs', () => ({ useSessionTabs: () => ({ land: vi.fn() }) }))
vi.mock('@/lib/usePromptBarPresetSwitch', () => ({
  usePromptBarPresetSwitch: () => ({
    gateOf: () => ({ enabled: true }),
    switchTo: promptBarSwitchTo,
  }),
}))
vi.mock('@/assets/js/models/modelDownloadQueue', () => ({
  modelDownloads: () => ({ snapshot: () => null }),
}))

const { useSessionLifecycle } = await import('@/assets/js/store/sessionLifecycle')

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  sessionsMock.openSessionId = 's1'
  sessionsMock.lastOpenedPreset = null
  sessionsMock.sessions = { s1: {} }
  sessionsMock.create.mockImplementation(async () => {
    sessionsMock.openSessionId = 's-new'
    return 's-new'
  })
  sessionsMock.open.mockImplementation(async (id: string) => {
    sessionsMock.openSessionId = id
    return sessionsMock.lastOpenedPreset
  })
  sessionsMock.remove.mockImplementation(async (_id: string) => {
    sessionsMock.openSessionId = 's2'
    sessionsMock.sessions = { s2: {} }
  })
  sessionSettingsMock.selectedPreset = null
  presetsMock.activePresetName = 'Assistant'
  presetsMock.activeVariantName = {}
  switchingMock.switchPreset.mockResolvedValue({ success: true })
  setStoredPreferredDevice(null)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the preset a reopened Session starts on', () => {
  it("boot restores the Session's own pick, above its last turn's preset", async () => {
    sessionsMock.lastOpenedPreset = { preset: 'Assistant' }
    sessionSettingsMock.selectedPreset = { preset: 'Chat' }
    const lifecycle = useSessionLifecycle()

    await lifecycle.restoreOpenSessionPreset()

    expect(switchingMock.switchPreset).toHaveBeenCalledWith('Chat', {
      variant: undefined,
      skipMemoryAlert: true,
    })
  })

  it('falls back to the last turn of a Session whose prompt bar never moved', async () => {
    sessionsMock.lastOpenedPreset = { preset: 'Image', variant: 'Quality' }
    const lifecycle = useSessionLifecycle()

    await lifecycle.restoreOpenSessionPreset()

    expect(switchingMock.switchPreset).toHaveBeenCalledWith('Image', {
      variant: 'Quality',
      skipMemoryAlert: true,
    })
  })

  it('switches nothing when the Session already sits on its preset and variant', async () => {
    sessionsMock.lastOpenedPreset = { preset: 'Image', variant: 'Quality' }
    sessionSettingsMock.selectedPreset = { preset: 'Image', variant: 'Quality' }
    presetsMock.activePresetName = 'Image'
    presetsMock.activeVariantName = { Image: 'Quality' }
    const lifecycle = useSessionLifecycle()

    await lifecycle.restoreOpenSessionPreset()

    expect(switchingMock.switchPreset).not.toHaveBeenCalled()
  })

  it('drops a preset that no longer ships, to the last turn of a picked Agent', async () => {
    sessionsMock.sessions = { s1: { pickedAgentId: 'agent-1' } }
    sessionsMock.lastOpenedPreset = { preset: 'Removed Preset' }
    presetsMock.activePresetName = 'Chat'
    const lifecycle = useSessionLifecycle()

    await lifecycle.restoreOpenSessionPreset()

    expect(switchingMock.switchPreset).toHaveBeenCalledWith('Assistant', {
      variant: undefined,
      skipMemoryAlert: true,
    })
  })

  it('does nothing with no Session open', async () => {
    sessionsMock.openSessionId = null
    const lifecycle = useSessionLifecycle()

    await lifecycle.restoreOpenSessionPreset()

    expect(switchingMock.switchPreset).not.toHaveBeenCalled()
  })

  it("restores the Session that takes a deleted one's place", async () => {
    sessionSettingsMock.selectedPreset = { preset: 'Chat' }
    const lifecycle = useSessionLifecycle()

    await lifecycle.removeSession('s1')

    expect(sessionsMock.remove).toHaveBeenCalledWith('s1')
    expect(switchingMock.switchPreset).toHaveBeenCalledWith('Chat', {
      variant: undefined,
      skipMemoryAlert: true,
    })
  })

  it('leaves the prompt bar alone when the deleted Session was not the open one', async () => {
    sessionSettingsMock.selectedPreset = { preset: 'Chat' }
    sessionsMock.remove.mockImplementation(async () => {})
    const lifecycle = useSessionLifecycle()

    await lifecycle.removeSession('s3')

    expect(sessionsMock.remove).toHaveBeenCalledWith('s3')
    expect(switchingMock.switchPreset).not.toHaveBeenCalled()
  })

  it('opens through the same restore, from the open result itself', async () => {
    sessionsMock.lastOpenedPreset = { preset: 'Image', variant: 'Fast' }
    sessionSettingsMock.selectedPreset = { preset: 'Chat' }
    const lifecycle = useSessionLifecycle()

    await lifecycle.openSession('s2')

    expect(sessionsMock.open).toHaveBeenCalledWith('s2')
    expect(switchingMock.switchPreset).toHaveBeenCalledWith('Chat', {
      variant: undefined,
      skipMemoryAlert: true,
    })
  })
})

describe('a new Session reading the persisted default GPU', () => {
  const b580: PreferredDevice = { name: 'Intel Arc B580', gpuDeviceId: null, uuid: 'uuid-b580' }
  const stale: PreferredDevice = { name: 'Intel Arc A770', gpuDeviceId: null, uuid: 'uuid-a770' }

  it('re-reads the stored preference before the preset switch seeds from it', async () => {
    vi.stubGlobal('window', {
      electronAPI: { getLocalSettings: vi.fn(async () => ({ preferredDevice: b580 })) },
    })
    setStoredPreferredDevice(stale)
    const seenAtSwitch: (PreferredDevice | null)[] = []
    promptBarSwitchTo.mockImplementation(async () => {
      seenAtSwitch.push(getStoredPreferredDevice())
    })
    const lifecycle = useSessionLifecycle()

    await lifecycle.newSession()

    expect(seenAtSwitch).toEqual([b580])
    expect(getStoredPreferredDevice()).toBe(b580)
  })

  it('still switches presets when the read fails', async () => {
    vi.stubGlobal('window', {
      electronAPI: {
        getLocalSettings: vi.fn(async () => {
          throw new Error('settings unreadable')
        }),
      },
    })
    const lifecycle = useSessionLifecycle()

    await lifecycle.newSession()

    expect(promptBarSwitchTo).toHaveBeenCalledWith('Assistant', { announce: false })
    expect(getStoredPreferredDevice()).toBeNull()
  })
})
