<template>
  <span class="relative inline-flex">
    <ChatBubbleLeftRightIcon class="size-6 text-foreground" aria-hidden="true" />
    <span
      v-if="count > 0"
      class="absolute -top-1.5 -right-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground px-1 text-[10px] font-semibold leading-none text-background tabular-nums"
    >
      {{ count }}
    </span>
    <span
      class="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-background"
      :class="isOn ? 'bg-green-500' : 'bg-background border border-muted-foreground'"
    />
  </span>
</template>

<script setup lang="ts">
import { ChatBubbleLeftRightIcon } from '@heroicons/vue/24/outline'

defineProps<{ isOn: boolean; count: number }>()
</script>
