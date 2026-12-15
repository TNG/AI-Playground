import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CapacityEntry, CapacityTool } from '../../adapters/aiCacheCapacity'
import type { AiCacheEngine } from '@/types/aiCacheIpc'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), on: vi.fn() } }))
vi.mock('../../adapters/aiCacheCapacity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../adapters/aiCacheCapacity')>()),
  readCapacity: vi.fn(),
  deleteCapacity: vi.fn(),
}))

const { deleteCapacity, readCapacity, toAiCacheEntry } =
  await import('../../adapters/aiCacheCapacity')
const { buildAiCacheRegistry } = await import('../../kernel/registries/aiCache')

const LLM: CapacityTool = { engine: 'llm', exe: 'llama-server.exe', debugLogPath: 'logs' }
const DIT: CapacityTool = { engine: 'dit', exe: 'sd-server.exe' }
const DIT_MOVED: CapacityTool = { ...DIT, offloadPath: 'D:\\weights' }
const MEGABYTE = 1024 * 1024

const entry = (tool: CapacityTool, type: CapacityEntry['type'], model: string): CapacityEntry => ({
  tool,
  type,
  model,
  folderName: '',
  locked: false,
  megabytes: 10,
  deletable: false,
})
const KV = entry(LLM, 'kv_cache', 'aaaa+chat-model')
const WEIGHTS = entry(LLM, 'weight', 'bbbb+chat-model')
const IMAGE = entry(DIT, 'weight', 'image-model-1234')
const MOVED_IMAGE = entry(DIT_MOVED, 'weight', 'image-model-5678')
const OLD_DIT = JSON.stringify(['legacy', 'dit'])

describe('AI cache registry', () => {
  let root: string
  let tools: CapacityTool[]
  let inFlight: boolean
  let registry: ReturnType<typeof buildAiCacheRegistry>
  const stopLlmServers = vi.fn(async () => {})
  const stopImageServer = vi.fn(async () => {})
  const event = {} as never

  async function put(relativePath: string, bytes: number) {
    const file = path.join(root, relativePath)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, Buffer.alloc(bytes))
  }

  async function list(engine: AiCacheEngine) {
    const result = await registry['aiCache:list'](event, engine)
    if (!result.success) throw new Error(result.error)
    return result.data
  }

  async function remove(entryIds: string[]) {
    const result = await registry['aiCache:delete'](event, { entryIds })
    if (!result.success) throw new Error(result.error)
    return result.data
  }

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'aipg-ai-cache-registry-'))
    await put('inference/temp_cache/bbbb/experts.bin', 500)
    await put('DiT/Image/1234/model.gguf', 300)
    await put('t2v/old.bin', 30)
    await put('notes.txt', 7)
    tools = [LLM, DIT]
    inFlight = false
    registry = buildAiCacheRegistry({
      findVolume: async () => ({ root, totalBytes: 1000, freeBytes: 400 }),
      capacityTools: () => tools,
      hasInFlightWork: async () => inFlight,
      stopLlmServers,
      stopImageServer,
    })
    vi.mocked(readCapacity).mockImplementation(async (tool) =>
      tool.engine === 'llm' ? [KV, WEIGHTS] : tool.offloadPath ? [MOVED_IMAGE] : [IMAGE],
    )
    vi.mocked(deleteCapacity).mockResolvedValue({ deleted: true, inUse: false, megabytes: 10 })
  })

  afterEach(async () => {
    vi.clearAllMocks()
    await fs.rm(root, { recursive: true, force: true })
  })

  it('reads the volume from the file system alone, without asking an engine', async () => {
    const result = await registry['aiCache:scan']()
    if (!result.success) throw new Error(result.error)
    expect(result.data).toMatchObject({
      available: true,
      totalBytes: 1000,
      freeBytes: 400,
      other: { bytes: 7, count: 1 },
    })
    expect(
      result.data.legacy.map(({ engine, bytes, legacy }) => ({ engine, bytes, legacy })),
    ).toEqual([{ engine: 'dit', bytes: 30, legacy: true }])
    expect(readCapacity).not.toHaveBeenCalled()
  })

  it('lists one engine through its own tool', async () => {
    expect((await list('llm'))?.map(({ type, modelName }) => ({ type, modelName }))).toEqual([
      { type: 'kv_cache', modelName: 'chat-model' },
      { type: 'weight', modelName: 'chat-model' },
    ])
    expect(vi.mocked(readCapacity).mock.calls).toEqual([[LLM]])
  })

  it('lists every store of an engine, and says when none gave a listing', async () => {
    tools = [LLM, DIT, DIT_MOVED]
    expect((await list('dit'))?.map((item) => item.modelName)).toEqual([
      'image-model-1234',
      'image-model-5678',
    ])
    vi.mocked(readCapacity).mockResolvedValue(null)
    expect(await list('dit')).toBeNull()
    tools = [DIT]
    expect(await list('llm')).toBeNull()
  })

  it('never runs two capacity commands side by side', async () => {
    let running = 0
    let most = 0
    vi.mocked(readCapacity).mockImplementation(async () => {
      most = Math.max(most, ++running)
      await new Promise((resolve) => setTimeout(resolve, 10))
      running -= 1
      return [IMAGE]
    })
    await Promise.all([list('llm'), list('dit'), list('dit')])
    expect(most).toBe(1)
  })

  it('stops only the image server to delete image model weights, without a second read', async () => {
    await list('llm')
    await list('dit')
    vi.mocked(readCapacity).mockClear()
    expect(await remove([toAiCacheEntry(IMAGE).id])).toEqual({
      outcome: 'deleted',
      freedBytes: 10 * MEGABYTE,
      inUse: 0,
    })
    expect(stopImageServer).toHaveBeenCalledOnce()
    expect(stopLlmServers).not.toHaveBeenCalled()
    expect(vi.mocked(deleteCapacity).mock.calls).toEqual([[IMAGE]])
    expect(readCapacity).not.toHaveBeenCalled()
  })

  it('stops only the model servers to delete a KV cache', async () => {
    await list('llm')
    await remove([toAiCacheEntry(KV).id])
    expect(stopLlmServers).toHaveBeenCalledOnce()
    expect(stopImageServer).not.toHaveBeenCalled()
    expect(vi.mocked(deleteCapacity).mock.calls).toEqual([[KV]])
  })

  it('deletes nothing an engine has not listed', async () => {
    await list('llm')
    expect(await remove([toAiCacheEntry(IMAGE).id, 'made-up'])).toEqual({
      outcome: 'deleted',
      freedBytes: 0,
      inUse: 0,
    })
    expect(deleteCapacity).not.toHaveBeenCalled()
    expect(stopImageServer).not.toHaveBeenCalled()
  })

  it("removes the old image weight store as files and leaves the engine's own alone", async () => {
    expect(await remove([OLD_DIT])).toEqual({ outcome: 'deleted', freedBytes: 30, inUse: 0 })
    expect(deleteCapacity).not.toHaveBeenCalled()
    expect(stopImageServer).toHaveBeenCalledOnce()
    expect(await fs.readdir(root)).toEqual(expect.arrayContaining(['DiT', 'inference']))
    expect(await fs.readdir(root)).not.toContain('t2v')
  })

  it('counts what another program still holds after the stop', async () => {
    await list('llm')
    await list('dit')
    vi.mocked(deleteCapacity).mockResolvedValue({ deleted: false, inUse: true, megabytes: 0 })
    expect(await remove([toAiCacheEntry(IMAGE).id, toAiCacheEntry(WEIGHTS).id])).toEqual({
      outcome: 'deleted',
      freedBytes: 0,
      inUse: 2,
    })
  })

  it('touches nothing while work is in flight', async () => {
    await list('llm')
    inFlight = true
    expect(await remove([toAiCacheEntry(KV).id])).toEqual({ outcome: 'work-in-flight' })
    expect(deleteCapacity).not.toHaveBeenCalled()
    expect(stopLlmServers).not.toHaveBeenCalled()
  })
})
