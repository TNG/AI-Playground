import os from 'node:os'
import path from 'node:path'
import * as filesystem from 'fs-extra'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  restoreConversationSlot,
  saveConversationSlot,
  slotCarryOverKey,
  type SlotCarryOver,
} from '../../../adapters/backends/llamaSlotCarryOver.ts'

type Call = { url: string; body: { filename: string } }

// Stands in for llama-server: a save writes the named file, as `--slot-save-path` does.
function fakeServer(dir: string, reply: (call: Call) => { status?: number; json: unknown }) {
  const calls: Call[] = []
  const fetchStub = (async (url: string, init: RequestInit) => {
    const call = { url, body: JSON.parse(String(init.body)) as { filename: string } }
    calls.push(call)
    const { status = 200, json } = reply(call)
    if (status === 200 && url.endsWith('action=save')) {
      await filesystem.writeFile(path.join(dir, call.body.filename), 'state')
    }
    return new Response(JSON.stringify(json), { status })
  }) as typeof fetch
  return { calls, fetchStub }
}

describe('slot carry-over', () => {
  let dir: string
  let lines: string[]
  const carry = (fetchStub: typeof fetch): SlotCarryOver => ({
    dir,
    key: 'k1',
    baseUrl: 'http://127.0.0.1:39100',
    log: (line) => lines.push(line),
    fetch: fetchStub,
  })

  beforeEach(async () => {
    dir = await filesystem.mkdtemp(path.join(os.tmpdir(), 'slot-carry-'))
    lines = []
  })
  afterEach(async () => {
    await filesystem.remove(dir)
  })

  it('saves the conversation slot and restores it once on the next launch', async () => {
    const server = fakeServer(dir, ({ url }) => ({
      json: url.endsWith('save')
        ? { n_saved: 53211, n_written: 1267 * 1024 * 1024 }
        : { n_restored: 53211, n_read: 1267 * 1024 * 1024 },
    }))

    await saveConversationSlot(carry(server.fetchStub))
    expect(await filesystem.readdir(dir)).toEqual(['k1.bin'])
    await restoreConversationSlot(carry(server.fetchStub))

    expect(server.calls.map((c) => c.url)).toEqual([
      'http://127.0.0.1:39100/slots/0?action=save',
      'http://127.0.0.1:39100/slots/0?action=restore',
    ])
    expect(server.calls[1].body.filename).toBe('k1.bin')
    expect(lines[0]).toMatch(/^save slot 0: 53211 tokens, 1267 MiB in \d+\.\ds$/)
    expect(lines[1]).toMatch(/^restore slot 0: 53211 tokens, 1267 MiB in /)
    expect(await filesystem.readdir(dir)).toEqual([])
  })

  it('keeps the earlier file when the slot is empty', async () => {
    await filesystem.writeFile(path.join(dir, 'k1.bin'), 'earlier')
    const server = fakeServer(dir, () => ({ json: { n_saved: 0, n_written: 12 } }))

    await saveConversationSlot(carry(server.fetchStub))

    expect(await filesystem.readFile(path.join(dir, 'k1.bin'), 'utf8')).toBe('earlier')
    expect(await filesystem.readdir(dir)).toEqual(['k1.bin'])
    expect(lines[0]).toContain('(empty, kept any earlier file)')
  })

  it('logs a failed restore and still deletes the file', async () => {
    await filesystem.writeFile(path.join(dir, 'k1.bin'), 'state')
    const server = fakeServer(dir, () => ({
      status: 400,
      json: { error: { message: 'Unable to restore slot' } },
    }))

    await restoreConversationSlot(carry(server.fetchStub))

    expect(lines[0]).toMatch(/^restore slot 0 failed after .*HTTP 400 .*Unable to restore slot/)
    expect(await filesystem.pathExists(path.join(dir, 'k1.bin'))).toBe(false)
  })

  it('asks the server for nothing when no file was saved', async () => {
    const server = fakeServer(dir, () => ({ json: {} }))

    await restoreConversationSlot(carry(server.fetchStub))

    expect(server.calls).toEqual([])
    expect(lines).toEqual(['restore slot 0: nothing saved for this server'])
  })

  it('names the file after the server it came from', () => {
    const server = { modelPath: '/m/q.gguf', contextSize: 131072, modelArgs: '--spec-default' }
    expect(slotCarryOverKey(server)).toBe(slotCarryOverKey({ ...server }))
    expect(slotCarryOverKey(server)).not.toBe(slotCarryOverKey({ ...server, contextSize: 65536 }))
  })
})
