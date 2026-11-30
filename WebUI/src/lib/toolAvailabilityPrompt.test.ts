import { describe, it, expect } from 'vitest'
import {
  ghostToolsFor,
  toolAvailabilitySection,
  withToolAvailability,
} from './toolAvailabilityPrompt'
import type { ToolAvailabilityInput } from './toolAvailabilityPrompt'

/** Everything on and available: the fully-enabled baseline (empty section). */
function baseInput(overrides: Partial<ToolAvailabilityInput> = {}): ToolAvailabilityInput {
  return {
    surface: 'chat',
    modelSupportsToolCalling: true,
    builtinToolsEnabled: true,
    isToolEnabled: () => true,
    delegationEnabled: true,
    modelSupportsVision: true,
    generateWorkflowsAvailable: true,
    editWorkflowsAvailable: true,
    screenshotWindowSelected: true,
    ttsAvailable: true,
    transcriptionAvailable: true,
    mcpEnabled: true,
    mcpServers: [],
    mcpSelectedIds: [],
    ...overrides,
  }
}

describe('toolAvailabilitySection', () => {
  it('says nothing when every tool is available, every server is in use and the model has every capability', () => {
    expect(toolAvailabilitySection(baseInput())).toBe('')
  })

  it('tells the model it cannot see images and to suggest a vision model', () => {
    const section = toolAvailabilitySection(baseInput({ modelSupportsVision: false }))
    expect(section).toContain('Vision')
    expect(section).toContain('this model cannot process images')
    expect(section).toContain('switch to a vision-capable model in the model selector')
    // Everything else is on: the block still names what the model can call.
    expect(section).toContain('Tools you can call right now:')
  })

  it('flags a non-agentic model on the agent surface only', () => {
    const agent = toolAvailabilitySection(
      baseInput({ surface: 'agent', modelSupportsAgentic: false }),
    )
    expect(agent).toContain('Agentic work')
    expect(agent).toContain('This model is not agentic (not reliable at multi-step tool use)')
    expect(agent).toContain('so the session runs without the file and shell tools and Game Studio')
    expect(agent).toContain("switch to an agentic-capable model in the session's model settings")

    // Chat has no agentic concept: the flag is ignored there.
    expect(toolAvailabilitySection(baseInput({ modelSupportsAgentic: false }))).toBe('')
  })

  it('adds the standing first-reply announcement to the agentic limitation', () => {
    const section = toolAvailabilitySection(
      baseInput({ surface: 'agent', modelSupportsAgentic: false }),
    )
    expect(section).toContain(
      'In your first reply of the session, tell the user this model is not agentic ' +
        '(not reliable at multi-step tool use) and that they can switch to an agentic-capable ' +
        "model in the session's model settings",
    )
    // The announcement stands on its own line, after the entries.
    expect(
      section.split('\n').filter((line) => line.startsWith('In your first reply')),
    ).toHaveLength(1)
  })

  it('claims only Game Studio for a non-agentic model on a custom-prompt session', () => {
    const section = toolAvailabilitySection(
      baseInput({ surface: 'agent', modelSupportsAgentic: false, presetOwnsPrompt: false }),
    )
    expect(section).toContain('so Game Studio is unavailable this session')
    expect(section).not.toContain('without the file and shell tools')
  })

  it('mentions the agentic model switch on the agent surface with the session wording', () => {
    const section = toolAvailabilitySection(
      baseInput({ surface: 'agent', modelSupportsVision: false, modelSupportsAgentic: false }),
    )
    expect(section).toContain("vision-capable model in the session's model settings")
  })

  it('explains that a model without tool calling can use no tools at all', () => {
    const section = toolAvailabilitySection(baseInput({ modelSupportsToolCalling: false }))
    expect(section).toContain('does not support tool calling')
    expect(section).toContain('media generation')
    expect(section).toContain('tell them the app supports it')
  })

  it('lists a disabled tool with its description, reason and the directive', () => {
    const section = toolAvailabilitySection(
      baseInput({ isToolEnabled: (name) => name !== 'browseWeb' }),
    )
    expect(section).toContain('Tool availability:')
    expect(section).toContain('Tools you can call right now:')
    expect(section).toContain('Browse the web')
    expect(section).toContain(
      "disabled — the user can enable it in the preset's Built-in tools settings",
    )
  })

  it('leads with the do-not-decline directive whenever it says anything', () => {
    const section = toolAvailabilitySection(baseInput({ ttsAvailable: false }))
    const [heading, directive] = section.split('\n')
    expect(heading).toBe('Tool availability:')
    expect(directive).toContain('do not just say you cannot do it')
  })

  it('counts every tool as unavailable when the master switch is off', () => {
    const section = toolAvailabilitySection(baseInput({ builtinToolsEnabled: false }))
    expect(section).toContain('built-in tools are turned off for this preset')
    expect(section).not.toContain('Tools you can call right now:')
  })

  it('gives the screenshot tool its vision and window reasons', () => {
    const noVision = toolAvailabilitySection(
      baseInput({
        modelSupportsVision: false,
      }),
    )
    expect(noVision).toContain('Capture screenshot')
    expect(noVision).toContain('requires a vision-capable model')

    const noWindow = toolAvailabilitySection(
      baseInput({
        modelSupportsVision: true,
        screenshotWindowSelected: false,
      }),
    )
    expect(noWindow).toContain('requires a window to be selected for capture')
  })

  it('names missing speech engines as the reason', () => {
    const section = toolAvailabilitySection(baseInput({ ttsAvailable: false }))
    expect(section).toContain('Text To Speech')
    expect(section).toContain('no text-to-speech engine is configured')

    const stt = toolAvailabilitySection(baseInput({ transcriptionAvailable: false }))
    expect(stt).toContain('Speech To Text')
    expect(stt).toContain('no speech-to-text engine is available')
  })

  describe('media delegation', () => {
    it('reports the comfy pair as one available media tool when delegation covers it', () => {
      const section = toolAvailabilitySection(baseInput())
      // Fully enabled: nothing to say at all.
      expect(section).toBe('')
    })

    it('folds the pair into one unavailable entry when no workflow is left', () => {
      const section = toolAvailabilitySection(
        baseInput({ generateWorkflowsAvailable: false, editWorkflowsAvailable: false }),
      )
      expect(section).toContain('Media generation')
      expect(section).toContain('no workflows are enabled for them')
      expect(section).not.toContain('Generate media:')
    })

    it('says the media tools are disabled when both toggles are off', () => {
      const section = toolAvailabilitySection(
        baseInput({ isToolEnabled: (name) => name !== 'comfyUI' && name !== 'comfyUiImageEdit' }),
      )
      expect(section).toContain('Media generation')
      expect(section).toContain(
        "disabled — the user can enable it in the preset's Built-in tools settings",
      )
    })

    it('lists the two comfy tools separately when delegation is off', () => {
      const section = toolAvailabilitySection(
        baseInput({
          delegationEnabled: false,
          isToolEnabled: (name) => name !== 'comfyUI',
        }),
      )
      expect(section).toContain('Generate media')
      expect(section).toContain('disabled — the user can enable it')
      // The edit tool stays available and is not called unavailable.
      expect(section).not.toContain('Transform image:')
    })

    it('keeps the pair available when only one branch has workflows', () => {
      const section = toolAvailabilitySection(baseInput({ generateWorkflowsAvailable: false }))
      expect(section).not.toContain('Media generation:')
    })
  })

  describe('MCP servers', () => {
    const servers = [
      { id: 'files', name: 'Files' },
      { id: 'weather', name: 'Weather' },
    ]

    it('names selected servers as available', () => {
      const section = toolAvailabilitySection(
        baseInput({
          mcpServers: servers,
          mcpSelectedIds: ['weather'],
          isToolEnabled: () => false,
        }),
      )
      expect(section).toContain('MCP server Weather')
      expect(section).toContain('MCP server Files')
    })

    it('lists a configured server that is not selected for the preset', () => {
      const section = toolAvailabilitySection(
        baseInput({
          mcpServers: servers,
          mcpSelectedIds: ['weather'],
          isToolEnabled: () => false,
        }),
      )
      expect(section).toContain('configured but not selected for this preset')
    })

    it('reports MCP tools turned off for the preset as one entry', () => {
      const section = toolAvailabilitySection(
        baseInput({
          mcpServers: servers,
          mcpEnabled: false,
          mcpSelectedIds: [],
          isToolEnabled: () => false,
        }),
      )
      expect(section).toContain('MCP tools are turned off for this preset')
      expect(section).not.toContain('not selected for this preset')
    })
  })

  describe('session capabilities', () => {
    const ALL_CAPABILITY_IDS = [
      'files',
      'web',
      'rag',
      'web-debug',
      'web-screenshot',
      'memory',
      'notify',
    ]
    const capInput = (overrides: Partial<ToolAvailabilityInput> = {}) =>
      baseInput({ surface: 'agent', turnCapabilities: ALL_CAPABILITY_IDS, ...overrides })

    it('stays empty when the session has every capability', () => {
      expect(toolAvailabilitySection(capInput())).toBe('')
    })

    it('lists a turned-off capability with its ghost tool as the call to action', () => {
      const section = toolAvailabilitySection(capInput({ turnCapabilities: [] }))
      expect(section).toContain('Web access')
      expect(section).toContain('Document search')
      expect(section).toContain('call the web_search tool to offer the user an Enable button')
      expect(section).toContain('call the rag tool to offer the user an Enable button')
      expect(section).toContain('call the browser tool to offer the user an Enable button')
      expect(section).toContain('call the webScreenshot tool to offer the user an Enable button')
      expect(section).toContain('call the memory_add tool to offer the user an Enable button')
      expect(section).toContain('call the notify_user tool to offer the user an Enable button')
    })

    it('lists files and shell with the write ghost leading', () => {
      const section = toolAvailabilitySection(capInput({ turnCapabilities: [] }))
      expect(section).toContain('Files and shell')
      expect(section).toContain('call the write tool to offer the user an Enable button')
    })

    it('leaves files out when the preset does not own its prompt', () => {
      const section = toolAvailabilitySection(
        capInput({ turnCapabilities: [], presetOwnsPrompt: false }),
      )
      expect(section).not.toContain('Files and shell')
      // The other capabilities still render.
      expect(section).toContain('call the web_search tool to offer the user an Enable button')
    })

    it('leaves files out for a non-agentic model, where the limitation entry covers it', () => {
      const section = toolAvailabilitySection(
        capInput({ turnCapabilities: [], modelSupportsAgentic: false }),
      )
      expect(section).not.toContain('Files and shell')
      expect(section).toContain('not agentic')
      expect(section).toContain('file and shell tools')
    })

    it('leaves files out of a Quick Coder session, whose write tool is pinned', () => {
      const section = toolAvailabilitySection(capInput({ turnCapabilities: ['game-studio-quick'] }))
      expect(section).not.toContain('Files and shell')
    })

    it('points rag at the Attributes tab instead of an offer when no embedding model is selected', () => {
      const off = toolAvailabilitySection(capInput({ ragEmbeddingReady: false }))
      expect(off).toContain(
        'no embedding model is selected — the user can pick one in the Attributes tab',
      )
      expect(off).not.toContain('call the rag tool')
      // On but dropped: same prose, because main drops the capability either way.
      const on = toolAvailabilitySection(
        capInput({ ragEmbeddingReady: false, turnCapabilities: ['rag'] }),
      )
      expect(on).toContain('no embedding model is selected')
      expect(on).not.toContain('call the rag tool')
    })

    it('relays the memory capability build-level reason without an offer', () => {
      const section = toolAvailabilitySection(
        capInput({
          memoryUnavailableReason:
            'Its database module (better-sqlite3) is missing from this build.',
        }),
      )
      expect(section).toContain(
        'unavailable: Its database module (better-sqlite3) is missing from this build',
      )
      expect(section).not.toContain('call the memory_add tool')
    })

    it('leaves the session capabilities out on the chat surface', () => {
      expect(toolAvailabilitySection(baseInput({ turnCapabilities: [] }))).toBe('')
    })

    it('offers a disabled workflow by name instead of letting another substitute', () => {
      const section = toolAvailabilitySection(
        capInput({
          disabledWorkflows: [
            { name: 'Flux', toolCategory: 'create-images' },
            { name: 'Kolorize', toolCategory: 'edit-images' },
          ],
        }),
      )
      expect(section).toContain(
        'Flux (an image generation preset): turned off — call the enable_tool tool with ' +
          '"workflow:Flux" to offer the user an Enable button.',
      )
      expect(section).toContain(
        'Kolorize (an image editing preset): turned off — call the enable_tool tool with ' +
          '"workflow:Kolorize" to offer the user an Enable button.',
      )
    })

    it('hides a disabled workflow whose tool or capability is off, and on chat', () => {
      const editToolOff = toolAvailabilitySection(
        capInput({
          disabledWorkflows: [{ name: 'Kolorize', toolCategory: 'edit-images' }],
          isToolEnabled: (name) => name !== 'comfyUiImageEdit',
        }),
      )
      expect(editToolOff).not.toContain('Kolorize')

      const capabilityOff = toolAvailabilitySection(
        capInput({
          disabledWorkflows: [{ name: 'Flux', toolCategory: 'create-images' }],
          mediaCapabilityEnabled: false,
        }),
      )
      expect(capabilityOff).not.toContain('workflow:Flux')

      const chat = toolAvailabilitySection(
        baseInput({
          disabledWorkflows: [{ name: 'Flux', toolCategory: 'create-images' }],
          turnCapabilities: [],
        }),
      )
      expect(chat).not.toContain('workflow:Flux')
    })

    it('registers no ghost for a disabled workflow — the media tool already exists', () => {
      const ghosts = ghostToolsFor(
        capInput({
          disabledWorkflows: [
            { name: 'Flux', toolCategory: 'create-images' },
            { name: 'Kolorize', toolCategory: 'edit-images' },
          ],
        }),
      )
      expect(ghosts.map((ghost) => ghost.name)).toEqual([])
    })
  })

  describe('agent surface', () => {
    it('leaves the chat-only tools out entirely', () => {
      const section = toolAvailabilitySection(
        baseInput({ surface: 'agent', isToolEnabled: () => false, mcpServers: [] }),
      )
      expect(section).not.toContain('Browse the web')
      expect(section).not.toContain('Visualize detections')
      expect(section).toContain('Media generation')
    })

    it('offers the shared media id for every tool when the media capability is off for the session', () => {
      const section = toolAvailabilitySection(
        baseInput({ surface: 'agent', mediaCapabilityEnabled: false }),
      )
      // The folded pair carries a ghost; the capability-gated speech and
      // screenshot entries keep the enable_tool path with the same id.
      expect(section).toContain('call the media tool to offer the user an Enable button')
      expect(section).toContain('call the enable_tool tool with "media"')
      expect(section).not.toContain('with "comfyUI"')
    })

    it('offers each disabled tool by its ghost and an unattached server by its capability id', () => {
      const section = toolAvailabilitySection(
        baseInput({
          surface: 'agent',
          isToolEnabled: () => false,
          mcpServers: [{ id: 'files', name: 'Files' }],
          mcpSelectedIds: [],
        }),
      )
      expect(section).toContain('call the media tool to offer the user an Enable button')
      expect(section).toContain(
        'call the captureScreenshot tool to offer the user an Enable button',
      )
      expect(section).toContain('call the enable_tool tool with "mcp:files"')
    })

    it('makes the offer the disabled entry’s main clause and forbids improvising', () => {
      const agent = toolAvailabilitySection(
        baseInput({
          surface: 'agent',
          delegationEnabled: false,
          isToolEnabled: (name) => name !== 'comfyUI',
        }),
      )
      expect(agent).toContain('never improvise with other tools')
      expect(agent).toContain('call the generateImage tool to offer the user an Enable button')

      // Chat has no such tool: the same entry keeps the where-in-settings prose.
      const chat = toolAvailabilitySection(
        baseInput({
          delegationEnabled: false,
          isToolEnabled: (name) => name !== 'comfyUI',
        }),
      )
      expect(chat).not.toContain('enable_tool')
      expect(chat).not.toContain('you can still call it')
      expect(chat).toContain(
        "disabled — the user can enable it in the preset's Built-in tools settings",
      )
    })

    it('keeps the where-in-settings prose for entries that are not one click away', () => {
      const workflows = toolAvailabilitySection(
        baseInput({
          surface: 'agent',
          generateWorkflowsAvailable: false,
          editWorkflowsAvailable: false,
        }),
      )
      expect(workflows).toContain('no workflows are enabled')
      expect(workflows).not.toContain('Enable button')

      const engines = toolAvailabilitySection(
        baseInput({ surface: 'agent', ttsAvailable: false, transcriptionAvailable: false }),
      )
      expect(engines).toContain('no text-to-speech engine is configured')
      expect(engines).not.toContain('Enable button')
    })
  })

  describe('ghostToolsFor', () => {
    it('is empty when every tool is available, on chat, or without tool calling', () => {
      expect(ghostToolsFor(baseInput({ surface: 'agent' }))).toEqual([])
      expect(ghostToolsFor(baseInput({ surface: 'chat', isToolEnabled: () => false }))).toEqual([])
      expect(
        ghostToolsFor(
          baseInput({
            surface: 'agent',
            isToolEnabled: () => false,
            modelSupportsToolCalling: false,
          }),
        ),
      ).toEqual([])
    })

    it('ghosts the folded media tool by the name the model would call', () => {
      const togglesOff = ghostToolsFor(baseInput({ surface: 'agent', isToolEnabled: () => false }))
      expect(togglesOff.map((ghost) => ghost.name)).toContain('media')
      const media = togglesOff.find((ghost) => ghost.name === 'media')
      expect(media?.enableId).toBe('media')
      expect(media?.label).toBe('Media generation')
      expect(media?.description).toContain('turned off right now')
      expect(media?.description).toContain('Enable button')

      const capabilityOff = ghostToolsFor(
        baseInput({ surface: 'agent', mediaCapabilityEnabled: false }),
      )
      expect(capabilityOff.map((ghost) => ghost.name)).toEqual(['media'])
    })

    it('ghosts the direct tools under their delegation-less names', () => {
      const both = ghostToolsFor(
        baseInput({
          surface: 'agent',
          delegationEnabled: false,
          isToolEnabled: () => false,
        }),
      )
      const names = both.map((ghost) => ghost.name)
      expect(names).toContain('generateImage')
      expect(names).toContain('editImage')

      const generateOnly = ghostToolsFor(
        baseInput({
          surface: 'agent',
          delegationEnabled: false,
          isToolEnabled: (name) => name !== 'comfyUI',
        }),
      )
      expect(generateOnly.map((ghost) => ghost.name)).toEqual(['generateImage'])
      expect(generateOnly[0]?.enableId).toBe('comfyUI')

      const capabilityOff = ghostToolsFor(
        baseInput({ surface: 'agent', delegationEnabled: false, mediaCapabilityEnabled: false }),
      )
      expect(capabilityOff.map((ghost) => ghost.enableId)).toEqual(['media', 'media'])
    })

    it('ghosts a disabled speech or screenshot tool under its own name', () => {
      const ghosts = ghostToolsFor(
        baseInput({
          surface: 'agent',
          isToolEnabled: (name) =>
            name !== 'synthesizeTextToSpeech' && name !== 'captureScreenshot',
        }),
      )
      const names = ghosts.map((ghost) => ghost.name)
      expect(names).toContain('synthesizeTextToSpeech')
      expect(names).toContain('captureScreenshot')
      expect(names).not.toContain('transcribeAudio')
    })

    it('ghosts nothing that a setting flip cannot bring back', () => {
      const workflows = ghostToolsFor(
        baseInput({
          surface: 'agent',
          generateWorkflowsAvailable: false,
          editWorkflowsAvailable: false,
        }),
      )
      expect(workflows).toEqual([])

      const mcp = ghostToolsFor(
        baseInput({ surface: 'agent', mcpServers: [{ id: 'files', name: 'Files' }] }),
      )
      expect(mcp).toEqual([])
    })

    it('ghosts every tool name of a turned-off session capability under the capability id', () => {
      const ghosts = ghostToolsFor(baseInput({ surface: 'agent', turnCapabilities: [] }))
      const enableId = (name: string) => ghosts.find((ghost) => ghost.name === name)?.enableId
      expect(enableId('web_search')).toBe('web')
      expect(enableId('web_fetch')).toBe('web')
      expect(enableId('web_interact')).toBe('web')
      expect(enableId('rag')).toBe('rag')
      expect(enableId('browser')).toBe('web-debug')
      expect(enableId('webScreenshot')).toBe('web-screenshot')
      expect(enableId('memory_add')).toBe('memory')
      expect(enableId('memory_search')).toBe('memory')
      expect(enableId('session_search')).toBe('memory')
      expect(enableId('notify_user')).toBe('notify')
      for (const name of ['write', 'edit', 'read', 'bash', 'grep', 'find', 'ls']) {
        expect(enableId(name)).toBe('files')
      }
      const search = ghosts.find((ghost) => ghost.name === 'web_search')
      expect(search?.label).toBe('Web access')
      expect(search?.description).toContain('turned off right now')
    })

    it('ghosts no capability tool the session has, or a gate cannot fix', () => {
      const has = ghostToolsFor(
        baseInput({
          surface: 'agent',
          turnCapabilities: [
            'files',
            'web',
            'rag',
            'web-debug',
            'web-screenshot',
            'memory',
            'notify',
          ],
        }),
      )
      const names = has.map((ghost) => ghost.name)
      expect(names).not.toContain('web_search')
      expect(names).not.toContain('rag')
      expect(names).not.toContain('memory_add')
      expect(names).not.toContain('write')

      const noEmbedding = ghostToolsFor(
        baseInput({ surface: 'agent', turnCapabilities: [], ragEmbeddingReady: false }),
      )
      expect(noEmbedding.map((ghost) => ghost.name)).not.toContain('rag')

      const brokenMemory = ghostToolsFor(
        baseInput({ surface: 'agent', turnCapabilities: [], memoryUnavailableReason: 'missing' }),
      )
      expect(brokenMemory.map((ghost) => ghost.name)).not.toContain('memory_add')

      const customPrompt = ghostToolsFor(
        baseInput({ surface: 'agent', turnCapabilities: [], presetOwnsPrompt: false }),
      )
      expect(customPrompt.map((ghost) => ghost.name)).not.toContain('write')

      const nonAgentic = ghostToolsFor(
        baseInput({
          surface: 'agent',
          turnCapabilities: [],
          modelSupportsAgentic: false,
        }),
      )
      expect(nonAgentic.map((ghost) => ghost.name)).not.toContain('write')

      const quickCoder = ghostToolsFor(
        baseInput({ surface: 'agent', turnCapabilities: ['game-studio-quick'] }),
      )
      expect(quickCoder.map((ghost) => ghost.name)).not.toContain('write')
    })
  })
})

describe('withToolAvailability', () => {
  it('appends the section after the prompt', () => {
    expect(withToolAvailability('You are helpful.', 'Tool availability: none')).toBe(
      'You are helpful.\n\nTool availability: none',
    )
  })

  it('uses the section alone when the prompt is empty', () => {
    expect(withToolAvailability('', 'Tool availability: none')).toBe('Tool availability: none')
  })

  it('adds nothing without a section', () => {
    expect(withToolAvailability('You are helpful.', '')).toBe('You are helpful.')
    expect(withToolAvailability('', '')).toBe('')
  })
})
