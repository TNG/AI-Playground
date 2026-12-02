<script setup lang="ts">
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { EllipsisHorizontalIcon } from '@heroicons/vue/24/solid'
import { useI18N } from '@/assets/js/store/i18n'
import type { ModelEntry } from '@/assets/js/models/types'
import { useRendersWorkstation } from '@/lib/thinClient'

const props = defineProps<{
  entry: ModelEntry
  /** Destructive actions are unavailable on a read-only model folder. */
  readOnly: boolean
}>()

const emit = defineEmits<{
  (e: 'download'): void
  (e: 'reveal'): void
  (e: 'edit'): void
  (e: 'reset-capabilities'): void
  (e: 'toggle-favorite'): void
  (e: 'remove-from-list'): void
  (e: 'delete'): void
}>()

const i18nState = useI18N().state
// The model's folder is on the workstation; revealing it would open a window over there.
const rendersWorkstation = useRendersWorkstation()

// The menu hands focus back to its trigger once it has closed, which would pull it out of the
// dialog an item just opened, and Escape would no longer reach that dialog.
let openedDialog = false

function openDialog(event: 'edit' | 'delete') {
  openedDialog = true
  if (event === 'edit') emit('edit')
  else emit('delete')
}

function onCloseAutoFocus(event: Event) {
  if (openedDialog) event.preventDefault()
  openedDialog = false
}

// The trigger is an icon-only button, so its accessible name has to name the row
// it belongs to — one "…" per row is otherwise indistinguishable from the next.
const actionsLabel = computed(() =>
  (i18nState.MODEL_MANAGER_ROW_ACTIONS ?? '').replace('{label}', props.entry.label),
)

// Capabilities only mean anything for chat models; a checkpoint has none.
const canEditCapabilities = computed(() => props.entry.useCase === 'llm')
const canDelete = computed(
  () => props.entry.downloaded && !!props.entry.absolutePath && !props.readOnly,
)
</script>

<template>
  <DropdownMenu>
    <DropdownMenuTrigger as-child>
      <button
        class="flex size-6 items-center justify-center rounded hover:bg-muted"
        :aria-label="actionsLabel"
      >
        <EllipsisHorizontalIcon class="size-4 text-muted-foreground" />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent
      align="end"
      @close-auto-focus="onCloseAutoFocus"
      class="min-w-[220px] rounded-md border border-border bg-card p-[3px] z-[100]"
    >
      <DropdownMenuItem
        v-if="!entry.downloaded"
        class="px-3 py-1.5 text-sm text-foreground hover:bg-muted"
        @click="emit('download')"
      >
        {{ languages.MODEL_MANAGER_ACTION_DOWNLOAD }}
      </DropdownMenuItem>
      <DropdownMenuItem
        v-if="entry.downloaded && entry.absolutePath && !rendersWorkstation"
        class="px-3 py-1.5 text-sm text-foreground hover:bg-muted"
        @click="emit('reveal')"
      >
        {{ languages.MODEL_MANAGER_ACTION_SHOW_IN_FOLDER }}
      </DropdownMenuItem>
      <DropdownMenuItem
        v-if="canEditCapabilities"
        class="px-3 py-1.5 text-sm text-foreground hover:bg-muted"
        @click="openDialog('edit')"
      >
        {{ languages.MODEL_MANAGER_ACTION_EDIT_CAPABILITIES }}
      </DropdownMenuItem>
      <DropdownMenuItem
        v-if="canEditCapabilities && entry.hasCapabilityOverrides"
        class="px-3 py-1.5 text-sm text-foreground hover:bg-muted"
        @click="emit('reset-capabilities')"
      >
        {{ languages.MODEL_MANAGER_ACTION_RESET_CAPABILITIES }}
      </DropdownMenuItem>
      <DropdownMenuSeparator class="bg-border" />
      <DropdownMenuItem
        class="px-3 py-1.5 text-sm text-foreground hover:bg-muted"
        @click="emit('toggle-favorite')"
      >
        {{
          entry.favorite
            ? languages.MODEL_MANAGER_ACTION_UNFAVORITE
            : languages.MODEL_MANAGER_ACTION_FAVORITE
        }}
      </DropdownMenuItem>
      <template v-if="entry.source === 'custom' || canDelete">
        <DropdownMenuSeparator class="bg-border" />
        <DropdownMenuItem
          v-if="entry.source === 'custom'"
          class="px-3 py-1.5 text-sm text-foreground hover:bg-muted"
          @click="emit('remove-from-list')"
        >
          {{ languages.MODEL_MANAGER_ACTION_REMOVE_FROM_LIST }}
        </DropdownMenuItem>
        <DropdownMenuItem
          v-if="canDelete"
          class="px-3 py-1.5 text-sm text-destructive hover:bg-destructive/10"
          @click="openDialog('delete')"
        >
          {{ languages.MODEL_MANAGER_ACTION_DELETE }}
        </DropdownMenuItem>
      </template>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
