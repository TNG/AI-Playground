import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { collapsedDebugLines, createLlamaServerLog } from '../../observability/llamaServerLog'

let root = ''

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'llama-server-log-'))
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

describe('createLlamaServerLog', () => {
  it('stamps each line with UTC and writes it to that day’s file', async () => {
    const log = createLlamaServerLog({
      directory: () => root,
      fallbackDirectory: () => null,
      now: () => new Date(Date.UTC(2026, 11, 16, 7, 4, 4, 919)),
    })

    log.append('[LLM]', '0.00.102.409 I slot get_availabl: id  2 | selected slot by LRU')

    const text = await fs.readFile(path.join(root, 'llama-server-2026-12-16.log'), 'utf8')
    expect(text).toBe(
      '2026-12-16T07:04:04.919Z|[LLM]|0.00.102.409 I slot get_availabl: id  2 | selected slot by LRU\r\n',
    )
  })

  it('falls back when the primary directory cannot be written', async () => {
    const blocked = path.join(root, 'blocked')
    await fs.writeFile(blocked, 'a file, not a directory')
    const fallback = path.join(root, 'fallback')
    const log = createLlamaServerLog({
      directory: () => blocked,
      fallbackDirectory: () => fallback,
      now: () => new Date(Date.UTC(2026, 11, 16)),
    })

    log.append('[Embedding]', 'I main: model loaded')

    expect(await fs.readdir(fallback)).toEqual(['llama-server-2026-12-16.log'])
  })

  it('never throws when no directory can be written', () => {
    const log = createLlamaServerLog({
      directory: () => {
        throw new Error('no log directory')
      },
      fallbackDirectory: () => null,
    })

    expect(() => log.append('[LLM]', 'I line')).not.toThrow()
  })
})

describe('collapsedDebugLines', () => {
  it('collapses runs of same-shaped lines into a count and the last of them', () => {
    const written: string[] = []
    const sink = collapsedDebugLines((line) => written.push(line))

    sink.line('1.00.000.001 D slot update_slots: id  3 | task 7 | n_decoded = 1')
    sink.line('1.00.000.002 D slot update_slots: id  3 | task 7 | n_decoded = 2')
    sink.line('1.00.000.003 D slot update_slots: id  3 | task 7 | n_decoded = 3')
    sink.line('1.00.000.004 D srv  prompt_save: saving prompt')
    sink.flush()

    expect(written).toEqual([
      '1.00.000.001 D slot update_slots: id  3 | task 7 | n_decoded = 1',
      '(2 more similar lines; last: 1.00.000.003 D slot update_slots: id  3 | task 7 | n_decoded = 3)',
      '1.00.000.004 D srv  prompt_save: saving prompt',
    ])
  })
})
