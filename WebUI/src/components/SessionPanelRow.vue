<template>
  <SessionRow
    :session
    :groups="sessions.groups"
    :active="session.id === sessions.openSessionId"
    :status="lifecycle.rowStatus(session.id)"
    :now
    :time-bucket
    :scheduled="schedulesEntry(session.id)"
    :create-group="(name) => sessions.createGroup(session.id, name)"
    :can-unhide="messageHiding.enabled && session.hiddenMessageIds.length > 0"
    @open="lifecycle.openSession(session.id)"
    @open-schedules="ui.openAgentLibrary({ sessionRef: session.id })"
    @rename="(title) => sessions.rename(session.id, title)"
    @pin="(pinned) => sessions.setPinned(session.id, pinned)"
    @move-to-group="(groupId) => sessions.moveToGroup(session.id, groupId)"
    @delete="lifecycle.removeSession(session.id)"
    @unhide-messages="sessions.unhideSessionMessages(session.id)"
    @new-session-with-settings="
      lifecycle.newSession({ groupId: session.groupId, settingsFrom: session.id })
    "
  />
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useAgentTasks } from '@/assets/js/store/agentTasks'
import { useMessageHiding } from '@/assets/js/store/messageHiding'
import { useProductMode } from '@/assets/js/store/productMode'
import { useSessions } from '@/assets/js/store/sessions'
import { useSessionLifecycle } from '@/assets/js/store/sessionLifecycle'
import { useUIStore } from '@/assets/js/store/ui'
import { agentMakerAvailable } from '@/lib/productModeFeatures'
import SessionRow from '@/components/SessionRow.vue'
import type { TimeLabelBucket } from '@/lib/sessionTimeLabel'
import type { SessionSummary } from '@/types/sessionIpc'

defineProps<{ session: SessionSummary; now: number; timeBucket: TimeLabelBucket }>()

const sessions = useSessions()
const messageHiding = useMessageHiding()
const agentTasks = useAgentTasks()
const lifecycle = useSessionLifecycle()
const ui = useUIStore()
const productMode = useProductMode()

// The schedules clock is the Agent Library's way in from a Session row; a
// reduced mode offers no library, so a leftover schedule opens nothing.
const schedulesAvailable = computed(() => agentMakerAvailable(productMode.productMode))

function schedulesEntry(sessionId: string) {
  return schedulesAvailable.value ? agentTasks.scheduledSessions.get(sessionId) : undefined
}
</script>
