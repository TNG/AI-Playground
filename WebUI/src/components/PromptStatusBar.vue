<template>
  <!-- min-h keeps the row the same height in every mode: the context widget and
       zoom controls (28px) are chat-only, so without it the row would collapse to
       the preset chip's height and sit closer to the prompt input. -->
  <div
    class="@container flex w-full flex-wrap items-center gap-x-2 gap-y-1 my-1 min-h-7 text-xs text-muted-foreground"
  >
    <div
      v-if="presetChip"
      role="status"
      :aria-label="`Active preset: ${presetChip.label}`"
      class="flex min-w-0 shrink-0 grow basis-48 items-center gap-2"
    >
      <TooltipProvider :delay-duration="0">
        <Tooltip v-if="backendChip">
          <!-- Tooltip and menu triggers can't share an element: reka anchors both to the
               nearest popper root, so the tooltip trigger wraps the whole menu instead. -->
          <TooltipTrigger v-if="canSwitchBackend" as-child>
            <span class="flex flex-none">
              <DropdownMenu>
                <DropdownMenuTrigger as-child>
                  <button
                    type="button"
                    :class="[chipClass, switchableChipClass]"
                    :aria-label="`Inference backend: ${backendChip.name}`"
                  >
                    <span
                      class="svg-icon h-3.5 w-3.5"
                      :class="backendChip.icon"
                      aria-hidden="true"
                    ></span>
                    <ChevronDownIcon class="size-3" aria-hidden="true" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="start" class="z-[40010] min-w-44">
                  <DropdownMenuLabel class="text-xs">
                    {{ languages.AGENT_SETTINGS_SELECT_BACKEND }}
                  </DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    :model-value="textInference.backend"
                    @update:model-value="(value) => pickBackend(value as string)"
                  >
                    <DropdownMenuRadioItem
                      v-for="item in backendItems"
                      :key="item.value"
                      :value="item.value"
                      class="gap-2"
                    >
                      <span
                        class="size-2 rounded-full flex-none"
                        :class="item.active ? 'bg-primary' : 'bg-muted-foreground'"
                        aria-hidden="true"
                      ></span>
                      <span>{{ item.label }}</span>
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          </TooltipTrigger>
          <TooltipTrigger v-else as-child>
            <button
              type="button"
              :class="chipClass"
              class="flex-none cursor-help"
              :aria-label="`Inference backend: ${backendChip.name}`"
            >
              <span
                class="svg-icon h-3.5 w-3.5"
                :class="backendChip.icon"
                aria-hidden="true"
              ></span>
            </button>
          </TooltipTrigger>
          <TooltipContent
            align="start"
            class="w-64 bg-card border border-border text-foreground p-3 z-[200]"
          >
            <p class="text-sm font-semibold">{{ backendChip.name }}</p>
            <p class="mt-1 text-xs text-muted-foreground">{{ backendChip.description }}</p>
          </TooltipContent>
        </Tooltip>
        <Tooltip v-if="deviceChip">
          <!-- Tooltip and menu triggers can't share an element (see the backend chip). -->
          <TooltipTrigger v-if="canSwitchDevice" as-child>
            <span class="flex min-w-0 max-w-48">
              <DropdownMenu>
                <DropdownMenuTrigger as-child>
                  <button
                    type="button"
                    :class="chipClass"
                    class="min-w-0 max-w-48 cursor-pointer hover:bg-muted hover:text-foreground"
                    :aria-label="`Inference device: ${deviceChip.name}`"
                  >
                    <span class="truncate">{{ deviceChip.label }}</span>
                    <ChevronDownIcon class="size-3 flex-none" aria-hidden="true" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="start" class="z-[40010] min-w-44">
                  <DropdownMenuLabel class="text-xs">
                    {{ languages.SETTINGS_INFERENCE_DEVICE }}
                  </DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    :model-value="deviceTarget?.current?.id"
                    @update:model-value="(value) => pickDevice(value as string)"
                  >
                    <DropdownMenuRadioItem
                      v-for="item in deviceItems"
                      :key="item.id"
                      :value="item.id"
                    >
                      <span class="truncate">{{ item.label }}</span>
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          </TooltipTrigger>
          <TooltipTrigger v-else as-child>
            <button
              type="button"
              :class="chipClass"
              class="min-w-0 max-w-48 cursor-help"
              :aria-label="`Inference device: ${deviceChip.name}`"
            >
              <span class="truncate">{{ deviceChip.label }}</span>
            </button>
          </TooltipTrigger>
          <TooltipContent
            align="start"
            class="w-64 bg-card border border-border text-foreground p-3 z-[200]"
          >
            <p class="text-sm font-semibold">{{ deviceChip.name }}</p>
            <p class="mt-1 text-xs text-muted-foreground">{{ deviceChip.categoryLabel }}</p>
            <p class="mt-1 text-xs text-muted-foreground">{{ languages.PROMPT_BAR_DEVICE_HINT }}</p>
          </TooltipContent>
        </Tooltip>
        <template v-if="modelChip">
          <div
            v-if="modelChip.source === 'chat' && currentModel"
            :class="chipClass"
            class="min-w-0"
          >
            <ModelCapabilities :model="currentModel" show-name :delay-duration="0">
              <template v-if="canSwitchInference" #trigger>
                <span class="flex min-w-0">
                  <ModelSelector side="top" align="start" content-class="z-[40010]">
                    <template #trigger>
                      <button
                        type="button"
                        class="flex min-w-0 items-center gap-1 cursor-pointer hover:text-foreground"
                      >
                        <span class="truncate">{{ modelChip.name }}</span>
                        <span v-if="isAssistantPreset" class="hidden @xl:flex">
                          <CapabilityIcons
                            :model="currentModel"
                            icon-size="size-3.5"
                            :delay-duration="0"
                          />
                        </span>
                        <ChevronDownIcon class="size-3 flex-none" aria-hidden="true" />
                      </button>
                    </template>
                  </ModelSelector>
                </span>
              </template>
              <template v-else #trigger>
                <button type="button" class="flex min-w-0 items-center gap-1 cursor-help">
                  <span class="truncate">{{ modelChip.name }}</span>
                  <span v-if="isAssistantPreset" class="hidden @xl:flex">
                    <CapabilityIcons
                      :model="currentModel"
                      icon-size="size-3.5"
                      :delay-duration="0"
                    />
                  </span>
                </button>
              </template>
            </ModelCapabilities>
            <!-- Fit of this model plus its context (llama.cpp), or none needed (Hybrid Cloud). -->
            <ModelVramFit
              v-if="nextSendFitTarget"
              :model="nextSendFitTarget"
              :context-size="agentTasks.nextSendInference.contextWindow"
              :delay-duration="0"
              icon-size="size-3.5"
            />
          </div>
          <Tooltip v-else>
            <TooltipTrigger as-child>
              <button type="button" :class="chipClass" class="min-w-0 cursor-help">
                <span class="truncate">{{ modelChip.name }}</span>
              </button>
            </TooltipTrigger>
            <TooltipContent
              align="start"
              class="w-72 bg-card border border-border text-foreground p-3 z-[200]"
            >
              <p class="text-sm font-semibold break-all">{{ modelChip.id }}</p>
            </TooltipContent>
          </Tooltip>
        </template>
        <Tooltip v-if="harnessChip">
          <TooltipTrigger v-if="canSwitchHarness" as-child>
            <span class="flex flex-none">
              <DropdownMenu>
                <DropdownMenuTrigger as-child>
                  <button
                    type="button"
                    :class="[chipClass, switchableChipClass]"
                    :aria-label="`${languages.AGENT_SETTINGS_HARNESS}: ${harnessChip.label}`"
                  >
                    <span class="svg-icon size-4" :class="harnessIcon" aria-hidden="true" />
                    <ChevronDownIcon class="size-3" aria-hidden="true" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="start" class="z-[40010] w-72">
                  <DropdownMenuLabel class="text-xs">
                    {{ languages.AGENT_SETTINGS_HARNESS }}
                  </DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    :model-value="harnessChip.harness"
                    @update:model-value="
                      (value) => harnessSwitch.switchHarness(value as AgentHarness)
                    "
                  >
                    <DropdownMenuRadioItem
                      v-for="option in harnessSwitch.options.value"
                      :key="option.value"
                      :value="option.value"
                      class="items-start gap-2"
                    >
                      <span
                        class="svg-icon size-4 flex-none mt-0.5"
                        :class="HARNESS_ICON[option.value]"
                        aria-hidden="true"
                      />
                      <span class="flex flex-col">
                        <span class="text-foreground">{{ option.label }}</span>
                        <span class="text-xs text-muted-foreground">{{ option.hint }}</span>
                      </span>
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          </TooltipTrigger>
          <TooltipTrigger v-else as-child>
            <button
              type="button"
              :class="chipClass"
              class="flex-none cursor-help"
              :aria-label="`${languages.AGENT_SETTINGS_HARNESS}: ${harnessChip.label}`"
            >
              <span class="svg-icon size-4" :class="harnessIcon" aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent
            align="start"
            class="w-64 bg-card border border-border text-foreground p-3 z-[200]"
          >
            <p class="flex items-center gap-1.5 text-sm font-semibold">
              <span class="svg-icon size-5 flex-none" :class="harnessIcon" aria-hidden="true" />
              {{ harnessChip.label }}
            </p>
            <p class="mt-1 text-xs text-muted-foreground">{{ harnessChip.description }}</p>
            <p
              v-if="harnessSwitch.supported.value && agentMode.harnessLocked"
              class="mt-1 flex items-start gap-1.5 text-xs text-muted-foreground"
            >
              <LockClosedIcon class="mt-px size-3.5 flex-none" aria-hidden="true" />
              {{ languages.AGENT_SETTINGS_HARNESS_LOCKED }}
            </p>
          </TooltipContent>
        </Tooltip>
        <DropdownMenu v-if="bar.presetChip === 'dropdown'">
          <DropdownMenuTrigger as-child>
            <button
              id="preset-dropdown"
              type="button"
              :class="presetChipClass"
              :aria-label="`${presetChip.agentId ? languages.PROMPT_BAR_AGENT : languages.PROMPT_BAR_PRESET}: ${presetChip.label}`"
            >
              <img
                v-if="presetChip.image"
                :src="presetChip.image"
                alt=""
                class="size-4 rounded object-cover flex-none"
              />
              <span class="text-foreground font-medium truncate">{{ presetChip.label }}</span>
              <ChevronDownIcon class="size-3.5 flex-none" aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="top"
            align="start"
            class="z-[40010] min-w-48 flex flex-col max-h-[var(--reka-dropdown-menu-content-available-height)]"
          >
            <DropdownMenuGroup
              v-for="group in listing?.groups ?? []"
              :key="group.kind"
              :aria-label="group.kind === 'agent' ? languages.MODE_AGENT : undefined"
              class="flex min-h-0 flex-col"
            >
              <DropdownMenuSeparator v-if="group.kind !== 'main'" />
              <DropdownMenuLabel v-if="groupHeading(group.kind)" class="text-xs">{{
                groupHeading(group.kind)
              }}</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                v-if="group.presets.length > 0"
                :model-value="pickedPresetName ?? ''"
                @update:model-value="(name) => pickPreset(name as string)"
              >
                <TooltipProvider :delay-duration="200">
                  <Tooltip v-for="preset in group.presets" :key="preset.name">
                    <TooltipTrigger as-child>
                      <!-- Gated items stay focusable rather than `disabled`, which would also
                       swallow the hover that shows their reason. -->
                      <DropdownMenuRadioItem
                        :value="preset.name"
                        :aria-disabled="!preset.enabled"
                        :data-aipg-preset-name="preset.name"
                        class="gap-2"
                        :class="{ 'opacity-50': !preset.enabled }"
                        @select="(event: Event) => !preset.enabled && event.preventDefault()"
                      >
                        <img
                          v-if="preset.image"
                          :src="preset.image"
                          alt=""
                          class="size-6 rounded object-cover flex-none"
                          :class="{ grayscale: !preset.enabled }"
                        />
                        <span class="truncate">{{ preset.label }}</span>
                      </DropdownMenuRadioItem>
                    </TooltipTrigger>
                    <TooltipContent side="right" class="z-[40011] max-w-[260px]">
                      <p class="font-semibold">{{ preset.label }}</p>
                      <p v-if="preset.description" class="mt-1 text-primary-foreground/80">
                        {{ preset.description }}
                      </p>
                      <p v-if="preset.reason" class="mt-1 text-warning text-xs">
                        {{ languages[preset.reason] }}
                      </p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </DropdownMenuRadioGroup>
              <DropdownMenuRadioGroup
                v-if="group.agents.length > 0"
                :model-value="pickedAgentId ?? ''"
                :aria-label="languages.AGENT_LIBRARY_LIST"
                class="min-h-0 overflow-y-auto"
                @update:model-value="(id) => pickAgent(id as string)"
              >
                <TooltipProvider :delay-duration="200">
                  <Tooltip v-for="agent in group.agents" :key="agent.id">
                    <TooltipTrigger as-child>
                      <DropdownMenuRadioItem :value="agent.id" class="gap-2">
                        <img
                          v-if="agent.image"
                          :src="agent.image"
                          alt=""
                          class="size-6 rounded object-cover flex-none"
                        />
                        <span class="truncate">{{ agent.name }}</span>
                      </DropdownMenuRadioItem>
                    </TooltipTrigger>
                    <TooltipContent
                      v-if="agent.description"
                      side="right"
                      class="z-[40011] max-w-[260px]"
                    >
                      <p class="font-semibold">{{ agent.name }}</p>
                      <p class="mt-1 text-primary-foreground/80">{{ agent.description }}</p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
            <AgentLibraryMenuItems v-if="listing?.manageAgents" />
          </DropdownMenuContent>
        </DropdownMenu>
        <Tooltip v-else>
          <TooltipTrigger as-child>
            <button type="button" :class="presetChipClass" class="cursor-help">
              <img
                v-if="presetChip.image"
                :src="presetChip.image"
                :alt="presetChip.label"
                class="size-4 rounded object-cover flex-none"
              />
              <span class="text-foreground font-medium truncate">{{ presetChip.label }}</span>
            </button>
          </TooltipTrigger>
          <TooltipContent
            align="start"
            class="w-64 bg-card border border-border text-foreground p-3 z-[200]"
          >
            <p class="text-sm font-semibold">{{ presetChip.label }}</p>
            <p v-if="presetChipDescription" class="mt-1 text-xs text-muted-foreground">
              {{ presetChipDescription }}
            </p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
    <WorkspaceChip />
    <div class="ml-auto flex flex-none items-center gap-2">
      <SessionReachabilityChip />
      <SessionIncludedInOverviewsChip v-if="overviewsAvailable(productMode.productMode)" />
      <!-- Live GPU / RAM, gated on the same Metrics checkbox as the chat footer. -->
      <TooltipProvider v-if="textInference.metricsEnabled && computeChip" :delay-duration="0">
        <Tooltip>
          <TooltipTrigger as-child>
            <button
              type="button"
              :class="chipClass"
              class="flex-none cursor-help"
              :aria-label="computeChip.ariaLabel"
            >
              <span class="tabular-nums">{{ computeChip.label }}</span>
            </button>
          </TooltipTrigger>
          <TooltipContent
            align="start"
            class="w-72 bg-card border border-border text-foreground p-3 z-[200]"
          >
            <p class="text-sm font-semibold">{{ languages.COMPUTE_METRICS_LABEL }}</p>
            <section
              v-for="section in computeChip.sections"
              :key="section.title"
              class="mt-2 first-of-type:mt-1.5"
            >
              <p class="text-xs font-medium text-foreground">{{ section.title }}</p>
              <dl class="mt-0.5 grid grid-cols-[auto_1fr] gap-x-4 text-xs">
                <template v-for="row in section.rows" :key="row.label">
                  <dt class="text-muted-foreground">{{ row.label }}</dt>
                  <dd class="text-right tabular-nums text-foreground">{{ row.value }}</dd>
                </template>
              </dl>
            </section>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <!-- Context usage. Outside the status element so the live region doesn't
           re-announce the token percentage on every stream tick. -->
      <Context
        v-if="isChatMode"
        trigger-size="xs"
        :used-tokens="contextUsedTokens"
        :max-tokens="contextMaxTokens"
        :max-context-size="textInference.maxContextSizeFromModel"
        :dynamic-context="textInference.contextSizeIsDynamic"
        :usage="contextUsage"
      />
      <!-- Same gauge in agent mode, fed by Pi's context report. -->
      <AgentTokenUsage v-if="isAgentMode" />
      <div v-if="chatAffordances" class="hidden flex-none gap-1 @lg:flex">
        <button
          @click="textInference.decreaseFontSize()"
          :disabled="textInference.isMinSize"
          class="p-1 text-muted-foreground hover:text-foreground disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
          title="Decrease font size"
        >
          <MagnifyingGlassMinusIcon class="size-5" />
        </button>
        <button
          @click="textInference.increaseFontSize()"
          :disabled="textInference.isMaxSize"
          class="p-1 text-muted-foreground hover:text-foreground disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
          title="Increase font size"
        >
          <MagnifyingGlassPlusIcon class="size-5" />
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import {
  ChevronDownIcon,
  LockClosedIcon,
  MagnifyingGlassPlusIcon,
  MagnifyingGlassMinusIcon,
} from '@heroicons/vue/24/outline'
import { usePromptStore } from '@/assets/js/store/promptArea'
import { useAgentMode } from '@/assets/js/store/agentMode'
import { useAgentTasks } from '@/assets/js/store/agentTasks'
import {
  useTextInference,
  textInferenceBackendDescription,
  backendToService,
  type LlmBackend,
} from '@/assets/js/store/textInference'
import { useCloudMode } from '@/assets/js/store/cloudMode'
import { useOpenAiCompatibleChat } from '@/assets/js/store/openAiCompatibleChat'
import { useImageGenerationPresets } from '@/assets/js/store/imageGenerationPresets.ts'
import { AUDIO_CATEGORY, usePresets, type ChatPreset } from '@/assets/js/store/presets'
import { useTextToSpeech } from '@/assets/js/store/textToSpeech'
import { useI18N } from '@/assets/js/store/i18n'
import { useComputeMetrics } from '@/assets/js/store/computeMetrics'
import { useAgentBackendItems } from '@/assets/js/agentBackendItems'
import { useHarnessSwitch } from '@/assets/js/harnessSwitch'
import { usePromptBarDevice } from '@/lib/usePromptBarDevice'
import { Context } from '@/components/ui/context'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import ModelCapabilities from '@/components/ModelCapabilities.vue'
import ModelSelector from '@/components/ModelSelector.vue'
import ModelVramFit from '@/components/ModelVramFit.vue'
import { vramFitTarget } from '@/lib/useLlamaCppVramFit'
import CapabilityIcons from '@/components/CapabilityIcons.vue'
import AgentTokenUsage from '@/components/AgentTokenUsage.vue'
import SessionReachabilityChip from '@/components/SessionReachabilityChip.vue'
import SessionIncludedInOverviewsChip from '@/components/SessionIncludedInOverviewsChip.vue'
import WorkspaceChip from '@/components/WorkspaceChip.vue'
import AgentLibraryMenuItems from '@/components/agentLibrary/AgentLibraryMenuItems.vue'
import { computeDetailSections, formatMib } from '@/lib/computeMetricsFormat'
import { HYBRID_CLOUD_NAME } from '@/lib/cloudModeName'
import { hasChatAffordances } from '@/lib/chatAffordances'
import { isHarnessChatPreset } from '@/lib/harnessChatPreset'
import type { AgentHarness } from '@/lib/agentHarness'
import {
  type HeaderChip,
  type PresetGroupKind,
  classifyInferenceDevice,
  type SpeechBackend,
} from '@/lib/promptBarModel'
import { usePromptBarModel } from '@/lib/usePromptBarModel'
import { usePromptBarAgentPick } from '@/lib/usePromptBarAgentPick'
import { useProductMode } from '@/assets/js/store/productMode'
import { overviewsAvailable } from '@/lib/productModeFeatures'

const promptStore = usePromptStore()
const textInference = useTextInference()
const cloudMode = useCloudMode()
const openAiCompatibleChat = useOpenAiCompatibleChat()
const imageGeneration = useImageGenerationPresets()
const presetsStore = usePresets()
const textToSpeech = useTextToSpeech()
const languages = useI18N().state
const computeMetrics = useComputeMetrics()
const agentMode = useAgentMode()
const agentTasks = useAgentTasks()
const agentPick = usePromptBarAgentPick()
const productMode = useProductMode()
const { pickedAgentId, pickedPresetName } = agentPick

const presetChipClass =
  'flex h-6 min-w-0 items-center gap-1.5 rounded-md border border-primary/60 bg-primary/10 px-1.5 text-left'

const chipClass =
  'flex h-6 items-center gap-1 rounded-md border border-border px-1.5 text-foreground/80'

const switchableChipClass = 'flex-none cursor-pointer hover:bg-muted hover:text-foreground'

const isChatMode = computed(() => promptStore.getCurrentMode() === 'chat')
const isAgentMode = computed(() => promptStore.getCurrentMode() === 'agent')
const chatAffordances = computed(() => hasChatAffordances(presetsStore.activePreset))

// Chat, Agent and Audio all run on chat-type presets.
const isLlmMode = computed(() => ['chat', 'agent', 'audio'].includes(promptStore.currentMode))

const activeChatPreset = computed(() => {
  const preset = presetsStore.activePresetWithVariant
  if (preset?.type === 'chat') return preset as ChatPreset
  return null
})

const stableChatPreset = ref<ChatPreset | null>(null)
watch(
  activeChatPreset,
  (preset) => {
    if (preset) stableChatPreset.value = preset
  },
  { immediate: true },
)

// No preset switch has run yet at launch, so fall back to the persisted last-used preset.
const fallbackChatPreset = computed<ChatPreset | null>(() => {
  const inAudioMode = promptStore.currentMode === 'audio'
  const candidates = inAudioMode ? presetsStore.audioPresets : presetsStore.chatPresets
  if (candidates.length === 0) return null
  const lastUsed = presetsStore.getLastUsedPreset([inAudioMode ? AUDIO_CATEGORY : 'chat'])
  return candidates.find((p) => p.name === lastUsed) ?? candidates[0]
})

const activePreset = computed(() =>
  isLlmMode.value
    ? (stableChatPreset.value ?? fallbackChatPreset.value)
    : (imageGeneration.activePreset ?? null),
)

// The device the chip shows and switches: the same target the active preset's
// Inferencing tab offers. The Session's pick applies at its next turn / run /
// use; the chip shows it now, falling back to the machine selection when the
// Session never chose one.
const { target: deviceTarget } = usePromptBarDevice(() => activePreset.value)

const deviceItems = computed(() =>
  (deviceTarget.value?.devices ?? []).map((device) => ({
    id: device.id,
    label: classifyInferenceDevice(device).label,
  })),
)

function pickDevice(id: string) {
  const target = deviceTarget.value
  const device = target?.devices.find((d) => d.id === id)
  if (!target || !device) return
  target.pick(device)
}

// The service that runs the active preset: ComfyUI for media, the speech sidecars for
// TTS / STT, the chat engine otherwise. Undefined for remote inference. Only the
// backend chip's label still reads this; the device chip follows the target above.
const activeService = computed<BackendServiceName | undefined>(() => {
  const preset = activePreset.value
  if (!preset) return undefined
  if (preset.type === 'comfy') return 'comfyui-backend'
  if (preset.sttPreset) return 'openvino-backend'
  if (preset.ttsPreset) {
    if (textToSpeech.selectedEngine === 'external') return undefined
    return textToSpeech.selectedEngine === 'kokoro' ? 'openvino-backend' : 'qwen3-tts-backend'
  }
  return backendToService[agentTasks.nextSendInference.backend] ?? undefined
})

const SPEECH_BACKEND_OF: Partial<Record<BackendServiceName, SpeechBackend>> = {
  'openvino-backend': 'openVINO',
  'qwen3-tts-backend': 'qwen3TTS',
}

const speechBackend = computed<SpeechBackend | undefined>(() => {
  const preset = activePreset.value
  if (!preset || preset.type !== 'chat' || !(preset.ttsPreset || preset.sttPreset)) return undefined
  const service = activeService.value
  return service ? SPEECH_BACKEND_OF[service] : 'external'
})

const bar = usePromptBarModel({
  activePreset: () => activePreset.value,
  machine: () => ({
    chatBackend: agentTasks.nextSendInference.backend,
    chatModel: agentTasks.nextSendInference.model ?? undefined,
    chatModelName: textInference.llmModels.find(
      (m) =>
        m.type === agentTasks.nextSendInference.backend &&
        m.name === agentTasks.nextSendInference.model,
    ),
    speechBackend: speechBackend.value,
    device: deviceTarget.value?.current,
  }),
  harness: () => (isHarnessChatPreset(activePreset.value?.name) ? agentMode.harness : undefined),
})

const headerChips = computed(() => bar.value.headerChips)

const listing = computed(() =>
  bar.value.activeMode ? bar.value.listings[bar.value.activeMode] : undefined,
)

/** The headline above a preset-list group: none over the Assistant presets. */
function groupHeading(kind: PresetGroupKind): string | undefined {
  if (kind === 'agent') return languages.PROMPT_BAR_GAME_AGENTS
  if (kind === 'saved') return languages.PROMPT_BAR_MY_AGENTS
  return undefined
}

async function pickPreset(name: string) {
  if (name) await agentPick.pickPreset(name)
}

async function pickAgent(id: string) {
  if (id) await agentPick.pickAgent(id)
}

function chipOf<K extends HeaderChip['kind']>(kind: K) {
  return computed(() =>
    headerChips.value.find((c): c is Extract<HeaderChip, { kind: K }> => c.kind === kind),
  )
}

const HARNESS_LABEL: Record<AgentHarness, string> = {
  pi: 'Pi',
  hermes: 'Hermes',
}

const HARNESS_ICON: Record<AgentHarness, string> = {
  pi: 'i-harness-pi',
  hermes: 'i-harness-hermes',
}

const deviceChip = chipOf('device')
const modelChip = chipOf('model')
const harnessChipKind = chipOf('harness')
const harnessChip = computed(() => {
  const chip = harnessChipKind.value
  if (!chip) return undefined
  return {
    harness: chip.harness,
    label: HARNESS_LABEL[chip.harness],
    description:
      chip.harness === 'hermes'
        ? languages.AGENT_SETTINGS_HARNESS_HERMES_HINT
        : languages.AGENT_SETTINGS_HARNESS_PI_HINT,
  }
})
const harnessIcon = computed(() => harnessChip.value && HARNESS_ICON[harnessChip.value.harness])
const presetChip = chipOf('preset')
const presetChipDescription = computed(() =>
  presetChip.value?.agentId
    ? bar.value.pickedAgent?.description
    : descriptionOf(presetChip.value?.name ?? ''),
)

const BACKEND_NAMES = {
  llamaCPP: 'llama.cpp',
  openVINO: 'OpenVINO',
  cloud: HYBRID_CLOUD_NAME,
  comfyui: 'ComfyUI',
  qwen3TTS: 'Qwen3-TTS',
} as const

const BACKEND_ICONS: Record<Extract<HeaderChip, { kind: 'backend' }>['backend'], string> = {
  llamaCPP: 'i-backend-llamacpp',
  openVINO: 'i-backend-openvino',
  cloud: 'i-backend-cloud',
  comfyui: 'i-backend-comfyui',
  qwen3TTS: 'i-backend-qwen',
  external: 'i-speaker',
}

const backendChip = computed(() => {
  const chip = headerChips.value.find((c) => c.kind === 'backend')
  if (!chip) return undefined
  const icon = BACKEND_ICONS[chip.backend]
  if (chip.backend === 'external' || speechBackend.value) {
    const name =
      chip.backend === 'external'
        ? languages.PROMPT_BAR_EXTERNAL_SPEECH_ENDPOINT
        : BACKEND_NAMES[chip.backend]
    return {
      icon,
      name,
      description: languages.PROMPT_BAR_SPEECH_BACKEND.replace('{engine}', name),
    }
  }
  const provider = cloudMode.selectedProvider?.name
  const name =
    chip.backend === 'cloud' && provider
      ? `${BACKEND_NAMES.cloud} · ${provider}`
      : BACKEND_NAMES[chip.backend]
  const description =
    chip.backend === 'comfyui'
      ? 'Images and videos are generated by ComfyUI workflows.'
      : chip.backend === 'cloud'
        ? textInferenceBackendDescription.cloud
        : chip.backend === 'llamaCPP'
          ? 'Chat is running on the llama.cpp backend (GGUF models).'
          : 'Chat is running on the OpenVINO backend (OpenVINO IR models).'
  return { icon, name, description }
})

const computeChip = computed(() => {
  const snapshot = computeMetrics.latest
  if (!snapshot) return null
  // Only a GPU selection names a card; on CPU / NPU the lookup falls back to the primary card.
  const device = deviceChip.value
  const onCloud = headerChips.value.some((c) => c.kind === 'backend' && c.backend === 'cloud')
  const gpu = onCloud
    ? undefined
    : computeMetrics.gpuFor(device?.category === 'gpu' ? device.name : undefined)
  const label =
    gpu?.memUsedMiB != null
      ? `${formatMib(gpu.memUsedMiB)}${gpu.memTotalMiB != null ? ` / ${formatMib(gpu.memTotalMiB)}` : ''}`
      : `${formatMib(snapshot.host.memUsedMiB)} / ${formatMib(snapshot.host.memTotalMiB)}`
  return {
    label,
    sections: computeDetailSections(gpu, snapshot.host),
    ariaLabel: languages.COMPUTE_METRICS_LABEL || 'Compute resources',
  }
})

// The base preset's description, the same text as the quick preset picker; the active
// preset is variant-merged, where `description` can be a per-variant blurb instead.
function descriptionOf(name: string): string | undefined {
  return presetsStore.presets.find((p) => p.name === name)?.description
}

const currentModel = computed(() => {
  const { backend, model } = agentTasks.nextSendInference
  return textInference.llmModels.find((m) => m.type === backend && m.name === model)
})

// The next send's fit target: a llama.cpp model is judged off its header, a
// Hybrid Cloud model shows the 0 GB chip instead of no chip at all.
const nextSendFitTarget = computed(() => vramFitTarget(currentModel.value))

// Assistant shows per-capability icons on its model chip.
const isAssistantPreset = computed(() => isHarnessChatPreset(presetChip.value?.name))

// A picked Agent runs on its Settings Template, which is edited in the Agent Library.
const canSwitchInference = computed(
  () =>
    (isChatMode.value || isAgentMode.value) &&
    activePreset.value?.type === 'chat' &&
    !agentTasks.pickedAgent &&
    !(agentMode.sessionScoped && agentTasks.openSessionSettingsReadOnly),
)
const switchablePresetBackends = computed(() =>
  activePreset.value?.type === 'chat' ? activePreset.value.backends : undefined,
)
const canSwitchBackend = computed(
  () => canSwitchInference.value && switchablePresetBackends.value?.length !== 1,
)
// The device menu needs more than one device to offer. Chat picks follow the
// model/backend gates (a picked Agent's template pins the device, a Task-locked
// Session's settings are read-only); speech and media follow their settings tabs,
// whose availability is already encoded by the target existing.
const canSwitchDevice = computed(() => {
  const target = deviceTarget.value
  if (!target || target.devices.length <= 1) return false
  return target.kind === 'chat' ? canSwitchInference.value : true
})
const harnessSwitch = useHarnessSwitch()
const canSwitchHarness = computed(
  () => canSwitchInference.value && harnessSwitch.supported.value && !agentMode.harnessLocked,
)

const { items: backendItems } = useAgentBackendItems(() => switchablePresetBackends.value)

function pickBackend(backend: string) {
  if (!backend || backend === textInference.backend) return
  textInference.backend = backend as LlmBackend
  if (backend === 'cloud') cloudMode.refreshSelectedProviderModels()
}

const contextUsedTokens = computed(() => openAiCompatibleChat.usedTokens)
const contextMaxTokens = computed(() => textInference.effectiveContextWindow)
const contextUsage = computed(() => openAiCompatibleChat.contextUsage)
</script>
