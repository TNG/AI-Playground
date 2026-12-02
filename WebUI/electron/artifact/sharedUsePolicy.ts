import {
  applySharedUsePolicy,
  applySharedUsePolicyToPreset,
  contentPolicyOf,
  type PolicyPreset,
  type SharedUseContentPolicy,
} from '@/lib/sharedUsePolicy'
import type { LocalSettings } from '../kernel/localSettings'
import type { PresetCatalog, PresetFile } from './catalog'

export function sharedUsePolicyOf(settings: LocalSettings): SharedUseContentPolicy | null {
  return contentPolicyOf(settings)
}

/** Preset files as the renderer may see them; files that fail to parse pass through to its own validation. */
export function applySharedUsePolicyToFiles(
  files: PresetFile[],
  policy: SharedUseContentPolicy | null,
): PresetFile[] {
  if (!policy) return files
  return files.flatMap((file) => {
    let parsed: PolicyPreset
    try {
      parsed = JSON.parse(file.content)
    } catch {
      return [file]
    }
    const patched = applySharedUsePolicyToPreset(parsed, policy)
    return patched ? [{ ...file, content: JSON.stringify(patched) }] : []
  })
}

export function applySharedUsePolicyToCatalog(
  catalog: PresetCatalog,
  policy: SharedUseContentPolicy | null,
): PresetCatalog {
  if (!policy) return catalog
  return {
    comfy: new Map(
      applySharedUsePolicy([...catalog.comfy.values()], policy).map((p) => [p.name, p]),
    ),
    chat: new Map(applySharedUsePolicy([...catalog.chat.values()], policy).map((p) => [p.name, p])),
  }
}
