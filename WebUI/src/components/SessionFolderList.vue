<template>
  <section v-if="list" class="flex flex-col gap-2">
    <SettingsHeading>{{ languages.SESSION_FOLDERS }}</SettingsHeading>
    <p v-if="!hermes" class="text-xs text-muted-foreground">{{ languages.SESSION_FOLDERS_HINT }}</p>
    <p v-if="agentMode.unsandboxed" class="text-xs text-warning">
      {{ languages.AGENT_SETTINGS_MOUNTED_FOLDERS_REAL_SHELL_NOTE }}
    </p>
    <div
      v-if="missing"
      role="alert"
      class="flex flex-col gap-2 rounded-sm border border-warning px-2 py-1.5"
    >
      <p class="text-xs text-warning">{{ missingText }}</p>
      <div class="flex flex-wrap gap-2">
        <WorkstationOnly v-slot="{ disabled }" :reason="languages.REMOTE_FOLDERS_ON_WORKSTATION">
          <Button
            variant="secondary"
            class="px-3 py-1.5 rounded text-sm"
            :disabled="busy || demo || disabled"
            @click="locate"
          >
            {{ languages.SESSION_WORKSPACE_LOCATE }}
          </Button>
        </WorkstationOnly>
        <Button
          variant="secondary"
          class="px-3 py-1.5 rounded text-sm"
          :disabled="busy"
          @click="startNew"
        >
          {{
            missing.fallback
              ? languages.SESSION_WORKSPACE_USE_OWN
              : languages.SESSION_WORKSPACE_START_NEW
          }}
        </Button>
      </div>
    </div>
    <TooltipProvider :delay-duration="200">
      <template v-if="hermes">
        <div
          v-for="row in view.folders"
          :key="row.folder.id"
          role="group"
          :aria-label="languages.SESSION_FOLDER_WORKSPACE"
          class="flex items-center gap-2 rounded-sm border border-border px-2 py-1.5"
        >
          <span class="flex h-8 w-8 flex-none items-center justify-center">
            <LockClosedIcon
              v-if="view.locked"
              class="size-4 text-muted-foreground"
              role="img"
              :aria-label="languages.SESSION_WORKSPACE_LOCKED_LABEL"
            />
            <StarIcon
              v-else
              class="size-4 text-primary"
              role="img"
              :aria-label="languages.SESSION_FOLDER_WORKSPACE"
            />
          </span>
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="text-sm text-foreground">{{ row.name }}</span>
            <span class="text-xs text-muted-foreground break-all">{{ row.folder.hostPath }}</span>
          </span>
          <Tooltip v-if="view.choose" :disabled="!demo && !remote && !busy">
            <TooltipTrigger as-child>
              <span class="inline-flex">
                <Button
                  variant="secondary"
                  class="px-3 py-1.5 rounded text-sm"
                  :disabled="busy || demo || remote"
                  @click="choose"
                >
                  {{ languages.SESSION_WORKSPACE_CHOOSE }}
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {{
                demo
                  ? languages.SESSION_FOLDER_DEMO_DISABLED
                  : remote
                    ? languages.REMOTE_FOLDERS_ON_WORKSTATION
                    : languages.SESSION_FOLDER_MAKE_WORKSPACE_BUSY
              }}
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger as-child>
              <span>
                <Button
                  variant="ghost"
                  size="icon"
                  class="h-8 w-8"
                  :disabled="remote"
                  :aria-label="openLabel(row.name)"
                  @click="open(row.folder.id)"
                >
                  <FolderOpenIcon class="size-4" aria-hidden="true" />
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {{ remote ? languages.REMOTE_OPENS_ON_WORKSTATION : languages.SESSION_FOLDER_OPEN }}
            </TooltipContent>
          </Tooltip>
        </div>
        <p v-if="view.locked" class="text-xs text-muted-foreground">
          {{ languages.SESSION_WORKSPACE_HERMES_LOCKED }}
        </p>
        <p v-if="view.hidden > 0" class="text-xs text-muted-foreground">
          {{ fillTemplate(languages.SESSION_WORKSPACE_HERMES_KEPT, { count: view.hidden }) }}
        </p>
      </template>
      <ul
        v-else
        class="grid grid-cols-[auto_minmax(0,1fr)_auto_auto_auto] gap-y-1"
        :aria-label="languages.SESSION_FOLDERS"
      >
        <li
          v-for="row in view.folders"
          :key="row.folder.id"
          class="col-span-full grid grid-cols-subgrid items-center gap-x-2 rounded-sm border border-border px-2 py-1.5"
        >
          <Tooltip v-if="row.workspace">
            <TooltipTrigger as-child>
              <span class="flex h-8 w-8 items-center justify-center">
                <StarIcon
                  class="size-4 text-primary"
                  role="img"
                  :aria-label="languages.SESSION_FOLDER_WORKSPACE"
                />
              </span>
            </TooltipTrigger>
            <TooltipContent>{{ languages.SESSION_FOLDER_WORKSPACE }}</TooltipContent>
          </Tooltip>
          <Tooltip v-else>
            <TooltipTrigger as-child>
              <span>
                <Button
                  variant="ghost"
                  size="icon"
                  class="h-8 w-8"
                  :disabled="busy || demo || !!agentWorkspace"
                  :aria-label="makeWorkspaceLabel(row.name)"
                  @click="star(row.folder.id, row.name)"
                >
                  <StarOutlineIcon class="size-4" aria-hidden="true" />
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {{
                demo
                  ? languages.SESSION_FOLDER_DEMO_DISABLED
                  : agentWorkspace
                    ? agentWorkspace
                    : busy
                      ? languages.SESSION_FOLDER_MAKE_WORKSPACE_BUSY
                      : languages.SESSION_FOLDER_MAKE_WORKSPACE
              }}
            </TooltipContent>
          </Tooltip>
          <span class="flex min-w-0 flex-col">
            <span class="text-sm text-foreground">{{ row.name }}</span>
            <span class="text-xs text-muted-foreground break-all">{{ row.folder.hostPath }}</span>
          </span>
          <label
            class="flex items-center justify-end gap-1.5 text-xs text-muted-foreground whitespace-nowrap"
          >
            {{
              row.writable
                ? languages.AGENT_SETTINGS_MOUNTED_FOLDER_READ_WRITE
                : languages.AGENT_SETTINGS_MOUNTED_FOLDER_READ_ONLY
            }}
            <Switch
              :model-value="row.writable"
              :disabled="row.workspace"
              :aria-label="allowChangesLabel(row.name)"
              @update:model-value="(writable: boolean) => setWritable(row.folder.id, writable)"
            />
          </label>
          <Tooltip>
            <TooltipTrigger as-child>
              <span>
                <Button
                  variant="ghost"
                  size="icon"
                  class="h-8 w-8"
                  :disabled="remote"
                  :aria-label="openLabel(row.name)"
                  @click="open(row.folder.id)"
                >
                  <FolderOpenIcon class="size-4" aria-hidden="true" />
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {{ remote ? languages.REMOTE_OPENS_ON_WORKSTATION : languages.SESSION_FOLDER_OPEN }}
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger as-child>
              <!-- A wrapper, so the tooltip still opens on the disabled Workspace button. -->
              <span>
                <Button
                  variant="ghost"
                  size="icon"
                  class="h-8 w-8"
                  :disabled="row.workspace || row.folder.appCreated"
                  :aria-label="removeLabel(row.name)"
                  @click="remove(row.folder.id)"
                >
                  <TrashIcon class="size-4" aria-hidden="true" />
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent>
              {{
                row.workspace
                  ? languages.SESSION_FOLDER_WORKSPACE_LOCKED
                  : row.folder.appCreated
                    ? languages.SESSION_FOLDER_APP_CREATED_LOCKED
                    : languages.AGENT_SETTINGS_MOUNTED_FOLDER_REMOVE
              }}
            </TooltipContent>
          </Tooltip>
        </li>
      </ul>
      <div v-if="!hermes">
        <Tooltip :disabled="!demo && !remote">
          <TooltipTrigger as-child>
            <span class="inline-flex">
              <Button
                variant="secondary"
                class="px-3 py-1.5 rounded text-sm"
                :disabled="demo || remote"
                @click="add"
              >
                <PlusIcon class="size-4" aria-hidden="true" />
                {{ languages.AGENT_SETTINGS_MOUNTED_FOLDER_ADD }}
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent>
            {{
              demo
                ? languages.SESSION_FOLDER_DEMO_DISABLED
                : languages.REMOTE_FOLDERS_ON_WORKSTATION
            }}
          </TooltipContent>
        </Tooltip>
      </div>
    </TooltipProvider>
    <p v-if="refusalText" role="alert" class="text-xs text-warning">{{ refusalText }}</p>
    <p v-if="starredNote" role="status" class="text-xs text-muted-foreground">{{ starredNote }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  FolderOpenIcon,
  LockClosedIcon,
  PlusIcon,
  StarIcon as StarOutlineIcon,
  TrashIcon,
} from '@heroicons/vue/24/outline'
import { StarIcon } from '@heroicons/vue/24/solid'
import { useAgentMode } from '@/assets/js/store/agentMode'
import { useAgentTasks } from '@/assets/js/store/agentTasks'
import { useDemoMode } from '@/assets/js/store/demoMode'
import { useErrors } from '@/assets/js/store/errors'
import { useI18N } from '@/assets/js/store/i18n'
import { useSessions } from '@/assets/js/store/sessions'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import SettingsHeading from '@/components/SettingsHeading.vue'
import WorkstationOnly from '@/components/WorkstationOnly.vue'
import { fillTemplate } from '@/lib/fillTemplate'
import { mountedFolderRefusalText } from '@/lib/mountedFolderRefusalText'
import {
  folderBaseName,
  isWritable,
  sameHostPath,
  type MountedFolderRefusal,
} from '@/lib/mountedFolders'
import { pickWorkstationFolder, useRendersWorkstation } from '@/lib/thinClient'
import { folderViewOf } from '@/lib/workspaceChip'

const languages = useI18N().state
const remote = useRendersWorkstation()
const errors = useErrors()
const sessions = useSessions()
const agentMode = useAgentMode()
const agentTasks = useAgentTasks()
const demoMode = useDemoMode()
const refusal = ref<MountedFolderRefusal>()
const starredNote = ref('')

const sessionId = computed(() => sessions.openSessionId)
const list = computed(() => sessions.openSession?.folderList)
const busy = computed(() => sessions.openTurn !== null)
const demo = computed(() => demoMode.enabled)

/** Why the star cannot move while the active Agent works in its own folder; empty otherwise. */
const agentWorkspace = computed(() => {
  const agent = agentTasks.activeAgent
  if (demo.value || !agent?.settingsTemplate.folderOverrides?.workspace) return ''
  return fillTemplate(languages.SESSION_FOLDER_MAKE_WORKSPACE_AGENT, { agent: agent.name })
})

const view = computed(() =>
  folderViewOf({
    folders: (list.value?.folders ?? []).map((folder) => ({
      folder,
      name: folderBaseName(folder.hostPath) || folder.hostPath,
      workspace: folder.id === list.value?.workspaceId,
      writable: isWritable(folder),
    })),
    harness: agentMode.harness,
    locked: agentMode.harnessLocked,
    surface: 'settings',
  }),
)

const hermes = computed(() => agentMode.harness === 'hermes')

const refusalText = computed(() => mountedFolderRefusalText(refusal.value, languages))

const missing = computed(() => sessions.openMissingWorkspace)
const missingText = computed(() =>
  missing.value
    ? languages.SESSION_WORKSPACE_MISSING_TEXT.replace('{folder}', missing.value.name).replace(
        '{path}',
        missing.value.hostPath,
      )
    : '',
)

async function locate(): Promise<void> {
  const id = sessionId.value
  refusal.value = undefined
  if (!id) return
  const located = await sessions.locateWorkspace(id)
  if (located !== 'located' && located !== 'cancelled') refusal.value = located
}

function startNew(): void {
  const id = sessionId.value
  if (id) void sessions.startNewWorkspace(id)
}

function removeLabel(name: string): string {
  return languages.AGENT_SETTINGS_MOUNTED_FOLDER_REMOVE_NAMED.replace('{folder}', name)
}

function allowChangesLabel(name: string): string {
  return languages.AGENT_SETTINGS_MOUNTED_FOLDER_ALLOW_CHANGES_NAMED.replace('{folder}', name)
}

async function add(): Promise<void> {
  const id = sessionId.value
  if (!id) return
  refusal.value = undefined
  try {
    const hostPath = await pickWorkstationFolder()
    if (hostPath) refusal.value = await sessions.addFolder(id, hostPath)
  } catch (error) {
    errors.report(error, {
      code: 'session-folders/add-failed',
      category: 'unknown',
      surface: 'toast',
      userMessage: languages.AGENT_SETTINGS_MOUNTED_FOLDER_ADD_FAILED,
    })
  }
}

async function choose(): Promise<void> {
  const id = sessionId.value
  if (!id) return
  refusal.value = undefined
  starredNote.value = ''
  try {
    const hostPath = await pickWorkstationFolder()
    if (!hostPath) return
    const listed = () =>
      list.value?.folders.find((folder) => sameHostPath(folder.hostPath, hostPath))
    if (!listed()) refusal.value = await sessions.addFolder(id, hostPath)
    const folder = listed()
    if (!refusal.value && folder) await sessions.starFolder(id, folder.id)
  } catch (error) {
    errors.report(error, {
      code: 'session-folders/choose-failed',
      category: 'unknown',
      surface: 'toast',
      userMessage: languages.AGENT_SETTINGS_MOUNTED_FOLDER_ADD_FAILED,
    })
  }
}

function setWritable(folderId: string, writable: boolean): void {
  const id = sessionId.value
  if (id) void sessions.setFolderAccess(id, folderId, writable ? 'read-write' : 'read-only')
}

function remove(folderId: string): void {
  const id = sessionId.value
  refusal.value = undefined
  if (id) void sessions.removeFolder(id, folderId)
}

function openLabel(name: string): string {
  return languages.SESSION_FOLDER_OPEN_NAMED.replace('{folder}', name)
}

function open(folderId: string): void {
  const id = sessionId.value
  if (id) void sessions.openFolder(id, folderId)
}

function makeWorkspaceLabel(name: string): string {
  return languages.SESSION_FOLDER_MAKE_WORKSPACE_NAMED.replace('{folder}', name)
}

async function star(folderId: string, name: string): Promise<void> {
  const id = sessionId.value
  refusal.value = undefined
  starredNote.value = ''
  if (!id) return
  const starred = await sessions.starFolder(id, folderId)
  if (starred?.madeReadWrite) {
    starredNote.value = languages.SESSION_FOLDER_STARRED_READ_WRITE.replace('{folder}', name)
  }
}
</script>
