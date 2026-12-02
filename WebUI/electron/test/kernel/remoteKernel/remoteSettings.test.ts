import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createDemoModeConfig } from '../../../kernel/demoModeConfig'
import { LocalSettingsSchema, type LocalSettings } from '../../../kernel/localSettings'
import {
  dispatchRemote,
  recordInvokeHandler,
  resetRemoteDispatchForTest,
} from '../../../kernel/remoteKernel/dispatch'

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

const { buildCoreInvokeRegistry } = await import('../../../kernel/registries/core')

const workstation = {
  demoModePasscode: 'hashed-passcode',
  remoteKernelMode: 'host',
  huggingfaceEndpoint: 'https://huggingface.co',
  llamaCppOffloadDrive: 'D:',
} satisfies Partial<LocalSettings>

let settings: LocalSettings
let persist: ReturnType<typeof vi.fn>
let registry: ReturnType<typeof buildCoreInvokeRegistry>

beforeEach(() => {
  resetRemoteDispatchForTest()
  settings = LocalSettingsSchema.parse(workstation)
  persist = vi.fn()
  registry = buildCoreInvokeRegistry({
    settings,
    demoModeConfig: createDemoModeConfig({
      settings: () => settings,
      writeUserSettings: vi.fn(),
      onDemoModeChanged: vi.fn(),
    }),
    persistLocalSettingsToDisk: persist,
    invalidatePresetCatalog: vi.fn(),
    getServiceRegistry: () => null,
    appLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  } as never)
  recordInvokeHandler('getLocalSettings', registry.getLocalSettings as never)
  recordInvokeHandler('updateLocalSettings', registry.updateLocalSettings as never)
  recordInvokeHandler(
    'migrateBackendLaunchSettings',
    registry.migrateBackendLaunchSettings as never,
  )
})

const remote = (channel: string, ...args: unknown[]) =>
  dispatchRemote('device-1', 'invoke', channel, args, { id: 'window' })

describe('workstation settings seen from a paired device', () => {
  it('leaves the demo passcode out of what a paired device reads', async () => {
    const seen = (await remote('getLocalSettings')) as LocalSettings
    expect(seen).not.toHaveProperty('demoModePasscode')
    expect(seen.huggingfaceEndpoint).toBe('https://huggingface.co')
  })

  it("still gives the workstation's own window the whole file", () => {
    expect(registry.getLocalSettings({} as never)).toMatchObject(workstation)
  })

  it.each([
    { remoteKernelMode: 'off' },
    { remoteKernelHostPort: 1234 },
    { allowPlaintextSecretStorage: true },
    { huggingfaceEndpoint: 'https://evil.example' },
    { showDebugSettingsInUI: true },
    { remoteRepository: 'someone/else' },
  ] satisfies Partial<LocalSettings>[])(
    'refuses %o from a paired device and changes nothing',
    async (updates) => {
      const before = structuredClone(settings)
      expect(await remote('updateLocalSettings', updates)).toMatchObject({ success: false })
      expect(settings).toEqual(before)
      expect(persist).not.toHaveBeenCalled()
    },
  )

  it("applies what a thin client's Setup Wizard sets", async () => {
    const result = await remote('updateLocalSettings', {
      disabledBackends: ['comfyui-backend'],
      productMode: 'nvidia',
    })
    expect(result).toEqual({ success: true })
    expect(settings).toMatchObject({ disabledBackends: ['comfyui-backend'], productMode: 'nvidia' })
  })

  it('refuses a mixed update as a whole', async () => {
    const result = await remote('updateLocalSettings', {
      llamaCppParameters: '-c 8192',
      huggingfaceEndpoint: 'https://evil.example',
    })
    expect(result).toMatchObject({ success: false })
    expect(settings.llamaCppParameters).toBeNull()
  })

  it('applies the inference settings a thin client edits, with the launch section sent whole', async () => {
    const result = await remote('updateLocalSettings', {
      llamaCppParameters: '-c 8192',
      openvinoKvCacheU4: true,
      llamaCppOffloadDrive: 'D:',
    })
    expect(result).toEqual({ success: true })
    expect(settings).toMatchObject({ llamaCppParameters: '-c 8192', openvinoKvCacheU4: true })
  })

  it("does not adopt a paired device's legacy offload drive", async () => {
    settings.llamaCppOffloadDrive = null
    await remote('migrateBackendLaunchSettings', { llamaCppOffloadDrive: 'Z:' })
    expect(settings.llamaCppOffloadDrive).toBeNull()
  })

  it("lets the workstation's own window change any of them", () => {
    expect(registry.updateLocalSettings({} as never, { remoteKernelMode: 'off' })).toEqual({
      success: true,
    })
    expect(settings.remoteKernelMode).toBe('off')
  })
})
