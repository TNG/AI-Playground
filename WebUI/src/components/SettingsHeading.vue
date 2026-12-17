<script setup lang="ts">
// All levels are text-sm: weight separates a section from a row, case and colour a group from its sections.
withDefaults(defineProps<{ group?: boolean; sub?: boolean }>(), { group: false, sub: false })
</script>

<template>
  <component
    :is="sub ? 'h4' : 'h3'"
    class="text-sm"
    :class="
      group
        ? 'font-semibold uppercase tracking-wider text-muted-foreground'
        : sub
          ? 'font-medium'
          : 'font-semibold'
    "
  >
    <slot />
  </component>
</template>
