import { describe, expect, it, vi } from 'vitest'
import {
  createMachineSettingsPolicy,
  machinePolicyWrite,
  parseMachinePolicy,
  type MachineSettings,
} from '../../kernel/machineSettingsPolicy'
import type { ElevatedRegistryRunner, RegistryValueChange } from '../../adapters/elevatedRegistry'
import { LocalSettingsSchema, type LocalSettings } from '../../kernel/localSettings'

const INSTALL_KEY = [
  '    modelFolderMode    REG_SZ    shared',
  '    sharedResourcesDir    REG_SZ    C:\\Users\\Public\\AI Playground',
]

function registry(...values: string[]): string {
  return ['HKEY_LOCAL_MACHINE\\SOFTWARE\\AI Playground', ...INSTALL_KEY, ...values, ''].join('\r\n')
}

/** What `reg query` prints after the elevated writer has run these changes. */
function registryAfter(changes: RegistryValueChange[]): string {
  const set = changes.filter((c) => c.action === 'set')
  return registry(...set.map((c) => `    ${c.name}    ${c.type}    ${c.data}`))
}

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64')

const device = { name: 'Intel(R) Arc(TM) B580 Graphics', gpuDeviceId: '0xE20B', uuid: null }

function adminSetup(): LocalSettings {
  return LocalSettingsSchema.parse({
    productMode: 'essentials',
    disabledBackends: ['comfyui-backend'],
    preferredDevice: device,
    llamaCppBuildVariant: 'standard',
  })
}

function setup(settings: LocalSettings, registryStdout: string | null) {
  const runElevated = vi.fn<ElevatedRegistryRunner>(async () => ({ ok: true }))
  const policy = createMachineSettingsPolicy({
    settings: () => settings,
    readProbe: () => ({ registryStdout }),
    runElevated,
  })
  return { policy, runElevated }
}

describe('a second account on an all-users install', () => {
  it('starts in the Essentials setup the admin saved, not Studio', async () => {
    const { policy, runElevated } = setup(adminSetup(), registry())
    expect(await policy.publish()).toEqual({ success: true })
    const [changes] = runElevated.mock.calls[0]

    const student = LocalSettingsSchema.parse({})
    createMachineSettingsPolicy({ settings: () => student }).apply({
      registryStdout: registryAfter(changes),
    })

    expect(student.productMode).toBe('essentials')
    expect(student.disabledBackends).toEqual(['comfyui-backend'])
    expect(student.preferredDevice).toEqual(device)
    expect(student.llamaCppBuildVariant).toBe('standard')
  })

  it("overrides the account's own settings, so a later change by the admin reaches it", () => {
    const student = LocalSettingsSchema.parse({ productMode: 'studio', disabledBackends: [] })
    createMachineSettingsPolicy({ settings: () => student }).apply({
      registryStdout: registry('    productMode    REG_SZ    essentials'),
    })

    expect(student.productMode).toBe('essentials')
    expect(student.disabledBackends).toEqual([])
  })
})

describe('parseMachinePolicy', () => {
  it('reads nothing without the install key', () => {
    expect(parseMachinePolicy(null)).toEqual({})
  })

  it('reads plain text productMode and base64 or plain JSON for the rest', () => {
    const stdout = registry(
      '    productMode    REG_SZ    essentials',
      `    disabledBackends    REG_SZ    ${b64(['openvino-backend'])}`,
      '    llamaCppBuildVariant    REG_SZ    "ssd-offload"',
      '    preferredDevice    REG_SZ    null',
    )

    expect(parseMachinePolicy(stdout)).toEqual({
      productMode: 'essentials',
      disabledBackends: ['openvino-backend'],
      llamaCppBuildVariant: 'ssd-offload',
      preferredDevice: null,
    })
  })

  it('drops a malformed value and keeps the others', () => {
    const stdout = registry(
      '    productMode    REG_SZ    deluxe',
      '    disabledBackends    REG_SZ    not-json',
      '    llamaCppBuildVariant    REG_DWORD    0x1',
      `    preferredDevice    REG_SZ    ${b64(device)}`,
    )

    expect(parseMachinePolicy(stdout)).toEqual({ preferredDevice: device })
  })

  it('ignores the Administrative Control values beside it', () => {
    const stdout = registry('    isDemoModeEnabled    REG_DWORD    0x1')

    expect(parseMachinePolicy(stdout)).toEqual({})
  })
})

describe('machinePolicyWrite', () => {
  it('writes only what differs and restores or deletes it on rollback', () => {
    const write = machinePolicyWrite(
      { productMode: 'studio', disabledBackends: ['comfyui-backend'] },
      { productMode: 'essentials', disabledBackends: ['comfyui-backend'], preferredDevice: null },
    )

    expect(write.changes).toEqual([
      { action: 'set', name: 'productMode', type: 'REG_SZ', data: 'essentials' },
      { action: 'set', name: 'preferredDevice', type: 'REG_SZ', data: b64(null) },
    ])
    expect(write.rollback).toEqual([
      { action: 'set', name: 'productMode', type: 'REG_SZ', data: 'studio' },
      { action: 'delete', name: 'preferredDevice' },
    ])
  })

  it('treats a device with its keys in another order as unchanged', () => {
    const reordered = { uuid: null, gpuDeviceId: device.gpuDeviceId, name: device.name }
    const write = machinePolicyWrite({ preferredDevice: device }, { preferredDevice: reordered })
    expect(write).toEqual({ changes: [], rollback: [] })
  })

  it('only writes values the elevated writer accepts', () => {
    const next: MachineSettings = {
      productMode: 'essentials',
      disabledBackends: ['home-agent-backend'],
      preferredDevice: { ...device, instanceId: 'GPU.1' },
      llamaCppBuildVariant: 'ssd-offload',
    }
    const { changes } = machinePolicyWrite({}, next)

    expect(changes).toHaveLength(4)
    for (const change of changes) {
      expect(change.action === 'set' && /^[A-Za-z0-9+/=$.]*$/.test(String(change.data))).toBe(true)
    }
  })
})

describe('publish', () => {
  it('does nothing outside an all-users install', async () => {
    const { policy, runElevated } = setup(adminSetup(), null)

    expect(await policy.publish()).toEqual({ success: true })
    expect(runElevated).not.toHaveBeenCalled()
  })

  it('does not ask for approval when the machine already has this setup', async () => {
    const stdout = registry(
      '    productMode    REG_SZ    essentials',
      `    disabledBackends    REG_SZ    ${b64(['comfyui-backend'])}`,
      `    preferredDevice    REG_SZ    ${b64(device)}`,
      `    llamaCppBuildVariant    REG_SZ    ${b64('standard')}`,
    )
    const { policy, runElevated } = setup(adminSetup(), stdout)

    expect(await policy.publish()).toEqual({ success: true })
    expect(runElevated).not.toHaveBeenCalled()
  })

  it('reports a cancelled approval', async () => {
    const { policy, runElevated } = setup(adminSetup(), registry())
    runElevated.mockResolvedValueOnce({
      ok: false,
      cancelled: true,
      error: 'Administrator approval was cancelled',
    })

    expect(await policy.publish()).toEqual({
      success: false,
      error: 'Administrator approval was cancelled; other accounts keep the previous setup',
    })
  })
})
