<template>
  <span class="relative inline-flex">
    <SolidIcon v-if="isOn" class="size-6 text-primary" aria-hidden="true" />
    <OutlineIcon v-else class="size-6 text-muted-foreground" aria-hidden="true" />
    <span
      v-if="count > 0"
      class="absolute -top-1.5 -right-2 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-none tabular-nums ring-2 ring-background"
      :class="isOn ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'"
    >
      {{ count }}
    </span>
  </span>
</template>

<script setup lang="ts">
import { ChatBubbleLeftRightIcon as OutlineIcon } from '@heroicons/vue/24/outline'
import { ChatBubbleLeftRightIcon as SolidIcon } from '@heroicons/vue/24/solid'

defineProps<{ isOn: boolean; count: number }>()
</script>
