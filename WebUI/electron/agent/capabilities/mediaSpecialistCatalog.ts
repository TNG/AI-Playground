import { chatModelFromAgentConfig } from '../chatModelFromAgent.ts'
import { createEnableGate, type AskEnable, type EnableGate } from '../../permissions/enableGate.ts'
import { askEnableInRenderer } from './enableRequest.ts'
import { switchedOffTargets } from '@/lib/mediaSpecialistSwitches'
import type { AgentModeTurnConfig } from '@/types/agentIpc'
import type { ChatModelConfig, MediaAgentCatalog, WorkflowRepairData } from '@/types/chatIpc'

/** What one Session's `media` calls run the Media Specialist with during its Turn. */
export type MediaSpecialistSetup = {
  catalog: MediaAgentCatalog
  chatModel: ChatModelConfig
  keepModelsLoaded: boolean
}

export function mediaSpecialistSetup(config: AgentModeTurnConfig): MediaSpecialistSetup | null {
  if (!config.mediaAgent) return null
  return {
    catalog: config.mediaAgent,
    chatModel: chatModelFromAgentConfig(config.modelConfig),
    keepModelsLoaded: config.keepModelsLoaded ?? false,
  }
}

type Held = MediaSpecialistSetup & { turnId: string; enableGate: EnableGate }

const bySession = new Map<string, Held>()

export function holdMediaSpecialist(
  sessionId: string,
  turnId: string,
  setup: MediaSpecialistSetup | null,
): void {
  if (!setup) {
    bySession.delete(sessionId)
    return
  }
  const offered = switchedOffTargets(setup.catalog.repairData)
  const enableGate = createEnableGate(offered, askEnableInSession(sessionId))
  bySession.set(sessionId, { ...setup, turnId, enableGate })
}

/** A yes also switches the item on in the catalog the Turn's next `media` call runs with. */
function askEnableInSession(sessionId: string): AskEnable {
  const ask = askEnableInRenderer(sessionId)
  return async (target, toolCallId, signal) => {
    if (!(await ask(target, toolCallId, signal))) return false
    const held = bySession.get(sessionId)
    if (held) {
      const switchOn = target.kind === 'tool' ? withMediaToolOn : withMediaPresetOn
      replaceMediaSpecialistCatalog(sessionId, switchOn(held.catalog, target.name))
    }
    return true
  }
}

/** Swaps the catalog for the rest of the Session's Turn; false when no Turn holds one. */
export function replaceMediaSpecialistCatalog(
  sessionId: string,
  catalog: MediaAgentCatalog,
): boolean {
  const held = bySession.get(sessionId)
  if (!held) return false
  bySession.set(sessionId, { ...held, catalog })
  return true
}

/** The catalog with one switched-off Media Preset moved to the switched-on ones. */
export function withMediaPresetOn(catalog: MediaAgentCatalog, name: string): MediaAgentCatalog {
  const turnOn = (data?: WorkflowRepairData) =>
    data?.switchedOff?.includes(name)
      ? {
          ...data,
          names: [...data.names, name],
          switchedOff: data.switchedOff.filter((off) => off !== name),
        }
      : data
  const repairData = catalog.repairData
  if (!repairData) return catalog
  return {
    ...catalog,
    repairData: {
      comfyUI: turnOn(repairData.comfyUI),
      comfyUiImageEdit: turnOn(repairData.comfyUiImageEdit),
    },
  }
}

/** The catalog with one switched-off media Tool switched on. */
export function withMediaToolOn(catalog: MediaAgentCatalog, tool: string): MediaAgentCatalog {
  const repairData = catalog.repairData
  if (tool !== 'comfyUI' && tool !== 'comfyUiImageEdit') return catalog
  const data = repairData?.[tool]
  if (!repairData || !data?.toolSwitchedOff) return catalog
  const { toolSwitchedOff: _off, ...on } = data
  return { ...catalog, repairData: { ...repairData, [tool]: on } }
}

export function mediaSpecialistOf(
  sessionId: string,
): (MediaSpecialistSetup & { enableGate: EnableGate }) | null {
  return bySession.get(sessionId) ?? null
}

/** With a `turnId`, only that Turn's setup goes: a newer Turn of the Session keeps its own. */
export function releaseMediaSpecialist(sessionId: string, turnId?: string): void {
  const held = bySession.get(sessionId)
  if (held && (turnId === undefined || held.turnId === turnId)) bySession.delete(sessionId)
}
