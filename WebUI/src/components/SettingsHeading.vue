<script setup lang="ts">
// The heading levels a settings panel has: a group band, a section that groups
// rows, and a sub-heading inside one. All are `text-sm` — a panel this dense
// can't afford a third type size — but they must not read as just another
// label: weight separates a section from a row, and case, tracking and colour
// separate a group from its sections (the Component Manager's band style).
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
