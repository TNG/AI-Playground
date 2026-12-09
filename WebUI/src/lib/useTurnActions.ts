import { computed } from 'vue'
import { useAgentMode } from '@/assets/js/store/agentMode'
import { useErrors } from '@/assets/js/store/errors'
import { useI18N } from '@/assets/js/store/i18n'
import { useImageGenerationPresets } from '@/assets/js/store/imageGenerationPresets'
import { useSessionAudio } from '@/assets/js/store/sessionAudio'
import { isCancellation } from '@/assets/js/errors/appError'
import type { TurnFooter } from '@/lib/turnTypes'

/** Which store re-runs and deletes a turn; a chat-engine turn is history, which none does. */
export type TurnOwner = 'media' | 'audio' | 'harness'

export function turnOwnerOf(footer: TurnFooter): TurnOwner | null {
  if (footer.rerun || footer.deletion?.owner === 'media') return 'media'
  if (footer.audioRerun || footer.deletion?.owner === 'audio') return 'audio'
  if (footer.harnessTurn) return 'harness'
  return null
}

/** An edit re-runs the turn from new prompt text. */
export type PromptEdit = { text: string }

/** Regenerate, Edit and Delete of one turn, each dispatched to the store that owns it. */
export function useTurnActions(footer: () => TurnFooter) {
  const agentMode = useAgentMode()
  const errors = useErrors()
  const imageGeneration = useImageGenerationPresets()
  const sessionAudio = useSessionAudio()
  const languages = useI18N().state

  const owner = computed(() => turnOwnerOf(footer()))

  const busyBy: Record<TurnOwner, () => boolean> = {
    media: () => imageGeneration.processing,
    audio: () => sessionAudio.processing,
    harness: () => agentMode.isSessionProcessing(footer().harnessTurn?.harnessSessionId ?? ''),
  }
  /** The owning store is mid-run; a delete or redo then would race the settle it takes out. */
  const busy = computed(() => (owner.value ? busyBy[owner.value]() : false))

  function report(error: unknown, code: string, userMessage?: string): void {
    if (isCancellation(error)) return
    errors.report(error, {
      category: 'generation',
      code,
      surface: 'toast',
      ...(userMessage ? { userMessage } : {}),
    })
  }

  async function regenerate(edit?: PromptEdit): Promise<void> {
    const current = footer()
    try {
      switch (owner.value) {
        case 'media':
          if (current.rerun)
            await imageGeneration.regenerate(
              edit ? { ...current.rerun, prompt: edit.text } : current.rerun,
            )
          return
        case 'audio':
          if (current.audioRerun)
            await sessionAudio.regenerate(
              edit ? { ...current.audioRerun, prompt: edit.text } : current.audioRerun,
            )
          return
        case 'harness':
          if (!current.harnessTurn) return
          if (edit) await agentMode.regenerateTurnWithPrompt(current.harnessTurn, edit.text)
          else await agentMode.regenerateTurn(current.harnessTurn)
          return
      }
    } catch (error) {
      report(
        error,
        'generation/submit-failed',
        owner.value === 'media' ? languages.SESSION_IMAGE_GENERATION_FAILED : undefined,
      )
    }
  }

  async function remove(): Promise<void> {
    const current = footer()
    try {
      switch (owner.value) {
        case 'media':
          if (current.deletion) await imageGeneration.deleteTurn(current.deletion)
          return
        case 'audio':
          if (current.deletion) await sessionAudio.deleteTurn(current.deletion)
          return
        case 'harness':
          if (current.harnessTurn) await agentMode.deleteTurns(current.harnessTurn)
      }
    } catch (error) {
      report(error, 'generation/delete-turn-failed')
    }
  }

  return { busy, blocked: busy, regenerate, remove }
}
