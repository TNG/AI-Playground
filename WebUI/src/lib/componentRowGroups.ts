import type { BackendServiceName } from '@/assets/js/store/backendServices'
import { isCoreDependentBackend } from '@/lib/wizardInstallDefaults'

/** Members of the "AI Playground" group besides Core Services itself. */
const AI_PLAYGROUND_OPTIONAL: BackendServiceName[] = ['home-agent-backend']

/** Phison aiDAPTIV components, listed under the Llama.cpp aiDAPTIV row. */
const PHISON: BackendServiceName[] = ['sdcpp-backend']

export type ComponentRowGroups<T> = {
  /** Core Services — owner of the nested speech sidecars. */
  core: T | null
  /** Nested under Core Services behind its disclosure. */
  coreDependents: T[]
  /** The rest of the AI Playground group, shown beside Core Services. */
  aiPlaygroundOptional: T[]
  phison: T[]
  /** Everything else keeps its own full-width row, in input order. */
  ungrouped: T[]
}

export function groupComponentRows<T extends { serviceName: BackendServiceName }>(
  rows: readonly T[],
): ComponentRowGroups<T> {
  const groups: ComponentRowGroups<T> = {
    core: null,
    coreDependents: [],
    aiPlaygroundOptional: [],
    phison: [],
    ungrouped: [],
  }
  for (const row of rows) {
    if (row.serviceName === 'ai-backend') groups.core ??= row
    else if (isCoreDependentBackend(row.serviceName)) groups.coreDependents.push(row)
    else if (AI_PLAYGROUND_OPTIONAL.includes(row.serviceName)) groups.aiPlaygroundOptional.push(row)
    else if (PHISON.includes(row.serviceName)) groups.phison.push(row)
    else groups.ungrouped.push(row)
  }
  return groups
}
