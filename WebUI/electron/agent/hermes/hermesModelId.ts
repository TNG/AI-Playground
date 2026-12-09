import type { AgentModeModelConfig } from '@/types/agentIpc'

/** A model Hermes can be pointed at, as AIPG's settings name it. */
export type HermesModelChoice =
  | { backend: 'llamaCPP' | 'openVINO'; model: string }
  | { backend: 'cloud'; providerId: string; model: string }

const LOCAL_BACKENDS = ['llamaCPP', 'openVINO'] as const

/** `<backend>/<model>`, or `cloud/<providerId>/<model>`; model names may contain `/` themselves. */
export function hermesModelId(choice: HermesModelChoice): string {
  return choice.backend === 'cloud'
    ? `cloud/${choice.providerId}/${choice.model}`
    : `${choice.backend}/${choice.model}`
}

export function parseHermesModelId(id: string): HermesModelChoice | null {
  const slash = id.indexOf('/')
  if (slash <= 0) return null
  const backend = id.slice(0, slash)
  const rest = id.slice(slash + 1)
  if (backend === 'cloud') {
    const next = rest.indexOf('/')
    if (next <= 0 || next === rest.length - 1) return null
    return { backend, providerId: rest.slice(0, next), model: rest.slice(next + 1) }
  }
  const local = LOCAL_BACKENDS.find((name) => name === backend)
  return local && rest ? { backend: local, model: rest } : null
}

/** The choice a turn runs, from its model config and the model name its readiness loads. */
export function turnModelChoice(
  modelConfig: AgentModeModelConfig,
  llmModelName?: string,
): HermesModelChoice | null {
  if (modelConfig.source === 'cloud') {
    return { backend: 'cloud', providerId: modelConfig.providerId, model: modelConfig.model }
  }
  if (!modelConfig.backend) return null
  return {
    backend: modelConfig.backend,
    model: llmModelName ?? modelConfig.model.split('---').join('/'),
  }
}
