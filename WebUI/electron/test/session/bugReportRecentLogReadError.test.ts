import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'

const summary = JSON.stringify({
  harnessSessionId: 'aipg-agent-own00001',
  turnId: 't1',
  harness: 'pi',
  origin: 'app',
  toolNames: [],
  startedAt: '2026-12-11T10:00:00.000Z',
  endedAt: '2026-12-11T10:01:00.000Z',
  outcome: 'completed',
})

vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  createReadStream: () =>
    new Readable({
      read() {
        this.push(`2026-12-11T10:01:00.000Z|turn-summary|${summary}\n`)
        this.destroy(new Error('EBUSY: resource busy or locked'))
      },
    }),
}))

const { readBackLinesInAppLogFile } = await import('../../session/bugReportRecentLog')

describe('readBackLinesInAppLogFile', () => {
  it('keeps the summaries read before the file failed partway through', async () => {
    const { summaries } = await readBackLinesInAppLogFile('aip-2026-12-11.log')
    expect(summaries.map((found) => found.turnId)).toEqual(['t1'])
  })
})
