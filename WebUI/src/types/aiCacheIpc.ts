export type AiCacheEntryType = 'kv_cache' | 'weight'

/** The aiDAPTIV engine a cache belongs to: llama-server, or sd-server for image models. */
export type AiCacheEngine = 'llm' | 'dit'

/** One model's share of an aiDAPTIV engine's cache. */
export type AiCacheEntry = {
  /** Opaque; a delete request names entries by it. */
  id: string
  engine: AiCacheEngine
  type: AiCacheEntryType
  /** The model's name, or its hash for a cache that carries no name. */
  modelName: string
  /** Empty for the default (dynamic) KV cache; otherwise the lock folder that pins it. */
  folderName: string
  locked: boolean
  bytes: number
  /** False while a running server holds it. */
  deletable: boolean
  /**
   * Left on the volume by an aiDAPTIV build before the installed one, or by another app
   * on one. The installed build does not read it, and it carries no model name.
   */
  legacy: boolean
}

/** The volume itself and what no engine's cache tool covers. Read from the file system, so quick. */
export type AiCacheScan = {
  /** False when no aiDAPTIV cache volume is present; everything else is then empty. */
  available: boolean
  totalBytes: number
  freeBytes: number
  legacy: AiCacheEntry[]
  other: { bytes: number; count: number }
}

/** One engine's entries from its own cache tool; null when it is not installed or gave no listing. */
export type AiCacheListing = AiCacheEntry[] | null

export type AiCacheDeleteRequest = { entryIds: string[] }

export type AiCacheDeleteResult =
  /** Refused: a turn or a generation is running and would lose the model under it. */
  | { outcome: 'work-in-flight' }
  /** `inUse` counts what another program still holds and was therefore kept. */
  | { outcome: 'deleted'; freedBytes: number; inUse: number }
