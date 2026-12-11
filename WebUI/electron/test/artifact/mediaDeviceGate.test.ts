import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MediaDeviceConsentAnswer } from '@/types/chatRequests'
import type { SessionDeviceChoice } from '@/types/chatIpc'

// The media-device consent gate: what decides whether an in-chat media run
// must ask before using a GPU the session's own GPU can't serve — pure matching
// plus the per-app-run remember set. `askRenderer` is mocked at its seam.

const askRendererMock = vi.fn<(body: unknown, options: unknown) => Promise<unknown>>()

vi.mock('../../chat/chatAsk.ts', () => ({
  askRenderer: (...args: unknown[]) => askRendererMock(...(args as [unknown, unknown])),
}))

const {
  sessionDeviceUsableByComfy,
  sessionDeviceFromTrace,
  mediaDeviceConsentNeeded,
  askMediaDeviceConsent,
  setMediaDeviceStatusProvider,
  resetMediaDeviceGateForTest,
} = await import('../../artifact/mediaDeviceGate.ts')

const INTEL: SessionDeviceChoice = { id: 'GPU.0', name: 'Intel(R) Arc(TM) Pro Graphics' }
const NVIDIA_LIST = [{ name: 'NVIDIA GeForce RTX 5080', uuid: 'GPU-abc' }]
const INTEL_LIST = [{ name: 'Intel(R) Arc(TM) Pro Graphics', uuid: 'GPU-xyz' }]

function status(devices: { name?: string; uuid?: string | null }[], effectiveName?: string) {
  setMediaDeviceStatusProvider(() => ({ devices, effectiveName }))
}

describe('mediaDeviceGate', () => {
  beforeEach(() => {
    resetMediaDeviceGateForTest()
    askRendererMock.mockReset()
  })

  describe('sessionDeviceUsableByComfy', () => {
    it('matches a device by exact name', () => {
      expect(sessionDeviceUsableByComfy(INTEL_LIST, INTEL)).toBe(true)
    })

    it('matches a device by name substring in either direction', () => {
      expect(
        sessionDeviceUsableByComfy([{ name: 'Intel(R) Arc(TM) Pro Graphics (iGPU)' }], INTEL),
      ).toBe(true)
      expect(sessionDeviceUsableByComfy([{ name: 'Arc(TM) Pro' }], INTEL)).toBe(true)
    })

    it('matches a device by uuid', () => {
      expect(sessionDeviceUsableByComfy([{ name: 'other', uuid: 'GPU-xyz' }], INTEL)).toBe(false)
      expect(
        sessionDeviceUsableByComfy([{ name: 'other', uuid: 'GPU-xyz' }], {
          ...INTEL,
          uuid: 'GPU-xyz',
        }),
      ).toBe(true)
    })

    it('reports no match when the list holds only another GPU', () => {
      expect(sessionDeviceUsableByComfy(NVIDIA_LIST, INTEL)).toBe(false)
    })
  })

  describe('sessionDeviceFromTrace', () => {
    it('reads id and name off a chat turn trace', () => {
      expect(sessionDeviceFromTrace({ device: '0', deviceName: 'Intel Arc' })).toEqual({
        id: '0',
        name: 'Intel Arc',
      })
    })

    it('is absent for a cloud turn (no device facts on the trace)', () => {
      expect(sessionDeviceFromTrace({ backend: 'cloud' })).toBeUndefined()
      expect(sessionDeviceFromTrace(undefined)).toBeUndefined()
    })
  })

  describe('mediaDeviceConsentNeeded', () => {
    it('asks nothing with no provider wired', () => {
      expect(mediaDeviceConsentNeeded(INTEL)).toBeNull()
    })

    it('asks nothing for a cloud turn or an unnamed device', () => {
      status(NVIDIA_LIST, 'NVIDIA GeForce RTX 5080')
      expect(mediaDeviceConsentNeeded(undefined)).toBeNull()
      expect(mediaDeviceConsentNeeded({ name: '' })).toBeNull()
    })

    it('asks nothing while the device list is the un-probed placeholder', () => {
      status([{ name: 'Auto select device' }], 'Auto select device')
      expect(mediaDeviceConsentNeeded(INTEL)).toBeNull()
    })

    it('asks nothing when ComfyUI can use the session GPU', () => {
      status(INTEL_LIST, 'Intel(R) Arc(TM) Pro Graphics')
      expect(mediaDeviceConsentNeeded(INTEL)).toBeNull()
    })

    it('names both devices when the session GPU is unusable', () => {
      status(NVIDIA_LIST, 'NVIDIA GeForce RTX 5080')
      expect(mediaDeviceConsentNeeded(INTEL)).toEqual({
        sessionDeviceName: 'Intel(R) Arc(TM) Pro Graphics',
        mediaDeviceName: 'NVIDIA GeForce RTX 5080',
      })
    })

    it('falls back to the selected device name when no effective name is given', () => {
      status(NVIDIA_LIST)
      expect(mediaDeviceConsentNeeded(INTEL)?.mediaDeviceName).toBe('NVIDIA GeForce RTX 5080')
    })
  })

  describe('askMediaDeviceConsent', () => {
    it('proceeds without asking when no consent is needed', async () => {
      status(INTEL_LIST, 'Intel(R) Arc(TM) Pro Graphics')
      const result = await askMediaDeviceConsent(INTEL, { conversationKey: 'chat-1' })
      expect(result).toEqual({ state: 'proceed' })
      expect(askRendererMock).not.toHaveBeenCalled()
    })

    it('proceeds without asking when there is no conversation to render the card in', async () => {
      status(NVIDIA_LIST, 'NVIDIA GeForce RTX 5080')
      const result = await askMediaDeviceConsent(INTEL, {})
      expect(result).toEqual({ state: 'proceed' })
      expect(askRendererMock).not.toHaveBeenCalled()
    })

    it('asks and relays a decline with both device names', async () => {
      status(NVIDIA_LIST, 'NVIDIA GeForce RTX 5080')
      askRendererMock.mockResolvedValue({ proceed: false } satisfies MediaDeviceConsentAnswer)
      const result = await askMediaDeviceConsent(INTEL, { conversationKey: 'chat-1' })
      expect(result).toEqual({
        state: 'declined',
        sessionDeviceName: 'Intel(R) Arc(TM) Pro Graphics',
        mediaDeviceName: 'NVIDIA GeForce RTX 5080',
      })
      expect(askRendererMock).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'confirm-media-device' }),
        expect.objectContaining({ conversationKey: 'chat-1' }),
      )
    })

    it('remembers a confirmed pair for the rest of the app run', async () => {
      status(NVIDIA_LIST, 'NVIDIA GeForce RTX 5080')
      askRendererMock.mockResolvedValue({ proceed: true, remember: true } as const)
      const first = await askMediaDeviceConsent(INTEL, { conversationKey: 'chat-1' })
      expect(first).toEqual({ state: 'proceed' })
      expect(askRendererMock).toHaveBeenCalledTimes(1)
      const second = await askMediaDeviceConsent(INTEL, { conversationKey: 'chat-2' })
      expect(second).toEqual({ state: 'proceed' })
      expect(askRendererMock).toHaveBeenCalledTimes(1)
    })

    it('does not remember a decline', async () => {
      status(NVIDIA_LIST, 'NVIDIA GeForce RTX 5080')
      askRendererMock.mockResolvedValue({ proceed: false, remember: true } as const)
      await askMediaDeviceConsent(INTEL, { conversationKey: 'chat-1' })
      expect(mediaDeviceConsentNeeded(INTEL)).not.toBeNull()
    })

    it('fails open when the ask itself fails, cancelled when the turn was aborted', async () => {
      status(NVIDIA_LIST, 'NVIDIA GeForce RTX 5080')
      askRendererMock.mockRejectedValue(new Error('No renderer window available for the request'))
      const failed = await askMediaDeviceConsent(INTEL, { conversationKey: 'chat-1' })
      expect(failed).toEqual({ state: 'proceed' })

      const abort = new AbortController()
      abort.abort()
      const cancelled = await askMediaDeviceConsent(INTEL, {
        conversationKey: 'chat-1',
        abortSignal: abort.signal,
      })
      expect(cancelled).toEqual({ state: 'cancelled' })
    })
  })
})
