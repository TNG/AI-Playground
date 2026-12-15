<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18N } from '@/assets/js/store/i18n'
import { useErrors } from '@/assets/js/store/errors'
import { formatBytes } from '@/assets/js/models/library'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Spinner } from '@/components/ui/spinner'
import type { AiCacheEngine, AiCacheEntry, AiCacheListing, AiCacheScan } from '@/types/aiCacheIpc'

const open = defineModel<boolean>('open', { default: false })

const i18nState = useI18N().state
const errors = useErrors()

const ENGINES: AiCacheEngine[] = ['llm', 'dit']
// An engine's rows are shown only while `ready`: its tool takes seconds to answer, and
// until it has, or while a delete is changing it, nothing on screen would be known to be true.
type EngineState = 'reading' | 'deleting' | 'ready' | 'failed'

const scan = ref<AiCacheScan | null>(null)
const scanFailed = ref(false)
const listings = ref<Record<AiCacheEngine, AiCacheListing>>({ llm: null, dit: null })
const states = ref<Record<AiCacheEngine, EngineState>>({ llm: 'reading', dit: 'reading' })
const deleting = ref(false)
const selected = ref<string[]>([])
// Kept apart from the confirm dialog's visibility: the dialog closes itself on either
// button, before the Delete handler runs, and the handler still needs to know what to delete.
const pending = ref<AiCacheEntry[] | null>(null)
const confirming = ref(false)
const outcome = ref('')
let latestLoad = 0

function text(key: string, values: Record<string, string | number> = {}): string {
  return Object.entries(values).reduce(
    (message, [name, value]) => message.replace(`{${name}}`, () => String(value)),
    i18nState[key] ?? key,
  )
}

const bytesOf = (entries: AiCacheEntry[]) => entries.reduce((sum, entry) => sum + entry.bytes, 0)

const sections = computed(() => {
  const entries = [
    ...ENGINES.flatMap((engine) => listings.value[engine] ?? []),
    ...(scan.value?.legacy ?? []),
  ]
  return [
    {
      key: 'kv',
      engine: 'llm' as const,
      title: text('AI_CACHE_KV_TITLE'),
      description: text('AI_CACHE_KV_DESCRIPTION'),
      entries: entries.filter((entry) => entry.engine === 'llm' && entry.type === 'kv_cache'),
    },
    {
      key: 'llm-weights',
      engine: 'llm' as const,
      title: text('AI_CACHE_LLM_WEIGHTS_TITLE'),
      description: text('AI_CACHE_WEIGHTS_DESCRIPTION'),
      entries: entries.filter((entry) => entry.engine === 'llm' && entry.type === 'weight'),
    },
    {
      key: 'dit-weights',
      engine: 'dit' as const,
      title: text('AI_CACHE_DIT_WEIGHTS_TITLE'),
      description: text('AI_CACHE_WEIGHTS_DESCRIPTION'),
      entries: entries.filter((entry) => entry.engine === 'dit'),
    },
  ].map((section) => ({ ...section, state: states.value[section.engine] }))
})
const selectedOf = (entries: AiCacheEntry[]) =>
  entries.filter((entry) => selected.value.includes(entry.id))
const notListed = (engine: AiCacheEngine) =>
  states.value[engine] === 'ready' && listings.value[engine] === null

// Reads the volume, then one engine after the other. A later call takes over whatever an
// earlier one had not read yet, so a reopened dialog never shows an older answer.
async function load(engines: AiCacheEngine[]) {
  const run = ++latestLoad
  const todo = ENGINES.filter(
    (engine) => engines.includes(engine) || states.value[engine] !== 'ready',
  )
  for (const engine of todo) states.value[engine] = 'reading'
  scanFailed.value = false
  try {
    const result = await window.electronAPI.aiCache.scan()
    if (run !== latestLoad) return
    if (!result.success) throw new Error(result.error)
    scan.value = result.data
    for (const engine of todo) {
      const listing = result.data.available ? await window.electronAPI.aiCache.list(engine) : null
      if (run !== latestLoad) return
      if (listing && !listing.success) throw new Error(listing.error)
      listings.value[engine] = listing?.data ?? null
      states.value[engine] = 'ready'
      const listed = new Set(
        sections.value.flatMap((section) => section.entries.map((entry) => entry.id)),
      )
      selected.value = selected.value.filter((id) => listed.has(id))
    }
  } catch (error) {
    if (run !== latestLoad) return
    scanFailed.value = scan.value === null
    for (const engine of todo) {
      if (states.value[engine] !== 'ready') states.value[engine] = 'failed'
    }
    errors.report(error, { userMessage: text('AI_CACHE_SCAN_FAILED') })
  }
}

watch(open, (isOpen) => {
  if (!isOpen) return
  scan.value = null
  listings.value = { llm: null, dit: null }
  outcome.value = ''
  selected.value = []
  void load(ENGINES)
})

function askToDelete(entries: AiCacheEntry[]) {
  pending.value = entries
  confirming.value = true
}

// Weights of an earlier aiDAPTIV version are one unnamed store for every model.
const entryName = (entry: AiCacheEntry) => entry.modelName || text('AI_CACHE_LEGACY_TAG')

function entryTags(entry: AiCacheEntry): string {
  const kind = entry.legacy
    ? entry.modelName && text('AI_CACHE_LEGACY_TAG')
    : entry.type === 'kv_cache' &&
      (entry.locked
        ? text('AI_CACHE_KV_LOCK_FOLDER', { name: entry.folderName })
        : text('AI_CACHE_KV_DYNAMIC'))
  return [kind, !entry.deletable && text('AI_CACHE_IN_USE_TAG')].filter(Boolean).join(' · ')
}

function toggle(id: string, checked: boolean) {
  selected.value = checked ? [...selected.value, id] : selected.value.filter((kept) => kept !== id)
}

async function confirmDelete() {
  const entries = pending.value
  pending.value = null
  confirming.value = false
  if (!entries) return
  const engines = ENGINES.filter((engine) => entries.some((entry) => entry.engine === engine))
  deleting.value = true
  outcome.value = ''
  for (const engine of engines) states.value[engine] = 'deleting'
  try {
    const result = await window.electronAPI.aiCache.delete({
      entryIds: entries.map((entry) => entry.id),
    })
    if (!result.success) throw new Error(result.error)
    if (result.data.outcome === 'work-in-flight') {
      outcome.value = text('AI_CACHE_BUSY')
    } else {
      const freed = text('AI_CACHE_FREED', { size: formatBytes(result.data.freedBytes) })
      outcome.value =
        result.data.inUse > 0
          ? `${freed} ${text('AI_CACHE_IN_USE', { count: result.data.inUse })}`
          : freed
    }
  } catch (error) {
    errors.report(error, { userMessage: text('AI_CACHE_DELETE_FAILED') })
  } finally {
    deleting.value = false
    await load(engines)
  }
}
</script>

<template>
  <Dialog v-model:open="open">
    <DialogContent class="max-w-xl">
      <DialogHeader>
        <DialogTitle>{{ text('AI_CACHE_TITLE') }}</DialogTitle>
        <DialogDescription>
          <template v-if="scan?.available">
            {{
              text('AI_CACHE_DESCRIPTION', {
                free: formatBytes(scan.freeBytes),
                total: formatBytes(scan.totalBytes),
              })
            }}
          </template>
          <template v-else-if="scan">{{ text('AI_CACHE_NOT_FOUND') }}</template>
          <template v-else-if="scanFailed">{{ text('AI_CACHE_SCAN_FAILED') }}</template>
          <span v-else role="status" class="flex items-center gap-2">
            <Spinner class="size-4" />{{ text('AI_CACHE_SCANNING') }}
          </span>
        </DialogDescription>
      </DialogHeader>

      <div v-if="scan?.available" class="flex flex-col gap-4 text-sm">
        <p v-if="notListed('llm')" class="text-muted-foreground">
          {{ text('AI_CACHE_LLM_NOT_LISTED') }}
        </p>
        <p v-if="notListed('dit')" class="text-muted-foreground">
          {{ text('AI_CACHE_DIT_NOT_LISTED') }}
        </p>
        <section
          v-for="section in sections"
          :key="section.key"
          role="group"
          :aria-label="section.title"
          class="flex flex-col gap-2"
        >
          <div class="flex items-center justify-between gap-2">
            <h3 class="font-medium">
              {{
                section.state === 'ready'
                  ? `${section.title} · ${formatBytes(bytesOf(section.entries))}`
                  : section.title
              }}
            </h3>
            <div class="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                :disabled="
                  deleting || section.state !== 'ready' || selectedOf(section.entries).length === 0
                "
                @click="askToDelete(selectedOf(section.entries))"
              >
                {{ text('AI_CACHE_DELETE_SELECTED') }}
              </Button>
              <Button
                variant="outline"
                size="sm"
                :disabled="deleting || section.state !== 'ready' || section.entries.length === 0"
                @click="askToDelete(section.entries)"
              >
                {{ text('AI_CACHE_DELETE_ALL') }}
              </Button>
            </div>
          </div>
          <p class="text-muted-foreground">{{ section.description }}</p>
          <p v-if="section.state === 'failed'" class="text-muted-foreground">
            {{ text('AI_CACHE_SCAN_FAILED') }}
          </p>
          <p
            v-else-if="section.state !== 'ready'"
            role="status"
            class="flex items-center gap-2 text-muted-foreground"
          >
            <Spinner class="size-4" />
            {{ text(section.state === 'deleting' ? 'AI_CACHE_DELETING' : 'AI_CACHE_SCANNING') }}
          </p>
          <ul v-else class="flex flex-col gap-1 max-h-40 overflow-y-auto">
            <li v-for="entry in section.entries" :key="entry.id" class="flex items-center gap-2">
              <Checkbox
                :aria-label="entryName(entry)"
                :model-value="selected.includes(entry.id)"
                :disabled="deleting"
                @update:model-value="(checked) => toggle(entry.id, checked === true)"
              />
              <span class="flex-1 truncate">{{ entryName(entry) }}</span>
              <span class="text-muted-foreground whitespace-nowrap">{{ entryTags(entry) }}</span>
              <span class="w-20 text-right whitespace-nowrap">{{ formatBytes(entry.bytes) }}</span>
            </li>
          </ul>
        </section>

        <p v-if="scan.other.count > 0" class="text-muted-foreground">
          {{
            text('AI_CACHE_OTHER', {
              count: scan.other.count,
              size: formatBytes(scan.other.bytes),
            })
          }}
        </p>
        <p v-if="outcome" role="status">{{ outcome }}</p>
      </div>
    </DialogContent>
  </Dialog>

  <AlertDialog v-model:open="confirming">
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{{ i18nState.BACKEND_CONFIRM }}</AlertDialogTitle>
        <AlertDialogDescription>
          {{ text('AI_CACHE_CONFIRM_DESCRIPTION', { size: formatBytes(bytesOf(pending ?? [])) }) }}
        </AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{{ i18nState.COM_CANCEL }}</AlertDialogCancel>
        <AlertDialogAction @click="confirmDelete">{{ i18nState.COM_DELETE }}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
</template>
