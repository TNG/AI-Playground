import type { EnableTarget } from '@/types/agentCapabilities'
import type { MediaAgentCatalog } from '@/types/chatIpc'

export const MEDIA_SPECIALIST_TOOLS = ['comfyUI', 'comfyUiImageEdit'] as const

export type MediaSpecialistTool = (typeof MEDIA_SPECIALIST_TOOLS)[number]

type RepairData = MediaAgentCatalog['repairData']

export function isMediaSpecialistTool(name: string): name is MediaSpecialistTool {
  return (MEDIA_SPECIALIST_TOOLS as readonly string[]).includes(name)
}

export function switchedOffTools(repairData: RepairData): MediaSpecialistTool[] {
  return MEDIA_SPECIALIST_TOOLS.filter((tool) => repairData?.[tool]?.toolSwitchedOff)
}

export function switchedOffTargets(repairData: RepairData): EnableTarget[] {
  return [
    ...switchedOffTools(repairData).map((name) => ({ kind: 'tool', name }) as const),
    ...MEDIA_SPECIALIST_TOOLS.flatMap((tool) => repairData?.[tool]?.switchedOff ?? []).map(
      (name) => ({ kind: 'mediaPreset', name }) as const,
    ),
  ]
}
