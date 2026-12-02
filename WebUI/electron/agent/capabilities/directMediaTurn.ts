import { createEnableGate, type EnableGate } from '../../permissions/enableGate.ts'
import { askEnableInRenderer } from './enableRequest.ts'
import type { AgentToolSpec } from './types.ts'
import type { EnableTarget } from '@/types/agentCapabilities'

const DIRECT_MEDIA_TOOLS = new Set(['generateImage', 'editImage'])

/** One Turn's direct media tool specs, read at execute time, and its Enable Requests. */
export type DirectMediaTurn = {
  turnId: string
  specs: ReadonlyMap<string, AgentToolSpec>
  gate: EnableGate
}

const bySession = new Map<string, DirectMediaTurn>()

export function holdDirectMediaTurn(
  sessionId: string,
  turnId: string,
  toolSpecs: readonly AgentToolSpec[] = [],
): void {
  const specs = new Map(
    toolSpecs.filter((spec) => DIRECT_MEDIA_TOOLS.has(spec.name)).map((spec) => [spec.name, spec]),
  )
  if (specs.size === 0) {
    bySession.delete(sessionId)
    return
  }
  const offered = [...specs.values()].flatMap((spec): EnableTarget[] => [
    ...(spec.switchedOffTool ? [{ kind: 'tool' as const, name: spec.switchedOffTool }] : []),
    ...(spec.switchedOffWorkflows ?? []).map((name) => ({ kind: 'mediaPreset' as const, name })),
  ])
  bySession.set(sessionId, {
    turnId,
    specs,
    gate: createEnableGate(offered, askEnableInRenderer(sessionId, turnId)),
  })
}

export function directMediaTurnOf(sessionId: string): DirectMediaTurn | null {
  return bySession.get(sessionId) ?? null
}

/** With a `turnId`, only that Turn's hold goes: a newer Turn of the Session keeps its own. */
export function releaseDirectMediaTurn(sessionId: string, turnId?: string): void {
  const held = bySession.get(sessionId)
  if (held && (turnId === undefined || held.turnId === turnId)) bySession.delete(sessionId)
}
