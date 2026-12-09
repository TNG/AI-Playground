import { describe, expect, it } from 'vitest'
import type { AgentSessionSettings } from '@/types/agentSessionIpc'
import {
  deviceServiceOfBackend,
  mergeDevicePicks,
  sessionDevicePickFrom,
} from '@/lib/agentRunDevice'

// The run-start half of a Settings Template's device picks: an unpinned template
// uses the device of the Session its run happens in, a pin always wins, and a
// run keeps what it inherited across its follow-ups.

const PICK = { id: 'GPU.1', uuid: 'uuid-1' }
const OTHER = { id: 'GPU.0', uuid: 'uuid-0' }

describe('deviceServiceOfBackend', () => {
  it('maps the local backends onto their services', () => {
    expect(deviceServiceOfBackend('llamaCPP')).toBe('llamacpp-backend')
    expect(deviceServiceOfBackend('openVINO')).toBe('openvino-backend')
    expect(deviceServiceOfBackend(undefined)).toBe('llamacpp-backend')
  })
})

describe('sessionDevicePickFrom', () => {
  const bag = (devices: unknown) => ({ values: { devices }, fromDefaults: false })

  it('reads the selected preset’s bag for the service', () => {
    const settings = { Assistant: { bags: { Assistant: bag({ 'llamacpp-backend': PICK }) } } }
    expect(sessionDevicePickFrom(settings, { preset: 'Assistant' }, 'llamacpp-backend')).toEqual(
      PICK,
    )
  })

  it('keys a variant preset’s bag as preset:variant', () => {
    const settings = {
      Assistant: {
        variant: 'Fast',
        bags: {
          'Assistant:Fast': bag({ 'llamacpp-backend': PICK }),
          Assistant: bag({ 'llamacpp-backend': OTHER }),
        },
      },
    }
    expect(
      sessionDevicePickFrom(settings, { preset: 'Assistant', variant: 'Fast' }, 'llamacpp-backend'),
    ).toEqual(PICK)
  })

  it('falls back to a pick saved under any other bag', () => {
    const settings = {
      Assistant: { bags: { Assistant: bag({}) } },
      'Game Agent': { bags: { 'Game Agent': bag({ 'llamacpp-backend': PICK }) } },
    }
    expect(sessionDevicePickFrom(settings, { preset: 'Assistant' }, 'llamacpp-backend')).toEqual(
      PICK,
    )
  })

  it('finds another service’s pick without touching it', () => {
    const settings = { Assistant: { bags: { Assistant: bag({ 'llamacpp-backend': PICK }) } } }
    expect(sessionDevicePickFrom(settings, { preset: 'Assistant' }, 'openvino-backend')).toBe(
      undefined,
    )
  })

  it('ignores a pick that is not device-shaped, and none at all', () => {
    const settings = {
      Assistant: { bags: { Assistant: bag({ 'llamacpp-backend': { uuid: 7 } }) } },
    }
    expect(sessionDevicePickFrom(settings, { preset: 'Assistant' }, 'llamacpp-backend')).toBe(
      undefined,
    )
    expect(sessionDevicePickFrom(undefined, null, 'llamacpp-backend')).toBe(undefined)
    expect(sessionDevicePickFrom({}, { preset: 'Assistant' }, 'llamacpp-backend')).toBe(undefined)
  })
})

describe('mergeDevicePicks', () => {
  const template = (): AgentSessionSettings => ({ backend: 'llamaCPP' })

  it('fills the services the template leaves unpinned', () => {
    expect(mergeDevicePicks(template(), { 'llamacpp-backend': PICK })).toEqual({
      backend: 'llamaCPP',
      devices: { 'llamacpp-backend': PICK },
    })
  })

  it('never overrides a template pin', () => {
    const pinned = { ...template(), devices: { 'llamacpp-backend': PICK } }
    expect(mergeDevicePicks(pinned, { 'llamacpp-backend': OTHER })).toEqual(pinned)
  })

  it('fills beside a pin for another service', () => {
    const pinned = { ...template(), devices: { 'openvino-backend': PICK } }
    expect(mergeDevicePicks(pinned, { 'llamacpp-backend': OTHER })).toEqual({
      ...pinned,
      devices: { 'openvino-backend': PICK, 'llamacpp-backend': OTHER },
    })
  })

  it('returns the template untouched when there is nothing to inherit', () => {
    const settings = template()
    expect(mergeDevicePicks(settings, undefined)).toBe(settings)
    expect(mergeDevicePicks(settings, {})).toBe(settings)
  })
})
