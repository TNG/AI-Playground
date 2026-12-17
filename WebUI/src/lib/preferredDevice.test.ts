import { describe, expect, it } from 'vitest'
import { matchPreferredDevice, seededDevicePicks } from './preferredDevice'

type Device = InferenceDevice

const arc = (id: string, selected = false, uuid: string | null = null): Device => ({
  id,
  name: `Intel Arc ${id}`,
  selected,
  uuid,
})

describe('matchPreferredDevice', () => {
  it('returns undefined for an empty list', () => {
    expect(matchPreferredDevice([], { name: 'Intel Arc', gpuDeviceId: null })).toBeUndefined()
  })

  it('matches by uuid first, even when the name moved', () => {
    const devices: Device[] = [
      { id: 'GPU.1', name: 'Renamed GPU', selected: false, uuid: null },
      { id: 'GPU.0', name: 'Something else', selected: false, uuid: 'uuid-0' },
    ]
    expect(
      matchPreferredDevice(devices, { name: 'Intel Arc', gpuDeviceId: null, uuid: 'uuid-0' })?.id,
    ).toBe('GPU.0')
  })

  it('falls back to the exact name, then a substring in either direction', () => {
    const devices: Device[] = [
      { id: 'GPU.0', name: 'Intel(R) Arc(TM) A770 Graphics', selected: false },
    ]
    const pref = { name: 'Intel(R) Arc(TM) A770 Graphics', gpuDeviceId: null }
    expect(matchPreferredDevice(devices, pref)?.id).toBe('GPU.0')

    const shorter = { name: 'A770', gpuDeviceId: null }
    expect(matchPreferredDevice(devices, shorter)?.id).toBe('GPU.0')

    const longer = { name: 'Intel(R) Arc(TM) A770 Graphics 16GB', gpuDeviceId: null }
    expect(matchPreferredDevice(devices, longer)?.id).toBe('GPU.0')
  })

  it('falls back to the first GPU-named device, else the first device', () => {
    const npuFirst: Device[] = [
      { id: 'NPU', name: 'Intel NPU', selected: false },
      { id: 'GPU.0', name: 'Intel Arc', selected: false },
    ]
    expect(matchPreferredDevice(npuFirst, { name: 'Gone GPU', gpuDeviceId: null })?.id).toBe(
      'GPU.0',
    )

    const noGpu: Device[] = [{ id: 'NPU', name: 'Intel NPU', selected: false }]
    expect(matchPreferredDevice(noGpu, { name: 'Gone GPU', gpuDeviceId: null })?.id).toBe('NPU')
  })
})

describe('seededDevicePicks', () => {
  const pref = { name: 'Intel Arc B580', gpuDeviceId: null, uuid: 'b580' }
  const b580: Device = { id: 'GPU.1', name: 'Intel Arc B580', selected: false, uuid: 'b580' }

  it('seeds nothing when no default was saved', () => {
    expect(seededDevicePicks(['llamacpp-backend'], null, () => [arc('GPU.0', true)])).toEqual({})
  })

  it('seeds nothing when the preferred device is the machine selection', () => {
    const selected = { ...b580, selected: true }
    expect(seededDevicePicks(['llamacpp-backend'], pref, () => [selected])).toEqual({})
  })

  it('pins the preferred device only where it differs from the machine selection', () => {
    const picks = seededDevicePicks(['llamacpp-backend'], pref, () => [
      { id: 'GPU.0', name: 'Intel Arc A770', selected: true },
      b580,
    ])
    expect(picks).toEqual({ 'llamacpp-backend': { id: 'GPU.1', uuid: 'b580' } })
  })

  it('normalizes a missing uuid to null and skips device-less services', () => {
    const noUuid: Device = { id: 'GPU.1', name: 'Intel Arc B580', selected: false }
    const picks = seededDevicePicks(
      ['llamacpp-backend', 'openvino-backend'],
      { name: 'Intel Arc B580', gpuDeviceId: null },
      (service) => (service === 'llamacpp-backend' ? [noUuid] : []),
    )
    expect(picks).toEqual({ 'llamacpp-backend': { id: 'GPU.1', uuid: null } })
  })
})
