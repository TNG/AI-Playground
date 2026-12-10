<template>
  <div
    class="fixed bottom-4 left-1/2 z-[9999] flex -translate-x-1/2 items-center gap-3 rounded-full whitespace-nowrap bg-black px-4 py-2 text-xs text-white shadow-2xl ring-2 ring-yellow-400"
  >
    <span class="font-bold text-yellow-400">PROTOTYPE</span>
    <button type="button" class="px-1 text-base" aria-label="Previous variant" @click="step(-1)">
      ←
    </button>
    <span class="min-w-40 text-center font-semibold"> {{ current.key }} ({{ current.name }}) </span>
    <button type="button" class="px-1 text-base" aria-label="Next variant" @click="step(1)">
      →
    </button>
    <span class="h-4 w-px bg-white/30" />
    <button
      v-for="p in PREVIEWS"
      :key="p.label"
      type="button"
      class="rounded-full px-2 py-0.5"
      :class="isActive(p.state) ? 'bg-yellow-400 text-black' : 'bg-white/10 hover:bg-white/20'"
      @click="prototypePreview = p.state"
    >
      {{ p.label }}
    </button>
    <span class="h-4 w-px bg-white/30" />
    <code class="text-white/70">
      on={{ prototypeEffective.isOn }} count={{ prototypeEffective.count }} disabled={{
        prototypeEffective.disabled
      }}
    </code>
  </div>
</template>

<script setup lang="ts">
// PROTOTYPE (throwaway): variant switcher for the title-bar Channels control.
import { computed, onBeforeUnmount, onMounted } from 'vue'
import {
  PREVIEWS,
  VARIANTS,
  prototypeEffective,
  prototypePreview,
  prototypeVariant,
  type PreviewState,
} from './prototypeState'

const current = computed(() => VARIANTS.find((v) => v.key === prototypeVariant.value)!)

function step(delta: number) {
  const i = VARIANTS.findIndex((v) => v.key === prototypeVariant.value)
  prototypeVariant.value = VARIANTS[(i + delta + VARIANTS.length) % VARIANTS.length].key
}

function isActive(state: PreviewState | null) {
  return state === prototypePreview.value
}

function onKey(e: KeyboardEvent) {
  const t = e.target as HTMLElement | null
  if (t && t.closest('input, textarea, [contenteditable="true"], [contenteditable=""]') !== null)
    return
  if (e.key === 'ArrowLeft') step(-1)
  else if (e.key === 'ArrowRight') step(1)
}

onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>
