import { describe, expect, it } from 'vitest'
import { channelTranscriptOf } from '@/lib/channelSessionPort'

describe('channelTranscriptOf', () => {
  it('maps user and assistant messages with parts, in order', () => {
    const timeline = [
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hello' }] },
      { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'hi there' }] },
    ]
    expect(channelTranscriptOf(timeline, [])).toEqual([
      { role: 'user', parts: [{ type: 'text', text: 'hello' }] },
      { role: 'assistant', parts: [{ type: 'text', text: 'hi there' }] },
    ])
  })

  it('skips anything that is not a chat message, media turn blocks included', () => {
    const timeline = [
      { id: 'm1', kind: 'media', state: 'done' },
      { role: 'assistant', parts: 'not an array' },
      { id: 's1', role: 'system', parts: [] },
      { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'only this one' }] },
    ]
    expect(channelTranscriptOf(timeline, [])).toEqual([
      { role: 'user', parts: [{ type: 'text', text: 'only this one' }] },
    ])
  })

  it('leaves out hidden messages, user and assistant alike', () => {
    const timeline = [
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hide me' }] },
      { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'and me' }] },
      { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'keep me' }] },
    ]
    expect(channelTranscriptOf(timeline, ['u1', 'a1'])).toEqual([
      { role: 'user', parts: [{ type: 'text', text: 'keep me' }] },
    ])
  })

  it('keeps a message that carries no id, and ignores hidden ids nothing carries', () => {
    const timeline = [{ role: 'user', parts: [{ type: 'text', text: 'no id' }] }]
    expect(channelTranscriptOf(timeline, ['u1'])).toEqual([
      { role: 'user', parts: [{ type: 'text', text: 'no id' }] },
    ])
  })
})
