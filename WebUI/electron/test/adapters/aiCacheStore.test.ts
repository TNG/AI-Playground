import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  classifyAiCacheFile,
  deleteAiCacheFiles,
  listAiCacheFiles,
  summarizeAiCacheFiles,
} from '../../adapters/aiCacheStore'
import { isPhisonAiCacheFirmware, pickAiCacheVolume } from '../../adapters/hardware/aiCacheVolume'

describe('classifyAiCacheFile', () => {
  it.each([
    ['inference/kv_cache_698d852223ba571b.bin', { kind: 'managed' }],
    ['inference\\docs1\\model_info_698d852223ba571b.bin', { kind: 'managed' }],
    ['DiT/models.lock', { kind: 'managed' }],
    ['t2v/weights.bin', { kind: 'legacy-dit' }],
    ['kv_cache_7598c882ae275aaa.bin', { kind: 'legacy-kv', hash: '7598c882ae275aaa' }],
    ['prefix_tree_7598C882AE275AAA.bin', { kind: 'legacy-kv', hash: '7598c882ae275aaa' }],
    ['model_info_7598c882ae275aaa.bin', { kind: 'legacy-kv', hash: '7598c882ae275aaa' }],
    ['temp_cache/experts.bin', { kind: 'legacy-weights' }],
    ['.inference_log/lock.bin.0.A1796801275906', { kind: 'other' }],
    ['notes.txt', { kind: 'other' }],
    ['backup/kv_cache_7598c882ae275aaa.bin', { kind: 'other' }],
    ['kv_cache_7598c882ae275aaa.bin.deleting', { kind: 'other' }],
  ])('%s', (relativePath, expected) => {
    expect(classifyAiCacheFile(relativePath)).toEqual(expected)
  })
})

describe('AI cache files on disk', () => {
  let root: string
  const KV_A = JSON.stringify(['legacy', 'kv_cache', 'aaaaaaaaaaaaaaaa'])
  const KV_C = JSON.stringify(['legacy', 'kv_cache', 'cccccccccccccccc'])
  const WEIGHTS = JSON.stringify(['legacy', 'weight'])
  const OLD_DIT = JSON.stringify(['legacy', 'dit'])

  async function put(relativePath: string, bytes: number) {
    const file = path.join(root, relativePath)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, Buffer.alloc(bytes))
  }

  const remaining = async () =>
    (await listAiCacheFiles([root])).map((file) => file.relativePath.replaceAll('\\', '/')).sort()

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'aipg-ai-cache-'))
    await put('inference/kv_cache_698d852223ba571b.bin', 500)
    await put('kv_cache_aaaaaaaaaaaaaaaa.bin', 100)
    await put('prefix_tree_aaaaaaaaaaaaaaaa.bin', 10)
    await put('model_info_aaaaaaaaaaaaaaaa.bin', 1)
    await put('kv_cache_cccccccccccccccc.bin', 40)
    await put('model_info_cccccccccccccccc.bin', 2)
    await put('temp_cache/experts.bin', 200)
    await put('.lock', 0)
    await put('DiT/weights/unet.bin', 300)
    await put('t2v/old.bin', 30)
    await put('.inference_log/lock.bin.0.A1', 3)
    await put('notes.txt', 7)
    await put('$RECYCLE.BIN/kv_cache_bbbbbbbbbbbbbbbb.bin', 999)
    await put('System Volume Information/x', 999)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await fs.rm(root, { recursive: true, force: true })
  })

  it('lists one row per legacy KV cache and one per engine for the legacy weights', async () => {
    const summary = summarizeAiCacheFiles(await listAiCacheFiles([root]))
    expect(summary.other).toEqual({ bytes: 10, count: 2 })
    expect(
      summary.legacyEntries.map(({ id, engine, type, modelName, bytes }) => ({
        id,
        engine,
        type,
        modelName,
        bytes,
      })),
    ).toEqual([
      { id: WEIGHTS, engine: 'llm', type: 'weight', modelName: '', bytes: 200 },
      { id: KV_A, engine: 'llm', type: 'kv_cache', modelName: 'aaaaaaaaaaaaaaaa', bytes: 111 },
      { id: KV_C, engine: 'llm', type: 'kv_cache', modelName: 'cccccccccccccccc', bytes: 42 },
      { id: OLD_DIT, engine: 'dit', type: 'weight', modelName: '', bytes: 30 },
    ])
    expect(summary.legacyEntries.every((entry) => entry.legacy && entry.deletable)).toBe(true)
  })

  it('deletes one KV cache and nothing else', async () => {
    const result = await deleteAiCacheFiles([root], [KV_C])
    expect(result).toEqual({ freedBytes: 42, inUse: 0 })
    expect(await remaining()).toEqual([
      '.inference_log/lock.bin.0.A1',
      'DiT/weights/unet.bin',
      'inference/kv_cache_698d852223ba571b.bin',
      'kv_cache_aaaaaaaaaaaaaaaa.bin',
      'model_info_aaaaaaaaaaaaaaaa.bin',
      'notes.txt',
      'prefix_tree_aaaaaaaaaaaaaaaa.bin',
      't2v/old.bin',
      'temp_cache/experts.bin',
    ])
  })

  it('clears both legacy weight stores, folders included, and leaves the engines their own', async () => {
    const result = await deleteAiCacheFiles([root], [WEIGHTS, OLD_DIT])
    expect(result).toEqual({ freedBytes: 230, inUse: 0 })
    const left = await fs.readdir(root)
    expect(left).not.toContain('temp_cache')
    expect(left).not.toContain('t2v')
    expect(left).toContain('DiT')
    expect(left).toContain('inference')
    expect(left).toContain('System Volume Information')
  })

  it('never deletes on an id that names no listed entry', async () => {
    const before = await remaining()
    const made = ['..', 'notes.txt', JSON.stringify(['kv_cache', '', '698d852223ba571b+model'])]
    expect(await deleteAiCacheFiles([root], made)).toEqual({ freedBytes: 0, inUse: 0 })
    expect(await remaining()).toEqual(before)
  })

  it('leaves a KV cache whole when one of its files is held', async () => {
    const rename = fs.rename.bind(fs)
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(from).endsWith('prefix_tree_aaaaaaaaaaaaaaaa.bin')) {
        throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      }
      return rename(from, to)
    })
    const before = await remaining()
    expect(await deleteAiCacheFiles([root], [KV_A])).toEqual({ freedBytes: 0, inUse: 1 })
    expect(await remaining()).toEqual(before)
  })

  it('counts a weight file another process holds instead of failing', async () => {
    vi.spyOn(fs, 'rm').mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
    expect(await deleteAiCacheFiles([root], [WEIGHTS])).toEqual({ freedBytes: 0, inUse: 1 })
  })
})

describe('AI cache volume', () => {
  const RECOVERY = '{de94bba4-06d1-4d40-a16a-bfd50179d6ac}'
  const GB = 1024 ** 3

  it('recognizes aiDAPTIV cache firmware', () => {
    expect(isPhisonAiCacheFirmware('EVFZ00.1')).toBe(true)
    expect(isPhisonAiCacheFirmware(' elfi0z12 ')).toBe(true)
    expect(isPhisonAiCacheFirmware('1.00')).toBe(false)
    expect(isPhisonAiCacheFirmware(undefined)).toBe(false)
  })

  it('takes the labelled volume, whatever else is there', () => {
    expect(pickAiCacheVolume('')).toBeNull()
    expect(pickAiCacheVolume('not json')).toBeNull()
    expect(
      pickAiCacheVolume(
        JSON.stringify({
          disks: [],
          volumes: { Path: '\\\\?\\Volume{a}', Label: 'AI cache', Size: 20, SizeRemaining: 2 },
        }),
      ),
    ).toEqual({ root: '\\\\?\\Volume{a}\\', totalBytes: 20, freeBytes: 2 })
  })

  it('falls back to the large Recovery-type partition on an aiDAPTIV disk', () => {
    const volumes = [
      { Path: 'C:\\', Label: '', Size: 700 * GB, DiskNumber: 0, GptType: '{ebd0}', IsBoot: true },
      { Path: '\\\\?\\Volume{winre}\\', Size: 0.8 * GB, DiskNumber: 0, GptType: RECOVERY },
      {
        Path: '\\\\?\\Volume{cache}\\',
        Size: 79 * GB,
        SizeRemaining: 16 * GB,
        DiskNumber: 1,
        GptType: RECOVERY.toUpperCase(),
      },
      { Path: '\\\\?\\Volume{other}\\', Size: 90 * GB, DiskNumber: 2, GptType: RECOVERY },
    ]
    const disks = [
      { DeviceId: '0', FirmwareVersion: 'EVFZ00.1' },
      { DeviceId: '1', FirmwareVersion: 'EVFZ00.1' },
      { DeviceId: '2', FirmwareVersion: '1.00' },
    ]
    expect(pickAiCacheVolume(JSON.stringify({ volumes, disks }))).toEqual({
      root: '\\\\?\\Volume{cache}\\',
      totalBytes: 79 * GB,
      freeBytes: 16 * GB,
    })
    expect(pickAiCacheVolume(JSON.stringify({ volumes: volumes.slice(0, 2), disks }))).toBeNull()
  })
})
