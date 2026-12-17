import { useAgentTasks } from '@/assets/js/store/agentTasks'
import { useProductMode } from '@/assets/js/store/productMode'
import { useUIStore } from '@/assets/js/store/ui'
import { agentMakerAvailable } from '@/lib/productModeFeatures'

/** The ways into the Agent Library from a Session: a new Agent, or the whole list. */
export function useAgentLibraryEntry() {
  const agentTasks = useAgentTasks()
  const productMode = useProductMode()
  const ui = useUIStore()

  // A reduced mode offers no Agent Maker: every scattered "Manage Agents" link
  // routes through here, so one gate keeps them all closed.
  const available = () => agentMakerAvailable(productMode.productMode)

  async function newAgent(): Promise<void> {
    if (!available()) return
    const draft = await agentTasks.createAgentDraft()
    ui.openAgentLibrary({ agentId: draft.agentId })
  }

  function manageAgents(agentId?: string): void {
    if (!available()) return
    ui.openAgentLibrary(agentId ? { agentId } : {})
  }

  return { newAgent, manageAgents }
}
