<script setup lang="ts">
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'

const props = defineProps<{
  icon: string
  tooltip: string
  /** Unavailable but still focusable, so the tooltip can say why. */
  disabled?: boolean
}>()

const emit = defineEmits<{
  click: []
}>()

function onClick() {
  if (!props.disabled) emit('click')
}
</script>

<template>
  <span class="inline-flex">
    <TooltipProvider :delay-duration="200">
      <Tooltip>
        <TooltipTrigger as-child>
          <button
            class="bg-muted rounded-xs w-6 h-6 flex items-center justify-center"
            :class="{ 'opacity-50 cursor-not-allowed': disabled }"
            :aria-disabled="disabled || undefined"
            @click="onClick"
          >
            <span class="svg-icon text-foreground w-4 h-4" :class="icon"></span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="left">
          {{ tooltip }}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  </span>
</template>
