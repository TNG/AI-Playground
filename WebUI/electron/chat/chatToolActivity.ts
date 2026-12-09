import { randomUUID } from 'node:crypto'
import type { ActivityCategory } from '@/assets/js/activities/types'
import { emitActivity } from '../kernel/kernelBus'

type TrackedActivity = {
  id: string
  category: ActivityCategory
  label: string
  detail?: string
  scope: { kind: 'chat'; conversationKey: string } | { kind: 'global' }
}

/**
 * The status chip a tool used to draw through Pinia `activities.track`. Tools
 * that execute in main emit the same Activity on the kernel stream instead;
 * the renderer projects it (`kernelLedgerProjection`) into the same sink.
 */
export async function trackChatToolActivity<T>(
  activity: {
    category: ActivityCategory
    label: string
    detail?: string
    conversationKey?: string
  },
  run: () => Promise<T>,
): Promise<T> {
  const base: TrackedActivity = {
    id: randomUUID(),
    category: activity.category,
    label: activity.label,
    ...(activity.detail ? { detail: activity.detail } : {}),
    scope: activity.conversationKey
      ? ({ kind: 'chat', conversationKey: activity.conversationKey } as const)
      : ({ kind: 'global' } as const),
  }
  emitActivity('begin', { ...base, state: 'active' })
  try {
    const result = await run()
    emitActivity('end', { ...base, state: 'done' })
    return result
  } catch (error) {
    emitActivity('end', { ...base, state: 'failed' })
    throw error
  }
}
