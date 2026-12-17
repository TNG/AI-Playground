import { useCloudMode } from '@/assets/js/store/cloudMode'
import { useErrors } from '@/assets/js/store/errors'
import { useI18N } from '@/assets/js/store/i18n'
import { useModelLibrary } from '@/assets/js/store/modelLibrary'
import { useModelPreferences } from '@/assets/js/store/modelPreferences'
import { useUIStore } from '@/assets/js/store/ui'
import { createAppError } from '@/assets/js/errors/appError'
import { modelEntryId } from '@/assets/js/models/library'
import { CLOUD_MODEL_PATH_KEY } from '@/assets/js/models/types'
import { fillTemplate } from '@/lib/fillTemplate'
import {
  CLOUD_THINKING_OFF_LABEL_KEYS,
  shapesStrippedBy,
  type CloudThinkingOffShape,
  type CloudThinkingOffToggles,
} from '@/lib/cloudReasoning'
import type {
  KernelCloudThinkingIgnoredEvent,
  KernelCloudThinkingLearnedEvent,
} from '@/types/kernelEvents'

// ── The renderer half of the cloud thinking-parameter learning ───────────────
//
// Main's staged retry (electron/chat/cloudThinkingRecovery) reports what a
// server rejected through the `cloud-thinking-learned` / `cloud-thinking-ignored`
// kernel events; this module turns them into the durable, user-visible record:
// the model's Edit-Capabilities state, which a later turn reads through
// resolveThinkingOffSelection, plus a notice with a button that opens the very
// dialog the state lives in. Everything learned is therefore visible and
// undoable, and nothing is learned silently.

/** One notice per provider+model per renderer run; a toggle storm must not nag. */
const ignoredNotified = new Set<string>()

function modelIdOf(event: { providerId: string; modelId: string }): string {
  return modelEntryId(CLOUD_MODEL_PATH_KEY, event.modelId)
}

function openCapabilitiesEditor(id: string): void {
  const ui = useUIStore()
  const library = useModelLibrary()
  ui.openModelLibrary()
  library.requestEdit(id)
}

/** The provider's off checkbox bundle, as the seed of a model's own override. */
function providerTogglesOf(providerId: string): CloudThinkingOffToggles {
  const cloudMode = useCloudMode()
  return cloudMode.providers.find((p) => p.id === providerId)?.thinkingOffToggles ?? {}
}

function labelListOf(
  shapes: readonly CloudThinkingOffShape[],
  languages: Record<string, string>,
): string {
  return shapes.map((shape) => languages[CLOUD_THINKING_OFF_LABEL_KEYS[shape]] ?? shape).join(', ')
}

function reportNotice(input: {
  userMessage: string
  technicalMessage: string
  severity: 'info' | 'warning'
  entryId: string
}): void {
  const errors = useErrors()
  const languages = useI18N().state
  errors.report(
    createAppError({
      category: 'inference',
      code: 'inference/cloud-thinking-learned',
      severity: input.severity,
      surface: 'toast',
      userMessage: input.userMessage,
      technicalMessage: input.technicalMessage,
      action: {
        label: languages.CLOUD_THINKING_OPEN_CAPABILITIES,
        run: () => openCapabilitiesEditor(input.entryId),
      },
    }),
  )
}

/**
 * Apply what the staged retry learned to the model's Edit-Capabilities state —
 * the durable record a later turn of the same model reads. The off direction's
 * partial strips land as unticked checkboxes (seeded from the provider's
 * bundle, so the list shows the full choice, not just the casualties); a full
 * strip of the off request means no off parameter exists for this server
 * ('none'); the ask direction only has an all-or-nothing record.
 */
export function handleCloudThinkingLearned(event: KernelCloudThinkingLearnedEvent): void {
  const modelPreferences = useModelPreferences()
  const languages = useI18N().state
  const entryId = modelIdOf(event)
  const existing = modelPreferences.get(entryId)?.capabilities ?? {}

  // Nothing worked — the turn failed on its own error; no state is written
  // (there is nothing true to record). The user is pointed at the one place a
  // human can pick a parameter that does pass.
  if (event.unresolved) {
    reportNotice({
      userMessage: fillTemplate(languages.CLOUD_THINKING_REJECTED_ALL ?? '', {
        model: event.modelId,
      }),
      technicalMessage: `${event.providerId}/${event.modelId} rejected every thinking parameter (${event.strippedKeys.join(', ')}) on a thinking-${event.direction} request`,
      severity: 'warning',
      entryId,
    })
    return
  }

  if (event.allStripped) {
    if (event.direction === 'ask') {
      modelPreferences.setCapabilities(entryId, { ...existing, thinkingAskRejected: true })
      reportNotice({
        userMessage: fillTemplate(languages.CLOUD_THINKING_ASK_REJECTED ?? '', {
          model: event.modelId,
        }),
        technicalMessage: `${event.providerId}/${event.modelId} rejected the thinking request; the ask is off`,
        severity: 'info',
        entryId,
      })
      return
    }
    // Off, everything stripped: the server accepts no off parameter at all.
    modelPreferences.setCapabilities(entryId, { ...existing, thinkingOffParam: 'none' })
    reportNotice({
      userMessage: fillTemplate(languages.CLOUD_THINKING_OFF_NONE_LEARNED ?? '', {
        model: event.modelId,
      }),
      technicalMessage: `${event.providerId}/${event.modelId} rejected every off parameter; switching off now sends nothing`,
      severity: 'info',
      entryId,
    })
    return
  }

  // Partial strips. Durable for the off direction (the checkboxes are the
  // record); the ask direction has no partial record — its same-run memory
  // (main's cache) carries the trim for the rest of the run.
  if (event.direction === 'off') {
    const shapes = shapesStrippedBy(event.strippedKeys)
    const toggles: CloudThinkingOffToggles = {
      ...providerTogglesOf(event.providerId),
      ...(existing.thinkingOffToggles ?? {}),
    }
    for (const shape of shapes) toggles[shape] = false
    modelPreferences.setCapabilities(entryId, { ...existing, thinkingOffToggles: toggles })
    reportNotice({
      userMessage: fillTemplate(languages.CLOUD_THINKING_PARAMS_REJECTED ?? '', {
        model: event.modelId,
        params: labelListOf(shapes, languages),
      }),
      technicalMessage: `${event.providerId}/${event.modelId} rejected ${event.strippedKeys.join(', ')} on a thinking-off request`,
      severity: 'info',
      entryId,
    })
    return
  }
  reportNotice({
    userMessage: fillTemplate(languages.CLOUD_THINKING_ASK_PARAMS_REJECTED ?? '', {
      model: event.modelId,
      params: event.strippedKeys.join(', '),
    }),
    technicalMessage: `${event.providerId}/${event.modelId} rejected ${event.strippedKeys.join(', ')} on a thinking-on request (this run only)`,
    severity: 'info',
    entryId,
  })
}

/**
 * A model still thought on a toggled-off turn: its server accepts the off
 * parameter and ignores it. One notice per provider+model per renderer run, and
 * never when the user already picked a mechanism word — an explicit choice is
 * not ours to second-guess with a nag.
 */
export function handleCloudThinkingIgnored(event: KernelCloudThinkingIgnoredEvent): void {
  const key = `${event.providerId}\u0000${event.modelId}`
  if (ignoredNotified.has(key)) return
  const modelPreferences = useModelPreferences()
  const languages = useI18N().state
  const entryId = modelIdOf(event)
  const existing = modelPreferences.get(entryId)?.capabilities
  if (existing?.thinkingOffParam !== undefined) return
  ignoredNotified.add(key)
  reportNotice({
    userMessage: fillTemplate(languages.CLOUD_THINKING_OFF_IGNORED ?? '', {
      model: event.modelId,
    }),
    technicalMessage: `${event.providerId}/${event.modelId} thought on a toggled-off turn; the off parameter was ignored`,
    severity: 'warning',
    entryId,
  })
}

export function resetCloudThinkingLedgerForTest(): void {
  ignoredNotified.clear()
}
