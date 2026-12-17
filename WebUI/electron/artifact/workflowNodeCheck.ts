import type { ComfyUIApiWorkflow } from '@/lib/presetSchemas'

export type ComfyUiVersions = { installed?: string; target: string }

/** Node types the workflow uses that the running ComfyUI has not registered, sorted. */
export function missingNodeTypes(
  workflow: ComfyUIApiWorkflow,
  available: ReadonlySet<string>,
): string[] {
  const used = new Set(
    Object.values(workflow)
      .map((node) => node?.class_type)
      .filter((classType): classType is string => typeof classType === 'string'),
  )
  return [...used].filter((classType) => !available.has(classType)).sort()
}

export function missingNodesMessage(
  presetName: string,
  missing: string[],
  versions: ComfyUiVersions | null,
): string {
  const nodes = missing.join(', ')
  const head = `"${presetName}" needs ComfyUI nodes that are not available: ${nodes}.`
  if (versions?.installed && versions.installed !== versions.target) {
    return `${head} Update ComfyUI to ${versions.target} (installed: ${versions.installed}) from the ComfyUI backend's options.`
  }
  return `${head} A custom node may have failed to load — check the ComfyUI log.`
}
