<template>
  <slot v-if="!renders" :disabled="false" />
  <TooltipProvider v-else :delay-duration="200">
    <Tooltip>
      <TooltipTrigger as-child>
        <!-- A disabled control gets no pointer or focus events, so the wrapper carries the tip. -->
        <span tabindex="0" class="inline-flex">
          <slot :disabled="true" />
        </span>
      </TooltipTrigger>
      <TooltipContent>{{ reason }}</TooltipContent>
    </Tooltip>
  </TooltipProvider>
</template>

<script setup lang="ts">
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useRendersWorkstation } from '@/lib/thinClient'

/** Disables a control that acts on the workstation's desktop while this window is a thin client. */
defineProps<{ reason: string }>()

defineSlots<{ default(props: { disabled: boolean }): unknown }>()

const renders = useRendersWorkstation()
</script>
