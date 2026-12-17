import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolsForTurn } from '@/lib/storedSessionInference'
import type { AgentToolSpec } from '@/types/agentIpc'
import { turnMediaToolSettings } from '@/lib/mediaToolSettings'

// The live chat store stands for the open Session's settings; a stored turn must not read it.
const live = vi.hoisted(() => ({
  toolDelegationEnabled: true,
  tools: {} as Record<string, boolean>,
  workflows: {} as Record<string, boolean>,
  defaults: {} as Record<string, string>,
}))

vi.mock('@/assets/js/store/textInference', () => ({
  useTextInference: () => ({
    get toolDelegationEnabled() {
      return live.toolDelegationEnabled
    },
    isBuiltinToolEnabled: (name: string) => live.tools[name] ?? name !== 'captureScreenshot',
    isWorkflowPresetEnabled: (name: string) => live.workflows[name] ?? true,
    getDefaultWorkflow: (slot: string, available: string[]) =>
      live.defaults[slot] && available.includes(live.defaults[slot])
        ? live.defaults[slot]
        : (available[0] ?? null),
  }),
}))

const preset = (name: string, toolCategory: string, mediaType = 'image') => ({
  name,
  type: 'comfy',
  backend: 'comfyui',
  category: toolCategory,
  toolCategory,
  mediaType,
  description: `${name} purpose`,
  toolInstructions: `${name} guidelines`,
  settings: [],
})

vi.mock('@/assets/js/store/presets', () => ({
  usePresets: () => ({
    presets: [
      preset('Draft Image', 'create-images'),
      preset('HD Image', 'create-images'),
      preset('Pro Image', 'create-images'),
      preset('Edit By Prompt', 'edit-images'),
      preset('Image To 3D Model', 'edit-images', 'model3d'),
    ],
    isPresetHidden: () => false,
  }),
}))

vi.mock('@/assets/js/store/devPresets', () => ({
  DEV_PRESET_NAMES: new Set<string>(),
  dummyWorkflowsOnly: () => false,
}))

vi.mock('@/assets/js/store/models', () => ({ useModels: () => ({}) }))
vi.mock('@/assets/js/toast.ts', () => ({}))

const { getAgentToolSpecs } = await import('@/assets/js/tools/agentBridge')
type SpeechReadiness = Parameters<typeof getAgentToolSpecs>[1]
const { serializeMediaAgentInner } = await import('@/assets/js/agents/mediaAgent')
const { useCapabilityCatalog } = await import('@/assets/js/capabilityCatalog')

function stored(overrides: Partial<ToolsForTurn> = {}): ToolsForTurn {
  return {
    toolDelegationEnabled: true,
    builtinToolEnablement: {},
    builtinToolPresetEnablement: {},
    builtinToolDefaultPresets: {},
    onNpu: false,
    ...overrides,
  }
}

/** An Assistant turn's specs: switched-off items ship, for Enable Requests. */
const assistantSpecs = (tools?: ToolsForTurn, speech?: SpeechReadiness) =>
  getAgentToolSpecs(tools, speech, { offerSwitchedOff: true })

const onlyHdImage = { 'Draft Image': false, 'Pro Image': false }

function workflowEnum(spec: { inputSchema: Record<string, unknown> } | undefined): unknown {
  const properties = spec?.inputSchema.properties as Record<string, { enum?: unknown }>
  return properties.workflow.enum
}

function requiredOf(spec: { inputSchema: Record<string, unknown> } | undefined): unknown[] {
  return (spec?.inputSchema.required as unknown[] | undefined) ?? []
}

beforeEach(() => {
  live.toolDelegationEnabled = true
  live.tools = {}
  live.workflows = {}
  live.defaults = {}
})

describe('a stored turn with delegation off', () => {
  it('lists generateImage every Media Preset, naming the switched-off ones apart', () => {
    const specs = assistantSpecs(
      stored({ toolDelegationEnabled: false, builtinToolPresetEnablement: onlyHdImage }),
    )
    const generate = specs.find((spec) => spec.name === 'generateImage')

    expect(workflowEnum(generate)).toEqual(['Draft Image', 'HD Image', 'Pro Image'])
    expect(generate?.defaultWorkflow).toBe('HD Image')
    expect(generate?.allowedWorkflows).toEqual(['HD Image'])
    expect(generate?.switchedOffWorkflows).toEqual(['Draft Image', 'Pro Image'])
  })

  it('changes only the on/off lists when a Media Preset is switched on', () => {
    const before = assistantSpecs(
      stored({ toolDelegationEnabled: false, builtinToolPresetEnablement: onlyHdImage }),
    )
    const after = assistantSpecs(
      stored({
        toolDelegationEnabled: false,
        builtinToolPresetEnablement: { 'Draft Image': false },
      }),
    )
    const strip = ({ allowedWorkflows: _on, switchedOffWorkflows: _off, ...rest }: AgentToolSpec) =>
      rest

    expect(after.map(strip)).toEqual(before.map(strip))
    expect(after.find((spec) => spec.name === 'generateImage')?.switchedOffWorkflows).toEqual([
      'Draft Image',
    ])
    expect(after.find((spec) => spec.name === 'generateImage')?.description).toContain(
      'Draft Image guidelines',
    )
  })

  it("uses the stored default workflows, not the window's", () => {
    live.defaults = { 'comfyUI:image': 'Pro Image' }
    const specs = assistantSpecs(
      stored({
        toolDelegationEnabled: false,
        builtinToolDefaultPresets: { 'comfyUI:image': 'HD Image' },
      }),
    )
    expect(specs.find((spec) => spec.name === 'generateImage')?.defaultWorkflow).toBe('HD Image')
  })

  it('lists editImage its switched-off edit workflows apart', () => {
    const specs = assistantSpecs(
      stored({
        toolDelegationEnabled: false,
        builtinToolPresetEnablement: { 'Image To 3D Model': false },
      }),
    )
    const edit = specs.find((spec) => spec.name === 'editImage')
    expect(workflowEnum(edit)).toEqual(['Edit By Prompt', 'Image To 3D Model'])
    expect(edit?.allowedWorkflows).toEqual(['Edit By Prompt'])
    expect(edit?.switchedOffWorkflows).toEqual(['Image To 3D Model'])
    expect(edit?.defaultWorkflow).toBe('Edit By Prompt')
  })

  it('lets the model omit workflow and batch size, which main fills from the defaults', () => {
    const specs = assistantSpecs(stored({ toolDelegationEnabled: false }))
    const generate = specs.find((spec) => spec.name === 'generateImage')
    const edit = specs.find((spec) => spec.name === 'editImage')
    expect(requiredOf(generate)).not.toContain('workflow')
    expect(requiredOf(generate)).not.toContain('batchSize')
    expect(requiredOf(edit)).not.toContain('workflow')
  })

  it('lists generateImage marked as the switched-off Generate media Tool, for an Enable Request', () => {
    const specs = assistantSpecs(
      stored({ toolDelegationEnabled: false, builtinToolEnablement: { comfyUI: false } }),
    )
    expect(specs.find((spec) => spec.name === 'generateImage')?.switchedOffTool).toBe('comfyUI')
    expect(specs.find((spec) => spec.name === 'editImage')?.switchedOffTool).toBeUndefined()
  })

  it('gets no image tool when its settings enable none of its workflows', () => {
    const specs = assistantSpecs(
      stored({
        toolDelegationEnabled: false,
        builtinToolPresetEnablement: { ...onlyHdImage, 'HD Image': false },
      }),
    )
    expect(specs.map((spec) => spec.name)).not.toContain('generateImage')
  })
})

describe('a stored turn with delegation on', () => {
  it('keeps the media tool with both media Tools switched off, for the Media Specialist to ask', () => {
    const tools = stored({ builtinToolEnablement: { comfyUI: false, comfyUiImageEdit: false } })
    const inner = serializeMediaAgentInner(turnMediaToolSettings(tools), {
      offerSwitchedOff: true,
    })

    expect(assistantSpecs(tools).map((spec) => spec.name)).toContain('media')
    expect(inner?.repairData.comfyUI?.toolSwitchedOff).toBe(true)
    expect(inner?.repairData.comfyUiImageEdit?.toolSwitchedOff).toBe(true)
  })

  it('gets no media tool when no Media Preset is switched on', () => {
    const none = { 'HD Image': false, 'Edit By Prompt': false, 'Image To 3D Model': false }
    const specs = assistantSpecs(
      stored({ builtinToolPresetEnablement: { ...onlyHdImage, ...none } }),
    )
    expect(specs.map((spec) => spec.name)).not.toContain('media')
  })

  it("keeps the media tool when the window's toggles are off but its own are on", () => {
    live.tools = { comfyUI: false, comfyUiImageEdit: false }
    expect(assistantSpecs(stored()).map((spec) => spec.name)).toContain('media')
  })

  it("hands the specialist only the turn's enabled workflows", () => {
    const tools = stored({
      builtinToolEnablement: { comfyUiImageEdit: false },
      builtinToolPresetEnablement: onlyHdImage,
    })
    const inner = serializeMediaAgentInner(turnMediaToolSettings(tools))

    expect(inner?.toolSpecs.map((spec) => spec.name)).toEqual(['comfyUI'])
    expect(workflowEnum(inner?.toolSpecs[0])).toEqual(['HD Image'])
    expect(inner?.toolSpecs[0].description).not.toContain('Draft Image')
    expect(inner?.repairData).toEqual({
      comfyUI: { names: ['HD Image'], defaultWorkflow: 'HD Image' },
    })
  })

  it('names the Media Presets the turn switched off, for the Media Specialist to ask for', () => {
    const tools = stored({
      builtinToolPresetEnablement: { 'Draft Image': false, 'Edit By Prompt': false },
    })
    const inner = serializeMediaAgentInner(turnMediaToolSettings(tools), {
      offerSwitchedOff: true,
    })

    expect(inner?.repairData.comfyUI).toMatchObject({
      names: ['HD Image', 'Pro Image'],
      switchedOff: ['Draft Image'],
    })
    expect(inner?.repairData.comfyUiImageEdit).toMatchObject({
      names: ['Image To 3D Model'],
      switchedOff: ['Edit By Prompt'],
    })
  })

  it('describes the switched-off Media Presets to the Media Specialist, defaulting to a switched-on one', () => {
    const tools = stored({ builtinToolPresetEnablement: { 'Draft Image': false } })
    const inner = serializeMediaAgentInner(turnMediaToolSettings(tools), {
      offerSwitchedOff: true,
    })
    const generate = inner?.toolSpecs.find((spec) => spec.name === 'comfyUI')

    expect(generate?.description).toContain('Draft Image')
    expect(inner?.repairData.comfyUI?.defaultWorkflow).not.toBe('Draft Image')
  })

  // Every preset's guidelines and inputs pushed the specialist's prompt past an 8k window.
  it('describes a switched-off Media Preset to the Media Specialist by its purpose alone', () => {
    const tools = stored({ builtinToolPresetEnablement: { 'Draft Image': false } })
    const inner = serializeMediaAgentInner(turnMediaToolSettings(tools), {
      offerSwitchedOff: true,
    })
    const description = inner?.toolSpecs.find((spec) => spec.name === 'comfyUI')?.description

    expect(description).toContain('Draft Image purpose')
    expect(inner?.guidelines?.map((g) => g.workflow)).not.toContain('Draft Image')
    expect(inner?.guidelines).toContainEqual({
      workflow: 'HD Image',
      text: 'HD Image guidelines',
      isDefault: true,
    })
    expect(workflowEnum(inner?.toolSpecs.find((spec) => spec.name === 'comfyUI'))).toContain(
      'Draft Image',
    )
  })

  it('ships the Media Specialist its guidelines beside the description, marking the defaults', () => {
    const inner = serializeMediaAgentInner(turnMediaToolSettings(stored({})))
    const specs = inner?.toolSpecs ?? []

    for (const spec of specs) expect(spec.description).not.toContain(' guidelines')
    expect(specs.find((spec) => spec.name === 'comfyUI')?.description).toContain(
      '- Pro Image: Pro Image purpose',
    )
    expect(inner?.guidelines).toEqual([
      { workflow: 'Draft Image', text: 'Draft Image guidelines', isDefault: true },
      { workflow: 'HD Image', text: 'HD Image guidelines', isDefault: false },
      { workflow: 'Pro Image', text: 'Pro Image guidelines', isDefault: false },
      { workflow: 'Edit By Prompt', text: 'Edit By Prompt guidelines', isDefault: true },
      { workflow: 'Image To 3D Model', text: 'Image To 3D Model guidelines', isDefault: true },
    ])
  })

  it('keeps a switched-off media Tool in the catalog, marked, for the Media Specialist to ask for', () => {
    const tools = stored({ builtinToolEnablement: { comfyUI: false } })
    const inner = serializeMediaAgentInner(turnMediaToolSettings(tools), {
      offerSwitchedOff: true,
    })

    expect(inner?.toolSpecs.map((spec) => spec.name)).toEqual(['comfyUI', 'comfyUiImageEdit'])
    expect(inner?.repairData.comfyUI).toMatchObject({
      names: ['Draft Image', 'HD Image', 'Pro Image'],
      toolSwitchedOff: true,
    })
    expect(inner?.repairData.comfyUiImageEdit?.toolSwitchedOff).toBeUndefined()
  })

  it('leaves a switched-off media Tool out when the catalog offers nothing switched off', () => {
    const tools = stored({ builtinToolEnablement: { comfyUiImageEdit: false } })
    const inner = serializeMediaAgentInner(turnMediaToolSettings(tools))

    expect(inner?.toolSpecs.map((spec) => spec.name)).toEqual(['comfyUI'])
  })
})

describe('a live turn', () => {
  it("reads the window's settings, as before", () => {
    live.toolDelegationEnabled = false
    live.workflows = { 'Pro Image': false }
    live.defaults = { 'comfyUI:image': 'HD Image' }
    const generate = assistantSpecs().find((spec) => spec.name === 'generateImage')

    expect(workflowEnum(generate)).toEqual(['Draft Image', 'HD Image', 'Pro Image'])
    expect(generate?.switchedOffWorkflows).toEqual(['Pro Image'])
    expect(generate?.defaultWorkflow).toBe('HD Image')
  })

  it("hands the specialist the window's workflows", () => {
    live.workflows = { 'Draft Image': false }
    const inner = serializeMediaAgentInner()
    expect(inner?.repairData.comfyUI?.names).toEqual(['HD Image', 'Pro Image'])
    expect(inner?.repairData.comfyUiImageEdit?.names).toEqual([
      'Edit By Prompt',
      'Image To 3D Model',
    ])
  })
})

describe('the Tools the assistant calls directly', () => {
  const ready = { synthesize: true, transcribe: true }
  const byName = (specs: ReturnType<typeof getAgentToolSpecs>, name: string) =>
    specs.find((spec) => spec.name === name)

  it('ships a switched-off one marked, for main to register hidden', () => {
    const specs = assistantSpecs(
      stored({ builtinToolEnablement: { synthesizeTextToSpeech: false } }),
      ready,
    )
    expect(byName(specs, 'synthesizeTextToSpeech')?.switchedOffTool).toBeTruthy()
    expect(byName(specs, 'transcribeAudio')?.switchedOffTool).toBeUndefined()
    expect(byName(specs, 'captureScreenshot')?.switchedOffTool).toBeTruthy()
  })

  it('ships the speech Tools switched off on an NPU unless the Session turned them on', () => {
    const specs = assistantSpecs(stored({ onNpu: true }), ready)
    expect(byName(specs, 'synthesizeTextToSpeech')?.switchedOffTool).toBeTruthy()
    expect(byName(specs, 'transcribeAudio')?.switchedOffTool).toBeTruthy()
  })

  it('says why a speech Tool cannot work when no engine is set up', () => {
    const specs = assistantSpecs(stored(), { synthesize: false, transcribe: true })
    expect(byName(specs, 'synthesizeTextToSpeech')?.unavailableReason).toMatch(/engine/)
    expect(byName(specs, 'transcribeAudio')?.unavailableReason).toBeUndefined()
  })
})

describe('a turn that offers nothing switched off', () => {
  const ready = { synthesize: true, transcribe: true }
  const offerNothing = { offerSwitchedOff: false }

  it('ships no switched-off Tool or Media Preset', () => {
    const specs = getAgentToolSpecs(
      stored({
        toolDelegationEnabled: false,
        builtinToolEnablement: { synthesizeTextToSpeech: false, comfyUiImageEdit: false },
        builtinToolPresetEnablement: onlyHdImage,
      }),
      ready,
      offerNothing,
    )
    const generate = specs.find((spec) => spec.name === 'generateImage')

    expect(specs.map((spec) => spec.name)).toEqual(['generateImage', 'transcribeAudio'])
    expect(workflowEnum(generate)).toEqual(['HD Image'])
    expect(generate?.switchedOffWorkflows).toBeUndefined()
  })

  it('gets no media tool when both media Tools are switched off', () => {
    const tools = stored({ builtinToolEnablement: { comfyUI: false, comfyUiImageEdit: false } })
    expect(getAgentToolSpecs(tools, ready, offerNothing).map((spec) => spec.name)).not.toContain(
      'media',
    )
  })
})

describe('the settings view of the Capability catalog', () => {
  it('asks main about the switched-on Tools only, so Media generation with every Tool off is not offered', async () => {
    const listCapabilities = vi.fn(async (_query: { toolSpecs: AgentToolSpec[] }) => [])
    vi.stubGlobal('window', { electronAPI: { agentMode: { listCapabilities } } })
    const mediaTools = turnMediaToolSettings(
      stored({
        builtinToolEnablement: {
          comfyUI: false,
          comfyUiImageEdit: false,
          synthesizeTextToSpeech: false,
          transcribeAudio: false,
        },
      }),
    )

    await useCapabilityCatalog({ workspaceDir: '/work', mediaTools }).refresh()

    expect(listCapabilities.mock.calls[0][0].toolSpecs).toEqual([])
    vi.unstubAllGlobals()
  })
})
