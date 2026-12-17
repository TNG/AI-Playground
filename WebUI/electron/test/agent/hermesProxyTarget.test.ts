import { describe, expect, it } from 'vitest'
import { hermesProxyTarget } from '../../agent/hermes/hermesProxyTarget'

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

  it('pins llama.cpp conversations to one slot, and nothing else', () => {
    const local = { source: 'local', model: 'm', baseUrl: 'http://127.0.0.1:1' } as const
    expect(hermesProxyTarget({ ...local, backend: 'llamaCPP' }, undefined).conversationSlot).toBe(0)
    expect(
      hermesProxyTarget({ ...local, backend: 'openVINO' }, undefined).conversationSlot,
    ).toBeUndefined()
  })

  it('leaves OpenVINO requests without it', () => {
    const target = hermesProxyTarget(
      { source: 'local', backend: 'openVINO', model: 'm', baseUrl: 'http://127.0.0.1:1' },
      undefined,
    )
    expect(target.samplingParams).toBeUndefined()
  })
})
