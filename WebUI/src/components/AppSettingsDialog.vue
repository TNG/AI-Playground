<template>
  <!-- Non-modal and not portalled: the confirmation dialogs these settings open live in the
       app's own dialog layer, which a modal focus trap or a higher stacking layer would block. -->
  <DialogRoot :open="isVisible" :modal="false">
    <div
      v-if="isVisible"
      class="absolute inset-0 z-10 flex items-center justify-center bg-background/60"
    >
      <DialogContent
        id="app-settings-dialog"
        :aria-describedby="undefined"
        class="flex w-[min(1100px,92%)] h-[min(800px,90%)] overflow-hidden rounded-lg border border-border bg-card text-foreground shadow-lg outline-none"
        @escape-key-down.prevent
        @interact-outside.prevent
      >
        <DialogTitle as="span" class="sr-only">{{ languages.COM_APP_SETTINGS }}</DialogTitle>
        <TabsRoot
          :model-value="ui.appSettingsTab"
          orientation="vertical"
          activation-mode="manual"
          class="flex flex-1 min-w-0"
          @update:model-value="onTabUpdate"
        >
          <div class="flex w-56 shrink-0 flex-col gap-1 border-r border-border bg-muted/30 p-3">
            <!-- display:contents lays the triggers out in the column so the jump nav can sit between them. -->
            <TabsList class="contents">
              <TabsTrigger
                v-for="tab in tabs"
                :key="tab.id"
                :value="tab.id"
                :class="tabOrders[tab.id]"
                :aria-expanded="tab.id === 'app' ? ui.appSettingsGroupsExpanded : undefined"
                class="flex items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-muted-foreground hover:bg-muted hover:text-foreground data-[state=active]:bg-primary/15 data-[state=active]:text-foreground data-[state=active]:font-medium"
              >
                <component :is="tab.icon" class="size-4 shrink-0" />
                {{ tab.label }}
                <ChevronDownIcon
                  v-if="tab.id === 'app'"
                  class="ml-auto size-3.5 shrink-0 text-muted-foreground transition-transform"
                  :class="ui.appSettingsGroupsExpanded ? '' : '-rotate-90'"
                />
              </TabsTrigger>
            </TabsList>
            <nav
              v-if="ui.appSettingsTab === 'app' && ui.appSettingsGroupsExpanded"
              :aria-label="languages.SETTINGS_APP_JUMP_TO_GROUP"
              class="order-2 flex flex-col"
            >
              <button
                v-for="group in groups"
                :key="group.id"
                type="button"
                class="rounded-md px-3 py-1.5 pl-8 text-left text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                :class="
                  activeGroupId === group.id ? 'bg-primary/15 font-medium text-foreground' : ''
                "
                :aria-current="activeGroupId === group.id ? 'true' : undefined"
                @click="jumpToGroup(group.id)"
              >
                {{ groupLabels[group.id] }}
              </button>
            </nav>
          </div>

          <div class="flex flex-1 min-w-0 flex-col">
            <div class="flex items-center justify-between gap-4 border-b border-border px-6 py-4">
              <div class="flex items-center gap-3">
                <h2 class="text-lg font-semibold">{{ activeLabel }}</h2>
                <Spinner
                  v-if="ui.appSettingsTab === 'models' && (library.scanning || library.deleting)"
                  class="size-4"
                />
              </div>
              <Button
                variant="ghost"
                size="icon"
                class="h-8 w-8"
                :aria-label="languages.COM_CLOSE"
                @click="requestClose"
              >
                <XMarkIcon class="size-5" />
              </Button>
            </div>

            <TabsContent value="app" class="flex min-h-0 flex-1 flex-col outline-none">
              <div
                ref="appPaneEl"
                class="min-h-0 flex-1 overflow-y-auto px-6"
                @scroll.passive="onPaneScroll"
              >
                <div
                  v-for="(group, index) in groups"
                  :key="group.id"
                  :ref="(el) => setGroupEl(group.id, el)"
                  class="flex flex-col divide-y divide-border pt-6"
                  :class="index > 0 ? 'mt-6 border-t border-border' : ''"
                >
                  <SettingsHeading group>{{ groupLabels[group.id] }}</SettingsHeading>
                  <section
                    v-for="(section, sectionIndex) in group.sections"
                    :key="section.id"
                    :aria-label="sectionLabels[section.id]"
                    class="py-6"
                    :class="sectionIndex === 0 && !section.heading ? 'pt-0' : ''"
                  >
                    <SettingsHeading v-if="section.heading">
                      {{ sectionLabels[section.id] }}
                    </SettingsHeading>
                    <template v-for="part in section.parts" :key="part.id">
                      <DemoModeBlocker v-if="part.blocked">
                        <component :is="partComponents[part.id]" />
                      </DemoModeBlocker>
                      <component
                        :is="partComponents[part.id]"
                        v-else
                        v-bind="part.id === 'demoMode' ? { disabled: part.disabled } : {}"
                      />
                    </template>
                  </section>
                </div>
              </div>
            </TabsContent>
            <TabsContent
              value="components"
              class="flex-1 min-h-0 overflow-y-auto px-6 py-4 text-sm outline-none"
            >
              <ComponentManager />
            </TabsContent>
            <TabsContent
              value="channels"
              class="flex-1 min-h-0 overflow-y-auto px-6 py-4 text-sm outline-none"
            >
              <ChannelsSetupPage v-if="channelsInstalled" embedded />
              <div v-else class="flex flex-col items-start gap-3">
                <p class="text-muted-foreground">{{ languages.SETTINGS_CHANNELS_NOT_INSTALLED }}</p>
                <Button variant="outline" size="sm" @click="ui.openComponentManager()">
                  {{ languages.SETTINGS_TAB_COMPONENT_MANAGER }}
                </Button>
              </div>
            </TabsContent>
            <TabsContent value="models" class="flex flex-1 min-h-0 flex-col outline-none">
              <ModelLibrary />
            </TabsContent>
          </div>
        </TabsRoot>
      </DialogContent>
    </div>
  </DialogRoot>
</template>

<script setup lang="ts">
import { computed, ref, watch, type Component } from 'vue'
import {
  DialogContent,
  DialogRoot,
  DialogTitle,
  TabsContent,
  TabsList,
  TabsRoot,
  TabsTrigger,
} from 'reka-ui'
import {
  ChatBubbleLeftRightIcon,
  ChevronDownIcon,
  CircleStackIcon,
  Cog6ToothIcon,
  PuzzlePieceIcon,
  XMarkIcon,
} from '@heroicons/vue/24/outline'
import { useAgentMode } from '@/assets/js/store/agentMode'
import { useBackendServices } from '@/assets/js/store/backendServices'
import { useDemoMode } from '@/assets/js/store/demoMode'
import { useI18N } from '@/assets/js/store/i18n'
import { useModelLibrary } from '@/assets/js/store/modelLibrary'
import { useUIStore, type AppSettingsTab } from '@/assets/js/store/ui'
import AppSettingsLanguage from '@/components/AppSettingsLanguage.vue'
import AppSettingsPromptBarStyle from '@/components/AppSettingsPromptBarStyle.vue'
import AppSettingsHuggingFace from '@/components/AppSettingsHuggingFace.vue'
import AppSettingsSpeech from '@/components/AppSettingsSpeech.vue'
import AppSettingsTheme from '@/components/AppSettingsTheme.vue'
import AppSettingsMediaModes from '@/components/AppSettingsMediaModes.vue'
import AppSettingsMcp from '@/components/AppSettingsMcp.vue'
import AppSettingsPermissions from '@/components/AppSettingsPermissions.vue'
import AppSettingsHide from '@/components/AppSettingsHide.vue'
import AppSettingsRemoteKernel from '@/components/AppSettingsRemoteKernel.vue'
import AppSettingsDeveloper from '@/components/AppSettingsDeveloper.vue'
import DemoModeBlocker from '@/components/DemoModeBlocker.vue'
import DemoModeSettings from '@/components/DemoModeSettings.vue'
import SettingsHeading from '@/components/SettingsHeading.vue'
import ModelLibrary from '@/components/models/ModelLibrary.vue'
import ComponentManager from '@/components/ComponentManager.vue'
import ChannelsSetupPage from '@/components/ChannelsSetupPage.vue'
import { Spinner } from '@/components/ui/spinner'
import { Button } from '@/components/ui/button'
import {
  appSettingsGroups,
  appSettingsSections,
  type AppSettingsGroupId,
  type AppSettingsPartId,
  type AppSettingsSectionId,
} from '@/lib/appSettingsSections'

const partComponents: Record<AppSettingsPartId, Component> = {
  language: AppSettingsLanguage,
  theme: AppSettingsTheme,
  promptBarStyle: AppSettingsPromptBarStyle,
  huggingFace: AppSettingsHuggingFace,
  speech: AppSettingsSpeech,
  mediaModes: AppSettingsMediaModes,
  mcp: AppSettingsMcp,
  permissions: AppSettingsPermissions,
  hideMessages: AppSettingsHide,
  remoteKernel: AppSettingsRemoteKernel,
  developer: AppSettingsDeveloper,
  demoMode: DemoModeSettings,
}

const props = defineProps<{
  isVisible: boolean
}>()

const emit = defineEmits<{
  close: []
}>()

const agentMode = useAgentMode()
const backendServices = useBackendServices()
const demoMode = useDemoMode()
const languages = useI18N().state
const library = useModelLibrary()
const ui = useUIStore()

const channelsInstalled = computed(
  () => backendServices.info.find((s) => s.serviceName === 'home-agent-backend')?.isSetUp === true,
)

const sections = computed(() =>
  appSettingsSections({
    demoMode: demoMode.lockSettings,
    hasDemoPasscode: demoMode.hasPasscode,
  }),
)
const groups = computed(() => appSettingsGroups(sections.value))

const groupLabels = computed<Record<AppSettingsGroupId, string>>(() => ({
  general: languages.SETTINGS_GROUP_GENERAL,
  huggingFace: languages.SETTINGS_GROUP_HUGGINGFACE,
  tools: languages.SETTINGS_GROUP_TOOLS,
  permissions: languages.SETTINGS_PERMISSIONS,
  remoteKernel: languages.SETTINGS_REMOTE_KERNEL,
  advanced: languages.SETTINGS_ADVANCED,
}))

const sectionLabels = computed<Record<AppSettingsSectionId, string>>(() => ({
  language: languages.SETTINGS_BASIC_LANGUAGE,
  theme: languages.COM_THEME,
  promptBar: languages.SETTINGS_PROMPT_BAR,
  huggingFace: languages.SETTINGS_MODEL_HUGGINGFACE_SETTINGS,
  speech: languages.SETTINGS_SPEECH,
  mcp: languages.SETTINGS_MCP_SERVERS,
  permissions: languages.SETTINGS_PERMISSIONS,
  hide: languages.SETTINGS_HIDE_MESSAGES,
  remoteKernel: languages.SETTINGS_REMOTE_KERNEL,
  advanced: languages.SETTINGS_DEVELOPER,
}))

const tabs = computed(() => [
  { id: 'app' as const, label: languages.COM_APP_SETTINGS, icon: Cog6ToothIcon },
  {
    id: 'components' as const,
    label: languages.SETTINGS_TAB_COMPONENT_MANAGER,
    icon: PuzzlePieceIcon,
  },
  {
    id: 'channels' as const,
    label: languages.SETTINGS_TAB_CHANNELS,
    icon: ChatBubbleLeftRightIcon,
  },
  { id: 'models' as const, label: languages.SETTINGS_TAB_MODEL_LIBRARY, icon: CircleStackIcon },
])
// The flex order that puts the jump list between the App and Components triggers.
const tabOrders: Record<AppSettingsTab, string> = {
  app: 'order-1',
  components: 'order-3',
  channels: 'order-4',
  models: 'order-5',
}
const activeLabel = computed(() => tabs.value.find((tab) => tab.id === ui.appSettingsTab)?.label)

// An active App trigger re-emits on re-click and toggles the list; the guard stops Enter key repeat.
let lastGroupToggleAt = 0
function onTabUpdate(tab: string | number) {
  const unchanged = tab === ui.appSettingsTab
  ui.setAppSettingsTab(tab as AppSettingsTab)
  if (unchanged && tab === 'app') {
    const now = performance.now()
    if (now - lastGroupToggleAt > 250) ui.toggleAppSettingsGroups()
    lastGroupToggleAt = now
  }
}

const appPaneEl = ref<HTMLElement | null>(null)
// The App pane unmounts on every tab switch; this keeps its scroll position across them.
const savedScrollTop = ref(0)
const groupEls = new Map<AppSettingsGroupId, HTMLElement>()

watch(appPaneEl, (el) => {
  if (el) el.scrollTop = savedScrollTop.value
})

function onPaneScroll() {
  const container = appPaneEl.value
  if (!container) return
  savedScrollTop.value = container.scrollTop
  updateActiveGroup()
}

function setGroupEl(id: AppSettingsGroupId, el: unknown) {
  if (el instanceof HTMLElement) groupEls.set(id, el)
  else groupEls.delete(id)
}

// The jump list highlights the group whose top last passed the pane's top edge.
const activeGroupId = ref<AppSettingsGroupId | undefined>()
// A smooth jump sweeps over the groups in between; the spy would flicker through them.
const JUMP_SETTLE_MS = 600
let spySuppressedUntil = 0

function jumpToGroup(id: AppSettingsGroupId) {
  const container = appPaneEl.value
  const el = groupEls.get(id)
  if (!container || !el) return
  spySuppressedUntil = performance.now() + JUMP_SETTLE_MS
  activeGroupId.value = id
  const top =
    el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop
  container.scrollTo({ top, behavior: 'smooth' })
}

function updateActiveGroup() {
  const container = appPaneEl.value
  if (!container || performance.now() < spySuppressedUntil) return
  const paneTop = container.getBoundingClientRect().top
  let current: AppSettingsGroupId | undefined
  for (const group of groups.value) {
    const el = groupEls.get(group.id)
    if (el && el.getBoundingClientRect().top <= paneTop + 8) current = group.id
  }
  if (current && current !== activeGroupId.value) activeGroupId.value = current
}

function requestClose() {
  emit('close')
}

watch(
  () => props.isVisible,
  (visible) => {
    agentMode.setSettingsShowing(visible)
    if (visible) {
      activeGroupId.value = groups.value[0]?.id
      spySuppressedUntil = 0
      savedScrollTop.value = 0
    }
  },
  { immediate: true },
)
</script>
