import type { EnableTarget } from '@/types/agentCapabilities'

export type AskEnable = (
  target: EnableTarget,
  toolCallId: string,
  signal?: AbortSignal,
) => Promise<boolean>

/** One run's Enable Requests: each offered item is asked at most once, and a no holds. */
export type EnableGate = {
  offers(target: EnableTarget): boolean
  grant(target: EnableTarget, toolCallId: string, signal?: AbortSignal): Promise<boolean>
}

const keyOf = (target: EnableTarget) => `${target.kind}:${target.name}`

export function createEnableGate(offered: readonly EnableTarget[], ask: AskEnable): EnableGate {
  const offeredKeys = new Set(offered.map(keyOf))
  const answers = new Map<string, Promise<boolean>>()
  return {
    offers: (target) => offeredKeys.has(keyOf(target)),
    grant: (target, toolCallId, signal) => {
      const key = keyOf(target)
      if (!offeredKeys.has(key)) return Promise.resolve(false)
      const answer = answers.get(key) ?? ask(target, toolCallId, signal)
      answers.set(key, answer)
      return answer
    },
  }
}
