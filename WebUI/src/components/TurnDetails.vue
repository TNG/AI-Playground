<template>
  <Collapsible v-model:open="open" class="flex flex-col gap-2">
    <div class="flex min-w-0 items-center gap-3">
      <img
        :class="textInference.iconSizeClass"
        class="shrink-0"
        src="../assets/svg/ai-icon.svg"
        alt=""
      />
      <div class="flex min-w-0 flex-1 items-center gap-2">
        <p class="flex-none text-muted-foreground" :class="textInference.nameSizeClass">
          {{ languages.ANSWER_AI_NAME }}
        </p>
        <span class="text-xs text-muted-foreground" aria-hidden="true">·</span>
        <SessionTurnHint :hint="hint" />
        <template v-for="workflow in details.workflows ?? []" :key="workflow.preset">
          <span class="text-xs text-muted-foreground" aria-hidden="true">·</span>
          <SessionTurnHint
            :hint="{
              kind: 'workflow',
              icon: workflow.icon,
              preset: workflow.preset,
              ...(workflow.variant ? { detail: workflow.variant } : {}),
            }"
          />
        </template>
        <template v-if="turnDetailsShown(details)">
          <span class="text-xs text-muted-foreground" aria-hidden="true">·</span>
          <CollapsibleTrigger as-child>
            <TurnDetailsHeader :summary="details.summary" :live="details.live" :open="open" />
          </CollapsibleTrigger>
        </template>
        <button
          v-if="details.live?.kind === 'activity' && details.live.browsing && !rendersWorkstation"
          type="button"
          class="flex-none rounded border border-border px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          @click="toggleBrowserWindow"
        >
          {{
            webBrowser.isVisible
              ? languages.SESSION_TURN_HIDE_BROWSER
              : languages.SESSION_TURN_SHOW_BROWSER
          }}
        </button>
      </div>
    </div>
    <span role="status" aria-live="polite" class="sr-only">{{ stoppingAnnouncement }}</span>
    <!-- Inline, not computed: slot presence is not reactive, so a cached value hides a new card. -->
    <div
      v-if="open || !!$slots.status || (!!details.errorLine && !details.live)"
      class="flex items-start gap-3"
    >
      <span :class="textInference.iconSizeClass" class="shrink-0" aria-hidden="true" />
      <div class="flex min-w-0 flex-1 flex-col gap-2">
        <div
          v-if="details.errorLine && !details.live && !open"
          class="whitespace-pre-wrap wrap-break-word text-sm text-destructive"
        >
          {{ details.errorLine }}
        </div>
        <slot name="status" />
        <CollapsibleContent>
          <div class="flex flex-col gap-3 border-l-2 border-border pl-4">
            <slot />
            <p
              v-if="details.error"
              class="text-sm text-destructive whitespace-pre-wrap wrap-break-word"
            >
              {{ details.error }}
            </p>
          </div>
        </CollapsibleContent>
      </div>
    </div>
  </Collapsible>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18N } from '@/assets/js/store/i18n'
import { useTextInference } from '@/assets/js/store/textInference'
import { useWebBrowser } from '@/assets/js/store/webBrowser'
import SessionTurnHint from '@/components/SessionTurnHint.vue'
import TurnDetailsHeader from '@/components/TurnDetailsHeader.vue'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useRendersWorkstation } from '@/lib/thinClient'
import { turnDetailsShown } from '@/lib/turnText'
import type { TurnDetails, TurnHint } from '@/lib/turnTypes'

const props = defineProps<{ details: TurnDetails; hint: TurnHint }>()

const textInference = useTextInference()
const webBrowser = useWebBrowser()
// The agent browses in the workstation's hidden window; this device's would be empty.
const rendersWorkstation = useRendersWorkstation()
const languages = useI18N().state
const open = ref(false)

const stoppingAnnouncement = computed(() => {
  const live = props.details.live
  if (live?.kind !== 'stopping') return undefined
  return live.stillStopping
    ? languages.SESSION_TURN_STILL_STOPPING
    : languages.SESSION_TURN_STOPPING
})

function toggleBrowserWindow() {
  if (webBrowser.isVisible) void webBrowser.hide()
  else void webBrowser.show()
}
</script>
