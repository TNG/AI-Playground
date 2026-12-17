<template>
  <TooltipProvider v-if="chip && harnessKnown" :delay-duration="200">
    <DropdownMenu v-if="folders.length > 1 || missing">
      <DropdownMenuTrigger as-child>
        <button
          type="button"
          :class="[chipClass, missing ? 'text-warning' : 'text-muted-foreground']"
          :aria-label="label"
        >
          <ExclamationTriangleIcon v-if="missing" class="size-4 flex-none" aria-hidden="true" />
          <FolderOpenIcon v-else class="size-4 flex-none" aria-hidden="true" />
          <span class="hidden truncate @3xl:inline">{{ chip.name }}</span>
          <ChevronDownIcon class="size-3 flex-none" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" class="z-[40010] min-w-48 max-w-96">
        <DropdownMenuLabel class="text-xs">{{ languages.SESSION_FOLDERS }}</DropdownMenuLabel>
        <Tooltip v-for="folder in folders" :key="folder.id">
          <TooltipTrigger as-child>
            <!-- Focusable rather than `disabled`, so a missing folder's path still shows. -->
            <DropdownMenuItem
              class="gap-2"
              :aria-label="
                fillTemplate(languages.SESSION_FOLDER_OPEN_NAMED, { folder: folder.name })
              "
              :aria-disabled="isMissing(folder) || remote || undefined"
              :class="{ 'opacity-50': isMissing(folder) || remote }"
              @select="(event: Event) => openFolder(folder, event)"
            >
              <ExclamationTriangleIcon
                v-if="isMissing(folder)"
                class="size-4 flex-none text-warning"
                aria-hidden="true"
              />
              <StarIcon
                v-else-if="folder.workspace"
                class="size-4 flex-none text-primary"
                aria-hidden="true"
              />
              <FolderIcon v-else class="size-4 flex-none" aria-hidden="true" />
              <span class="truncate">{{ folder.name }}</span>
              <span v-if="folder.workspace" class="ml-auto pl-2 text-xs text-muted-foreground">
                {{ languages.SESSION_FOLDER_WORKSPACE }}
              </span>
              <LockClosedIcon
                v-else-if="folder.agentId"
                class="ml-auto size-3.5 flex-none text-muted-foreground"
                aria-hidden="true"
              />
            </DropdownMenuItem>
          </TooltipTrigger>
          <TooltipContent side="right" class="z-[40011] max-w-96 break-all">
            {{ folder.path }}
            <span v-if="folder.agentId && agent" class="block text-primary-foreground/80">
              {{ fillTemplate(languages.SESSION_FOLDER_SET_BY_AGENT, { agent: agent.name }) }}
            </span>
            <span
              v-if="folder.workspace && locked"
              class="flex items-start gap-1.5 text-primary-foreground/80"
            >
              <LockClosedIcon class="mt-px size-3.5 flex-none" aria-hidden="true" />
              {{ languages.SESSION_WORKSPACE_HERMES_LOCKED }}
            </span>
            <span v-if="remote" class="block text-primary-foreground/80">
              {{ languages.REMOTE_OPENS_ON_WORKSTATION }}
            </span>
          </TooltipContent>
        </Tooltip>
        <template v-if="agent && folders.some((folder) => folder.agentId)">
          <DropdownMenuSeparator />
          <DropdownMenuItem class="gap-2" @select="manageAgents(agent.id)">
            <PencilSquareIcon class="size-4 flex-none" aria-hidden="true" />
            <span class="truncate">{{ languages.AGENT_LIBRARY_EDIT_AGENT }}</span>
          </DropdownMenuItem>
        </template>
      </DropdownMenuContent>
    </DropdownMenu>
    <Tooltip v-else>
      <TooltipTrigger as-child>
        <button
          type="button"
          :class="[chipClass, 'text-muted-foreground']"
          :aria-label="label"
          :aria-disabled="remote || undefined"
          @click="openFolder(folders[0])"
        >
          <FolderOpenIcon class="size-4 flex-none" aria-hidden="true" />
          <span class="hidden truncate @3xl:inline">{{ chip.name }}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" class="max-w-96 break-all">
        {{ chip.path }}
        <span v-if="locked" class="flex items-start gap-1.5 text-primary-foreground/80">
          <LockClosedIcon class="mt-px size-3.5 flex-none" aria-hidden="true" />
          {{ languages.SESSION_WORKSPACE_HERMES_LOCKED }}
        </span>
        <span v-if="remote" class="block text-primary-foreground/80">
          {{ languages.REMOTE_OPENS_ON_WORKSTATION }}
        </span>
      </TooltipContent>
    </Tooltip>
  </TooltipProvider>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import {
  ChevronDownIcon,
  ExclamationTriangleIcon,
  FolderIcon,
  FolderOpenIcon,
  LockClosedIcon,
  PencilSquareIcon,
} from '@heroicons/vue/24/outline'
import { StarIcon } from '@heroicons/vue/24/solid'
import { useAgentMode } from '@/assets/js/store/agentMode'
import { useAgentTasks } from '@/assets/js/store/agentTasks'
import { useDemoMode } from '@/assets/js/store/demoMode'
import { useErrors } from '@/assets/js/store/errors'
import { useI18N } from '@/assets/js/store/i18n'
import { usePresets } from '@/assets/js/store/presets'
import { usePromptStore } from '@/assets/js/store/promptArea'
import { useSessions } from '@/assets/js/store/sessions'
import { useSessionSettings } from '@/assets/js/store/sessionSettings'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import {
  NO_ASSISTANT_TURNS,
  harnessRecorded,
  sessionHarness,
  sessionHarnessOf,
} from '@/lib/agentHarness'
import { fillTemplate } from '@/lib/fillTemplate'
import { HARNESS_CHAT_PRESET } from '@/lib/harnessChatPreset'
import type { ChatPreset } from '@/lib/presetSchemas'
import { useAgentLibraryEntry } from '@/lib/useAgentLibraryEntry'
import { folderViewOf } from '@/lib/folderView'
import { workspaceChipOf, type WorkspaceChipFolder } from '@/lib/workspaceChip'
import { useRendersWorkstation } from '@/lib/thinClient'

const languages = useI18N().state
const remote = useRendersWorkstation()
const sessions = useSessions()
const sessionSettings = useSessionSettings()
const agentMode = useAgentMode()
const agentTasks = useAgentTasks()
const demoMode = useDemoMode()
const errors = useErrors()
const promptStore = usePromptStore()
const presets = usePresets()
const { manageAgents } = useAgentLibraryEntry()

const chipClass =
  'flex min-w-0 max-w-56 items-center gap-1 p-1 hover:text-foreground transition-colors'

// A demo run ignores an Agent's folder overrides, so the chip shows the Session's folders.
const agent = computed(() => {
  const picked = agentTasks.activeAgent
  if (!picked) return undefined
  const overrides = demoMode.ephemeral ? undefined : picked.settingsTemplate.folderOverrides
  return { id: picked.id, name: picked.name, overrides }
})

const chip = computed(() =>
  workspaceChipOf({
    games: promptStore.getCurrentMode() === 'agent' && agentMode.agentWorkspaceKind === 'games',
    folderList: sessions.openSession?.folderList,
    agent: agent.value,
  }),
)

// An Agent runs on Assistant, so its Harness falls back to that preset's, as the run's does.
const assistantPreset = computed(() => {
  const preset = presets.presets.find((entry) => entry.name === HARNESS_CHAT_PRESET)
  return preset?.type === 'chat' ? (preset as ChatPreset) : undefined
})

const openTurns = computed(() => sessions.openSession ?? NO_ASSISTANT_TURNS)
/** Until its settings are read, only a recorded Harness says what the folders look like. */
const harnessKnown = computed(() => sessionSettings.ready || harnessRecorded(openTurns.value))

const view = computed(() =>
  folderViewOf({
    folders: chip.value?.folders ?? [],
    ...sessionHarnessOf(sessionSettings.ready ? sessionSettings.settings : {}, openTurns.value),
    agent: agentTasks.activeAgent
      ? { harness: sessionHarness(agentTasks.activeAgent.settingsTemplate, assistantPreset.value) }
      : undefined,
  }),
)
const folders = computed(() => view.value.folders)
const locked = computed(() => view.value.locked)

// The Workspace in effect: the Agent's own folder while it sets one, else the Session's.
const missing = computed(() => {
  const agentId = chip.value?.folders[0]?.agentId
  if (!chip.value) return false
  return agentId ? !!agentTasks.missingAgentWorkspaces[agentId] : !!sessions.openMissingWorkspace
})

const label = computed(() => {
  const named = (
    missing.value ? languages.SESSION_WORKSPACE_CHIP_MISSING : languages.SESSION_WORKSPACE_CHIP
  ).replace('{folder}', chip.value?.name ?? '')
  return locked.value ? `${named}, ${languages.SESSION_WORKSPACE_LOCKED_LABEL}` : named
})

function isMissing(folder: WorkspaceChipFolder): boolean {
  return folder.workspace && missing.value
}

async function openFolder(folder: WorkspaceChipFolder | undefined, event?: Event): Promise<void> {
  const id = sessions.openSession?.id
  if (!folder || !id) return
  if (isMissing(folder) || remote.value) {
    event?.preventDefault()
    return
  }
  if (folder.agentId) {
    await openAgentFolder(folder.agentId, folder.path)
    return
  }
  await sessions.openFolder(id, folder.id)
}

async function openAgentFolder(agentId: string, hostPath: string): Promise<void> {
  const result = await window.electronAPI.agentMode.openTaskFolder(agentId, hostPath)
  if (!result.success) {
    errors.report(new Error(result.error), {
      code: 'session-folders/open-agent-folder-failed',
      category: 'backend',
      surface: 'inline',
    })
  }
}
</script>
