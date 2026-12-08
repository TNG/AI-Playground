import { computed } from 'vue'
import { useAgentMode } from '@/assets/js/store/agentMode'
import { useBackendServices } from '@/assets/js/store/backendServices'
import { useI18N } from '@/assets/js/store/i18n'
import { useProductMode } from '@/assets/js/store/productMode'
import { useTextInference } from '@/assets/js/store/textInference'
import { developerMode } from '@/assets/js/store/debugSettings'
import { hermesContextSize, hermesInstalled, type AgentHarness } from '@/lib/agentHarness'
import { hermesHarnessAvailable } from '@/lib/productModeFeatures'

/** Whether the open Session offers a harness choice, the choices, and the switch itself. */
export function useHarnessSwitch() {
  const agentMode = useAgentMode()
  const backendServices = useBackendServices()
  const productMode = useProductMode()
  const textInference = useTextInference()
  const languages = useI18N().state

  const supported = computed(
    () =>
      agentMode.sessionScoped &&
      hermesHarnessAvailable(productMode.productMode) &&
      ((developerMode() && hermesInstalled(backendServices.info)) ||
        agentMode.harness === 'hermes'),
  )

  const options = computed((): { value: AgentHarness; label: string; hint: string }[] => [
    {
      value: 'pi',
      label: languages.AGENT_SETTINGS_HARNESS_PI,
      hint: languages.AGENT_SETTINGS_HARNESS_PI_HINT,
    },
    {
      value: 'hermes',
      label: languages.AGENT_SETTINGS_HARNESS_HERMES,
      hint: languages.AGENT_SETTINGS_HARNESS_HERMES_HINT,
    },
  ])

  function switchHarness(next: AgentHarness) {
    agentMode.setHarness(next)
    if (agentMode.harness !== 'hermes' || textInference.backend !== 'llamaCPP') return
    const raised = hermesContextSize(
      textInference.contextSize,
      textInference.maxContextSizeFromModel,
    )
    if (raised === textInference.contextSize) return
    textInference.contextSize = raised
    textInference.markContextSizeEdited()
  }

  return { supported, options, switchHarness }
}
