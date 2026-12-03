import { CLOUD_THINKING_OFF_HAZARDOUS_BODY_KEYS } from '@/lib/cloudReasoning'

// Per-run memory of how much of our own thinking-parameter guess a cloud
// server rejected with a 400. Populated by the chat path's staged retry and
// consulted by both surfaces when they build a request body, so a later turn
// — chat or agent — stops sending what the server already refused. Keyed per
// provider AND model: a broker runs many models behind one address, and one
// model's rejection must not strip its siblings' working shapes. An explicit
// Edit-Capabilities word is the user's, not ours, so it never passes through
// here: it goes out and fails visibly if the server disagrees.

/** How much of the guess a server has rejected: the hazardous keys, or all. */
export type CloudRejectionLevel = 'hazards' | 'all'

const rejections = new Map<string, CloudRejectionLevel>()

/** The rejection-memory key of one model behind one provider. */
export function cloudRejectionKey(providerId: string, modelId: string): string {
  return `${providerId}\u0000${modelId}`
}

export function rememberCloudRejection(key: string, level: CloudRejectionLevel): void {
  rejections.set(key, level)
}

export function cloudRejectionOf(key: string): CloudRejectionLevel | undefined {
  return rejections.get(key)
}

/**
 * The reasoning body with everything the remembered rejection level strips
 * removed: 'hazards' keeps the four unambiguous disables (only the two
 * known-field hazards go), 'all' keeps nothing.
 */
export function applyCloudRejectionLevel(
  body: Record<string, unknown>,
  level: CloudRejectionLevel | undefined,
): Record<string, unknown> {
  if (level === 'all') return {}
  if (level !== 'hazards') return body
  const kept = { ...body }
  for (const key of CLOUD_THINKING_OFF_HAZARDOUS_BODY_KEYS) delete kept[key]
  return kept
}

export function resetCloudRejectionMemoryForTest(): void {
  rejections.clear()
}
