import type { AiCacheInvokeName, InvokeHandlerMap } from '../ipcRegistries'
import { ipcFail } from '../typedIpc'
import {
  deleteCapacity,
  readCapacity,
  selectCapacityEntries,
  toAiCacheEntry,
  type CapacityEntry,
  type CapacityTool,
} from '../../adapters/aiCacheCapacity'
import {
  deleteAiCacheFiles,
  listAiCacheFiles,
  summarizeAiCacheFiles,
} from '../../adapters/aiCacheStore'
import type { AiCacheVolume } from '../../adapters/hardware/aiCacheVolume'
import type { AiCacheEngine, AiCacheScan } from '@/types/aiCacheIpc'

export type AiCacheDeps = {
  findVolume: () => Promise<AiCacheVolume | null>
  /** One per store of each installed aiDAPTIV engine; empty when none is installed. */
  capacityTools: () => CapacityTool[]
  hasInFlightWork: () => Promise<boolean>
  stopLlmServers: () => Promise<void>
  stopImageServer: () => Promise<void>
}

const MEGABYTE = 1024 * 1024

const EMPTY_SCAN: AiCacheScan = {
  available: false,
  totalBytes: 0,
  freeBytes: 0,
  legacy: [],
  other: { bytes: 0, count: 0 },
}

export function buildAiCacheRegistry(deps: AiCacheDeps) {
  // What each engine last listed. A delete names entries of it, so it needs no second read.
  const listed = new Map<AiCacheEngine, CapacityEntry[]>()

  // The vendor's own manager never runs two capacity commands side by side; neither do we.
  let queue: Promise<unknown> = Promise.resolve()
  function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task)
    queue = run.catch(() => {})
    return run
  }

  return {
    'aiCache:scan': async () => {
      try {
        const volume = await deps.findVolume()
        if (!volume) return { success: true as const, data: EMPTY_SCAN }
        const { legacyEntries, other } = summarizeAiCacheFiles(
          await listAiCacheFiles([volume.root]),
        )
        const data: AiCacheScan = {
          available: true,
          totalBytes: volume.totalBytes,
          freeBytes: volume.freeBytes,
          legacy: legacyEntries,
          other,
        }
        return { success: true as const, data }
      } catch (e) {
        return ipcFail(e)
      }
    },

    'aiCache:list': async (_event, engine) => {
      try {
        const tools = deps.capacityTools().filter((tool) => tool.engine === engine)
        const stores = await oneAtATime(async () => {
          const read: (CapacityEntry[] | null)[] = []
          for (const tool of tools) read.push(await readCapacity(tool))
          return read
        })
        const entries = stores.flatMap((store) => store ?? [])
        listed.set(engine, entries)
        const gaveListing = stores.some((store) => store !== null)
        return { success: true as const, data: gaveListing ? entries.map(toAiCacheEntry) : null }
      } catch (e) {
        return ipcFail(e)
      }
    },

    'aiCache:delete': async (_event, request) => {
      try {
        const volume = await deps.findVolume()
        if (!volume) throw new Error('No aiDAPTIV cache volume was found')
        if (await deps.hasInFlightWork()) {
          return { success: true as const, data: { outcome: 'work-in-flight' as const } }
        }
        const entryIds = request.entryIds ?? []
        const chosen = selectCapacityEntries([...listed.values()].flat(), entryIds)
        const legacy = summarizeAiCacheFiles(
          await listAiCacheFiles([volume.root]),
        ).legacyEntries.filter((entry) => entryIds.includes(entry.id))
        const engines = new Set([
          ...chosen.map((entry) => entry.tool.engine),
          ...legacy.map((entry) => entry.engine),
        ])
        if (engines.has('llm')) await deps.stopLlmServers()
        if (engines.has('dit')) await deps.stopImageServer()

        let freedBytes = 0
        let inUse = 0
        for (const entry of chosen) {
          const outcome = await oneAtATime(() => deleteCapacity(entry))
          freedBytes += outcome.megabytes * MEGABYTE
          if (outcome.inUse) inUse += 1
          else if (!outcome.deleted) {
            throw new Error(`The aiDAPTIV cache tool could not delete ${entry.model}`)
          }
        }
        const removed = await deleteAiCacheFiles(
          [volume.root],
          legacy.map((entry) => entry.id),
        )
        return {
          success: true as const,
          data: {
            outcome: 'deleted' as const,
            freedBytes: freedBytes + removed.freedBytes,
            inUse: inUse + removed.inUse,
          },
        }
      } catch (e) {
        return ipcFail(e)
      }
    },
  } satisfies InvokeHandlerMap<AiCacheInvokeName>
}
