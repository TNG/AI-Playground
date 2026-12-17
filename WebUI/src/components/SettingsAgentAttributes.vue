<template>
  <TooltipProvider :delay-duration="200">
    <SettingsTabLayout
      :read-only="locked"
      :read-only-note="readOnlyNote ?? languages.AGENT_TASK_SESSION_SETTINGS_READ_ONLY"
      :template="!!template"
      @reset="template || panel.onPresetReset()"
    >
      <section v-if="binding.harnessSupported" class="flex flex-col gap-2">
        <SettingsHeading>{{ languages.AGENT_SETTINGS_HARNESS }}</SettingsHeading>
        <div
          v-if="binding.harnessLocked && lockedHarness"
          role="group"
          :aria-label="languages.AGENT_SETTINGS_HARNESS"
          class="flex items-start gap-2 rounded-sm border border-border px-2 py-1.5 text-sm"
        >
          <span
            role="img"
            :aria-label="languages.AGENT_SETTINGS_HARNESS_LOCKED_LABEL"
            class="mt-0.5 flex-none"
          >
            <LockClosedIcon class="size-4 text-muted-foreground" aria-hidden="true" />
          </span>
          <span class="flex flex-col">
            <span class="text-foreground">{{ lockedHarness.label }}</span>
            <span class="text-xs text-muted-foreground">{{ lockedHarness.hint }}</span>
          </span>
        </div>
        <RadioGroup
          v-else
          :model-value="binding.harness"
          :aria-label="languages.AGENT_SETTINGS_HARNESS"
          class="gap-3"
          @update:model-value="(value) => binding.setHarness(value as AgentHarness)"
        >
          <label
            v-for="option in harnessOptions"
            :key="option.value"
            class="flex items-start gap-2 text-sm"
          >
            <RadioGroupItem :value="option.value" class="mt-0.5" />
            <span class="flex flex-col">
              <span class="text-foreground">{{ option.label }}</span>
              <span class="text-xs text-muted-foreground">{{ option.hint }}</span>
            </span>
          </label>
        </RadioGroup>
        <p v-if="binding.harnessLocked" class="text-xs text-muted-foreground italic">
          {{ languages.AGENT_SETTINGS_HARNESS_LOCKED }}
        </p>
        <template v-if="binding.harness === 'hermes'">
          <p v-if="hermesHasShell" class="text-xs text-warning">
            {{ languages.AGENT_SETTINGS_HARNESS_HERMES_UNSANDBOXED }}
          </p>
          <p
            v-if="binding.contextSizeSupported && binding.contextSize < HERMES_MIN_CONTEXT"
            class="text-xs text-warning"
          >
            {{
              languages.AGENT_SETTINGS_HARNESS_HERMES_CONTEXT.replace(
                '{tokens}',
                String(HERMES_MIN_CONTEXT),
              )
            }}
          </p>
          <div v-if="!template" class="flex items-center gap-2">
            <WorkstationOnly v-slot="{ disabled }" :reason="languages.REMOTE_OPENS_ON_WORKSTATION">
              <Button
                variant="outline"
                class="px-3 py-1.5 text-sm gap-2"
                :disabled="disabled || hermesDashboard.starting"
                :aria-busy="hermesDashboard.starting"
                @click="openHermesDashboard"
              >
                <ArrowPathIcon
                  v-if="hermesDashboard.starting"
                  class="size-4 animate-spin"
                  aria-hidden="true"
                />
                {{ languages.SETTINGS_OPEN_HERMES }}
              </Button>
            </WorkstationOnly>
            <span
              v-if="hermesDashboard.startingLabel"
              class="text-xs text-muted-foreground"
              role="status"
            >
              {{ hermesDashboard.startingLabel }}
            </span>
            <Tooltip>
              <TooltipTrigger as-child>
                <span
                  class="svg-icon i-info w-4 h-4 shrink-0 opacity-50 cursor-help"
                  :aria-label="languages.SETTINGS_OPEN_HERMES_INFO"
                />
              </TooltipTrigger>
              <TooltipContent side="right" class="max-w-[300px] text-sm">
                {{ languages.SETTINGS_OPEN_HERMES_INFO }}
              </TooltipContent>
            </Tooltip>
          </div>
        </template>
      </section>
      <!-- The mode does not offer Hermes, but these settings are pinned to it. -->
      <section v-else-if="binding.harness === 'hermes'" class="flex flex-col gap-2">
        <SettingsHeading>{{ languages.AGENT_SETTINGS_HARNESS }}</SettingsHeading>
        <p class="text-xs text-warning">
          {{ languages.AGENT_SETTINGS_HARNESS_MODE_REQUIRED }}
        </p>
      </section>

      <SettingsRow v-if="binding.sections.systemPrompt && !demoMode.promptLocked" align="start">
        <template #label>
          <Label for="agent-system-prompt" class="whitespace-nowrap pt-2">{{
            languages.SETTINGS_SYSTEM_PROMPT
          }}</Label>
        </template>
        <!-- Emptied, the preset's own prompt applies, which the placeholder shows. -->
        <Textarea
          id="agent-system-prompt"
          :model-value="binding.systemPrompt"
          :placeholder="binding.presetSystemPrompt || languages.SETTINGS_SYSTEM_PROMPT_PLACEHOLDER"
          class="min-h-[100px] text-sm"
          @update:model-value="(value) => binding.setSystemPrompt(String(value))"
        />
      </SettingsRow>

      <PresetDocumentSettings v-if="!template" v-model:uploader-open="showUploader" />

      <!-- A Settings Template has no folder of its own: each run gets one. -->
      <section v-if="!template && isManagedWorkspace" class="flex flex-col gap-2">
        <SettingsHeading>{{ languages.AGENT_SETTINGS_GAME_FOLDER }}</SettingsHeading>
        <div class="flex items-center gap-3">
          <Button
            variant="secondary"
            class="px-3 py-1.5 rounded text-sm"
            @click="agentMode.newGame()"
          >
            {{ languages.AGENT_SETTINGS_NEW_GAME }}
          </Button>
          <span v-if="agentMode.workspaceDir" class="text-sm text-muted-foreground break-all">
            {{ agentMode.workspaceDir }}
          </span>
          <span v-else class="text-sm text-muted-foreground italic">
            {{ languages.AGENT_SETTINGS_GAME_FOLDER_PENDING }}
          </span>
        </div>
        <p class="text-xs text-muted-foreground">
          {{ languages.AGENT_SETTINGS_GAME_FOLDER_HINT }}
        </p>
      </section>

      <SessionFolderList v-else-if="!template" />

      <!-- Consent is stored per workspace folder, so it only ever affects the folder shown above. -->
      <section v-if="showShellOption" class="flex flex-col gap-2">
        <SettingsHeading>{{ languages.AGENT_SECTION_SHELL }}</SettingsHeading>
        <label class="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            class="mt-0.5"
            :disabled="!agentMode.workspaceDir"
            :checked="agentMode.unsandboxed"
            @change="toggleUnsandboxed"
          />
          <span class="flex flex-col">
            <span class="text-foreground">{{ languages.AGENT_SETTINGS_REAL_SHELL }}</span>
            <span class="text-xs text-muted-foreground">
              {{ languages.AGENT_SETTINGS_REAL_SHELL_HINT }}
            </span>
          </span>
        </label>
        <p
          v-if="!agentMode.unsandboxed && sessions.openSession?.reachable"
          class="text-xs text-muted-foreground"
        >
          {{ languages.AGENT_SETTINGS_REAL_SHELL_UNREACHABLE }}
        </p>
        <p v-if="agentMode.unsandboxed" class="text-xs text-warning">
          {{
            languages.AGENT_SETTINGS_REAL_SHELL_WARNING.replace('{folder}', agentMode.workspaceDir)
          }}
        </p>
        <p v-else-if="!agentMode.workspaceDir" class="text-xs text-muted-foreground italic">
          {{ languages.AGENT_SETTINGS_REAL_SHELL_NEEDS_FOLDER }}
        </p>
      </section>

      <AgentFolderOverrides
        v-if="template"
        :overrides="binding.folderOverrides ?? {}"
        :harness="binding.harness"
        @change="(overrides) => binding.setFolderOverrides?.(overrides)"
      />

      <section v-if="productMode.toolCallingAllowed" class="flex flex-col gap-3">
        <SettingsHeading>{{ languages.AGENT_SETTINGS_CAPABILITIES }}</SettingsHeading>
        <p class="text-xs text-muted-foreground">
          {{ languages.AGENT_SETTINGS_CAPABILITIES_HINT }}
        </p>
        <AgentCapabilityChecklist
          :model-value="binding.capabilities"
          :catalog="checklist"
          @update:model-value="binding.setCapabilities"
        >
          <template #after="{ id }">
            <!-- The embedding backend, not the chat one: a cloud agent keeps its document search local. -->
            <SettingsRow
              v-if="id === 'rag' && ragEnabled"
              :class="problemClass('embeddingModel')"
              :label="languages.AGENT_SETTINGS_EMBEDDINGS"
            >
              <drop-down-new
                :title="languages.RAG_DOCUMENT_EMBEDDING_MODEL"
                :value="binding.embeddingModelName"
                :items="binding.embeddingModelItems"
                @change="binding.setEmbeddingModel"
              ></drop-down-new>
            </SettingsRow>
          </template>
        </AgentCapabilityChecklist>
        <!-- Sending one as a prompt is exactly how the agent's own input dispatches it. -->
        <div v-if="capabilityCommands.length > 0" class="flex flex-col gap-2">
          <Label class="whitespace-nowrap mt-2">{{
            languages.AGENT_SETTINGS_CAPABILITY_COMMANDS
          }}</Label>
          <div class="flex flex-wrap gap-2">
            <Tooltip v-for="command in capabilityCommands" :key="command.command">
              <TooltipTrigger as-child>
                <Button
                  variant="secondary"
                  class="px-3 py-1.5 rounded text-sm"
                  :disabled="agentMode.processing"
                  @click="agentMode.generate(command.command)"
                >
                  {{ command.command }}
                </Button>
              </TooltipTrigger>
              <TooltipContent class="max-w-xs">{{ command.description }}</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </section>

      <!-- Shown while the capability is unavailable too: this is where its workflows are turned back on. -->
      <section
        v-if="productMode.toolCallingAllowed && hasMediaCapability"
        class="flex flex-col gap-2"
      >
        <SettingsHeading>{{ languages.AGENT_SECTION_MEDIA_TOOLS }}</SettingsHeading>
        <SettingsBuiltinTools
          variant="media"
          bare
          :settings="binding.mediaTools"
          :speak-replies="binding.sections.speakReplies"
        />
      </section>

      <section v-if="productMode.toolCallingAllowed" class="flex flex-col gap-2">
        <SettingsHeading>{{ languages.AGENT_SECTION_MCP_SERVERS }}</SettingsHeading>
        <p
          v-for="serverId in missingMcpServers"
          :key="serverId"
          class="text-xs text-warning rounded-sm ring-1 ring-warning px-2 py-1"
        >
          {{ describeMissingMcpServer(serverId) }}
        </p>
        <AgentMcpServerChecklist
          :model-value="binding.capabilities"
          :disabled-reason="mcpDisabledReason"
          @update:model-value="binding.setCapabilities"
        />
      </section>

      <p v-if="!template" class="text-xs text-warning">
        {{ languages.AGENT_SETTINGS_NEXT_TURN }}
      </p>

      <template v-if="!template" #reset-fallback>
        <AgentPresetDefaultsActions @reset="template || panel.refreshCapabilityCatalog()" />
      </template>

      <template v-if="showUploader && !template" #after>
        <Rag @close="showUploader = false" />
      </template>
    </SettingsTabLayout>
  </TooltipProvider>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowPathIcon, LockClosedIcon } from '@heroicons/vue/24/outline'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useAgentMode } from '@/assets/js/store/agentMode'
import { useDemoMode } from '@/assets/js/store/demoMode'
import { useProductMode } from '@/assets/js/store/productMode'
import { developerMode } from '@/assets/js/store/debugSettings'
import { useI18N } from '@/assets/js/store/i18n'
import { useHermesDashboard } from '@/assets/js/store/hermesDashboard'
import { useSessions } from '@/assets/js/store/sessions'
import AgentFolderOverrides from '@/components/AgentFolderOverrides.vue'
import AgentCapabilityChecklist from '@/components/AgentCapabilityChecklist.vue'
import AgentMcpServerChecklist from '@/components/AgentMcpServerChecklist.vue'
import AgentPresetDefaultsActions from '@/components/AgentPresetDefaultsActions.vue'
import DropDownNew from '@/components/DropDownNew.vue'
import PresetDocumentSettings from '@/components/PresetDocumentSettings.vue'
import Rag from '@/components/Rag.vue'
import SettingsBuiltinTools from '@/components/SettingsBuiltinTools.vue'
import SettingsHeading from '@/components/SettingsHeading.vue'
import SessionFolderList from '@/components/SessionFolderList.vue'
import SettingsRow from '@/components/SettingsRow.vue'
import SettingsTabLayout from '@/components/SettingsTabLayout.vue'
import WorkstationOnly from '@/components/WorkstationOnly.vue'
import { useAgentSettingsPanel } from '@/assets/js/agentSettingsPanel'
import { useHarnessSwitch } from '@/assets/js/harnessSwitch'
import type { AgentSettingsBinding } from '@/lib/agentSettingsBinding'
import { checklistCapabilities } from '@/lib/agentSettingsSections'
import { catalogModelToolUse } from '@/lib/modelToolUse'
import { FILES_CAPABILITY_ID } from '@/types/agentCapabilities'
import { HERMES_MIN_CONTEXT, type AgentHarness } from '@/lib/agentHarness'
import { useSettingsProblemMarks } from '@/assets/js/settingsProblemMarks'

const languages = useI18N().state
const agentMode = useAgentMode()
const demoMode = useDemoMode()
const productMode = useProductMode()
const sessions = useSessions()
const hermesDashboard = useHermesDashboard()

const props = defineProps<{
  /** An Agent's Settings Template instead of the open Session's settings. */
  template?: AgentSettingsBinding
  readOnly?: boolean
  readOnlyNote?: string
}>()

const showUploader = ref(false)
const panel = useAgentSettingsPanel()
const binding = computed(() => props.template ?? panel.binding)
const locked = computed(() => (props.template ? props.readOnly : panel.readOnly.value))
const { problemClass, missingMcpServers, describeMissingMcpServer } = useSettingsProblemMarks(
  () => binding.value.problems,
)

// Game folders stay sandboxed: a game is plain HTML with no build step.
const isManagedWorkspace = computed(() => agentMode.agentWorkspaceKind === 'games')
const showShellOption = computed(
  () =>
    !props.template &&
    !isManagedWorkspace.value &&
    binding.value.harness !== 'hermes' &&
    developerMode() &&
    binding.value.capabilities.includes(FILES_CAPABILITY_ID),
)

// Like Pi, a preset that does not own its prompt always has file and shell tools.
const hermesHasShell = computed(
  () =>
    !binding.value.sections.filesCapability ||
    binding.value.capabilities.includes(FILES_CAPABILITY_ID),
)

const { options: harnessOptions } = useHarnessSwitch()
const lockedHarness = computed(() =>
  harnessOptions.value.find((option) => option.value === binding.value.harness),
)

function openHermesDashboard() {
  void hermesDashboard.open(agentMode.sessionScoped ? agentMode.openSessionId : undefined)
}

function toggleUnsandboxed(event: Event): void {
  agentMode.setUnsandboxed((event.target as HTMLInputElement).checked)
}

const checklist = computed(() =>
  checklistCapabilities(binding.value.capabilityCatalog, binding.value.sections),
)

const mcpDisabledReason = computed(() =>
  catalogModelToolUse(binding.value.backend, binding.value.currentModel).toolCalling
    ? undefined
    : languages.AGENT_CAPABILITY_NO_TOOL_CALLING,
)

const hasMediaCapability = computed(() =>
  binding.value.capabilityCatalog.some((capability) => capability.id === 'media'),
)

const ragEnabled = computed(
  () =>
    binding.value.capabilityCatalog.some((capability) => capability.id === 'rag') &&
    binding.value.capabilities.includes('rag'),
)

// An extension that is not part of the session cannot answer its commands.
const capabilityCommands = computed(() =>
  props.template
    ? []
    : binding.value.capabilityCatalog
        .filter((capability) => agentMode.isCapabilityEnabled(capability.id))
        .flatMap((capability) => capability.commands),
)
</script>
