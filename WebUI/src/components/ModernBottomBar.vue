<template>
  <div class="flex w-full items-center gap-2 px-3 pt-2 empty:hidden">
    <PromptAttachmentPreviews />
  </div>
  <div class="flex w-full items-center justify-between gap-2 px-2 pb-2">
    <div class="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto overflow-y-hidden">
      <DropdownMenu v-if="model.modeSwitch">
        <DropdownMenuTrigger as-child>
          <Button
            id="mode-dropdown"
            variant="secondary"
            class="gap-1"
            :aria-label="`${i18nState.PROMPT_BAR_MODE}: ${mapModeToLabel(shownMode)}`"
          >
            {{ mapModeToLabel(shownMode) }}
            <ChevronDownIcon class="size-4" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" class="z-[40010] min-w-40">
          <DropdownMenuRadioGroup
            :model-value="shownMode"
            @update:model-value="(mode) => pickMode(mode as ModeType)"
          >
            <DropdownMenuRadioItem v-for="mode in model.modes" :key="mode" :value="mode">
              {{ mapModeToLabel(mode) }}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <TooltipProvider v-if="sessionTabs.tabs.includes('inferencing')" :delay-duration="200">
        <Tooltip>
          <TooltipTrigger as-child>
            <Button
              variant="secondary"
              class="px-2"
              :aria-label="i18nState.PROMPT_BAR_OPEN_INFERENCING"
              @click="sessionTabs.select('inferencing')"
            >
              <Cog6ToothIcon class="size-5" aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top">{{ i18nState.PROMPT_BAR_OPEN_INFERENCING }}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
    <!-- relative: the recording meter (-top-11) hangs above this cluster; inside the scroller
         above, overflow-y-hidden would clip it away -->
    <div class="relative flex flex-none gap-2 empty:hidden">
      <PromptAttachButton
        v-if="showAttach"
        :accepted-file-types="acceptedFileTypes"
        :is-over-drop-zone="isOverDropZone"
        @attach="(e: Event) => emit('attach', e)"
      />
      <PromptCaptureButtons
        v-if="model.capture"
        :downloading="downloading"
        :stt-available="sttAvailable"
        :stt-unavailable-hint="sttUnavailableHint"
        @camera="emit('camera')"
        @record="emit('record')"
      />
    </div>
    <div class="flex flex-none gap-2">
      <PromptSendButtons
        :show-send="showSend"
        :ready-for-new-submit="readyForNewSubmit"
        :picked-agent-name="pickedAgentName"
        :agent-composer="agentComposer"
        :settings-blocked="settingsBlocked"
        :is-slash-command="isSlashCommand"
        :is-stopping="isStopping"
        @send="emit('send')"
        @run-agent="emit('runAgent')"
        @cancel="emit('cancel')"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { ChevronDownIcon, Cog6ToothIcon } from '@heroicons/vue/24/outline'
import { usePromptStore } from '@/assets/js/store/promptArea'
import { useSessionTabs } from '@/assets/js/store/sessionTabs'
import { useI18N } from '@/assets/js/store/i18n'
import Button from '@/components/ui/button/Button.vue'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import PromptAttachButton from '@/components/PromptAttachButton.vue'
import PromptAttachmentPreviews from '@/components/PromptAttachmentPreviews.vue'
import PromptCaptureButtons from '@/components/PromptCaptureButtons.vue'
import PromptSendButtons from '@/components/PromptSendButtons.vue'
import type { AgentComposerState } from '@/lib/agentComposer'
import { mapModeToLabel } from '@/lib/utils.ts'
import { buttonModeFor } from '@/lib/presetModes'
import { usePromptBarModel } from '@/lib/usePromptBarModel'
import { usePromptBarAgentPick } from '@/lib/usePromptBarAgentPick'

defineProps<{
  showAttach: boolean
  acceptedFileTypes: string
  isOverDropZone: boolean
  downloading: boolean
  sttAvailable: boolean
  sttUnavailableHint: string
  showSend: boolean
  readyForNewSubmit: boolean
  /** Set while an Agent is picked: ▶ runs it, Send follows up on its latest run. */
  pickedAgentName?: string
  agentComposer?: AgentComposerState
  settingsBlocked: boolean
  isSlashCommand: boolean
  isStopping: boolean
}>()

const emit = defineEmits<{
  (e: 'attach', event: Event): void
  (e: 'camera'): void
  (e: 'record'): void
  (e: 'send'): void
  (e: 'runAgent'): void
  (e: 'cancel'): void
}>()

const promptStore = usePromptStore()
const sessionTabs = useSessionTabs()
const i18nState = useI18N().state
const agentPick = usePromptBarAgentPick()

const model = usePromptBarModel()

const shownMode = computed(
  () => model.value.activeMode ?? buttonModeFor(promptStore.getCurrentMode()),
)

async function pickMode(mode: ModeType) {
  const presetName = model.value.modePicks[mode]
  if (!presetName || mode === model.value.activeMode) return
  await agentPick.pickPreset(presetName, { announce: false })
}
</script>
