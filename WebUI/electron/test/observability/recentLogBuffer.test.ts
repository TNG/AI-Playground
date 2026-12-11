import { describe, expect, it } from 'vitest'
import { createRecentLogBuffer } from '../../observability/recentLogBuffer'
import { appLoggerInstance } from '../../observability/logger'

const entry = (message: string, time = '2026-12-11T10:00:00.000Z') => ({
  time,
  level: 'info' as const,
  source: 'test',
  message,
})

describe('recent log buffer', () => {
  it('drops the oldest entries once the byte cap is reached and says so', () => {
    const buffer = createRecentLogBuffer(160)
    buffer.append(entry('a'.repeat(40)))
    buffer.append(entry('b'.repeat(40)))
    expect(buffer.snapshot().dropped).toBe(false)

    buffer.append(entry('c'.repeat(40)))

    const snapshot = buffer.snapshot()
    expect(snapshot.entries.map((kept) => kept.message[0])).toEqual(['b', 'c'])
    expect(snapshot.dropped).toBe(true)
  })

  it('keeps the newest entry even when it alone exceeds the cap', () => {
    const buffer = createRecentLogBuffer(10)
    buffer.append(entry('short'))
    buffer.append(entry('x'.repeat(50)))
    expect(buffer.snapshot().entries.map((kept) => kept.message)).toEqual(['x'.repeat(50)])
  })
})

describe('logger', () => {
  it('buffers info, warn and error lines with secrets already redacted', () => {
    appLoggerInstance.info('bot 123456789:ABCdefGHIjklMNOpqrSTUvwxYZ012345 ready', 'probe-info')
    appLoggerInstance.warn('careful', 'probe-warn')
    appLoggerInstance.error('broken', 'probe-error')

    const recent = appLoggerInstance
      .recentLog()
      .entries.filter((buffered) => buffered.source.startsWith('probe-'))
    expect(recent.map(({ level, source, message }) => ({ level, source, message }))).toEqual([
      { level: 'info', source: 'probe-info', message: 'bot <TOKEN_REDACTED> ready' },
      { level: 'warn', source: 'probe-warn', message: 'careful' },
      { level: 'error', source: 'probe-error', message: 'broken' },
    ])
    expect(recent[0].time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  })

  it('buffers debug lines only while debug is enabled', () => {
    const level = appLoggerInstance.level
    try {
      appLoggerInstance.level = 'info'
      appLoggerInstance.debug('hidden', 'probe-debug')
      appLoggerInstance.level = 'debug'
      appLoggerInstance.debug('shown', 'probe-debug')
    } finally {
      appLoggerInstance.level = level
    }
    const debug = appLoggerInstance
      .recentLog()
      .entries.filter((buffered) => buffered.source === 'probe-debug')
    expect(debug.map((buffered) => [buffered.level, buffered.message])).toEqual([
      ['debug', 'shown'],
    ])
  })
})
