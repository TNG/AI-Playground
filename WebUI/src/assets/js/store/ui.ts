import { acceptHMRUpdate, defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { useLocalStorage } from '@vueuse/core'
import type { AgentLibraryTab } from '@/lib/agentLibraryPane'
import type { ChannelKind } from '@/assets/js/store/channels/types'

/** `sessionRef` narrows the Library to the Agents scheduled in that Session. */
export type AgentLibraryView = { agentId?: string; sessionRef?: string; showTrialRun?: boolean }

export type AppSettingsTab = 'app' | 'components' | 'models'

/** The setup screens the Component Manager shows in place of its list. */
export type ComponentManagerSubView = 'channels' | 'cloud'

/** The surface over the Session whose title-bar button shows pressed. */
export type FrontmostSurface = 'settings' | 'models' | 'agent'

/** Runs `leave` now, later (after the user confirms), or never (they cancel). */
export type LeaveGuard = (leave: () => void) => void

function withoutTrialRunRequest(view: AgentLibraryView): AgentLibraryView {
  return { agentId: view.agentId, sessionRef: view.sessionRef }
}

export const useUIStore = defineStore('ui', () => {
  // App Settings opens over the Agent Library and closing it returns there; opening it closes them.
  const agentLibraryView = ref<AgentLibraryView | null>(null)
  const appSettingsOpen = ref(false)
  const appSettingsTab = ref<AppSettingsTab>('app')
  // A fresh dialog open starts the App tab's group list expanded; an open dialog
  // keeps it across tab switches.
  const appSettingsGroupsExpanded = ref(true)
  const componentManagerSubView = ref<ComponentManagerSubView | null>(null)
  // The theme panel docks beside everything above rather than covering it.
  const themePanelOpen = ref(false)
  // Registered by the panel, so this store stays free of the theme store's dependencies.
  let themePanelLeaveGuard: LeaveGuard = (leave) => leave()

  const agentLibrary = computed(() => agentLibraryView.value)
  const componentManagerShowing = computed(
    () => appSettingsOpen.value && appSettingsTab.value === 'components',
  )
  const frontmost = computed<FrontmostSurface | null>(() => {
    if (appSettingsOpen.value) return appSettingsTab.value === 'models' ? 'models' : 'settings'
    return agentLibraryView.value ? 'agent' : null
  })

  // Per-viewer convenience: a lost value just shows the panel expanded again.
  const sessionsPanelCollapsed = useLocalStorage('aipg.sessionsPanelCollapsed', false)

  function openAppSettings(tab: AppSettingsTab = 'app') {
    const fresh = !appSettingsOpen.value
    appSettingsTab.value = tab
    if (tab !== 'components') componentManagerSubView.value = null
    if (fresh) appSettingsGroupsExpanded.value = true
    appSettingsOpen.value = true
  }

  function toggleAppSettingsGroups() {
    appSettingsGroupsExpanded.value = !appSettingsGroupsExpanded.value
  }

  function setAppSettingsTab(tab: AppSettingsTab) {
    appSettingsTab.value = tab
    if (tab !== 'components') componentManagerSubView.value = null
  }

  /** The gear's toggle: pressed only while App Settings shows a tab other than the Model Library. */
  function toggleAppSettings() {
    if (frontmost.value === 'settings') closeAppSettings()
    else openAppSettings()
  }

  function closeAppSettings() {
    appSettingsOpen.value = false
  }

  function openThemePanel() {
    closeAppSettings()
    themePanelOpen.value = true
  }

  function setThemePanelLeaveGuard(guard: LeaveGuard) {
    themePanelLeaveGuard = guard
  }

  function closeThemePanel() {
    if (themePanelOpen.value) themePanelLeaveGuard(() => (themePanelOpen.value = false))
  }

  function openModelLibrary() {
    openAppSettings('models')
  }

  function toggleModelLibrary() {
    if (frontmost.value === 'models') closeAppSettings()
    else openModelLibrary()
  }

  function openComponentManager(subView: ComponentManagerSubView | null = null) {
    const fresh = !appSettingsOpen.value
    if (fresh) appSettingsGroupsExpanded.value = true
    appSettingsOpen.value = true
    appSettingsTab.value = 'components'
    componentManagerSubView.value = subView
  }

  function openComponentManagerChannels() {
    openComponentManager('channels')
  }

  function openComponentManagerCloud() {
    openComponentManager('cloud')
  }

  function closeComponentManagerSubView() {
    componentManagerSubView.value = null
  }

  function toggleComponentManager() {
    if (componentManagerShowing.value) closeAppSettings()
    else openComponentManager()
  }

  function setAgentLibraryView(view: AgentLibraryView) {
    agentLibraryView.value = view
  }

  // Reopening without a named Agent returns to the last one worked on instead of the top of the list.
  const lastLibraryAgentId = ref<string | undefined>()

  // Reopening Channels setup returns to the channel last worked on instead of
  // re-picking the first unverified one.
  const lastChannelsSetupTab = ref<ChannelKind | null>(null)

  // Each Agent's editor tab as it was last shown, so switching Agents restores their own.
  const libraryTabs = ref<Record<string, AgentLibraryTab>>({})

  function libraryTabOf(agentId: string): AgentLibraryTab {
    return libraryTabs.value[agentId] ?? 'steps'
  }

  function rememberLibraryTab(agentId: string, tab: AgentLibraryTab) {
    libraryTabs.value[agentId] = tab
  }

  function openAgentLibrary(view: AgentLibraryView = {}) {
    closeAppSettings()
    const agentId = view.agentId ?? lastLibraryAgentId.value
    lastLibraryAgentId.value = agentId
    setAgentLibraryView({ ...view, agentId })
  }

  function selectLibraryAgent(agentId: string | undefined) {
    lastLibraryAgentId.value = agentId
    if (!agentLibrary.value) return
    setAgentLibraryView({ ...withoutTrialRunRequest(agentLibrary.value), agentId })
  }

  /** Record the agent the pane is actually showing. The filtered list's fallback
   *  can display an agent the view never named, and working on it must still
   *  make it the "last worked on" one. Keeps the session filter and any pending
   *  showTrialRun request, unlike selectLibraryAgent (which strips the latter). */
  function syncLibrarySelection(agentId: string | undefined) {
    if (!agentId || agentLibrary.value?.agentId === agentId) return
    lastLibraryAgentId.value = agentId
    if (agentLibrary.value) setAgentLibraryView({ ...agentLibrary.value, agentId })
  }

  function trialRunShown() {
    if (agentLibrary.value) setAgentLibraryView(withoutTrialRunRequest(agentLibrary.value))
  }

  function clearLibrarySessionFilter() {
    if (agentLibrary.value) setAgentLibraryView({ agentId: agentLibrary.value.agentId })
  }

  function closeAgentLibrary() {
    agentLibraryView.value = null
  }

  function toggleAgentLibrary() {
    if (appSettingsOpen.value) {
      closeAppSettings()
      if (!agentLibrary.value) openAgentLibrary()
    } else if (agentLibrary.value) closeAgentLibrary()
    else openAgentLibrary()
  }

  return {
    sessionsPanelCollapsed,
    appSettingsOpen,
    appSettingsTab,
    appSettingsGroupsExpanded,
    openAppSettings,
    toggleAppSettingsGroups,
    setAppSettingsTab,
    toggleAppSettings,
    closeAppSettings,
    themePanelOpen,
    openThemePanel,
    closeThemePanel,
    setThemePanelLeaveGuard,
    frontmost,
    componentManagerShowing,
    componentManagerSubView,
    lastChannelsSetupTab,
    openModelLibrary,
    toggleModelLibrary,
    openComponentManager,
    openComponentManagerChannels,
    openComponentManagerCloud,
    closeComponentManagerSubView,
    toggleComponentManager,
    agentLibrary,
    libraryTabOf,
    rememberLibraryTab,
    openAgentLibrary,
    selectLibraryAgent,
    syncLibrarySelection,
    trialRunShown,
    clearLibrarySessionFilter,
    closeAgentLibrary,
    toggleAgentLibrary,
  }
})

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useUIStore, import.meta.hot))
}
