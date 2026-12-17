import os from 'node:os'
import path from 'node:path'
import * as filesystem from 'fs-extra'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  removeOtherSavedSlots,
  restoreSavedSlots,
  saveIdleSlots,
  slotCarryOverKey,
  type SlotCarryOver,
} from '../../../adapters/backends/llamaSlotCarryOver.ts'

type Slot = { id: number; is_processing: boolean; tokens: number }
type Call = { url: string; filename?: string }

const MiB = 1024 * 1024

// Stands in for llama-server: a save writes the named file, as `--slot-save-path` does.
function fakeServer(dir: string, slots: Slot[], failRestore = false) {
  const calls: Call[] = []
  const fetchStub = (async (url: string, init?: RequestInit) => {
    const filename = init?.body
      ? (JSON.parse(String(init.body)) as { filename: string }).filename
      : undefined
    calls.push({ url, filename })
    if (url.endsWith('/slots')) return Response.json(slots)
    const id = Number(/slots\/(\d+)/.exec(url)?.[1])
    const tokens = slots.find((slot) => slot.id === id)?.tokens ?? 0
    if (url.endsWith('action=save')) {
      await filesystem.writeFile(path.join(dir, filename!), 'state')
      return Response.json({ n_saved: tokens, n_written: tokens * 20 * 1024 })
    }
    if (failRestore) {
      return Response.json({ error: { message: 'Unable to restore slot' } }, { status: 400 })
    }
    return Response.json({ n_restored: 48311, n_read: 1008 * MiB })
  }) as typeof fetch
  return { calls, fetchStub }
}

describe('slot carry-over', () => {
  let dir: string
  let lines: string[]
  const carry = (fetchStub: typeof fetch, key = 'k1'): SlotCarryOver => ({
    dir,
    key,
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

  it('saves every filled idle slot and restores each into its own slot once', async () => {
    const server = fakeServer(dir, [
      { id: 0, is_processing: false, tokens: 48311 },
      { id: 1, is_processing: false, tokens: 0 },
      { id: 2, is_processing: false, tokens: 7637 },
    ])

    await saveIdleSlots(carry(server.fetchStub))
    expect((await filesystem.readdir(dir)).sort()).toEqual(['k1-slot0.bin', 'k1-slot2.bin'])
    expect(lines).toEqual([
      expect.stringMatching(/^save slot 0: 48311 tokens, 944 MiB in \d+\.\ds$/),
      expect.stringMatching(/^save slot 2: 7637 tokens, /),
    ])

    server.calls.length = 0
    await restoreSavedSlots(carry(server.fetchStub))
    expect(server.calls.map((call) => [call.url, call.filename]).sort()).toEqual([
      ['http://127.0.0.1:39100/slots/0?action=restore', 'k1-slot0.bin'],
      ['http://127.0.0.1:39100/slots/2?action=restore', 'k1-slot2.bin'],
    ])
    expect(lines.at(-1)).toMatch(/^restore slot \d: 48311 tokens, 1008 MiB in /)
    expect(await filesystem.readdir(dir)).toEqual([])
  })

  it('leaves a slot that is still processing, and replaces what was saved before', async () => {
    await filesystem.writeFile(path.join(dir, 'k1-slot3.bin'), 'earlier')
    const server = fakeServer(dir, [{ id: 0, is_processing: true, tokens: 900 }])

    await saveIdleSlots(carry(server.fetchStub))

    expect(server.calls.map((call) => call.url)).toEqual(['http://127.0.0.1:39100/slots'])
    expect(lines).toEqual(['save slot 0 skipped: still processing'])
    expect(await filesystem.readdir(dir)).toEqual([])
  })

  it('logs a failed restore and still deletes the file', async () => {
    await filesystem.writeFile(path.join(dir, 'k1-slot0.bin'), 'state')
    const server = fakeServer(dir, [], true)

    await restoreSavedSlots(carry(server.fetchStub))

    expect(lines[0]).toMatch(/^restore slot 0 failed after .*HTTP 400 .*Unable to restore slot/)
    expect(await filesystem.readdir(dir)).toEqual([])
  })

  it('saves nothing when the slots cannot be listed', async () => {
    const failing = (async () => new Response('', { status: 501 })) as typeof fetch

    await saveIdleSlots(carry(failing))

    expect(lines).toEqual(['save slots skipped: cannot list them: Error: HTTP 501'])
    expect(await filesystem.readdir(dir)).toEqual([])
  })

  it('restores nothing another server saved, and drops it', async () => {
    for (const name of ['k1-slot0.bin', 'k2-slot0.bin', 'k2-slot1.bin.next']) {
      await filesystem.writeFile(path.join(dir, name), 'state')
    }
    const server = fakeServer(dir, [])

    await removeOtherSavedSlots(carry(server.fetchStub, 'k1'))
    expect(await filesystem.readdir(dir)).toEqual(['k1-slot0.bin'])
    await restoreSavedSlots(carry(server.fetchStub, 'k3'))
    expect(server.calls).toEqual([])
  })

  it('names the files after the server they came from', () => {
    const launch = (port: string, ...flags: string[]) => ({
      args: ['--model', '/m/q.gguf', '--port', port, '--ctx-size', '131072', ...flags],
      deviceId: 'GPU.0',
    })
    const key = slotCarryOverKey(launch('39100'))
    expect(slotCarryOverKey(launch('39101'))).toBe(key)
    expect(slotCarryOverKey(launch('39100', '-ctk', 'q8_0'))).not.toBe(key)
    expect(slotCarryOverKey({ ...launch('39100'), deviceId: 'GPU.1' })).not.toBe(key)
    expect(key).toMatch(/^[0-9a-f]{16}$/)
  })
})
