<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowDownTrayIcon, PlusIcon } from '@heroicons/vue/24/outline'
import { useAgentTasks, type LibraryAgent } from '@/assets/js/store/agentTasks'
import { useAgentMode } from '@/assets/js/store/agentMode'
import { useI18N } from '@/assets/js/store/i18n'
import { useUIStore } from '@/assets/js/store/ui'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import AgentLibraryRowMenu from '@/components/agentLibrary/AgentLibraryRowMenu.vue'
import { fillTemplate } from '@/lib/fillTemplate'
import { useAgentLibraryEntry } from '@/lib/useAgentLibraryEntry'
import type { AgentShare } from '@/types/agentShare'

defineProps<{ selectedId?: string; agents?: LibraryAgent[] }>()

const agentTasks = useAgentTasks()
const agentMode = useAgentMode()
const i18n = useI18N().state
const ui = useUIStore()
const { newAgent } = useAgentLibraryEntry()

const importInput = ref<HTMLInputElement>()
const pendingImport = ref<AgentShare | null>(null)
const importDialogOpen = ref(false)
const importing = ref(false)

/** Says when the Agent's model is missing here, so the recipient knows a download comes first. */
const importModelNote = computed(() => {
  const share = pendingImport.value
  if (!share) return undefined
  const problem = agentMode
    .problemsOf(share.settingsTemplate)
    .find((entry) => entry.field === 'model')
  return problem
    ? fillTemplate(i18n.AGENT_LIBRARY_IMPORT_CONFIRM_MODEL, { model: problem.value })
    : undefined
})

function pickImport(): void {
  importInput.value?.click()
}

async function onImportPicked(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const share = await agentTasks.importAgentFile(file)
  if (share) {
    pendingImport.value = share
    importDialogOpen.value = true
  }
}

async function importPending(): Promise<void> {
  const share = pendingImport.value
  if (!share || importing.value) return
  importing.value = true
  try {
    const result = await agentTasks.importAgentShare(share)
    // Like New Agent: openAgentLibrary clears any Session filter, so the imported
    // Agent is selected where a selectLibraryAgent would have kept it hidden.
    if (result.ok) ui.openAgentLibrary({ agentId: result.task.id })
  } finally {
    importing.value = false
    pendingImport.value = null
  }
}
</script>

<template>
  <nav
    class="flex w-64 shrink-0 flex-col gap-3 border-r border-border p-3"
    :aria-label="i18n.AGENT_LIBRARY_LIST"
  >
    <div class="flex gap-2">
      <Button variant="secondary" size="sm" @click="newAgent">
        <PlusIcon class="size-4" />
        {{ i18n.AGENT_LIBRARY_NEW_AGENT }}
      </Button>
      <Button variant="secondary" size="sm" :disabled="importing" @click="pickImport">
        <ArrowDownTrayIcon class="size-4" />
        {{ i18n.AGENT_LIBRARY_IMPORT }}
      </Button>
      <input
        ref="importInput"
        type="file"
        accept="application/json,.json"
        class="hidden"
        tabindex="-1"
        aria-hidden="true"
        @change="onImportPicked"
      />
    </div>
    <!-- AlertDialogAction closes the dialog before its @click runs; only the open
         flag, never the pending share, may absorb that close. -->
    <AlertDialog v-if="pendingImport" v-model:open="importDialogOpen">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{{
            fillTemplate(i18n.AGENT_LIBRARY_IMPORT_CONFIRM_TITLE, {
              name: pendingImport.name,
            })
          }}</AlertDialogTitle>
          <AlertDialogDescription>
            {{ i18n.AGENT_LIBRARY_IMPORT_CONFIRM_BODY }}
            <span v-if="pendingImport.startableFromChannel">
              {{ i18n.AGENT_LIBRARY_IMPORT_CONFIRM_CHANNEL }}
            </span>
            <span v-if="pendingImport.settingsTemplate.backend === 'cloud'">
              {{ i18n.AGENT_LIBRARY_IMPORT_CONFIRM_CLOUD }}
            </span>
            <span v-if="importModelNote">{{ importModelNote }}</span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel :disabled="importing" @click="pendingImport = null">
            {{ i18n.AGENT_AGENTS_CANCEL }}
          </AlertDialogCancel>
          <AlertDialogAction :disabled="importing" @click="importPending">
            {{ i18n.AGENT_LIBRARY_IMPORT_CONFIRM_OK }}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <ul class="flex min-h-0 flex-col gap-1 overflow-y-auto">
      <li
        v-for="agent in agents ?? agentTasks.libraryAgents"
        :key="agent.id"
        class="flex items-center gap-1 rounded-md pr-1 hover:bg-muted"
        :class="agent.id === selectedId ? 'bg-muted' : undefined"
      >
        <button
          type="button"
          class="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-sm"
          :class="agent.id === selectedId ? 'font-medium' : 'text-muted-foreground'"
          :aria-current="agent.id === selectedId ? 'true' : undefined"
          @click="ui.selectLibraryAgent(agent.id)"
        >
          <img
            v-if="agent.image"
            :src="agent.image"
            alt=""
            class="size-6 flex-none rounded object-cover"
          />
          <span v-else class="size-6 flex-none rounded bg-muted" aria-hidden="true" />
          <span class="min-w-0 flex-1 truncate">
            {{ agent.name.trim() || i18n.AGENT_LIBRARY_UNNAMED }}
          </span>
          <span
            v-if="agent.hasDraft"
            class="flex-none rounded bg-warning/15 px-1.5 text-[10px] font-medium uppercase text-warning"
          >
            {{ i18n.AGENT_LIBRARY_DRAFT }}
          </span>
        </button>
        <AgentLibraryRowMenu :agent :selected="agent.id === selectedId" />
      </li>
    </ul>
  </nav>
</template>
