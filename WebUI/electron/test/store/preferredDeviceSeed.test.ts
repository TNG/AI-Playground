import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { ChatPreset } from '@/assets/js/store/presets'

// The default-GPU seed inside the real chat settings store: a Session's first
// use of a preset takes the stored default GPU where it differs from the
// machine selection — and so does any service the Session never chose in a
// stored bag (main mints new records with `settings: {}`, a "+" copy carries
// the source's). A sent session never re-seeds, a stored pick always survives,
// the seed reads what was persisted (not a stale in-memory copy), and a
// service whose device list has not arrived yet gets its pick once detection
// brings it — never overwriting a pick made meanwhile.

const ASSISTANT: ChatPreset = {
  type: 'chat',
  category: 'chat',
  name: 'Assistant',
  backends: ['llamaCPP', 'openVINO'],
  agentPreset: true,
  systemPrompt: 'You are the Assistant.',
} as ChatPreset

const backendState = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return { info: ref([] as Array<Record<string, unknown>>) }
})

const detectDevicesMock = vi.hoisted(() => vi.fn(async (_serviceName: string) => {}))

vi.mock('@/assets/js/store/backendServices', () => ({
  useBackendServices: () => ({
    get info() {
      return backendState.info.value
    },
    detectDevices: detectDevicesMock,
    ensureBackendReadiness: vi.fn(async () => {}),
    ensureEmbeddingServerReady: vi.fn(async () => {}),
    updateLastUsedBackend: vi.fn(),
    resetLastUsedInferenceBackend: vi.fn(),
  }),
}))

const presetsState = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return { activeName: ref<string | null>('Assistant') }
})

vi.mock('@/assets/js/store/presets', () => ({
  usePresets: () => ({
    presets: [ASSISTANT],
    get activePresetName() {
      return presetsState.activeName.value
    },
    activeVariantName: {} as Record<string, string>,
    setActiveVariant: vi.fn(),
    chatPresets: [ASSISTANT],
    selectableChatTypePresets: [ASSISTANT],
    getLastUsedPreset: vi.fn(() => null),
  }),
}))

vi.mock('@/assets/js/store/models', () => ({
  useModels: () => ({
    models: [] as unknown[],
    checkModelAlreadyLoaded: vi.fn(async () => []),
  }),
}))

const cloudModeMock = vi.hoisted(() => ({
  selectedProviderId: null as string | null,
  selectedProvider: null,
  providers: [] as unknown[],
  isFeatureEnabled: false,
  selectProvider: vi.fn(),
  capabilitiesFor: vi.fn(() => ({})),
  activeProviderBaseUrl: null,
}))

vi.mock('@/assets/js/store/cloudMode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/assets/js/store/cloudMode')>()
  return { ...actual, useCloudMode: () => cloudModeMock }
})

vi.mock('@/assets/js/store/conversations', () => ({
  useConversations: () => ({
    activeKey: null,
    getThreadMeta: vi.fn(() => undefined),
    setThreadMeta: vi.fn(),
    getThreadRagHashes: vi.fn(() => undefined),
    setThreadRagHashes: vi.fn(),
  }),
}))

vi.mock('@/assets/js/store/developerSettings', () => ({
  useDeveloperSettings: () => ({ keepModelsLoaded: false }),
}))

vi.mock('@/assets/js/store/activities', () => ({
  useActivities: () => ({ begin: vi.fn(() => 'a'), end: vi.fn() }),
}))

vi.mock('@/assets/js/store/ui', () => ({ useUIStore: () => ({ openModelLibrary: vi.fn() }) }))

vi.mock('@/assets/js/store/i18n', () => ({
  useI18N: () => ({ state: {} as Record<string, string> }),
}))

vi.mock('@/assets/js/store/modelPreferences', () => ({
  useModelPreferences: () => ({
    flagsFor: vi.fn(() => ({})),
    capabilityOverridesFor: vi.fn(() => ({})),
  }),
}))

vi.mock('@/assets/js/permissions/permissions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/assets/js/permissions/permissions')>()
  return { ...actual, notify: vi.fn(), requestDownload: vi.fn() }
})

vi.mock('@/lib/fileBackedPreferences', () => ({
  makeFileBackedPreference: () => ({
    init: vi.fn(async () => {}),
    dispose: vi.fn(),
    legacyRaw: null,
  }),
}))

const localSettings = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  localSettings.value = {}
  presetsState.activeName.value = 'Assistant'
  vi.stubGlobal('window', {
    electronAPI: {
      getLocalSettings: vi.fn(async () => localSettings.value),
      setLastChatBackendLoadActive: vi.fn(async () => {}),
    },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const a770 = { id: 'GPU.0', name: 'Intel Arc A770', selected: true, uuid: 'uuid-a770' }
const b580 = { id: 'GPU.1', name: 'Intel Arc B580', selected: false, uuid: 'uuid-b580' }
const preferredB580: PreferredDevice = {
  name: 'Intel Arc B580',
  gpuDeviceId: null,
  uuid: 'uuid-b580',
}

function service(serviceName: string, devices: unknown[] = [], sttDevices: unknown[] = []) {
  return { serviceName, status: 'running', isSetUp: true, devices, sttDevices }
}

function seedServices(devices: unknown[]) {
  backendState.info.value = [
    service('llamacpp-backend', devices),
    service('openvino-backend', devices),
  ]
}

/** Flushes the load's nextTick flag-clear and any pending seed callbacks. */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

type SeedStore = {
  bindSessionSettings: (binding: unknown) => void
  loadSettingsForActivePreset: () => void
  sessionDeviceChoice: (serviceName: string) => { id: string; uuid: string | null } | undefined
  setSessionDevice: (serviceName: string, choice: { id: string; uuid?: string | null }) => void
}

/** A first-use binding like the agent store's: nothing stored until the load saves. */
function freshBinding() {
  const state = {
    bag: null as Record<string, unknown> | null,
    saves: [] as Array<Record<string, unknown>>,
    pinned: false,
  }
  return {
    state,
    binding: {
      load: () => (state.bag ? { ...state.bag } : null),
      save: (bag: Record<string, unknown>) => {
        state.bag = { ...bag }
        state.saves.push(JSON.parse(JSON.stringify(bag)))
      },
      pinned: () => state.pinned,
      loaded: vi.fn(),
    },
  }
}

async function makeStore(): Promise<SeedStore> {
  const { useTextInference } = await import('@/assets/js/store/textInference')
  const { setStoredPreferredDevice, hydrateStoredPreferredDevice } =
    await import('@/lib/preferredDevice')
  setStoredPreferredDevice(null)
  await hydrateStoredPreferredDevice()
  return useTextInference() as unknown as SeedStore
}

describe('the default-GPU seed of a Session first using a preset', () => {
  it('pins the persisted default GPU where it differs from the machine selection', async () => {
    localSettings.value = { preferredDevice: preferredB580 }
    seedServices([a770, b580])
    const store = await makeStore()
    const { state, binding } = freshBinding()
    store.bindSessionSettings(binding)

    store.loadSettingsForActivePreset()
    await settle()

    expect(store.sessionDeviceChoice('llamacpp-backend')).toEqual({
      id: 'GPU.1',
      uuid: 'uuid-b580',
    })
    expect(store.sessionDeviceChoice('openvino-backend')).toEqual({
      id: 'GPU.1',
      uuid: 'uuid-b580',
    })
    // The first-use save carries the picks, so the bag survives a reload.
    expect(state.saves[0]?.devices).toEqual({
      'llamacpp-backend': { id: 'GPU.1', uuid: 'uuid-b580' },
      'openvino-backend': { id: 'GPU.1', uuid: 'uuid-b580' },
    })
  })

  it('seeds from the persisted preference, not a stale in-memory copy', async () => {
    const { setStoredPreferredDevice } = await import('@/lib/preferredDevice')
    seedServices([a770, b580])
    const store = await makeStore()
    const { binding } = freshBinding()
    store.bindSessionSettings(binding)

    // What sessionLifecycle.newSession() re-reads before switching presets.
    localSettings.value = { preferredDevice: preferredB580 }
    const { hydrateStoredPreferredDevice } = await import('@/lib/preferredDevice')
    setStoredPreferredDevice(null)
    await hydrateStoredPreferredDevice()

    store.loadSettingsForActivePreset()
    await settle()

    expect(store.sessionDeviceChoice('llamacpp-backend')).toEqual({
      id: 'GPU.1',
      uuid: 'uuid-b580',
    })
  })

  it('plants nothing when the preferred device already is the machine selection', async () => {
    localSettings.value = { preferredDevice: preferredB580 }
    seedServices([{ ...b580, selected: true }, a770])
    const store = await makeStore()
    const { binding } = freshBinding()
    store.bindSessionSettings(binding)

    store.loadSettingsForActivePreset()
    await settle()

    expect(store.sessionDeviceChoice('llamacpp-backend')).toBeUndefined()
    expect(store.sessionDeviceChoice('openvino-backend')).toBeUndefined()
  })

  it('plants nothing when no default GPU was saved', async () => {
    seedServices([a770, b580])
    const store = await makeStore()
    const { binding } = freshBinding()
    store.bindSessionSettings(binding)

    store.loadSettingsForActivePreset()
    await settle()

    expect(store.sessionDeviceChoice('llamacpp-backend')).toBeUndefined()
  })

  it('keeps a stored bag on restore, seeding only services it never chose', async () => {
    localSettings.value = { preferredDevice: preferredB580 }
    seedServices([a770, b580])
    const store = await makeStore()
    const { state, binding } = freshBinding()
    state.bag = { devices: { 'llamacpp-backend': { id: 'GPU.0', uuid: 'uuid-a770' } } }
    store.bindSessionSettings(binding)

    store.loadSettingsForActivePreset()
    await settle()

    expect(store.sessionDeviceChoice('llamacpp-backend')).toEqual({
      id: 'GPU.0',
      uuid: 'uuid-a770',
    })
    expect(store.sessionDeviceChoice('openvino-backend')).toEqual({
      id: 'GPU.1',
      uuid: 'uuid-b580',
    })
    // The seeded pick is written back, so the bag is whole from here on.
    expect(state.saves[0]?.devices).toEqual({
      'llamacpp-backend': { id: 'GPU.0', uuid: 'uuid-a770' },
      'openvino-backend': { id: 'GPU.1', uuid: 'uuid-b580' },
    })
  })
})

describe('a stored bag that never chose a device', () => {
  // The real new-Session shape: main mints `settings: {}`, so the binding's
  // load returns a defaults-filled bag instead of null, and the first-use-only
  // seed used to miss it — the Session fell back to the machine selection.
  it('seeds the default GPU into a defaults-filled bag and persists the picks', async () => {
    localSettings.value = { preferredDevice: preferredB580 }
    seedServices([a770, b580])
    const store = await makeStore()
    const { state, binding } = freshBinding()
    state.bag = { maxTokens: 8192, temperature: 0.5, systemPrompt: 'You are the Assistant.' }
    store.bindSessionSettings(binding)

    store.loadSettingsForActivePreset()
    await settle()

    expect(store.sessionDeviceChoice('llamacpp-backend')).toEqual({
      id: 'GPU.1',
      uuid: 'uuid-b580',
    })
    expect(store.sessionDeviceChoice('openvino-backend')).toEqual({
      id: 'GPU.1',
      uuid: 'uuid-b580',
    })
    expect(state.saves[0]?.devices).toEqual({
      'llamacpp-backend': { id: 'GPU.1', uuid: 'uuid-b580' },
      'openvino-backend': { id: 'GPU.1', uuid: 'uuid-b580' },
    })
  })

  it('needs no re-seed once the picks are in the bag', async () => {
    localSettings.value = { preferredDevice: preferredB580 }
    seedServices([a770, b580])
    const store = await makeStore()
    const { state, binding } = freshBinding()
    store.bindSessionSettings(binding)

    store.loadSettingsForActivePreset()
    await settle()
    // The bag the load leaves behind carries the picks (later watcher saves keep them).
    expect(state.bag?.devices).toEqual({
      'llamacpp-backend': { id: 'GPU.1', uuid: 'uuid-b580' },
      'openvino-backend': { id: 'GPU.1', uuid: 'uuid-b580' },
    })

    store.loadSettingsForActivePreset()
    await settle()

    expect(store.sessionDeviceChoice('llamacpp-backend')).toEqual({
      id: 'GPU.1',
      uuid: 'uuid-b580',
    })
    expect(store.sessionDeviceChoice('openvino-backend')).toEqual({
      id: 'GPU.1',
      uuid: 'uuid-b580',
    })
  })

  it('stays off a sent session, which keeps what it ran on', async () => {
    localSettings.value = { preferredDevice: preferredB580 }
    seedServices([a770, b580])
    const store = await makeStore()
    const { state, binding } = freshBinding()
    state.bag = { maxTokens: 8192 }
    state.pinned = true
    store.bindSessionSettings(binding)

    store.loadSettingsForActivePreset()
    await settle()

    expect(store.sessionDeviceChoice('llamacpp-backend')).toBeUndefined()
    expect(store.sessionDeviceChoice('openvino-backend')).toBeUndefined()
  })
})

describe('a device list that arrives after the first use', () => {
  it('detects and plants the missing pick once the list lands', async () => {
    localSettings.value = { preferredDevice: preferredB580 }
    seedServices([a770, b580])
    backendState.info.value = [
      service('llamacpp-backend'),
      service('openvino-backend', [a770, b580]),
    ]
    const store = await makeStore()
    const { binding } = freshBinding()
    store.bindSessionSettings(binding)

    let detected = () => {}
    detectDevicesMock.mockImplementation(
      (_serviceName: string) =>
        new Promise<void>((resolve) => {
          detected = resolve
        }),
    )

    store.loadSettingsForActivePreset()
    await settle()

    // The populated service seeded; the empty one is pending, not pinned wrong.
    expect(detectDevicesMock).toHaveBeenCalledWith('llamacpp-backend')
    expect(store.sessionDeviceChoice('openvino-backend')).toEqual({
      id: 'GPU.1',
      uuid: 'uuid-b580',
    })
    expect(store.sessionDeviceChoice('llamacpp-backend')).toBeUndefined()

    // Detection brings the list, the way main's answer does.
    backendState.info.value = [service('llamacpp-backend', [a770, b580])]
    detected()
    await settle()

    expect(store.sessionDeviceChoice('llamacpp-backend')).toEqual({
      id: 'GPU.1',
      uuid: 'uuid-b580',
    })
  })

  it('never overwrites a pick the user made while detection was out', async () => {
    localSettings.value = { preferredDevice: preferredB580 }
    backendState.info.value = [service('llamacpp-backend')]
    const store = await makeStore()
    const { binding } = freshBinding()
    store.bindSessionSettings(binding)

    let detected = () => {}
    detectDevicesMock.mockImplementation(
      (_serviceName: string) =>
        new Promise<void>((resolve) => {
          detected = resolve
        }),
    )

    store.loadSettingsForActivePreset()
    await settle()

    store.setSessionDevice('llamacpp-backend', { id: 'GPU.0', uuid: 'uuid-a770' })
    backendState.info.value = [service('llamacpp-backend', [a770, b580])]
    detected()
    await settle()

    expect(store.sessionDeviceChoice('llamacpp-backend')).toEqual({
      id: 'GPU.0',
      uuid: 'uuid-a770',
    })
  })

  it('stays off a session that was sent while detection was out', async () => {
    localSettings.value = { preferredDevice: preferredB580 }
    backendState.info.value = [service('llamacpp-backend')]
    const store = await makeStore()
    const { state, binding } = freshBinding()
    store.bindSessionSettings(binding)

    let detected = () => {}
    detectDevicesMock.mockImplementation(
      (_serviceName: string) =>
        new Promise<void>((resolve) => {
          detected = resolve
        }),
    )

    store.loadSettingsForActivePreset()
    await settle()

    state.pinned = true
    backendState.info.value = [service('llamacpp-backend', [a770, b580])]
    detected()
    await settle()

    expect(store.sessionDeviceChoice('llamacpp-backend')).toBeUndefined()
  })
})
