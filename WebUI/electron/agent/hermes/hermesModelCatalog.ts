import { hermesModelId } from './hermesModelId.ts'

type CatalogEntry = { name: string; type: string }
export type DownloadedModels = { llamaCPP: string[]; openVINO: string[] }

/** Catalog models of a local chat backend that are on disk; a pick never starts a download. */
export function localHermesModelIds(
  catalog: readonly CatalogEntry[],
  downloaded: DownloadedModels,
): string[] {
  const onDisk = {
    llamaCPP: new Set(downloaded.llamaCPP),
    openVINO: new Set(downloaded.openVINO),
  }
  return catalog.flatMap((entry) =>
    (entry.type === 'llamaCPP' || entry.type === 'openVINO') && onDisk[entry.type].has(entry.name)
      ? [hermesModelId({ backend: entry.type, model: entry.name })]
      : [],
  )
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}

type CloudProvider = { id: string; name: string; models: unknown[] }

function cloudProviders(cloudMode: unknown): CloudProvider[] {
  const section = record(cloudMode)
  if (section.isFeatureEnabled !== true || !Array.isArray(section.providers)) return []
  return section.providers.flatMap((raw) => {
    const provider = record(raw)
    const id = typeof provider.id === 'string' ? provider.id : ''
    if (!id || id.includes('/')) return []
    const name = typeof provider.name === 'string' ? provider.name : ''
    return [{ id, name, models: Array.isArray(provider.models) ? provider.models : [] }]
  })
}

const slugOf = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/^-+|-+$/g, '')

/**
 * How each provider is named in Hermes' model ids: its display name, which reads better than the
 * UUID Cloud Mode mints, unless two providers would share one; then their ids.
 */
export function cloudProviderLabels(cloudMode: unknown): Map<string, string> {
  const providers = cloudProviders(cloudMode)
  const counts = new Map<string, number>()
  for (const { id, name } of providers) {
    const slug = slugOf(name) || id
    counts.set(slug, (counts.get(slug) ?? 0) + 1)
  }
  const labels = new Map<string, string>()
  for (const { id, name } of providers) {
    const slug = slugOf(name) || id
    labels.set(id, counts.get(slug) === 1 ? slug : id)
  }
  return labels
}

/** The provider a Hermes model id names, by its label or its id. */
export function cloudProviderIdOf(cloudMode: unknown, label: string): string | undefined {
  for (const [id, shown] of cloudProviderLabels(cloudMode)) {
    if (shown === label || id === label) return id
  }
  return undefined
}

/**
 * The model lists Cloud Mode setup already fetched (the `cloudMode` preferences section), for
 * providers with a stored key; listing never calls a provider.
 */
export function cloudHermesModelIds(
  cloudMode: unknown,
  hasKey: (providerId: string) => boolean,
): string[] {
  const labels = cloudProviderLabels(cloudMode)
  return cloudProviders(cloudMode).flatMap(({ id, models }) =>
    hasKey(id)
      ? models
          .filter((model): model is string => typeof model === 'string' && model.length > 0)
          .map((model) =>
            hermesModelId({ backend: 'cloud', providerId: labels.get(id) ?? id, model }),
          )
      : [],
  )
}
