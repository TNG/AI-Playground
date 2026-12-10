import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalSettingsSchema, type LocalSettings } from '../../kernel/localSettings'

vi.mock('electron', () => ({
  app: { isPackaged: false, getVersion: () => '0.0.0-test' },
  shell: {},
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  nativeImage: {},
  BrowserWindow: class {},
  dialog: {},
  net: {},
  screen: {},
}))

const { buildCoreInvokeRegistry } = await import('../../kernel/registries/core')

// The catalog `detectHardwareForModeRecommendation` serves decides which mode
// cards the wizard and the Component Manager offer. A mode naming required
// hardware nobody detected is not offered — except the mode this machine is
// already on, whose card must stay so the picker can leave it.

const i18n = { titleOne: 'AI', titleTwo: 'PLAYGROUND', description: 'd', supportedHardware: 's' }

function config(
  overrides: Partial<{
    mode: string
    priority: number
    displayOrder: number
    requiresNvidiaGpu: boolean
    recommendForNvidia: boolean
    recommendForIntelDeviceIds: string[]
    experimental: boolean
  }> = {},
) {
  return {
    mode: 'studio',
    priority: 3,
    recommendForIntelDeviceIds: [] as string[],
    recommendForNvidia: false,
    experimental: false,
    displayOrder: 20,
    requiresNvidiaGpu: false,
    ui: { i18n },
    ...overrides,
  }
}

const configs = () => [
  config({
    mode: 'essentials',
    priority: 20,
    displayOrder: 10,
    recommendForIntelDeviceIds: ['0xfd80'],
  }),
  config({ mode: 'studio' }),
  config({ mode: 'agent-box', displayOrder: 30 }),
  config({
    mode: 'nvidia',
    priority: 10,
    displayOrder: 40,
    recommendForNvidia: true,
    experimental: true,
    requiresNvidiaGpu: true,
  }),
]

let settings: LocalSettings
let registry: ReturnType<typeof buildCoreInvokeRegistry>
type DetectedDevice = { device: string; name: string; gpuDeviceId: string | null }

const gpu = (id: string | null): DetectedDevice => ({
  device: 'GPU.0',
  name: 'GPU',
  gpuDeviceId: id,
})

let hasNvidia = false
let detected: DetectedDevice[] = [gpu('0x1234')]

function probe() {
  return Promise.resolve({ detected, hasNvidia })
}

beforeEach(() => {
  settings = LocalSettingsSchema.parse({})
  registry = buildCoreInvokeRegistry({
    settings,
    loadProductModeConfigs: configs,
    detectGpuHardwareDevices: probe,
    classifyDetectedDevices: (devices: DetectedDevice[]) => devices,
    appLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  } as never)
})

const catalogModes = async () =>
  (await registry.detectHardwareForModeRecommendation()).modeCatalog.map((entry) => entry.mode)

describe('detectHardwareForModeRecommendation', () => {
  it('lists Essentials, Studio and Agent Box in display order', async () => {
    hasNvidia = false
    expect(await catalogModes()).toEqual(['essentials', 'studio', 'agent-box'])
  })

  it('offers the NVIDIA mode only when an NVIDIA GPU was detected', async () => {
    hasNvidia = true
    expect(await catalogModes()).toEqual(['essentials', 'studio', 'agent-box', 'nvidia'])
  })

  it('still lists the mode this machine already sits on when its hardware is gone', async () => {
    hasNvidia = false
    settings.productMode = 'nvidia'
    expect(await catalogModes()).toEqual(['essentials', 'studio', 'agent-box', 'nvidia'])
  })

  it('recommends NVIDIA for an NVIDIA GPU, Essentials for its Intel ids, else Studio', async () => {
    hasNvidia = true
    expect((await registry.detectHardwareForModeRecommendation()).recommendedMode).toBe('nvidia')

    hasNvidia = false
    detected = [gpu('0xfd80')]
    expect((await registry.detectHardwareForModeRecommendation()).recommendedMode).toBe(
      'essentials',
    )

    detected = [gpu('0x5678')]
    expect((await registry.detectHardwareForModeRecommendation()).recommendedMode).toBe('studio')
  })
})
