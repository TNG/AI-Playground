<template>
  <Dialog v-model:open="open">
    <DialogContent class="max-w-lg max-h-[90vh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>{{ title }}</DialogTitle>
        <DialogDescription>{{ i18n.AGENT_TASK_SCHEDULE_DESCRIPTION }}</DialogDescription>
      </DialogHeader>
      <form class="flex min-w-0 flex-col gap-4" @submit.prevent="save">
        <div v-if="agents" class="flex flex-col gap-1.5">
          <Label for="task-schedule-agent">{{ i18n.SESSION_SCHEDULES_AGENT }}</Label>
          <select
            id="task-schedule-agent"
            v-model="pickedAgent"
            required
            class="h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 py-1 text-sm text-foreground shadow-sm focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring"
          >
            <option value="" disabled>{{ i18n.SESSION_SCHEDULES_PICK_AGENT }}</option>
            <option v-for="agent in agents" :key="agent.id" :value="agent.id">
              {{ agent.name }}
            </option>
          </select>
        </div>
        <div v-if="sessions" class="flex flex-col gap-1.5">
          <fieldset v-if="canChooseWhere" class="flex flex-col gap-1.5">
            <legend class="text-sm font-medium text-foreground mb-1.5">
              {{ i18n.AGENT_LIBRARY_SCHEDULE_WHERE }}
            </legend>
            <RadioGroup
              v-model="where"
              :aria-label="i18n.AGENT_LIBRARY_SCHEDULE_WHERE"
              class="flex flex-col gap-1.5"
            >
              <div class="flex items-center gap-2">
                <RadioGroupItem
                  id="task-schedule-where-existing"
                  value="existing"
                  :disabled="sessions.length === 0"
                />
                <Label for="task-schedule-where-existing" class="cursor-pointer font-normal">
                  {{ i18n.AGENT_LIBRARY_SCHEDULE_WHERE_EXISTING }}
                </Label>
              </div>
              <div class="flex items-center gap-2">
                <RadioGroupItem id="task-schedule-where-first-run" value="first-run" />
                <Label for="task-schedule-where-first-run" class="cursor-pointer font-normal">
                  {{ i18n.AGENT_LIBRARY_SCHEDULE_NEW_ON_FIRST_RUN }}
                </Label>
              </div>
              <div class="flex items-center gap-2">
                <RadioGroupItem id="task-schedule-where-every-run" value="every-run" />
                <Label for="task-schedule-where-every-run" class="cursor-pointer font-normal">
                  {{ i18n.AGENT_LIBRARY_SCHEDULE_NEW_EVERY_RUN }}
                </Label>
              </div>
            </RadioGroup>
          </fieldset>
          <template v-if="showsSessionPicker">
            <Label for="task-schedule-session">{{ i18n.AGENT_LIBRARY_SCHEDULE_SESSION }}</Label>
            <select
              id="task-schedule-session"
              v-model="pickedSession"
              class="h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 py-1 text-sm text-foreground shadow-sm focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring"
            >
              <option value="" disabled>{{ i18n.AGENT_LIBRARY_SCHEDULE_PICK_SESSION }}</option>
              <option v-for="session in sessions" :key="session.id" :value="session.id">
                {{ session.title || i18n.SESSIONS_UNTITLED }}
              </option>
            </select>
          </template>
          <p v-if="hint" class="text-xs text-muted-foreground">{{ hint }}</p>
        </div>
        <div v-if="runsInLabel" class="flex flex-col gap-1">
          <span class="text-sm font-medium text-foreground">{{ runsInLabel }}</span>
          <span class="text-xs text-muted-foreground">
            {{ i18n.AGENT_LIBRARY_SCHEDULE_RUNS_IN_HINT }}
          </span>
        </div>
        <div class="flex items-center gap-3">
          <Switch id="task-schedule-active" v-model="active" />
          <Label for="task-schedule-active">{{ i18n.AGENT_TASK_SCHEDULE_ACTIVE }}</Label>
        </div>
        <div class="grid grid-cols-2 gap-3">
          <fieldset class="flex min-w-0 flex-col gap-1.5">
            <legend class="text-sm font-medium leading-none text-foreground mb-1.5">
              {{ i18n.AGENT_TASK_SCHEDULE_EVERY }}
            </legend>
            <div class="flex min-w-0 gap-2">
              <Input
                v-model="every"
                type="number"
                min="1"
                step="1"
                class="w-20"
                :aria-label="i18n.AGENT_TASK_SCHEDULE_COUNT"
                :aria-invalid="everyError ? 'true' : undefined"
                :aria-describedby="everyError ? 'task-schedule-every-error' : undefined"
              />
              <select
                v-model="unit"
                :aria-label="i18n.AGENT_TASK_SCHEDULE_UNIT"
                class="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 py-1 text-sm text-foreground shadow-sm focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring"
              >
                <option v-for="option in unitOptions" :key="option.value" :value="option.value">
                  {{ option.label }}
                </option>
              </select>
            </div>
            <p v-if="everyError" id="task-schedule-every-error" class="text-xs text-destructive">
              {{ everyError }}
            </p>
          </fieldset>
          <fieldset class="flex min-w-0 flex-col gap-1.5">
            <legend class="text-sm font-medium leading-none text-foreground mb-1.5">
              {{ i18n.AGENT_TASK_SCHEDULE_STARTING }}
            </legend>
            <Input
              id="task-schedule-start"
              v-model="start"
              type="datetime-local"
              class="min-w-0"
              :aria-label="i18n.AGENT_TASK_SCHEDULE_STARTING"
              :aria-invalid="problem === 'missing-start' ? 'true' : undefined"
              :aria-describedby="
                problem === 'missing-start' ? 'task-schedule-start-error' : undefined
              "
              @update:model-value="startTouched = true"
            />
            <p
              v-if="problem === 'missing-start'"
              id="task-schedule-start-error"
              class="text-xs text-destructive"
            >
              {{ i18n.AGENT_TASK_SCHEDULE_ERROR_START }}
            </p>
          </fieldset>
        </div>
        <p role="status" class="text-sm text-muted-foreground">{{ preview }}</p>
        <p class="text-sm text-muted-foreground">
          {{ i18n.AGENT_TASK_SCHEDULE_ONLY_WHILE_OPEN }}
        </p>
        <template v-if="active && task">
          <p class="text-sm text-muted-foreground">
            {{ i18n.AGENT_TASK_SCHEDULE_PAUSES_FOR_MODELS }}
          </p>
          <TaskModelWarnings :state="modelWarnings" />
        </template>
        <DialogFooter class="gap-2">
          <Button
            v-if="hasSchedule"
            type="button"
            variant="destructive"
            class="sm:mr-auto"
            :disabled="busy"
            @click="remove"
          >
            {{ i18n.AGENT_TASK_SCHEDULE_REMOVE }}
          </Button>
          <Button type="button" variant="ghost" @click="open = false">
            {{ i18n.COM_CANCEL }}
          </Button>
          <Button
            type="submit"
            :disabled="problem !== null || busy || missingSession || missingAgent"
          >
            {{ i18n.AGENT_TASK_SCHEDULE_SAVE }}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  AGENT_TASK_SCHEDULE_UNITS,
  MIN_SCHEDULE_MINUTES,
  type AgentTask,
  type AgentTaskSchedule,
  type AgentTaskScheduleUnit,
} from '@/types/agentTaskIpc'
import { useAgentTasks, type AddScheduleResult } from '@/assets/js/store/agentTasks'
import { useI18N } from '@/assets/js/store/i18n'
import type { SessionSummary } from '@/types/sessionIpc'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Switch } from '@/components/ui/switch'
import TaskModelWarnings from '@/components/TaskModelWarnings.vue'
import { useTaskModelWarnings } from '@/assets/js/taskModelWarnings'
import { fillTemplate } from '@/lib/fillTemplate'
import {
  describeNextRun,
  nextSlotAfter,
  scheduleIntervalMs,
  scheduleProblem,
} from '@/lib/taskSchedule'

const props = defineProps<{
  taskId: string | null
  /** The Session whose Schedule this edits; unset while adding one to a picked Session. */
  sessionRef?: string
  /** When given, the user picks the Session to add a Schedule to from these. */
  sessions?: SessionSummary[]
  /** When given, the user picks the Agent to schedule in  from these. */
  agents?: Pick<AgentTask, 'id' | 'name'>[]
  /** Whether the picker also offers the new-Session choices; never in a Session's own tab. */
  allowNewSession?: boolean
  /** When editing, what the Schedule runs in, shown read-only (where it runs is fixed). */
  targetLabel?: string
}>()

const open = defineModel<boolean>('open', { required: true })

const agentTasks = useAgentTasks()
const i18nStore = useI18N()
const i18n = i18nStore.state

const pickedAgent = ref('')
const taskId = computed(() => (props.agents ? pickedAgent.value || null : props.taskId))
const task = computed(() => agentTasks.tasks.find((entry) => entry.id === taskId.value))
const title = computed(() =>
  props.agents && !task.value
    ? i18n.SESSION_SCHEDULES_ADD_TITLE
    : i18n.AGENT_TASKS_SCHEDULE.replace('{name}', task.value?.name ?? ''),
)
const hasSchedule = computed(
  () =>
    !props.sessions &&
    !props.agents &&
    props.taskId !== null &&
    !!props.sessionRef &&
    agentTasks.taskSchedule(props.taskId, props.sessionRef).schedule !== undefined,
)

const modelWarnings = useTaskModelWarnings(() => task.value?.settingsTemplate, {
  chatModelSteps: () => task.value?.steps,
})

const UNIT_KEYS = {
  minutes: 'AGENT_TASK_SCHEDULE_UNIT_MINUTES',
  hours: 'AGENT_TASK_SCHEDULE_UNIT_HOURS',
  days: 'AGENT_TASK_SCHEDULE_UNIT_DAYS',
  weeks: 'AGENT_TASK_SCHEDULE_UNIT_WEEKS',
} as const satisfies Record<AgentTaskScheduleUnit, string>

const unitOptions = computed(() =>
  AGENT_TASK_SCHEDULE_UNITS.map((value) => ({ value, label: i18n[UNIT_KEYS[value]] })),
)

const active = ref(true)
const every = ref<string | number>(1)
const unit = ref<AgentTaskScheduleUnit>('days')
const start = ref('')
// A new Schedule's start follows "now + one interval" until the user picks one.
const startTouched = ref(false)
const busy = ref(false)
const pickedSession = ref('')
/** Where the Schedule runs: an existing Session, a new one on first run, or one every run. */
const where = ref<'existing' | 'first-run' | 'every-run'>('existing')
const canChooseWhere = computed(() => !!props.sessions && props.allowNewSession === true)
const showsSessionPicker = computed(() => !canChooseWhere.value || where.value === 'existing')
const missingSession = computed(
  () => !!props.sessions && showsSessionPicker.value && !pickedSession.value,
)
const hint = computed(() => {
  if (!props.sessions) return ''
  if (canChooseWhere.value && where.value === 'first-run') {
    return i18n.AGENT_LIBRARY_SCHEDULE_HINT_FIRST_RUN
  }
  if (canChooseWhere.value && where.value === 'every-run') {
    return i18n.AGENT_LIBRARY_SCHEDULE_HINT_EVERY_RUN
  }
  return missingSession.value ? i18n.AGENT_LIBRARY_SCHEDULE_HINT_PICK_SESSION : ''
})
const runsInLabel = computed(() =>
  props.targetLabel
    ? fillTemplate(i18n.AGENT_LIBRARY_SCHEDULE_RUNS_IN, { session: props.targetLabel })
    : '',
)
const missingAgent = computed(() => !!props.agents && !pickedAgent.value)

watch(open, (isOpen) => {
  if (isOpen) reset()
})

function reset(): void {
  const existing =
    props.taskId && props.sessionRef && !props.sessions && !props.agents
      ? agentTasks.taskSchedule(props.taskId, props.sessionRef).schedule
      : undefined
  pickedSession.value = props.sessions?.length === 1 ? props.sessions[0].id : ''
  where.value = canChooseWhere.value && props.sessions?.length === 0 ? 'first-run' : 'existing'
  pickedAgent.value = props.agents?.length === 1 ? props.agents[0].id : ''
  active.value = existing?.enabled ?? true
  every.value = existing?.every ?? 1
  unit.value = existing?.unit ?? 'days'
  startTouched.value = existing !== undefined
  start.value = existing ? toLocalInput(existing.startAt) : defaultStart()
  busy.value = false
}

watch([every, unit], () => {
  if (!startTouched.value) start.value = defaultStart()
})

function defaultStart(): string {
  const count = Number(every.value)
  const interval = Number.isInteger(count) && count >= 1 ? count : 1
  return toLocalInput(Date.now() + scheduleIntervalMs(interval, unit.value))
}

function toLocalInput(at: number): string {
  const date = new Date(at)
  const pad = (value: number) => String(value).padStart(2, '0')
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  )
}

const schedule = computed<AgentTaskSchedule>(() => ({
  every: every.value === '' ? Number.NaN : Number(every.value),
  unit: unit.value,
  // A datetime-local value has no offset, so it parses as local time.
  startAt: start.value ? new Date(start.value).getTime() : Number.NaN,
  enabled: active.value,
}))

const problem = computed(() => scheduleProblem(schedule.value))

const everyError = computed(() => {
  if (problem.value === 'invalid-count') return i18n.AGENT_TASK_SCHEDULE_ERROR_EVERY
  if (problem.value === 'too-short') {
    return i18n.AGENT_TASK_SCHEDULE_ERROR_TOO_SHORT.replace(
      '{minutes}',
      String(MIN_SCHEDULE_MINUTES),
    )
  }
  return null
})

const preview = computed(() => {
  if (!active.value) return i18n.AGENT_TASKS_SCHEDULE_PAUSED
  if (problem.value) return ''
  const now = Date.now()
  const label = describeNextRun(nextSlotAfter(schedule.value, now), now, i18nStore.langName, {
    today: i18n.AGENT_TASKS_NEXT_RUN_TODAY,
    tomorrow: i18n.AGENT_TASKS_NEXT_RUN_TOMORROW,
  })
  return i18n.AGENT_TASKS_NEXT_RUN.replace('{time}', label)
})

function saveSchedule(id: string): Promise<AddScheduleResult | undefined> {
  if (props.sessions) {
    if (canChooseWhere.value && where.value === 'every-run') {
      return agentTasks.addNewSessionSchedule(id, schedule.value)
    }
    if (canChooseWhere.value && where.value === 'first-run') {
      return agentTasks.addScheduleToNewSession(id, schedule.value)
    }
    return agentTasks.addSchedule(id, pickedSession.value, schedule.value)
  }
  if (props.agents && props.sessionRef) {
    return agentTasks.addSchedule(id, props.sessionRef, schedule.value)
  }
  if (props.sessionRef) return agentTasks.setSchedule(id, schedule.value, props.sessionRef)
  return Promise.resolve(undefined)
}

async function save(): Promise<void> {
  const id = taskId.value
  if (!id || problem.value || busy.value || missingSession.value) return
  busy.value = true
  try {
    const result = await saveSchedule(id)
    if (result?.ok) open.value = false
  } finally {
    busy.value = false
  }
}

async function remove(): Promise<void> {
  if (!props.taskId || !props.sessionRef || busy.value) return
  busy.value = true
  try {
    if (await agentTasks.removeSchedule(props.taskId, props.sessionRef)) open.value = false
  } finally {
    busy.value = false
  }
}
</script>
