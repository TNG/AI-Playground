import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { RecentLogEntry } from '../../observability/recentLogBuffer'
import {
  recentAppLog,
  sessionTurnSummaryWindows,
  readBackLinesInAppLogFile,
  readBackLinesInRecentLog,
} from '../../session/bugReportRecentLog'

const SESSION = 'session-1'
const OWN = 'aipg-agent-own00001'
const OTHER = 'aipg-agent-other001'

function summary(fields: Record<string, unknown>): string {
  return JSON.stringify({
    harnessSessionId: OWN,
    turnId: 't1',
    harness: 'pi',
    origin: 'app',
    toolNames: [],
    endedAt: '2026-12-11T10:01:00.000Z',
    outcome: 'completed',
    ...fields,
  })
}

const at = (iso: string) => Date.parse(iso)

describe('Turn Summary windows', () => {
  it("takes [startedAt, endedAt] of the Session's own summaries from an app log file", async () => {
    const log = [
      '2026-12-11T09:59:00.000Z|agent|unrelated',
      `2026-12-11T10:01:00.000Z|turn-summary|${summary({ sessionRef: SESSION, startedAt: '2026-12-11T10:00:00.000Z' })}`,
      `2026-12-11T10:06:00.000Z|turn-summary|${summary({ sessionRef: 'session-2', harnessSessionId: OTHER, startedAt: '2026-12-11T10:05:00.000Z', endedAt: '2026-12-11T10:06:00.000Z' })}`,
      `2026-12-11T10:08:00.000Z|turn-summary|${summary({ startedAt: '2026-12-11T10:07:00.000Z', endedAt: '2026-12-11T10:08:00.000Z' })}`,
      `2026-12-11T10:09:00.000Z|turn-summary|${summary({ sessionRef: SESSION, origin: 'dashboard', endedAt: '2026-12-11T10:09:00.000Z' })}`,
    ].join('\r\n')
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'aipg-turn-summaries-'))
    const file = path.join(directory, 'aip-2026-12-11.log')
    await fs.writeFile(file, log)

    let summaries
    try {
      summaries = (await readBackLinesInAppLogFile(file)).summaries
    } finally {
      await fs.rm(directory, { recursive: true, force: true })
    }
    const windows = sessionTurnSummaryWindows(summaries, {
      sessionId: SESSION,
      harnessSessionIds: new Set([OWN]),
    })

    expect(windows).toEqual([
      { startMs: at('2026-12-11T10:00:00.000Z'), endMs: at('2026-12-11T10:01:00.000Z') },
      { startMs: at('2026-12-11T10:07:00.000Z'), endMs: at('2026-12-11T10:08:00.000Z') },
    ])
  })

  it('reads no summaries from a log file that cannot be read', async () => {
    expect(await readBackLinesInAppLogFile(path.join(os.tmpdir(), 'aipg-no-such-log.log'))).toEqual(
      { summaries: [], hermesOpens: [] },
    )
  })

  it('reads summaries from buffered entries too', () => {
    const entries: RecentLogEntry[] = [
      {
        time: '2026-12-11T10:01:00.000Z',
        level: 'info',
        source: 'turn-summary',
        message: summary({ sessionRef: SESSION, startedAt: '2026-12-11T10:00:00.000Z' }),
      },
      { time: '2026-12-11T10:01:00.000Z', level: 'info', source: 'agent', message: '{}' },
    ]
    expect(readBackLinesInRecentLog(entries).summaries.map((found) => found.sessionRef)).toEqual([
      SESSION,
    ])
  })
})

describe('recent app log', () => {
  const window = { startMs: at('2026-12-11T10:00:00.000Z'), endMs: at('2026-12-11T10:01:00.000Z') }
  const entries: RecentLogEntry[] = [
    { time: '2026-12-11T09:00:00.000Z', level: 'info', source: 'boot', message: 'early' },
    { time: '2026-12-11T10:00:30.000Z', level: 'info', source: 'agent', message: 'inside' },
    { time: '2026-12-11T10:00:40.000Z', level: 'error', source: 'hermes', message: 'failed' },
    { time: '2026-12-11T11:00:00.000Z', level: 'warn', source: 'later', message: 'after' },
  ]

  it('writes the entries inside the turn windows with their level', () => {
    const recent = recentAppLog({ entries, dropped: false }, [window])
    expect(recent.text).toBe(
      '2026-12-11T10:00:30.000Z|info|agent|inside\n2026-12-11T10:00:40.000Z|error|hermes|failed\n',
    )
    expect(recent.manifest.join('\n')).toContain('only the app run this report was made in')
    expect(recent.manifest.join('\n')).toContain('2026-12-11T09:00:00.000Z')
    expect(recent.manifest.join('\n')).toContain('2 of 4 buffered lines kept')
    expect(recent.manifest.join('\n')).toContain('had not dropped')
  })

  it('says when the buffer had already dropped its oldest entries', () => {
    const recent = recentAppLog({ entries, dropped: true }, [window])
    expect(recent.manifest.join('\n')).toContain('had already dropped')
  })

  it('writes no file when no buffered line falls in a turn window, keeping the drop note', () => {
    const recent = recentAppLog({ entries, dropped: true }, [
      { startMs: at('2026-12-10T10:00:00.000Z'), endMs: at('2026-12-10T10:01:00.000Z') },
    ])
    expect(recent.text).toBeNull()
    const manifest = recent.manifest.join('\n')
    expect(manifest).toContain("No buffered line falls inside the Session's turn windows")
    expect(manifest).not.toContain('no turns')
    expect(manifest).toContain('had already dropped')
  })
})
