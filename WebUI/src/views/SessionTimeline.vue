<template>
  <ScrollToBottomButton v-if="showScrollButton" @click="scrollToBottom()" />
  <div
    id="chatPanel"
    ref="panel"
    class="flex-1 overflow-y-auto overflow-x-hidden px-4 py-6 flex flex-col relative"
  >
    <!-- Game Agent works on one game at a time, and what to do with that game
         belongs next to it, reachable once the timeline has scrolled past it. -->
    <div v-if="showsGameBar" class="sticky top-0 z-5 flex justify-end pl-32 pr-32">
      <GameBar />
    </div>
    <template v-if="items.length === 0">
      <AgentEmptyState v-if="inAgentMode && !agentMode.processing" />
      <div v-else class="flex-1 flex items-center justify-center text-muted-foreground text-center">
        {{ languages.SESSION_TIMELINE_EMPTY }}
      </div>
    </template>
    <div v-else class="w-full flex flex-col gap-6">
      <SessionTurnBlock
        v-for="item in items"
        :key="item.id"
        :item="item"
        @resend="agentMode.resendNotRun()"
      />
      <ChannelQueuedBubbles :session-ref="sessions.openSessionId" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useActivities } from '@/assets/js/store/activities'
import type { Activity } from '@/assets/js/activities/types'
import { useAgentMode } from '@/assets/js/store/agentMode'
import { useAgentTasks } from '@/assets/js/store/agentTasks'
import { useArtifactRuns } from '@/assets/js/store/artifactRuns'
import { useI18N } from '@/assets/js/store/i18n'
import { useMediaAgentRuns } from '@/assets/js/store/mediaAgentRuns'
import { useMessageHiding } from '@/assets/js/store/messageHiding'
import { usePromptStore } from '@/assets/js/store/promptArea'
import { useSessionAudio } from '@/assets/js/store/sessionAudio'
import { useSessions } from '@/assets/js/store/sessions'
import AgentEmptyState from '@/components/AgentEmptyState.vue'
import ChannelQueuedBubbles from '@/components/ChannelQueuedBubbles.vue'
import GameBar from '@/components/GameBar.vue'
import ScrollToBottomButton from '@/components/ScrollToBottomButton.vue'
import SessionTurnBlock from '@/components/SessionTurnBlock.vue'
import {
  liveStopping,
  sessionTimelineItems,
  visibleLiveMessages,
  withoutMessageHiding,
} from '@/lib/sessionTimeline'
import type { LiveActivity, MediaStepStatus } from '@/lib/turnTypes'
import { useStickToBottom } from '@/lib/useStickToBottom'

/**
 * The main area for a Session in every mode: each turn of its timeline, settled or
 * still running, drawn the same way whichever preset is active.
 */
const sessions = useSessions()
const agentMode = useAgentMode()
const agentTasks = useAgentTasks()
const sessionAudio = useSessionAudio()
const messageHiding = useMessageHiding()
const promptStore = usePromptStore()
const activities = useActivities()
const artifactRuns = useArtifactRuns()
const mediaRuns = useMediaAgentRuns()
const languages = useI18N().state
const panel = ref<HTMLElement | null>(null)

const agentLive = computed(() => {
  if (!sessions.openSessionId) return []
  const hidden = sessions.openHiddenIds
  return agentMode.liveTurnsIn(sessions.openSessionId).map((turn) => ({
    ...turn,
    messages: visibleLiveMessages(turn.messages, hidden),
    activity: liveActivity(activities.chatActivity(turn.tag.harnessSessionId, ['generation'])),
  }))
})

function liveActivity(activity: Activity | null): LiveActivity | null {
  return (
    activity && {
      label: activity.label,
      ...(activity.progress !== undefined ? { progress: activity.progress } : {}),
      ...(activity.category === 'browsing' ? { browsing: true } : {}),
    }
  )
}

const stopping = computed(() => {
  const turn = sessions.openTurn
  return liveStopping(turn, turn ? sessions.stoppingTurns[turn.turnId] : undefined)
})

const mediaSteps = computed(() =>
  Object.fromEntries(
    mediaRuns.runs.flatMap((run) => {
      const step = run.steps.findLast((candidate) => candidate.state === 'running')
      if (!step) return []
      const status: MediaStepStatus = {
        label: step.label,
        ...(step.progress !== undefined ? { progress: step.progress } : {}),
      }
      return [[run.id, status]]
    }),
  ),
)

/** Hiding a trailing turn leaves the visible end short of the file's: destructive actions belong to the true end. */
const atTrueEnd = computed(() => {
  const visible = sessions.openVisibleTimeline.at(-1) as { id?: string } | undefined
  const full = sessions.openTimeline.at(-1) as { id?: string } | undefined
  return visible?.id === full?.id
})

const items = computed(() => {
  const built = sessionTimelineItems(
    sessions.openVisibleTimeline,
    {
      ...stopping.value,
      now: sessions.stoppingNow,
      agents: agentLive.value,
      agentRunsInFlight: agentTasks.firstTurnsInFlight,
      media: sessions.openSessionId ? sessions.pendingTurns[sessions.openSessionId] : null,
      mediaSteps: mediaSteps.value,
      audio: sessionAudio.pendingTurn,
      artifactRuns: artifactRuns.state,
    },
    { deletedUrls: sessions.openDeletedFiles },
    atTrueEnd.value,
    sessions.openOverviewUpdates,
  )
  // Hiding is off: no Hide button, and no trace that it exists at all.
  // Already hidden messages stay hidden — that is the Session file's doing.
  return messageHiding.enabled ? built : withoutMessageHiding(built)
})

const inAgentMode = computed(() => promptStore.getCurrentMode() === 'agent')
const showsGameBar = computed(() => inAgentMode.value && agentMode.agentWorkspaceKind === 'games')

const { showScrollButton, scrollToBottom } = useStickToBottom(panel)

watch(
  () => sessions.openSessionId,
  () => nextTick(() => scrollToBottom(false)),
)

onMounted(() => scrollToBottom(false))

defineExpose({ scrollToBottom })
</script>
