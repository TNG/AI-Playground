import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick, reactive } from 'vue'

const agentMode = reactive({
  harness: 'hermes',
  sessionScoped: true,
  openSessionId: 's-1',
  workspaceDir: '/tmp/ws',
  capabilities: ['media'],
  hermesIdleTarget: vi.fn(async () => ({ sessionId: 's-1' })),
})
const textInference = reactive({
  backend: 'llamaCPP',
  activeModel: 'm',
  contextSize: 32768,
  aipgToolsEnabled: true,
  toolDelegationEnabled: true,
  builtinToolEnablement: {} as Record<string, boolean>,
  builtinToolPresetEnablement: {} as Record<string, boolean>,
  builtinToolDefaultPresets: {} as Record<string, string>,
  llmModels: [],
})

vi.mock('@/assets/js/store/agentMode', () => ({ useAgentMode: () => agentMode }))
vi.mock('@/assets/js/store/agentTasks', () => ({ useAgentTasks: () => ({}) }))
vi.mock('@/assets/js/store/cloudMode', () => ({
  useCloudMode: () => reactive({ selectedProviderId: null, providers: [] }),
}))
vi.mock('@/assets/js/store/textInference', () => ({ useTextInference: () => textInference }))
vi.mock('@/assets/js/projection/kernelProjection', () => ({
  connectKernelEventStream: () => ({ ready: Promise.resolve(), dispose: () => undefined }),
}))

import { useHermesModelSync } from '@/assets/js/store/hermesModelSync'

const setIdleTarget = vi.fn(async () => undefined)

async function settle() {
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('hermesModelSync', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { electronAPI: { hermes: { setIdleTarget } } })
    setActivePinia(createPinia())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('rebuilds the dashboard tools when a media tool or Media Preset is switched off', async () => {
    useHermesModelSync()
    await settle()
    expect(setIdleTarget).toHaveBeenCalledTimes(1)

    textInference.builtinToolPresetEnablement = { Fancy: false }
    await settle()
    expect(setIdleTarget).toHaveBeenCalledTimes(2)

    textInference.builtinToolEnablement = { comfyUI: false }
    await settle()
    expect(setIdleTarget).toHaveBeenCalledTimes(3)
  })
})
