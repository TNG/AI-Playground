<template>
  <span
    class="inline-flex items-center gap-1"
    :class="isOn ? 'text-primary' : 'text-muted-foreground'"
  >
    <ChatBubbleLeftRightIcon class="size-6" aria-hidden="true" />
    <span class="text-sm font-semibold tabular-nums">{{ count }}</span>
    <span class="size-2 rounded-full" :class="isOn ? 'bg-green-500' : 'border border-current'" />
  </span>
</template>

<script setup lang="ts">
import { ChatBubbleLeftRightIcon } from '@heroicons/vue/24/outline'

defineProps<{ isOn: boolean; count: number }>()
</script>
