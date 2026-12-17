import { afterEach, describe, expect, it } from 'vitest'
import { hermesProxyTarget } from '../../agent/hermes/hermesProxyTarget'
import { setLlmServiceLookup } from '../../adapters/llmServerSnapshot'

describe('hermesProxyTarget', () => {
  it('asks llama.cpp for per-call timings, as Pi does', () => {
    const target = hermesProxyTarget(
      {
        source: 'local',
        backend: 'llamaCPP',
        model: 'm.gguf',
        baseUrl: 'http://127.0.0.1:1',
        samplingParams: { temperature: 0.6 },
      },
      undefined,
    )
    expect(target.samplingParams).toEqual({ temperature: 0.6, timings_per_token: true })
  })

  describe('the conversation slot', () => {
    afterEach(() => setLlmServiceLookup(() => undefined))
    const local = { source: 'local', model: 'm', baseUrl: 'http://127.0.0.1:1' } as const
    const llamaServer = (args: string[]) =>
      setLlmServiceLookup(() => ({ get_info: () => ({ devices: [] }), llmServerArgs: () => args }))

    it('pins llama.cpp conversations while the server keeps idle slots', () => {
      const target = hermesProxyTarget({ ...local, backend: 'llamaCPP' }, undefined)
      llamaServer(['--no-cache-idle-slots'])
      expect(target.conversationSlot?.()).toBe(0)
      llamaServer([])
      expect(target.conversationSlot?.()).toBeUndefined()
    })

    it('never pins OpenVINO', () => {
      llamaServer(['--no-cache-idle-slots'])
      expect(hermesProxyTarget({ ...local, backend: 'openVINO' }, undefined).conversationSlot).toBe(
        undefined,
      )
    })
  })

  it('leaves OpenVINO requests without it', () => {
    const target = hermesProxyTarget(
      { source: 'local', backend: 'openVINO', model: 'm', baseUrl: 'http://127.0.0.1:1' },
      undefined,
    )
    expect(target.samplingParams).toBeUndefined()
  })
})
