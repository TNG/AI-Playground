import { createEnableGate, type EnableGate } from '../../permissions/enableGate.ts'
import { askEnableInRenderer } from './enableRequest.ts'
import { createTurnHold } from './turnHold.ts'
import type { AgentToolSpec } from './types.ts'
import type { EnableTarget } from '@/types/agentCapabilities'

export const DIRECT_MEDIA_TOOL_NAMES: ReadonlySet<string> = new Set(['generateImage', 'editImage'])

/** One Turn's direct media tool specs, read at execute time, and its Enable Requests. */
export type DirectMediaTurn = {
  specs: ReadonlyMap<string, AgentToolSpec>
  gate: EnableGate
  /** The user's prompt, for a call that names no workflow. */
  prompt: string
}

const held = createTurnHold<DirectMediaTurn>()

export function holdDirectMediaTurn(
  sessionId: string,
  turnId: string,
  toolSpecs: readonly AgentToolSpec[] = [],
  prompt = '',
): void {
  const specs = new Map(
    toolSpecs
      .filter((spec) => DIRECT_MEDIA_TOOL_NAMES.has(spec.name))
      .map((spec) => [spec.name, spec]),
  )
  if (specs.size === 0) {
    held.release(sessionId)
    return
  }
  const offered = [...specs.values()].flatMap((spec): EnableTarget[] =>
    (spec.switchedOffWorkflows ?? []).map((name) => ({ kind: 'mediaPreset' as const, name })),
  )
  held.hold(sessionId, turnId, {
    specs,
    gate: createEnableGate(offered, askEnableInRenderer(sessionId)),
    prompt,
  })
}

export function directMediaTurnOf(sessionId: string): DirectMediaTurn | null {
  return held.of(sessionId)
}

export function releaseDirectMediaTurn(sessionId: string, turnId?: string): void {
  held.release(sessionId, turnId)
}
