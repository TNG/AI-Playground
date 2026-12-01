import { describe, expect, it } from 'vitest'
import type { UIMessage } from 'ai'
import { buildEnableRetry, enableRetryPrompt, lastUserRequest } from './enableRetry'

const user = (text: string): UIMessage =>
  ({ id: `u-${text}`, role: 'user', parts: [{ type: 'text', text }] }) as UIMessage

const assistant = (text: string): UIMessage =>
  ({ id: `a-${text}`, role: 'assistant', parts: [{ type: 'text', text }] }) as UIMessage

const silentUser: UIMessage = {
  id: 'u-silent',
  role: 'user',
  parts: [{ type: 'file', mimeType: 'image/png', filename: 'input.png' }],
} as unknown as UIMessage

describe('lastUserRequest', () => {
  it('returns the last user text', () => {
    const messages = [user('make a picture'), assistant('done'), user('say it out loud')]
    expect(lastUserRequest(messages)).toBe('say it out loud')
  })

  it('skips user messages with no text', () => {
    const messages = [user('make a picture'), assistant('done'), silentUser]
    expect(lastUserRequest(messages)).toBe('make a picture')
  })

  it('is empty without any user text', () => {
    expect(lastUserRequest([assistant('hello')])).toBe('')
    expect(lastUserRequest([])).toBe('')
  })
})

describe('buildEnableRetry', () => {
  it('builds the continuation note around the request', () => {
    const retry = buildEnableRetry('Text to Speech', 'read the reply aloud')
    expect(retry).not.toBeNull()
    expect(retry!.prompt).toBe(enableRetryPrompt('Text to Speech', 'read the reply aloud'))
    expect(retry!.prompt).toContain('"read the reply aloud"')
    expect(retry!.prompt).toContain('Text to Speech')
    expect(retry!.prompt).toContain('do not ask them to send anything again')
    expect(retry!.request).toBe('read the reply aloud')
  })

  it('trims the request', () => {
    const retry = buildEnableRetry('Web access', '  search it  ')!
    expect(retry.prompt).toContain('"search it"')
    expect(retry.request).toBe('search it')
  })

  it('is null when there is nothing to re-run', () => {
    expect(buildEnableRetry('Web access', '')).toBeNull()
    expect(buildEnableRetry('Web access', '   ')).toBeNull()
  })
})
