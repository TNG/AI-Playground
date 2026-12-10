<template>
  <span class="inline-flex items-center gap-1.5 text-foreground">
    <ChatBubbleLeftRightIcon class="size-6" aria-hidden="true" />
    <span class="text-sm font-semibold tabular-nums">{{ count }}</span>
    <span
      class="relative inline-block h-[9px] w-4 rounded-full transition-colors"
      :class="isOn ? 'bg-primary' : 'bg-muted-foreground/40'"
    >
      <span
        class="absolute top-px size-[7px] rounded-full bg-background transition-all"
        :class="isOn ? 'left-[8px]' : 'left-px'"
      />
    </span>
  </span>
</template>

<script setup lang="ts">
import { ChatBubbleLeftRightIcon } from '@heroicons/vue/24/outline'

defineProps<{ isOn: boolean; count: number }>()
</script>
