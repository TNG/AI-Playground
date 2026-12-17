<script setup lang="ts">
// A titled box around related component rows in the setup wizard's "Components"
// column. The wizard used to render one flat list of every backend, which made
// closely-related pieces (the core service and the features layered on it, or the
// two audio sidecars) read as unrelated peers. A group gives them one heading and
// one optional explanation; each child keeps its own toggle.
//
// Children are passed in the default slot by the parent, which owns their per-row
// settings menus; they should be rendered with SetupWizardRow's `compact` prop so
// the group supplies the border and the rows read as its contents.
import InfoHint from '@/components/InfoHint.vue'

defineProps<{
  title: string
  /** Explanatory ⓘ next to the title. Omit for a group that needs no caveat. */
  infoTooltip?: string
  /** External "info & license" link for the group as a whole — it belongs on the
   *  heading rather than on whichever child happens to own the project page. */
  infoUrl?: string
}>()
</script>

<template>
  <div role="group" :aria-label="title" class="min-w-0 rounded-lg border border-border bg-muted/30">
    <div class="flex items-center gap-1.5 px-3 py-2">
      <span class="text-sm font-medium leading-tight">{{ title }}</span>
      <InfoHint v-if="infoTooltip" :text="infoTooltip" />
      <InfoHint
        v-if="infoUrl"
        :href="infoUrl"
        text="Component info & license — opens the project page"
      />
    </div>

    <div class="flex min-w-0 flex-col border-t border-border/60 px-1.5 py-1">
      <slot />
    </div>
  </div>
</template>
