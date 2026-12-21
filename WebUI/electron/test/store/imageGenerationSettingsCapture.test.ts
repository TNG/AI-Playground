import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

// A factory reset that lands while the panel prepares a run (session-ensure,
// backend stop/start) must not reach the request of the turn it interrupted:
// the turn keeps the inputs and flags it started with, and the preparation
// itself counts as in-flight work for the reset's warning.

const { errorsReport } = vi.hoisted(() => ({ errorsReport: vi.fn() }))
const sessionsApi = vi.hoisted(() => ({
  openSessionId: 's1' as string | null,
  ensureOpenSession: vi.fn(),
  readyWorkspaceForTurn: vi.fn(async () => true),
  beginMediaTurn: vi.fn(),
  endMediaTurn: vi.fn(),
  forgetTimelineMessages: vi.fn(),
}))
const galleryApi = vi.hoisted(() => ({ removeTurn: vi.fn() }))
const runArtifactMock = vi.hoisted(() => vi.fn())
const presetsApi = vi.hoisted(() => ({
  presets: [] as unknown[],
  activePresetWithVariant: null as unknown,
  activeVariantName: {} as Record<string, string>,
}))
let releaseBackendReset!: () => void
const backendApi = vi.hoisted(() => ({
  info: [] as unknown[],
  resetLastUsedInferenceBackend: vi.fn(
    () =>
      new Promise<void>((resolve) => {
        releaseBackendReset = resolve
      }),
  ),
  updateLastUsedBackend: vi.fn(),
}))

vi.mock('@/assets/js/store/comfyUiPresets', () => ({
  useComfyUiPresets: () => ({}),
}))

vi.mock('@/assets/js/store/demoMode', () => ({
  useDemoMode: () => ({ enabled: false }),
}))

vi.mock('@/assets/js/store/i18n', () => ({
  useI18N: () => ({ state: { COM_GENERATING: 'Generating' } }),
}))

vi.mock('@/assets/js/store/errors', () => ({
  useErrors: () => ({ report: errorsReport }),
}))

vi.mock('@/assets/js/store/backendServices', () => ({
  useBackendServices: () => backendApi,
}))

vi.mock('@/assets/js/projection/kernelProjection', () => ({
  connectKernelEventStream: () => ({ ready: Promise.resolve(), dispose: vi.fn() }),
}))

vi.mock('@/assets/js/store/presets', () => ({
  usePresets: () => presetsApi,
  presetRequiresUserPrompt: vi.fn(() => false),
}))

vi.mock('@/assets/js/store/ui', () => ({
  useUIStore: () => ({}),
}))

vi.mock('@/assets/js/store/imageGenerationUtils', () => ({
  getMissingComfyuiBackendModels: vi.fn(async () => []),
}))

vi.mock('@/assets/js/permissions/permissions', () => ({
  requestDownload: vi.fn(async () => {}),
}))

vi.mock('@/lib/utils', () => ({
  imageUrlToDataUri: vi.fn(async () => 'data:image/png;base64,AAAA'),
  saveImageToMediaInput: vi.fn(async () => 'aipg-media://media/input/copied.png'),
}))

vi.mock('@/assets/js/artifact/runArtifact', () => ({
  runArtifact: runArtifactMock,
}))

vi.mock('@/assets/js/store/demoModeDefaults', () => ({
  getDemoModeInputImage: () => null,
  getDemoModeSketchInputImage: () => null,
  getDemoModeUpscaleInputImage: () => null,
}))

vi.mock('@/assets/js/store/sessions', () => ({
  useSessions: () => sessionsApi,
}))

vi.mock('@/assets/js/store/gallery', () => ({
  useGallery: () => galleryApi,
}))

const mediaItemsApi = {
  bootstrap: vi.fn(),
  migrate: vi.fn(),
  save: vi.fn(async (_items: unknown[]): Promise<{ success: boolean; error?: string }> => ({
    success: true,
  })),
  delete: vi.fn(async (_ids: unknown[]): Promise<{ success: boolean; error?: string }> => ({
    success: true,
  })),
}

const preferencesApi = {
  read: vi.fn(
    async (): Promise<
      { success: true; sections: Record<string, unknown> } | { success: false; error: string }
    > => ({ success: true, sections: {} }),
  ),
  migrate: vi.fn(async (): Promise<{ success: true } | { success: false; error: string }> => ({
    success: true,
  })),
  write: vi.fn(async (): Promise<{ success: true } | { success: false; error: string }> => ({
    success: true,
  })),
}

const comfyPreset = {
  name: 'Pro Image',
  type: 'comfy',
  backend: 'comfyui',
  category: 'create-images',
  mediaType: 'image',
  settings: [],
  description: '',
} as never

beforeEach(() => {
  setActivePinia(createPinia())
  const localStorageShim = {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  }
  globalThis.localStorage = localStorageShim as unknown as Storage
  globalThis.sessionStorage = localStorageShim as unknown as Storage
  globalThis.window = {
    electronAPI: { mediaItems: mediaItemsApi, preferences: preferencesApi },
    __AIPG_DEMO_MODE__: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Window & typeof globalThis
  vi.clearAllMocks()
  mediaItemsApi.bootstrap.mockResolvedValue({ status: 'empty' })
  preferencesApi.read.mockResolvedValue({ success: true, sections: {} })
  sessionsApi.ensureOpenSession.mockResolvedValue('s1')
  runArtifactMock.mockResolvedValue({ state: 'completed', items: [] })
  presetsApi.presets = [comfyPreset]
  presetsApi.activePresetWithVariant = comfyPreset
  presetsApi.activeVariantName = {}
  backendApi.resetLastUsedInferenceBackend.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        releaseBackendReset = resolve
      }),
  )
})

afterEach(() => {
  // @ts-expect-error test teardown of the fakes
  delete globalThis.window
  // @ts-expect-error test teardown of the fakes
  delete globalThis.localStorage
  // @ts-expect-error test teardown of the fakes
  delete globalThis.sessionStorage
})

const { useImageGenerationPresets } = await import('@/assets/js/store/imageGenerationPresets')

type Store = ReturnType<typeof useImageGenerationPresets>

const INPUTS = { 'Checkpoint Loader.ckpt_name': 'custom.safetensors' }

async function storeWithPreset(): Promise<Store> {
  const store = useImageGenerationPresets()
  store.comfyInputsPerPreset['Pro Image'] = { ...INPUTS }
  store.safetyCheck = false
  store.showPreview = false
  await store.init()
  store.comfyInputsPerPreset['Pro Image'] = { ...INPUTS }
  store.safetyCheck = false
  store.showPreview = false
  return store
}

describe('a panel turn versus a factory reset landing during preparation', () => {
  it('keeps the inputs and flags it started with', async () => {
    const store = await storeWithPreset()

    const pending = store.generate()
    await vi.waitFor(() => expect(backendApi.resetLastUsedInferenceBackend).toHaveBeenCalled())
    expect(store.preparing).toBe(true)

    // The factory reset lands in the preparation window.
    store.resetActivePresetSettings()
    expect(store.comfyInputsPerPreset['Pro Image']).toBeUndefined()
    expect(store.safetyCheck).toBe(true)
    expect(store.showPreview).toBe(true)

    releaseBackendReset()
    await pending

    expect(runArtifactMock).toHaveBeenCalledTimes(1)
    const request = runArtifactMock.mock.calls[0][0] as Record<string, unknown>
    expect(request.inputs).toEqual(INPUTS)
    expect(request.safetyCheck).toBe(false)
    expect(request.showPreview).toBe(false)
    expect(store.preparing).toBe(false)
  })

  it('keeps a rerun at its stored inputs and the flags it started with', async () => {
    const store = await storeWithPreset()

    const pending = store.regenerate({
      mode: 'imageGen',
      workflow: 'Pro Image',
      prompt: 'a castle',
      params: { seed: -1 },
      inputs: { 'Checkpoint Loader.ckpt_name': 'rerun.safetensors' },
      messageIds: ['p1'],
      fileUrls: [],
    } as never)
    await vi.waitFor(() => expect(backendApi.resetLastUsedInferenceBackend).toHaveBeenCalled())

    store.resetActivePresetSettings()

    releaseBackendReset()
    await pending

    const request = runArtifactMock.mock.calls[0][0] as Record<string, unknown>
    expect(request.inputs).toEqual({ 'Checkpoint Loader.ckpt_name': 'rerun.safetensors' })
    expect(request.safetyCheck).toBe(false)
    expect(request.showPreview).toBe(false)
  })

  it('clears preparing when the workspace says no and the turn is dropped', async () => {
    sessionsApi.readyWorkspaceForTurn.mockResolvedValueOnce(false)
    const store = await storeWithPreset()

    await expect(store.generate()).resolves.toBeUndefined()

    expect(runArtifactMock).not.toHaveBeenCalled()
    expect(store.preparing).toBe(false)
  })
})
