import { describe, expect, it } from 'vitest'
import type { UIMessage } from 'ai'
import { failedTurnNotRunMessageId } from './agentNotRun'

const user = (id: string): UIMessage => ({ id, role: 'user', parts: [] })
const assistant = (id: string): UIMessage => ({ id, role: 'assistant', parts: [] })

describe('failedTurnNotRunMessageId', () => {
  it('returns the trailing user message of a failed-without-answer turn', () => {
    expect(failedTurnNotRunMessageId([user('a'), user('b')])).toBe('b')
  })

  it('returns nothing when an answer made it into the transcript', () => {
    expect(failedTurnNotRunMessageId([user('a'), assistant('b')])).toBeUndefined()
  })

  it('returns nothing for an empty transcript', () => {
    expect(failedTurnNotRunMessageId([])).toBeUndefined()
  })
})
