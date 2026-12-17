import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import type { ChatPreset, Preset } from '@/assets/js/store/presets'

// switchToLastUsedForCategory after a catalog reload: a product-mode change can
// drop the last-used preset (agent presets in the reduced modes), and the app
// must land on a preset that exists — Assistant for the chat category — instead
// of switching to a name that is gone, while a preset both modes ship stays.

const chatPreset = (name: string, extra: Partial<ChatPreset> = {}): ChatPreset =>
  ({
    type: 'chat',
    category: 'chat',
    name,
    backends: ['llamaCPP'],
    ...extra,
  }) as ChatPreset

const ASSISTANT = chatPreset('Assistant')
const GAME_AGENT = chatPreset('Game Agent', { agentPreset: true, agentWorkspace: 'games' })
const OVERVIEW_AGENT = chatPreset('Overview Agent', { agentPreset: true })
const AIDAPTIV = chatPreset('aiDAPTIV')

const IMAGE_PRESET = {
  type: 'comfy',
  category: 'create-images',
  name: 'Standard Image',
  backends: ['llamacpp-backend'],
} as unknown as Preset

const catalogRef = vi.hoisted(() => ({
  state: null as {
    presets: Preset[]
    activePresetName: string | null
    lastUsedByCategory: Record<string, string>
    lastUsedByMode: Record<string, string>
  } | null,
}))

const catalog = new Proxy({} as NonNullable<typeof catalogRef.state>, {
  get: (_target, key) => Reflect.get(catalogRef.state!, key),
  set: (_target, key, value) => Reflect.set(catalogRef.state!, key, value),
})

vi.mock('@/assets/js/store/presets', async () => {
  const { reactive } = await import('vue')
  catalogRef.state = reactive({
    presets: [] as Preset[],
    activePresetName: null as string | null,
    lastUsedByCategory: {} as Record<string, string>,
    lastUsedByMode: {} as Record<string, string>,
  })
  return {
    usePresets: () => ({
      get presets() {
        return catalog.presets
      },
      get activePresetName() {
        return catalog.activePresetName
      },
      set activePresetName(name: string | null) {
        catalog.activePresetName = name
      },
      activeVariantName: {},
      setActiveVariant: vi.fn(),
      getLastUsedPreset: (categories: string[]) => {
        for (const category of categories) {
          const lastUsed = catalog.lastUsedByCategory[category]
          if (lastUsed && catalog.presets.some((p) => p.name === lastUsed)) return lastUsed
        }
        return null
      },
      getPresetsByCategories: (categories: string[], type?: string) =>
        catalog.presets.filter(
          (p) => (!type || p.type === type) && categories.includes(p.category ?? ''),
        ),
      setLastUsedPreset: (category: string, name: string) => {
        catalog.lastUsedByCategory[category] = name
      },
      setLastUsedPresetForMode: (mode: string, name: string) => {
        catalog.lastUsedByMode[mode] = name
      },
    }),
  }
})

const modeRef = vi.hoisted(() => ({ current: 'chat' as string }))

vi.mock('@/assets/js/store/promptArea', () => ({
  usePromptStore: () => ({
    get currentMode() {
      return modeRef.current
    },
    setModeForPreset: vi.fn(),
  }),
}))

const loadChatSettings = vi.fn()

vi.mock('@/assets/js/store/textInference', () => ({
  useTextInference: () => ({ loadSettingsForActivePreset: loadChatSettings }),
}))

const loadImageSettings = vi.fn()

vi.mock('@/assets/js/store/imageGenerationPresets', () => ({
  useImageGenerationPresets: () => ({ loadSettingsForActivePreset: loadImageSettings }),
}))

vi.mock('@/assets/js/store/backendServices', () => ({
  useBackendServices: () => ({
    info: [
      { serviceName: 'llamacpp-backend', isSetUp: true },
      { serviceName: 'comfyui-backend', isSetUp: true },
    ],
  }),
}))

vi.mock('@/assets/js/store/i18n', () => ({ useI18N: () => ({ state: {} }) }))
vi.mock('@/assets/js/store/demoMode', () => ({ useDemoMode: () => ({ enabled: false }) }))
vi.mock('@/assets/js/store/setupWizard', () => ({
  useSetupWizard: () => ({ openWizard: vi.fn() }),
}))
vi.mock('@/assets/js/store/errors', () => ({ useErrors: () => ({ report: vi.fn() }) }))
vi.mock('@/assets/js/permissions/permissions', () => ({
  notify: vi.fn(),
  requestVramWarning: vi.fn(async () => true),
}))

const { usePresetSwitching } = await import('@/assets/js/store/presetSwitching')

beforeEach(() => {
  setActivePinia(createPinia())
  catalog.presets = [ASSISTANT, GAME_AGENT, AIDAPTIV]
  catalog.activePresetName = null
  catalog.lastUsedByCategory = {}
  catalog.lastUsedByMode = {}
  modeRef.current = 'chat'
  loadChatSettings.mockClear()
  loadImageSettings.mockClear()
})

describe('switchToLastUsedForCategory after the catalog changed', () => {
  it('switches to the last-used preset when it still ships', async () => {
    catalog.lastUsedByCategory['chat'] = GAME_AGENT.name

    const result = await usePresetSwitching().switchToLastUsedForCategory(['chat'], 'chat')

    expect(result.success).toBe(true)
    expect(catalog.activePresetName).toBe(GAME_AGENT.name)
  })

  it('falls back to Assistant when the last-used preset was dropped by the mode', async () => {
    catalog.presets = [ASSISTANT, GAME_AGENT]
    // 'Overview Agent' was the last-used chat preset in Agent Box; Studio drops it.
    catalog.lastUsedByCategory['chat'] = OVERVIEW_AGENT.name

    const result = await usePresetSwitching().switchToLastUsedForCategory(['chat'], 'chat')

    expect(result.success).toBe(true)
    expect(catalog.activePresetName).toBe(ASSISTANT.name)
  })

  it('falls back to Assistant when no last-used exists', async () => {
    const result = await usePresetSwitching().switchToLastUsedForCategory(['chat'], 'chat')

    expect(result.success).toBe(true)
    expect(catalog.activePresetName).toBe(ASSISTANT.name)
  })

  it('does not pick Assistant for a category it is not in', async () => {
    catalog.presets = [ASSISTANT, IMAGE_PRESET]
    catalog.lastUsedByCategory['create-images'] = 'Pro Image'

    const result = await usePresetSwitching().switchToLastUsedForCategory(
      ['create-images'],
      'comfy',
    )

    expect(result.success).toBe(true)
    expect(catalog.activePresetName).toBe(IMAGE_PRESET.name)
  })

  it('keeps the first preset in category as the last resort, Assistant included', async () => {
    catalog.presets = [GAME_AGENT]

    const result = await usePresetSwitching().switchToLastUsedForCategory(['chat'], 'chat')

    expect(result.success).toBe(true)
    expect(catalog.activePresetName).toBe(GAME_AGENT.name)
  })
})

describe('reconciling the active preset after a catalog reload', () => {
  it('keeps Game Agent when both modes ship it (Studio to Agent Box)', async () => {
    catalog.presets = [ASSISTANT, GAME_AGENT, AIDAPTIV]
    catalog.activePresetName = GAME_AGENT.name
    modeRef.current = 'agent'

    await usePresetSwitching().reconcileActivePresetAfterCatalogReload()

    expect(catalog.activePresetName).toBe(GAME_AGENT.name)
    expect(loadChatSettings).toHaveBeenCalled()
  })

  it('replaces a preset the new mode dropped with Assistant', async () => {
    catalog.presets = [ASSISTANT, GAME_AGENT]
    catalog.activePresetName = OVERVIEW_AGENT.name
    catalog.lastUsedByCategory['chat'] = OVERVIEW_AGENT.name
    modeRef.current = 'agent'

    await usePresetSwitching().reconcileActivePresetAfterCatalogReload()
    await nextTick()

    expect(catalog.activePresetName).toBe(ASSISTANT.name)
  })
})
