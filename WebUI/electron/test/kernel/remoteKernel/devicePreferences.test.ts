import { describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn() },
}))

const { buildPreferencesRegistry } = await import('../../../kernel/registries/preferences')
const { isDevicePreferenceSection } = await import('@/types/ipcRouting')

function registry() {
  const writePreferenceSection = vi.fn(async () => undefined)
  const migratePreferenceSection = vi.fn(async () => undefined)
  const handlers = buildPreferencesRegistry({
    readAllPreferences: vi.fn(async () => ({})),
    migratePreferenceSection,
    writePreferenceSection,
  } as never)
  return { handlers, writePreferenceSection, migratePreferenceSection }
}

const fromWindow = {} as IpcMainInvokeEvent
const fromPeer = { remotePeerId: 'device-1' } as unknown as IpcMainInvokeEvent

describe('device-scoped preferences on the workstation', () => {
  it('scopes the look and the developer toggles to the device, inference to the kernel', () => {
    for (const section of [
      'theme',
      'promptBarStyle',
      'developerSettings',
      'messageHiding',
      'audioPlayback',
    ]) {
      expect(isDevicePreferenceSection(section), section).toBe(true)
    }
    for (const section of ['textInference', 'presets', 'cloudMode', 'modelPreferences']) {
      expect(isDevicePreferenceSection(section), section).toBe(false)
    }
  })

  it("never lets a paired device change the workstation's own device sections", async () => {
    const { handlers, writePreferenceSection, migratePreferenceSection } = registry()

    const written = await handlers['preferences:write'](fromPeer, 'theme', { selected: 'x' })
    const migrated = await handlers['preferences:migrate'](fromPeer, 'developerSettings', {})

    expect(written.success).toBe(false)
    expect(migrated.success).toBe(false)
    expect(writePreferenceSection).not.toHaveBeenCalled()
    expect(migratePreferenceSection).not.toHaveBeenCalled()
  })

  it("lets a paired device change the kernel's sections, and the window its own", async () => {
    const { handlers, writePreferenceSection } = registry()

    await handlers['preferences:write'](fromPeer, 'textInference', { settingsPerPreset: {} })
    await handlers['preferences:write'](fromWindow, 'theme', { selected: 'x' })

    expect(writePreferenceSection).toHaveBeenCalledTimes(2)
  })
})
