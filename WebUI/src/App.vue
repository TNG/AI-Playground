<template>
  <div v-if="theme.baseTheme === 'lnl'" class="lnl-grid lnl-top-grid"></div>
  <div v-if="theme.baseTheme === 'lnl'" class="lnl-grid lnl-bottom-grid"></div>
  <div v-if="theme.baseTheme === 'lnl'" class="lnl-gradient"></div>
  <div
    v-if="theme.baseTheme === 'bmg'"
    class="absolute -z-50 w-screen h-screen bg-cover bg-center bg-bmg"
  ></div>
  <div
    v-if="theme.baseTheme === 'light'"
    class="absolute -z-50 w-screen h-screen bg-cover bg-center bg-light"
  ></div>
  <header
    class="main-title text-2xl font-bold flex justify-between items-center px-4 border-b border-border/20 text-foreground bg-background/20"
    :class="{ 'bg-muted/50': theme.baseTheme === 'light' }"
  >
    <div class="flex items-center gap-4">
      <h1 class="select-none flex gap-2 items-baseline">
        <span class="text-[#00c4fa]">AI</span>
        <span>PLAYGROUND</span>
        <span v-if="productModeStore.productMode" class="text-muted-foreground/60 font-medium">{{
          productModeStore.productMode === 'essentials'
            ? 'essentials'
            : productModeStore.productMode === 'agent-box' ||
                productModeStore.productMode === 'nvidia'
              ? 'agent box'
              : 'studio'
        }}</span>
        <span v-if="platformTitle" class="text-sm font-normal">{{ platformTitle }}</span>
      </h1>
    </div>
    <div class="flex items-center">
      <DemoModeIndicator />
    </div>
    <div class="flex justify-between items-center gap-5">
      <ChannelsToggle
        v-if="globalSetup.loadingState === 'running' && showChannelsToggle"
        class="self-center"
      />
      <TrialRunIndicator v-if="globalSetup.loadingState === 'running'" />
      <TooltipProvider :delay-duration="200">
        <Tooltip v-if="globalSetup.loadingState === 'running' && !demoMode.lockSettings">
          <TooltipTrigger as-child>
            <button
              type="button"
              :aria-label="languages.SETTINGS_TAB_COMPONENT_MANAGER"
              :aria-pressed="uiStore.componentManagerShowing"
              class="-m-1 rounded-md p-1 transition-colors"
              :class="{ 'bg-primary/20': uiStore.componentManagerShowing }"
              @click="uiStore.toggleComponentManager()"
            >
              <ServerStackIcon class="size-6 text-foreground"></ServerStackIcon>
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{{
            languages.SETTINGS_TAB_COMPONENT_MANAGER
          }}</TooltipContent>
        </Tooltip>
        <Tooltip v-if="globalSetup.loadingState === 'running'">
          <TooltipTrigger as-child>
            <button
              type="button"
              :aria-label="languages.MODEL_MANAGER_OPEN"
              :aria-pressed="uiStore.frontmost === 'models'"
              class="-m-1 rounded-md p-1 transition-colors"
              :class="{ 'bg-primary/20': uiStore.frontmost === 'models' }"
              @click="uiStore.toggleModelLibrary()"
            >
              <CircleStackIcon class="size-6 text-foreground"></CircleStackIcon>
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{{ languages.SETTINGS_TAB_MODEL_LIBRARY }}</TooltipContent>
        </Tooltip>
        <Tooltip
          v-if="
            globalSetup.loadingState === 'running' &&
            agentMakerAvailable(productModeStore.productMode)
          "
        >
          <TooltipTrigger as-child>
            <button
              type="button"
              :aria-label="languages.AGENT_LIBRARY_OPEN"
              :aria-pressed="uiStore.frontmost === 'agent'"
              class="-m-1 rounded-md p-1 transition-colors"
              :class="{ 'bg-primary/20': uiStore.frontmost === 'agent' }"
              @click="uiStore.toggleAgentLibrary()"
            >
              <Bot class="size-6 text-foreground" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{{ languages.AGENT_LIBRARY_TITLE }}</TooltipContent>
        </Tooltip>
        <Tooltip v-if="globalSetup.loadingState === 'running'">
          <TooltipTrigger as-child>
            <button
              id="app-settings-button"
              type="button"
              :aria-label="languages.COM_APP_SETTINGS"
              :aria-pressed="uiStore.frontmost === 'settings'"
              class="-m-1 rounded-md p-1 transition-colors"
              :class="{ 'bg-primary/20': uiStore.frontmost === 'settings' }"
              @click="toggleAppSettings()"
            >
              <Cog6ToothIcon class="size-6 text-foreground"></Cog6ToothIcon>
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{{ languages.COM_APP_SETTINGS }}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <ThemeMenu
        :can-customize="globalSetup.loadingState === 'running'"
        @customize="uiStore.openThemePanel()"
      />
      <button
        v-if="globalSetup.loadingState === 'running'"
        id="contextual-help-toggle"
        type="button"
        class="flex size-7 items-center justify-center rounded-full border border-border text-sm font-bold text-foreground transition-colors hover:bg-muted"
        :class="{ 'bg-primary text-primary-foreground border-primary': contextualHelp.active }"
        title="What's this? Click, then click a control to learn about it."
        aria-label="Toggle help mode"
        :aria-pressed="contextualHelp.active"
        @click="contextualHelp.toggle()"
      >
        ?
      </button>
      <button
        v-if="!demoMode.kiosk"
        :title="languages.COM_MINI"
        @click="miniWindow"
        class="svg-icon i-mini w-6 h-6"
      ></button>
      <button
        v-if="!demoMode.kiosk"
        :title="fullscreen ? languages.COM_FULLSCREEN_EXIT : languages.COM_FULLSCREEN"
        @click="toggleFullScreen"
        class="svg-icon w-6 h-6"
        :class="fullscreen ? 'i-fullscreen-exit' : 'i-fullscreen'"
      ></button>
      <button
        :title="languages.COM_CLOSE"
        @click="closeWindow"
        class="svg-icon i-close w-6 h-6"
      ></button>
    </div>
  </header>
  <main
    v-show="globalSetup.loadingState === 'verifyBackend'"
    class="flex-auto flex items-center justify-center"
  >
    <loading-bar
      :text="languages.LOADING_VERIFYING_BACKENDS"
      class="w-3/5"
      style="word-spacing: 8px"
    ></loading-bar>
  </main>
  <main
    v-show="globalSetup.loadingState === 'setupWizard'"
    class="flex-auto flex items-start justify-center overflow-y-auto py-8 [scrollbar-gutter:stable]"
  >
    <SetupWizard />
  </main>
  <main
    v-show="globalSetup.loadingState === 'loading'"
    class="flex-auto flex items-center justify-center"
  >
    <loading-bar
      :text="languages.LOADING_AI_PLAYGROUND_LOADING"
      class="w-3/5"
      style="word-spacing: 8px"
    ></loading-bar>
  </main>
  <main
    v-show="globalSetup.loadingState === 'failed'"
    class="flex-auto flex items-start mt-[10vh] justify-center"
  >
    <div
      class="dialog-container z-10 text-foreground w-[60vw] align-top bg-background/50 p-4 rounded-lg border border-border"
    >
      <Collapsible v-model:open="isOpen" class="space-y-2">
        <div class="flex items-center justify-between gap-2">
          <div class="flex flex-col gap-4">
            <h2 class="text-xl font-semibold">{{ languages.ERROR_PYTHON_BACKEND_INIT }}</h2>
            <p>{{ languages.ERROR_PYTHON_BACKEND_INIT_DETAILS_TEXT }}</p>
          </div>
          <CollapsibleTrigger>
            <button
              variant="default"
              size="sm"
              class="bg-muted hover:bg-muted/80 text-foreground font-semibold py-1 px-2 border border-border rounded"
            >
              <i class="fas fa-chevron-down" />
              {{ languages.ERROR_PYTHON_BACKEND_INIT_DETAILS }}
            </button>
          </CollapsibleTrigger>
          <button
            @click="openDevTools"
            variant="default"
            size="sm"
            class="bg-muted hover:bg-muted/80 text-foreground font-semibold py-1 px-2 border border-border rounded"
          >
            <i class="fas fa-chevron-down" />
            {{ languages.ERROR_PYTHON_BACKEND_INIT_OPEN_LOG }}
          </button>
        </div>
        <CollapsibleContent class="max-h-[50vh] overflow-scroll px-4 py-2">
          <pre class="whitespace-pre-wrap">{{ globalSetup.errorMessage }}</pre>
        </CollapsibleContent>
      </Collapsible>
    </div>
  </main>

  <div v-if="globalSetup.loadingState === 'running'" class="flex-1 flex min-h-0">
    <main
      class="flex-1 flex relative min-h-0 min-w-0"
      :class="{
        'bg-black/50': theme.baseTheme === 'lnl',
        'bg-black/80': theme.baseTheme === 'bmg',
        'border-t border-border': theme.baseTheme === 'dark',
      }"
    >
      <SessionsPanel />

      <SessionTabView>
        <template #viewport>
          <Chat v-if="showsThreadView" ref="threadView" />
          <SessionTimeline v-else ref="timelineView" />
          <PromptArea />
        </template>
        <template #inferencing>
          <ModeSettingsTab :mode="promptStore.getCurrentMode()" tab="inferencing" />
        </template>
        <template #attributes>
          <ModeSettingsTab :mode="promptStore.getCurrentMode()" tab="attributes" />
        </template>
        <template #artifacts>
          <SessionArtifacts v-if="sessionTabs.shown === 'artifacts'" />
        </template>
        <template #schedules>
          <SessionAgentSchedules v-if="sessionTabs.shown === 'schedules'" />
        </template>
      </SessionTabView>

      <!-- Before the dialog layer on purpose: these share a z-index, so DOM order
         decides, and the download dialog the Model Library opens must be able to
         appear on top of App Settings. -->
      <AgentLibrary v-if="uiStore.agentLibrary" @close="uiStore.closeAgentLibrary()" />
      <AppSettingsDialog
        :is-visible="uiStore.appSettingsOpen"
        @close="uiStore.closeAppSettings()"
      />
      <download-dialog v-show="dialogStore.downloadDialogVisible"></download-dialog>
      <preset-requirements-dialog
        v-show="dialogStore.presetRequirementsDialogVisible"
      ></preset-requirements-dialog>
      <installation-progress-dialog
        v-show="dialogStore.installationProgressDialogVisible"
      ></installation-progress-dialog>
      <MaskEditorDialog />
      <CameraCaptureDialog />

      <!-- Demo Mode Overlay -->
      <DemoModeOverlayDriverJsRef ref="demoModeOverlayDriverJs" />
      <DemoModeNotificationDots />
      <DemoModeAutoresetDialog v-if="demoMode.showResetDialog" />
      <ContextualHelpLayer />
    </main>
    <ThemePanel v-if="uiStore.themePanelOpen && !demoMode.lockSettings" />
  </div>

  <footer
    class="flex-none px-4 py-1 flex justify-end items-center gap-4 text-xs text-muted-foreground select-none"
    :class="{
      'bg-black/50': theme.baseTheme === 'lnl',
      'bg-black/80': theme.baseTheme === 'bmg',
      'border-t border-border': theme.baseTheme === 'dark',
    }"
  >
    <a :href="userGuideUrl" target="_blank" class="hover:text-foreground">{{
      languages.FOOTER_USER_GUIDE
    }}</a>
    <a :href="noticesUrl" target="_blank" class="hover:text-foreground">{{
      languages.FOOTER_NOTICES
    }}</a>
    <a :href="licenseUrl" target="_blank" class="hover:text-foreground">{{
      languages.FOOTER_LICENSES
    }}</a>
    <TooltipProvider v-if="buildIdentity.length > 0" :delay-duration="200">
      <Tooltip>
        <TooltipTrigger as-child>
          <span class="underline decoration-dotted underline-offset-2 cursor-help"
            >v{{ productVersion }}</span
          >
        </TooltipTrigger>
        <TooltipContent side="top" class="text-xs">
          <span v-for="line in buildIdentity" :key="line.label" class="block whitespace-nowrap"
            >{{ line.label }}: {{ line.value }}</span
          >
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
    <span v-else>v{{ productVersion }}</span>
  </footer>
  <!-- Outside the running-only main: Channels setup lives in the wizard. -->
  <warning-dialog v-show="dialogStore.warningDialogVisible"></warning-dialog>
  <close-dialog v-if="dialogStore.closeQuestion"></close-dialog>
  <missing-workspace-dialog v-if="dialogStore.missingWorkspaceQuestion"></missing-workspace-dialog>
</template>

<script setup lang="ts">
import LoadingBar from './components/LoadingBar.vue'
import SetupWizard from './components/SetupWizard.vue'
import PromptArea from '@/views/PromptArea.vue'
import './assets/css/index.css'
import { useGlobalSetup } from './assets/js/store/globalSetup'
import { useProductMode } from './assets/js/store/productMode'
import DownloadDialog from '@/components/DownloadDialog.vue'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useTheme } from './assets/js/store/theme.ts'
import WarningDialog from '@/components/WarningDialog.vue'
import CloseDialog from '@/components/CloseDialog.vue'
import MissingWorkspaceDialog from '@/components/MissingWorkspaceDialog.vue'
import PresetRequirementsDialog from '@/components/PresetRequirementsDialog.vue'
import InstallationProgressDialog from '@/components/InstallationProgressDialog.vue'
import MaskEditorDialog from '@/components/MaskEditorDialog.vue'
import CameraCaptureDialog from '@/components/CameraCaptureDialog.vue'
import DemoModeIndicator from '@/components/DemoModeIndicator.vue'
import { CircleStackIcon, Cog6ToothIcon, ServerStackIcon } from '@heroicons/vue/24/solid'
import { Bot } from 'lucide-vue-next'
import AgentLibrary from '@/views/AgentLibrary.vue'
import TrialRunIndicator from '@/components/TrialRunIndicator.vue'
import { useColorMode } from '@vueuse/core'
import { useDemoMode } from './assets/js/store/demoMode.ts'
import SessionTimeline from '@/views/SessionTimeline.vue'
import Chat from '@/views/Chat.vue'
import { computed, ref, watch } from 'vue'
import SessionsPanel from '@/components/SessionsPanel.vue'
import SessionTabView from '@/components/SessionTabView.vue'
import ModeSettingsTab from '@/components/ModeSettingsTab.vue'
import SessionArtifacts from '@/components/SessionArtifacts.vue'
import SessionAgentSchedules from '@/components/SessionAgentSchedules.vue'
import AppSettingsDialog from '@/components/AppSettingsDialog.vue'
import ThemeMenu from '@/components/ThemeMenu.vue'
import ThemePanel from '@/components/ThemePanel.vue'
import { useDialogStore } from '@/assets/js/store/dialogs.ts'
import { usePromptStore } from '@/assets/js/store/promptArea.ts'
import { useUIStore } from '@/assets/js/store/ui.ts'
import { useSetupWizard } from '@/assets/js/store/setupWizard'
import * as toast from '@/assets/js/toast'
import DemoModeOverlayDriverJsRef from './components/DemoModeOverlayDriverJs.vue'
import DemoModeNotificationDots from '@/components/DemoModeNotificationDots.vue'
import DemoModeAutoresetDialog from '@/components/DemoModeAutoresetDialog.vue'
import ChannelsToggle from '@/components/ChannelsToggle.vue'
import ContextualHelpLayer from '@/components/ContextualHelpLayer.vue'
import { useContextualHelp } from '@/assets/js/store/contextualHelp'
import { usePresetSwitching } from '@/assets/js/store/presetSwitching'
import { useOemBranding } from '@/assets/js/store/oemBranding'
import { useAgentMode } from '@/assets/js/store/agentMode'
import { useHermesModelSync } from '@/assets/js/store/hermesModelSync'
import { usesSessionSettings } from '@/lib/agentSessionSettings'
import { useModePromptHandlers } from '@/lib/useModePromptHandlers'
import { useSessions } from '@/assets/js/store/sessions'
import { useSessionTabs } from '@/assets/js/store/sessionTabs'
import { useSessionOverviews } from '@/lib/useSessionOverviews'
import { agentMakerAvailable } from '@/lib/productModeFeatures'

const theme = useTheme()

// Built-in Theme colours come from the stylesheet; anything else the store applies overrides them.
watch(
  () => theme.appliedColors,
  (colors) => {
    const root = document.documentElement
    for (const token of theme.colorTokens)
      if (colors) root.style.setProperty(`--${token}`, colors[token])
      else root.style.removeProperty(`--${token}`)
  },
  { immediate: true },
)

const globalSetup = useGlobalSetup()
const productModeStore = useProductMode()
const demoMode = useDemoMode()
const contextualHelp = useContextualHelp()
const dialogStore = useDialogStore()
const promptStore = usePromptStore()
const uiStore = useUIStore()
const setupWizardStore = useSetupWizard()
const presetSwitching = usePresetSwitching()
const oemBranding = useOemBranding()
const agentMode = useAgentMode()
useHermesModelSync()
const sessions = useSessions()
const sessionTabs = useSessionTabs()
const sessionOverviews = useSessionOverviews()

// Once the app is actually running, pick up the pending Overview Summary markers an
// interrupted run left behind. Waiting for `running` keeps a half-installed app from
// failing a summary whose backend is not set up yet.
let resumedOverviewUpdates = false
watch(
  () => globalSetup.loadingState,
  (state) => {
    if (state !== 'running' || resumedOverviewUpdates) return
    resumedOverviewUpdates = true
    void sessionOverviews.resumePending()
  },
  { immediate: true },
)

// A kiosk never keeps an editor open, nor a half-made theme applied.
watch(
  () => demoMode.lockSettings,
  (enabled) => {
    if (!enabled) return
    theme.discardDraft()
    uiStore.closeThemePanel()
  },
)

// Assistant sessions can notify over Channels; the games presets cannot.
const showChannelsToggle = computed(() => {
  const mode = promptStore.getCurrentMode()
  if (mode === 'chat' || mode === 'imageGen') return true
  return mode === 'agent' && usesSessionSettings(agentMode.activeAgentPreset)
})

const demoModeOverlayDriverJs = ref<InstanceType<typeof DemoModeOverlayDriverJsRef>>()
const threadView = ref<InstanceType<typeof Chat> | null>(null)
const timelineView = ref<InstanceType<typeof SessionTimeline> | null>(null)

// A chat with no Session open is no Session's, so it keeps a view of its own.
const showsThreadView = computed(
  () => promptStore.getCurrentMode() === 'chat' && !sessions.openSessionId,
)

useModePromptHandlers({
  scrollToBottom: () => (timelineView.value ?? threadView.value)?.scrollToBottom(),
})

const isOpen = ref(false)
const fullscreen = ref(false)

const platformTitle = window.envVars.platformTitle
const productVersion = window.envVars.productVersion

// Which build this is, for telling test builds apart. Both parts are absent in a
// build made from a tree without git history, and then the version gets no hover.
const buildIdentity = [
  { label: 'Release tag', value: window.envVars.gitTag },
  { label: 'Commit', value: window.envVars.gitCommit },
].filter((entry) => !!entry.value)

const gitHubRepoUrl = ref('https://github.com/intel/ai-playground/blob/main/')
const userGuideUrl = computed(() => `${gitHubRepoUrl.value}AI%20Playground%20Users%20Guide.pdf`)
const noticesUrl = computed(() => `${gitHubRepoUrl.value}notices-disclaimers.md`)
const licenseUrl = computed(() => `${gitHubRepoUrl.value}LICENSE`)

const mode = useColorMode()
mode.value = 'dark'

const zoomIn = (event: KeyboardEvent) => {
  if (event.ctrlKey && event.code === 'Equal') window.electronAPI.zoomIn()
}

const wheelZoom = (event: WheelEvent) => {
  if (!event.ctrlKey) return
  if (event.deltaY < 0) {
    window.electronAPI.zoomIn()
  } else {
    window.electronAPI.zoomOut()
  }
}

onBeforeMount(async () => {
  window.removeEventListener('keydown', zoomIn)
  window.addEventListener('keydown', zoomIn, true)
  window.removeEventListener('wheel', wheelZoom)
  window.addEventListener('wheel', wheelZoom, true)
  window.electronAPI.onDebugLog(({ level, source, message }) => {
    if (level == 'error') {
      if (message.startsWith('onednn_verbose')) return
      console.error(`[${source}] ${message}`)
    }
    if (level == 'warn') {
      console.warn(`[${source}] ${message}`)
    }
    if (level == 'info') {
      console.log(`[${source}] ${message}`)
    }
  })

  // document.body.addEventListener('mousedown', autoHideAppSettings)
  document.body.addEventListener('keydown', (e) => {
    if (e.key == 'F11') {
      toggleFullScreen()
      e.preventDefault()
    }
  })
  await setupWizardStore.initialize()
})

onMounted(async () => {
  // Fetch dynamic GitHub repo URL for footer links
  gitHubRepoUrl.value = await window.electronAPI.getGitHubRepoUrl()

  // Which OEM's machine this is decides co-branded labels (e.g. Acer Game Agent).
  void oemBranding.initialize()

  // After useColorMode's own mount hook, which would otherwise leave its `dark` class behind.
  watch(
    () => theme.baseTheme,
    (baseTheme) => {
      const root = document.documentElement
      root.classList.remove('dark', 'lnl', 'bmg', 'light')
      if (baseTheme && baseTheme !== 'light') root.classList.add(baseTheme)
    },
    { immediate: true },
  )

  // Listen for toast messages from main process
  window.electronAPI.onShowToast((data) => {
    if (data.type === 'warning') {
      toast.warning(data.message, { duration: 10000 })
    } else if (data.type === 'error') {
      toast.error(data.message)
    } else if (data.type === 'success') {
      toast.success(data.message)
    } else {
      toast.show(data.message)
    }
  })
})

function miniWindow() {
  window.electronAPI.miniWindow()
}

function toggleFullScreen() {
  fullscreen.value = !fullscreen.value
  window.electronAPI.setFullScreen(fullscreen.value)
}

function closeWindow() {
  window.electronAPI.requestAppClose()
}

function openDevTools() {
  window.electronAPI.openDevTools()
}

function toggleAppSettings() {
  if (uiStore.frontmost !== 'settings' && demoMode.triggerFirstTimeHelp('app-settings-button'))
    return
  uiStore.toggleAppSettings()
}

function startTour() {
  demoModeOverlayDriverJs.value?.startTour?.()
}

watch(
  () => globalSetup.loadingState,
  (state) => {
    if (state !== 'running') return
    // The prompt store isn't persisted, so the app boots in chat mode while the
    // active preset comes back from disk — and an agent preset means Agent Mode.
    presetSwitching.syncModeWithActivePreset()
    if (demoMode.guidance) {
      void demoMode.applyExplicitDefaults()
      window.setTimeout(startTour, 2200)
    }
  },
)
</script>
