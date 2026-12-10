import { acceptHMRUpdate, defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { useErrors } from '@/assets/js/store/errors'
import { useI18N } from '@/assets/js/store/i18n'
import { connectKernelEventStream } from '@/assets/js/projection/kernelProjection'
import { createAppError } from '@/assets/js/errors/appError'
import type { HermesDashboardProblem, HermesDashboardState } from '@/types/agentIpc'

/** Opening the Hermes dashboard, as the kernel reports it; every window shows the same start. */
export const useHermesDashboard = defineStore('hermesDashboard', () => {
  const errors = useErrors()
  const i18n = useI18N()

  const state = ref<HermesDashboardState>({ status: 'idle' })
  const starting = computed(() => state.value.status === 'starting')

  /** What the start waits on, for the button and its tooltip. */
  const startingLabel = computed(() => {
    const languages = i18n.state
    if (state.value.status !== 'starting') return null
    if (state.value.phase === 'gateway') return languages.SETTINGS_HERMES_STARTING_GATEWAY
    if (state.value.phase === 'build') return languages.SETTINGS_HERMES_STARTING_BUILD
    return languages.SETTINGS_HERMES_STARTING_SERVER
  })

  function problemMessage(problem: HermesDashboardProblem | undefined): string {
    const languages = i18n.state
    if (problem === 'not-installed') return languages.SETTINGS_HERMES_OPEN_NOT_INSTALLED
    if (problem === 'sandbox') return languages.SETTINGS_HERMES_OPEN_SANDBOX_UNAVAILABLE
    if (problem === 'gateway') return languages.SETTINGS_HERMES_OPEN_GATEWAY_FAILED
    if (problem === 'exited') return languages.SETTINGS_HERMES_OPEN_EXITED
    if (problem === 'timeout') return languages.SETTINGS_HERMES_OPEN_TIMEOUT
    return languages.SETTINGS_HERMES_OPEN_FAILED
  }

  async function open(harnessSessionId?: string): Promise<void> {
    const result = await window.electronAPI.hermes.openDashboard(harnessSessionId)
    if (result.success || result.problem === 'stopped') return
    errors.report(
      createAppError({
        category: 'backend',
        code: 'hermes/open-dashboard-failed',
        severity: 'error',
        surface: 'toast',
        userMessage: problemMessage(result.problem),
        technicalMessage: result.error,
      }),
    )
  }

  if (typeof window !== 'undefined' && window.electronAPI) {
    const projection = connectKernelEventStream(
      (event) => {
        if (event.type === 'hermes-dashboard') state.value = event.state
      },
      (snapshot) => {
        if (snapshot.state.hermesDashboard) state.value = snapshot.state.hermesDashboard
      },
    )
    projection.ready.catch(() => {})
    if (import.meta.hot) import.meta.hot.dispose(() => projection.dispose())
  }

  return { state, starting, startingLabel, open }
})

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useHermesDashboard, import.meta.hot))
}
