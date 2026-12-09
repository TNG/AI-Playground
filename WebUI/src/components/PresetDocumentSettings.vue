<template>
  <SettingsRow v-if="showRetrievalModeToggle" :label="languages.RAG_RETRIEVAL_MODE">
    <div class="flex flex-col gap-1">
      <div
        role="group"
        :aria-label="languages.RAG_RETRIEVAL_MODE"
        class="inline-flex w-fit overflow-hidden rounded-md border border-border"
      >
        <button
          type="button"
          :aria-pressed="effectiveRagMode === 'standard'"
          class="h-[30px] px-3 text-sm transition-colors"
          :class="
            effectiveRagMode === 'standard'
              ? 'bg-primary text-foreground'
              : 'bg-transparent hover:bg-primary/20'
          "
          @click="textInference.ragMode = 'standard'"
        >
          {{ languages.RAG_MODE_STANDARD }}
        </button>
        <button
          type="button"
          :aria-pressed="effectiveRagMode === 'phisonKm'"
          :disabled="disableRetrievalModeToggle"
          class="h-[30px] border-l border-border px-3 text-sm transition-colors"
          :class="[
            effectiveRagMode === 'phisonKm'
              ? 'bg-primary text-foreground'
              : 'bg-transparent hover:bg-primary/20',
            disableRetrievalModeToggle ? 'cursor-not-allowed opacity-50' : '',
          ]"
          @click="textInference.ragMode = 'phisonKm'"
        >
          {{ languages.RAG_MODE_PHISON_KM }}
        </button>
      </div>
      <p v-if="retrievalModeUnavailableReason" class="text-xs text-muted-foreground">
        {{ retrievalModeUnavailableReason }}
      </p>
    </div>
  </SettingsRow>
  <!-- The uploader opens from the embedding row: documents are indexed with that model. -->
  <SettingsRow v-if="enableRAG" :label="languages.AGENT_SETTINGS_EMBEDDINGS">
    <!-- A grid: as a grid item the dropdown stretches, which a flex child of DropDownNew does not. -->
    <div class="grid grid-cols-[1fr_auto] items-center gap-2 min-w-0">
      <drop-down-new
        :title="languages.RAG_DOCUMENT_EMBEDDING_MODEL"
        @change="(item) => textInference.selectEmbeddingModel(textInference.backend, item)"
        :value="activeEmbeddingModelName"
        :items="embeddingModelItems"
      ></drop-down-new>
      <Tooltip>
        <TooltipTrigger as-child>
          <Button
            variant="secondary"
            class="h-[30px] shrink-0 gap-1.5 rounded px-2 text-sm"
            @click="uploaderOpen = !uploaderOpen"
            :aria-label="documentButtonText"
          >
            <DocumentTextIcon class="size-4" />
            <span v-if="documentStats.total > 0" class="text-xs">
              {{ documentStats.enabled }}
            </span>
            <PlusIcon v-else class="size-3" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{{ documentButtonText }}</TooltipContent>
      </Tooltip>
    </div>
  </SettingsRow>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { DocumentTextIcon, PlusIcon } from '@heroicons/vue/24/solid'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTextInference } from '@/assets/js/store/textInference.ts'
import { useI18N } from '@/assets/js/store/i18n.ts'
import DropDownNew from '@/components/DropDownNew.vue'
import SettingsRow from '@/components/SettingsRow.vue'
import { useActiveChatPreset } from '@/assets/js/activeChatPreset'
import { useEmbeddingModelPicker } from '@/assets/js/embeddingModelPicker'

const uploaderOpen = defineModel<boolean>('uploaderOpen', { default: false })

const languages = useI18N().state
const textInference = useTextInference()
const { activeChatPreset } = useActiveChatPreset()

const { activeName: activeEmbeddingModelName, items: embeddingModelItems } =
  useEmbeddingModelPicker(
    () => textInference.llmEmbeddingModels,
    () => textInference.backend,
  )

const enableRAG = computed(() => activeChatPreset.value?.enableRAG ?? false)
const showRetrievalModeToggle = computed(
  () =>
    enableRAG.value &&
    activeChatPreset.value?.supportsPhisonKmRag === true &&
    textInference.phisonSsdPresent,
)
const disableRetrievalModeToggle = computed(() => !textInference.phisonKmAvailable)
const effectiveRagMode = computed(() => (textInference.isPhisonKmRag ? 'phisonKm' : 'standard'))
const retrievalModeUnavailableReason = computed(() => {
  if (textInference.phisonKmAvailable) return ''
  return textInference.kmContextFloorReachable
    ? languages.PHISON_KM_UNAVAILABLE_BUILD_HINT
    : languages.PHISON_KM_UNAVAILABLE_CONTEXT_HINT
})

const documentStats = computed(() => {
  const totalDocs = textInference.ragList.length
  const enabledDocs = textInference.ragList.filter((doc) => doc.isChecked).length
  return { total: totalDocs, enabled: enabledDocs }
})

const documentButtonText = computed(() =>
  documentStats.value.total === 0
    ? languages.RAG_ADD_DOCUMENTS
    : `${languages.RAG_DOCUMENTS} (${documentStats.value.enabled})`,
)
</script>
