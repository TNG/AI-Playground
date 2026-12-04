<script setup lang="ts">
// Schedules belong to the saved Agent, not its Draft: each change here is
// written at once.
import { computed, ref } from 'vue'
import { PencilSquareIcon, PlusIcon, TrashIcon } from '@heroicons/vue/24/outline'
import {
  useAgentTasks,
  type AgentScheduleEntry,
  type LibraryAgent,
} from '@/assets/js/store/agentTasks'
import { useI18N } from '@/assets/js/store/i18n'
import { useSessions } from '@/assets/js/store/sessions'
import AgentRowAction from '@/components/AgentRowAction.vue'
import TaskScheduleDialog from '@/components/TaskScheduleDialog.vue'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { TooltipProvider } from '@/components/ui/tooltip'
import { describeNextRun } from '@/lib/taskSchedule'
import { fillTemplate } from '@/lib/fillTemplate'
import type { AgentTaskScheduleUnit } from '@/types/agentTaskIpc'

const props = defineProps<{ agent: LibraryAgent; sessionRef?: string }>()

const agentTasks = useAgentTasks()
const sessionsStore = useSessions()
const i18nStore = useI18N()
const i18n = i18nStore.state

const UNIT_KEYS = {
  minutes: 'AGENT_TASK_SCHEDULE_UNIT_MINUTES',
  hours: 'AGENT_TASK_SCHEDULE_UNIT_HOURS',
  days: 'AGENT_TASK_SCHEDULE_UNIT_DAYS',
  weeks: 'AGENT_TASK_SCHEDULE_UNIT_WEEKS',
} as const satisfies Record<AgentTaskScheduleUnit, string>

const rows = computed(() => {
  const built = agentTasks
    .agentSchedules(props.agent.id)
    .filter((entry) => !props.sessionRef || entry.sessionRef === props.sessionRef)
    .map((entry) => {
      const title = sessionTitle(entry)
      const badge = sessionBadge(entry)
      const every = fillTemplate(i18n.AGENT_LIBRARY_SCHEDULE_EVERY, {
        count: entry.schedule.every,
        unit: i18n[UNIT_KEYS[entry.schedule.unit]],
      })
      // A synthetic Schedule's name repeats; its badge and interval name the row.
      return { entry, title, badge, every, label: badge ? `${title} (${badge}, ${every})` : title }
    })
  // Suffix rows whose name still repeats, so each row's actions have a distinct accessible name.
  const counts = new Map<string, number>()
  for (const row of built) counts.set(row.label, (counts.get(row.label) ?? 0) + 1)
  const seen = new Map<string, number>()
  return built.map(({ entry, title, badge, every, label }) => {
    let name = label
    if ((counts.get(label) ?? 1) > 1) {
      const n = (seen.get(label) ?? 0) + 1
      seen.set(label, n)
      name = `${label} (${n})`
    }
    const session = { session: name }
    return {
      entry,
      title,
      badge,
      every,
      status: statusOf(entry),
      activeLabel: fillTemplate(i18n.AGENT_LIBRARY_SCHEDULE_ACTIVE_LABEL, session),
      changeLabel: fillTemplate(i18n.AGENT_LIBRARY_SCHEDULE_CHANGE, session),
      removeLabel: fillTemplate(i18n.AGENT_LIBRARY_SCHEDULE_REMOVE, session),
    }
  })
})

const addable = computed(() =>
  agentTasks
    .schedulableSessions(props.agent.id)
    .filter((session) => !props.sessionRef || session.id === props.sessionRef),
)

const dialogOpen = ref(false)
const editing = ref<string | undefined>()
const adding = ref(false)

/** What the Schedule being edited runs in, shown read-only in the dialog. */
const editingTarget = computed(() => {
  const row = editing.value
    ? rows.value.find((entry) => entry.entry.sessionRef === editing.value)
    : undefined
  if (!row) return ''
  return row.badge ? `${row.title} (${row.badge})` : row.title
})

function sessionTitle(entry: AgentScheduleEntry): string {
  if (entry.createdSessionRef) {
    return sessionsStore.sessions[entry.createdSessionRef]?.title || i18n.SESSIONS_UNTITLED
  }
  if (entry.newSessionOnFirstRun || entry.newSessionEachRun) {
    return i18n.AGENT_LIBRARY_SCHEDULE_NEW_SESSION
  }
  return sessionsStore.sessions[entry.sessionRef]?.title || i18n.SESSIONS_UNTITLED
}

function sessionBadge(entry: AgentScheduleEntry): string {
  if (entry.createdSessionRef) return ''
  if (entry.newSessionOnFirstRun) return i18n.AGENT_LIBRARY_SCHEDULE_BADGE_FIRST_RUN
  if (entry.newSessionEachRun) return i18n.AGENT_LIBRARY_SCHEDULE_BADGE_EACH_RUN
  return ''
}

function statusOf({ schedule, nextRunAt }: AgentScheduleEntry): string {
  if (!schedule.enabled) return i18n.AGENT_TASKS_SCHEDULE_PAUSED
  if (nextRunAt === undefined) return ''
  const time = describeNextRun(nextRunAt, Date.now(), i18nStore.langName, {
    today: i18n.AGENT_TASKS_NEXT_RUN_TODAY,
    tomorrow: i18n.AGENT_TASKS_NEXT_RUN_TOMORROW,
  })
  return fillTemplate(i18n.AGENT_TASKS_NEXT_RUN, { time })
}

function setActive(entry: AgentScheduleEntry, enabled: boolean): void {
  void agentTasks.setSchedule(props.agent.id, { ...entry.schedule, enabled }, entry.sessionRef)
}

function change(sessionRef: string): void {
  editing.value = sessionRef
  adding.value = false
  dialogOpen.value = true
}

function add(): void {
  editing.value = undefined
  adding.value = true
  dialogOpen.value = true
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <p v-if="!agent.saved" class="text-sm text-muted-foreground">
      {{ i18n.AGENT_LIBRARY_SCHEDULES_SAVE_FIRST }}
    </p>
    <TooltipProvider v-else :delay-duration="200">
      <ul v-if="rows.length > 0" class="flex max-w-xl flex-col gap-1">
        <li
          v-for="row in rows"
          :key="row.entry.sessionRef"
          class="flex items-center gap-3 rounded-md bg-muted px-3 py-2"
        >
          <Switch
            :model-value="row.entry.schedule.enabled"
            :aria-label="row.activeLabel"
            @update:model-value="(enabled: boolean) => setActive(row.entry, enabled)"
          />
          <div class="flex min-w-0 flex-1 flex-col">
            <span class="flex min-w-0 items-center gap-2">
              <span class="truncate text-sm">{{ row.title }}</span>
              <span
                v-if="row.badge"
                class="shrink-0 rounded-full bg-background px-2 py-0.5 text-[10px] font-medium text-muted-foreground"
              >
                {{ row.badge }}
              </span>
            </span>
            <span class="truncate text-xs text-muted-foreground">
              {{ row.every }}<template v-if="row.status"> · {{ row.status }}</template>
            </span>
          </div>
          <AgentRowAction :label="row.changeLabel" @click="change(row.entry.sessionRef)">
            <PencilSquareIcon class="size-4" />
          </AgentRowAction>
          <AgentRowAction
            :label="row.removeLabel"
            @click="agentTasks.removeSchedule(agent.id, row.entry.sessionRef)"
          >
            <TrashIcon class="size-4" />
          </AgentRowAction>
        </li>
      </ul>
      <p v-else class="text-sm text-muted-foreground">{{ i18n.AGENT_LIBRARY_SCHEDULES_NONE }}</p>
      <div
        v-if="addable.length > 0 || rows.length === 0 || !sessionRef"
        class="flex items-center gap-3"
      >
        <Button
          variant="secondary"
          size="sm"
          :disabled="addable.length === 0 && !!sessionRef"
          @click="add"
        >
          <PlusIcon class="size-4" />
          {{ i18n.AGENT_LIBRARY_SCHEDULE_ADD }}
        </Button>
        <span v-if="addable.length === 0 && !!sessionRef" class="text-xs text-muted-foreground">
          {{ i18n.AGENT_LIBRARY_SCHEDULE_NO_SESSION }}
        </span>
      </div>
      <TaskScheduleDialog
        v-model:open="dialogOpen"
        :task-id="agent.id"
        :session-ref="editing"
        :sessions="adding ? addable : undefined"
        :allow-new-session="adding && !sessionRef"
        :target-label="editingTarget"
      />
    </TooltipProvider>
  </div>
</template>
