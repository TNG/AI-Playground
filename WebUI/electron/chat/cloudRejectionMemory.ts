// Same-run memory of which thinking parameters a cloud server rejected — the
// live cache behind the durable, user-visible state. Populated by the staged
// retry (cloudThinkingRecovery) and consulted when chat or agent requests are
// built, so a request that would only 400 again is trimmed up front. Keyed per
// provider AND model (a broker runs many models behind one address, and one
// model's rejection must not strip its siblings), and — the load-bearing part —
// per DIRECTION: the off and the ask are remembered separately, so a rejected
// off-bundle never strips the on parameters. The durable record is the
// renderer's Edit-Capabilities state (written by the `cloud-thinking-learned`
// kernel event's handler); this map only saves a running turn's later requests
// from re-paying the 400. An explicit Edit-Capabilities mechanism word is the
// user's, not ours, so it never passes through here: it goes out and fails
// visibly if the server disagrees.

/** Which direction of the thinking switch a rejection was about. */
export type CloudThinkingDirection = 'off' | 'ask'

type DirectionRecord = { off?: string[]; ask?: string[] }

const strips = new Map<string, DirectionRecord>()

/** The cache key of one model behind one provider. */
export function cloudThinkingCacheKey(providerId: string, modelId: string): string {
  return `${providerId}\u0000${modelId}`
}

/** Record which body keys a server rejected, for one direction only. */
export function rememberCloudThinkingStrips(
  key: string,
  direction: CloudThinkingDirection,
  strippedKeys: string[],
): void {
  if (strippedKeys.length === 0) return
  const record = strips.get(key) ?? {}
  const known = record[direction] ?? []
  const merged = [...new Set([...known, ...strippedKeys])]
  strips.set(key, { ...record, [direction]: merged })
}

/** The body keys this server already rejected for the given direction. */
export function cloudThinkingStripsFor(key: string, direction: CloudThinkingDirection): string[] {
  return strips.get(key)?.[direction] ?? []
}

/** The body as JSON minus the given top-level keys, or undefined when absent. */
export function bodyWithoutKeys(
  body: BodyInit | null | undefined,
  keys: readonly string[],
): string | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(String(body))
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const record = { ...(parsed as Record<string, unknown>) }
  const before = Object.keys(record).length
  for (const key of keys) delete record[key]
  if (Object.keys(record).length === before) return undefined
  return JSON.stringify(record)
}

/** A JSON object body with the given top-level keys removed; the body itself when not JSON. */
export function stripBodyKeys(
  body: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  if (keys.length === 0) return body
  const kept = { ...body }
  let removed = false
  for (const key of keys) {
    if (key in kept) {
      delete kept[key]
      removed = true
    }
  }
  return removed ? kept : body
}

export function resetCloudRejectionMemoryForTest(): void {
  strips.clear()
}
