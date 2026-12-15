import fs from 'node:fs/promises'
import path from 'node:path'
import type { AiCacheEntry } from '@/types/aiCacheIpc'

/**
 * The parts of the cache volume the engines' capacity tools do not cover:
 *
 * - `legacy-kv` / `legacy-weights`: what aiDAPTIV builds before NXWXB309 keep at the
 *   volume root — a model's KV cache as three flat files sharing a hash, the offloaded
 *   weights in `temp_cache\`. NXWXB309 keeps everything under `inference\` and reads
 *   none of it, so these are leftovers, or another app's on an older build;
 * - `legacy-dit`: `t2v\`, sd-server's weight store before it moved to `DiT\`;
 * - `managed`: `inference\` and `DiT\`, listed and deleted through the capacity tools only.
 */
export type AiCacheFileKind = 'legacy-kv' | 'legacy-weights' | 'legacy-dit' | 'managed' | 'other'

export type AiCacheFile = {
  root: string
  relativePath: string
  bytes: number
  kind: AiCacheFileKind
  /** The hash a legacy KV cache's three files share. */
  hash?: string
}

const LEGACY_KV_FILE = /^(?:kv_cache|prefix_tree|model_info)_([0-9a-f]{8,64})\.bin$/i
// `.lock` is the old root store's empty lock file: nothing to show and nothing to free.
const SKIPPED_ROOT_ENTRIES = new Set(['$recycle.bin', 'system volume information', '.lock'])

/** Sorts one file of the cache volume, by its path relative to the volume root. */
export function classifyAiCacheFile(relativePath: string): Pick<AiCacheFile, 'kind' | 'hash'> {
  const segments = relativePath.split(/[\\/]+/).filter(Boolean)
  const top = segments[0]?.toLowerCase()

  if (top === 'inference' || top === 'dit') return { kind: 'managed' }
  if (top === 't2v') return { kind: 'legacy-dit' }
  if (top === 'temp_cache') return { kind: 'legacy-weights' }
  const hash = segments.length === 1 ? segments[0].match(LEGACY_KV_FILE)?.[1] : undefined
  if (hash) return { kind: 'legacy-kv', hash: hash.toLowerCase() }
  return { kind: 'other' }
}

async function walk(root: string, relativeDir: string, out: AiCacheFile[]): Promise<void> {
  let entries
  try {
    entries = await fs.readdir(path.join(root, relativeDir), { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!relativeDir && SKIPPED_ROOT_ENTRIES.has(entry.name.toLowerCase())) continue
    const relativePath = relativeDir ? path.join(relativeDir, entry.name) : entry.name
    if (entry.isDirectory()) {
      await walk(root, relativePath, out)
      continue
    }
    if (!entry.isFile()) continue
    try {
      const stat = await fs.stat(path.join(root, relativePath))
      out.push({ root, relativePath, bytes: stat.size, ...classifyAiCacheFile(relativePath) })
    } catch {
      // Deleted between readdir and stat.
    }
  }
}

export async function listAiCacheFiles(roots: string[]): Promise<AiCacheFile[]> {
  const out: AiCacheFile[] = []
  for (const root of roots) await walk(root, '', out)
  return out
}

const LEGACY_WEIGHTS_ID = JSON.stringify(['legacy', 'weight'])
const LEGACY_DIT_ID = JSON.stringify(['legacy', 'dit'])
const legacyKvId = (hash: string) => JSON.stringify(['legacy', 'kv_cache', hash])

function legacyEntryId(file: AiCacheFile): string | undefined {
  if (file.kind === 'legacy-kv' && file.hash) return legacyKvId(file.hash)
  if (file.kind === 'legacy-weights') return LEGACY_WEIGHTS_ID
  return file.kind === 'legacy-dit' ? LEGACY_DIT_ID : undefined
}

export type AiCacheFileSummary = {
  /** One per legacy KV cache and one per engine's legacy weights; none carries a model name. */
  legacyEntries: AiCacheEntry[]
  other: { bytes: number; count: number }
}

export function summarizeAiCacheFiles(files: AiCacheFile[]): AiCacheFileSummary {
  const summary: AiCacheFileSummary = { legacyEntries: [], other: { bytes: 0, count: 0 } }
  const legacy = new Map<string, AiCacheEntry>()
  for (const file of files) {
    const id = legacyEntryId(file)
    if (id) {
      const entry = legacy.get(id) ?? {
        id,
        engine: file.kind === 'legacy-dit' ? ('dit' as const) : ('llm' as const),
        type: file.kind === 'legacy-kv' ? ('kv_cache' as const) : ('weight' as const),
        modelName: file.hash ?? '',
        folderName: '',
        locked: false,
        bytes: 0,
        deletable: true,
        legacy: true,
      }
      entry.bytes += file.bytes
      legacy.set(id, entry)
    } else if (file.kind === 'other') {
      summary.other.bytes += file.bytes
      summary.other.count += 1
    }
  }
  summary.legacyEntries = [...legacy.values()].sort((a, b) => b.bytes - a.bytes)
  return summary
}

function isSelected(file: AiCacheFile, entryIds: string[]): boolean {
  const id = legacyEntryId(file)
  return id !== undefined && entryIds.includes(id)
}

const IN_USE_CODES = new Set(['EBUSY', 'EPERM', 'EACCES'])
const isInUse = (error: unknown) => IN_USE_CODES.has((error as NodeJS.ErrnoException).code ?? '')

/**
 * Removes a KV cache's files together or not at all. A running server of another app can
 * hold just one of the three, and deleting the other two would leave it a cache it cannot
 * resume. A rename fails on a held file exactly as a delete does, and can be undone.
 */
async function deleteTogether(files: AiCacheFile[]): Promise<boolean> {
  const moved: string[] = []
  try {
    for (const file of files) {
      const from = path.join(file.root, file.relativePath)
      await fs.rename(from, `${from}.deleting`)
      moved.push(from)
    }
  } catch (error) {
    for (const from of moved) await fs.rename(`${from}.deleting`, from).catch(() => {})
    if (!isInUse(error)) throw error
    return false
  }
  for (const from of moved) await fs.rm(`${from}.deleting`, { force: true })
  return true
}

/** Deletes only the legacy entries named; what a process still holds is counted, not thrown. */
export async function deleteAiCacheFiles(
  roots: string[],
  entryIds: string[],
): Promise<{ freedBytes: number; inUse: number }> {
  const selected = (await listAiCacheFiles(roots)).filter((file) => isSelected(file, entryIds))
  const result = { freedBytes: 0, inUse: 0 }
  const emptiedDirs = new Set<string>()

  const kvCaches = new Map<string, AiCacheFile[]>()
  for (const file of selected) {
    if (file.kind !== 'legacy-kv') continue
    const key = `${file.root}|${file.hash}`
    kvCaches.set(key, [...(kvCaches.get(key) ?? []), file])
  }
  for (const files of kvCaches.values()) {
    if (await deleteTogether(files)) result.freedBytes += files.reduce((n, f) => n + f.bytes, 0)
    else result.inUse += 1
  }

  for (const file of selected) {
    if (file.kind === 'legacy-kv') continue
    try {
      await fs.rm(path.join(file.root, file.relativePath), { force: true })
      result.freedBytes += file.bytes
      for (let dir = path.dirname(file.relativePath); dir !== '.'; dir = path.dirname(dir)) {
        emptiedDirs.add(path.join(file.root, dir))
      }
    } catch (error) {
      if (!isInUse(error)) throw error
      result.inUse += 1
    }
  }
  // Deepest first; rmdir refuses a folder that still holds something, which is the point.
  for (const dir of [...emptiedDirs].sort((a, b) => b.length - a.length)) {
    await fs.rmdir(dir).catch(() => {})
  }
  return result
}
