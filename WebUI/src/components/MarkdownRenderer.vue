<script setup lang="ts">
import { base64ToString } from 'uint8array-extras'
import { parse } from '@/assets/js/markdownParser'
import { sanitizeMarkdown } from '@/lib/sanitize'
import { useErrors } from '@/assets/js/store/errors'
import { useI18N } from '@/assets/js/store/i18n'
import { copyToClipboard } from '@/lib/chatMessageText'

const props = defineProps<{
  content: string
}>()

const errors = useErrors()
const i18n = useI18N()

const root = ref<HTMLElement | null>(null)
const renderedHtml = ref('')

let pendingContent: string | null = null
let isProcessing = false

/**
 * Queues markdown for processing with coalescing support.
 * Only processes the latest markdown when multiple updates arrive quickly.
 * Uses requestAnimationFrame to yield to browser paint between batches.
 */
async function updateRenderedContent(content: string) {
  pendingContent = content

  if (isProcessing) {
    return
  }

  isProcessing = true

  try {
    while (pendingContent !== null) {
      const nextContent = pendingContent
      pendingContent = null

      renderedHtml.value = sanitizeMarkdown(parse(nextContent) as string)
      nextTick(showCopyButtons)

      if (pendingContent !== null) {
        const sixtyFpsMax = new Promise((resolve) => setTimeout(resolve, 16))
        const animationFrameMax = new Promise((resolve) => requestAnimationFrame(resolve))
        await Promise.all([sixtyFpsMax, animationFrameMax])
      }
    }
  } catch (error) {
    errors.report(error, { surface: 'silent' })
    renderedHtml.value = sanitizeMarkdown(content.replace(/\n/g, '<br>'))
  } finally {
    isProcessing = false
  }
}

function copyCode(e: MouseEvent) {
  if (!(e.target instanceof Element)) return
  const button = e.target.closest<HTMLElement>('.copy-code')
  const code = button?.dataset.code
  if (code === undefined) return
  copyToClipboard(base64ToString(code), i18n.state.COM_COPY_SUCCESS_TIP)
}

function showCopyButtons() {
  root.value?.querySelectorAll('.copy-code').forEach((el) => el.classList.remove('hidden'))
}

watch(
  () => props.content,
  (newContent) => {
    updateRenderedContent(newContent)
  },
  { immediate: true },
)

onMounted(showCopyButtons)
</script>

<template>
  <div ref="root" class="markdown-content" @click="copyCode" v-html="renderedHtml"></div>
</template>
