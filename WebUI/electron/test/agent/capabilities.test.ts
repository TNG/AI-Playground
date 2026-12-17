import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PLANNING_PHASE_CAPABILITY_IDS } from '@/types/agentCapabilities'

// Capability resolution: which capabilities a session gets, what they contribute,
// and when their tools start dormant. The capability modules reach Electron, the
// renderer bridge and the MCP manager, so those edges are mocked — what is under
// test is the registry's own arithmetic.

const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipg-capabilities-'))

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => agentDir, getAppPath: () => agentDir },
  BrowserWindow: class {},
  net: {},
}))

vi.mock('../../observability/logger.ts', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

// Pi is ESM-only and loaded lazily; `defineTool` is an identity function as far
// as these tests are concerned.
vi.mock('../../agent/piRuntime.ts', () => ({
  loadPi: async () => ({ defineTool: (definition: unknown) => definition }),
}))

vi.mock('../../agent/agentBrowser.ts', () => ({
  runBrowserAction: vi.fn(),
  captureWebsite: vi.fn(),
}))
vi.mock('../../adapters/mcp/mcpManager.ts', () => ({
  getMcpServerTools: vi.fn(async () => {
    const { jsonSchema } = await import('ai')
    return {
      search: {
        description: 'search the web',
        inputSchema: jsonSchema({ type: 'object', properties: { q: { type: 'string' } } }),
        execute: vi.fn(async () => 'ok'),
      },
    }
  }),
}))

const {
  DEFAULT_CAPABILITY_IDS,
  capabilityCatalog,
  capabilityRegistrationKey,
  listCapabilities,
  resolveCapabilities,
  CAPABILITIES_TOOL_NAME,
} = await import('../../agent/capabilities/index.ts')
const { expandCapabilityIds, estimateToolTokens, shouldDeferCapabilityTools } =
  await import('../../agent/capabilities/types.ts')
const { capabilitiesPromptSection, createCapabilitiesExtension } =
  await import('../../agent/capabilities/core.ts')
const { hideCapabilityTools } = await import('../../agent/capabilities/hiddenTools.ts')
const { testables: memoryTestables } = await import('../../agent/capabilities/memory.ts')
const { turnMediaSource } = await import('../../agent/capabilities/mediaTurnSource')

type Host = Parameters<typeof resolveCapabilities>[0]

// Shaped like what the renderer actually ships: a single delegating `media` tool
// with a long description. The size matters — the activation policy weighs tool
// schemas against the context window.
const MEDIA_TOOL_SPEC = {
  name: 'media',
  description:
    'Generate or transform images, videos and 3D models. Describe the desired result in one ' +
    'natural-language request: subject, style, aspect ratio and quality level. Multi-step ' +
    'requests belong in a single call. To transform an image already in the workspace, pass ' +
    'its workspace-relative path as sourceImagePath. The result lists the generated files ' +
    'under "generated/". Generation takes minutes; call once and wait for the result.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      request: { type: 'string', description: 'What to create, in natural language.' },
      sourceImagePath: { type: 'string', description: 'Workspace-relative image to transform.' },
    },
    required: ['request'],
  },
  workspacePathInputs: ['sourceImagePath'],
}

function hostWith(overrides: Partial<Host> = {}): Host {
  return {
    sessionId: 'session-1',
    media: turnMediaSource('session-1'),
    workspaceDir: path.join(agentDir, 'workspace'),
    agentDir,
    toolSpecs: [MEDIA_TOOL_SPEC] as Host['toolSpecs'],
    keepModelsLoaded: false,
    ...overrides,
  }
}

/** A stand-in ExtensionAPI recording what a capability registered. */
function fakeExtensionApi() {
  const tools: { name: string }[] = []
  let active: string[] = []
  return {
    api: {
      registerTool: (tool: { name: string }) => {
        tools.push(tool)
        active.push(tool.name)
      },
      registerCommand: vi.fn(),
      on: vi.fn(),
      getActiveTools: () => [...active],
      setActiveTools: (names: string[]) => {
        active = [...names]
      },
    },
    tools,
    activeTools: () => [...active],
  }
}

/** The tool names a session built from `resolution` starts with, the meta-tool aside. */
function loadedTools(resolution: Awaited<ReturnType<typeof resolveCapabilities>>): string[] {
  const registry = fakeExtensionApi()
  for (const factory of resolution.extensionFactories) factory(registry.api as never)
  hideCapabilityTools(
    { getActiveToolNames: registry.activeTools, setActiveToolsByName: registry.api.setActiveTools },
    resolution,
  )
  return registry.activeTools().filter((name) => name !== CAPABILITIES_TOOL_NAME)
}

beforeEach(() => {
  fs.rmSync(path.join(agentDir, 'pi-hermes-memory'), { recursive: true, force: true })
  fs.rmSync(path.join(agentDir, 'projects-memory'), { recursive: true, force: true })
})

afterAll(() => {
  fs.rmSync(agentDir, { recursive: true, force: true })
})

describe('the capability catalog', () => {
  it('offers the built-ins plus one capability per requested MCP server', () => {
    const ids = capabilityCatalog(['mcp:filesystem', 'media', 'mcp:filesystem']).map(({ id }) => id)
    expect(ids).toContain('media')
    expect(ids).toContain('memory')
    expect(ids).toContain('game-studio')
    // Exactly one entry per server, and MCP registers before the built-ins so a
    // server cannot shadow a built-in tool name.
    expect(ids.filter((id) => id === 'mcp:filesystem')).toEqual(['mcp:filesystem'])
    expect(ids.indexOf('mcp:filesystem')).toBeLessThan(ids.indexOf('media'))
  })

  it('defaults to files, media, document search, web access and website screenshots', () => {
    expect([...DEFAULT_CAPABILITY_IDS]).toEqual(['files', 'media', 'rag', 'web', 'web-screenshot'])
  })

  it('reports availability and commands for the settings UI', () => {
    const withoutMedia = listCapabilities(hostWith({ toolSpecs: [] }))
    const media = withoutMedia.find((entry) => entry.id === 'media')
    expect(media?.unavailableReason).toMatch(/ComfyUI/)
    const memory = withoutMedia.find((entry) => entry.id === 'memory')
    expect(memory?.commands.map((command) => command.command)).toContain('/memory-insights')
    expect(capabilityCatalog().find((entry) => entry.id === 'game-studio')?.requires).toEqual([
      'media',
      'web-debug',
    ])
  })

  it('keeps session-shaping capabilities out of the settings list', () => {
    const catalogIds = capabilityCatalog().map(({ id }) => id)
    expect(catalogIds).toContain('game-studio')
    expect(catalogIds).toContain('game-studio-quick')
    const listed = listCapabilities(hostWith()).map(({ id }) => id)
    expect(listed).not.toContain('game-studio')
    expect(listed).not.toContain('game-studio-quick')
  })

  it('marks the overview capability as preset-owned while still listing it', () => {
    const overview = listCapabilities(hostWith()).find(({ id }) => id === 'overview')
    expect(overview?.presetOwned).toBe(true)
  })

  it('lists website screenshots in the catalog after web access, with label and summary', () => {
    const entry = listCapabilities(hostWith()).find(({ id }) => id === 'web-screenshot')
    expect(entry?.label).toBe('Website screenshots')
    expect(entry?.summary).toMatch(/picture/i)
    const ids = capabilityCatalog().map(({ id }) => id)
    expect(ids.indexOf('web')).toBeLessThan(ids.indexOf('web-screenshot'))
  })

  it('names exactly the capabilities that end a planning phase', () => {
    const withPlanningEnd = capabilityCatalog()
      .filter((capability) => capability.planningEnd)
      .map(({ id }) => id)
    expect([...PLANNING_PHASE_CAPABILITY_IDS].sort()).toEqual(withPlanningEnd.sort())
  })

  it('offers document search only when an embedding model is available', async () => {
    const withoutModel = listCapabilities(hostWith()).find((entry) => entry.id === 'rag')
    expect(withoutModel?.unavailableReason).toMatch(/embedding model/i)
    const withModel = listCapabilities(hostWith({ embeddingModel: 'bge-small' })).find(
      (entry) => entry.id === 'rag',
    )
    expect(withModel?.unavailableReason).toBeUndefined()
    // The capability is skipped at session build for the same reason.
    const resolution = await resolveCapabilities(hostWith(), ['rag'])
    expect(resolution.resolved.map(({ capability }) => capability.id)).toEqual([])
  })
})

describe('expandCapabilityIds', () => {
  const catalog = [
    { id: 'a', label: 'a', summary: 'a', requires: ['b'] },
    { id: 'b', label: 'b', summary: 'b', requires: ['c'] },
    { id: 'c', label: 'c', summary: 'c' },
    { id: 'd', label: 'd', summary: 'd' },
  ]

  it('pulls in requirements transitively, in catalog order', () => {
    expect(expandCapabilityIds(catalog, ['a'])).toEqual(['a', 'b', 'c'])
  })

  it('drops ids the catalog does not know and never loops', () => {
    const cyclic = [
      { id: 'x', label: 'x', summary: 'x', requires: ['y'] },
      { id: 'y', label: 'y', summary: 'y', requires: ['x'] },
    ]
    expect(expandCapabilityIds(catalog, ['d', 'gone'])).toEqual(['d'])
    expect(expandCapabilityIds(cyclic, ['x'])).toEqual(['x', 'y'])
  })
})

describe('the activation policy', () => {
  it('sizes a tool set from its rendered schema', () => {
    const tokens = estimateToolTokens([
      { name: 'media', description: 'x'.repeat(200), parameters: { type: 'object' } },
    ] as never)
    expect(tokens).toBeGreaterThan(50)
    expect(estimateToolTokens([])).toBe(0)
  })

  it('defers only when the tools would eat a quarter of the context window', () => {
    expect(shouldDeferCapabilityTools({ contextWindow: 128000, capabilityToolTokens: 600 })).toBe(
      false,
    )
    expect(shouldDeferCapabilityTools({ contextWindow: 2048, capabilityToolTokens: 600 })).toBe(
      true,
    )
    // An unknown context window is not a reason to pay for an activation later.
    expect(shouldDeferCapabilityTools({ capabilityToolTokens: 100000 })).toBe(false)
  })
})

describe('resolveCapabilities', () => {
  it('builds tools, skills and one extension factory per capability', async () => {
    const resolution = await resolveCapabilities(hostWith(), ['media', 'web-debug'])

    expect(resolution.resolved.map(({ capability }) => capability.id)).toEqual([
      'web-debug',
      'media',
    ])
    expect(resolution.announcedSkillNames).toEqual(['browser-debugging', 'media-generation'])
    expect(resolution.dormantIds).toEqual([])
    expect(loadedTools(resolution)).toEqual(['browser', 'media'])
  })

  // Speech is not a workflow the `media` specialist can pick, so the tools only
  // exist if the capability registers them for the specs the turn shipped.
  it('registers the speech tools and their skill when the turn ships them', async () => {
    const host = hostWith({
      toolSpecs: [
        MEDIA_TOOL_SPEC,
        { name: 'synthesizeTextToSpeech', description: 'speak text', inputSchema: {} },
        { name: 'transcribeAudio', description: 'transcribe audio', inputSchema: {} },
      ] as Host['toolSpecs'],
    })
    const resolution = await resolveCapabilities(host, ['media'])

    expect(loadedTools(resolution)).toEqual(['media', 'synthesizeTextToSpeech', 'transcribeAudio'])
    expect(resolution.announcedSkillNames).toContain('speech-audio')

    // Speech alone is enough to keep the capability available.
    const speechOnly = listCapabilities(
      hostWith({ toolSpecs: [host.toolSpecs[1]] as Host['toolSpecs'] }),
    )
    expect(speechOnly.find((entry) => entry.id === 'media')?.unavailableReason).toBeUndefined()
  })

  it('shows a browser screenshot to the user without inlining it for the model', async () => {
    const host = hostWith()
    const shot = path.join(host.workspaceDir, 'generated', 'shot.png')
    fs.mkdirSync(path.dirname(shot), { recursive: true })
    fs.writeFileSync(shot, Buffer.from('89504e470d0a1a0a', 'hex'))
    const { runBrowserAction } = await import('../../agent/agentBrowser.ts')
    vi.mocked(runBrowserAction).mockResolvedValue({
      text: 'Saved screenshot to generated/shot.png',
      screenshotPath: 'generated/shot.png',
    })
    const send = vi.fn()
    const { setKernelEventWindow } = await import('../../kernel/kernelBus')
    setKernelEventWindow({ isDestroyed: () => false, webContents: { send } } as never)
    // The image belongs to the open turn of the session whose tool took it.
    const { agentTurns } = await import('../../agent/piAgentState')
    agentTurns.set(host.sessionId, {
      sessionId: host.sessionId,
      turnId: 'turn-1',
      abort: new AbortController(),
      live: null,
    })

    const resolution = await resolveCapabilities(host, ['web-debug'])
    const registry = fakeExtensionApi()
    for (const factory of resolution.extensionFactories) factory(registry.api as never)
    const browser = registry.tools.find((tool) => tool.name === 'browser') as unknown as {
      execute: (
        id: string,
        params: unknown,
      ) => Promise<{ content: { text: string }[]; details?: unknown }>
    }
    const result = await browser.execute('call-1', { action: 'screenshot' })

    expect(send).toHaveBeenCalledWith(
      'kernel:event',
      expect.objectContaining({
        type: 'agent-tool-image',
        sessionId: host.sessionId,
        turnId: 'turn-1',
        toolCallId: 'call-1',
        dataUri: expect.stringMatching(/^data:image\/png;base64,/),
        label: 'generated/shot.png',
      }),
    )
    expect(result.content[0].text).toBe('Saved screenshot to generated/shot.png')
    // No Session media target: the tool result stays the plain text it was.
    expect(result.details).toBeUndefined()
    agentTurns.delete(host.sessionId)
  })

  type BrowserTool = {
    execute: (
      id: string,
      params: unknown,
    ) => Promise<{ content: { text: string }[]; details?: { items?: unknown[] } }>
  }

  async function screenshotTool(host: Host): Promise<BrowserTool> {
    const resolution = await resolveCapabilities(host, ['web-debug'])
    const registry = fakeExtensionApi()
    for (const factory of resolution.extensionFactories) factory(registry.api as never)
    return registry.tools.find((tool) => tool.name === 'browser') as unknown as BrowserTool
  }

  async function stubScreenshot(name: string): Promise<void> {
    const { runBrowserAction } = await import('../../agent/agentBrowser.ts')
    vi.mocked(runBrowserAction).mockResolvedValue({
      text: `Saved screenshot to ${name}`,
      screenshotPath: name,
    })
  }

  it('carries a Session screenshot as one image Artifact its folder URL serves', async () => {
    const host = hostWith({
      sessionMedia: { sessionRef: 'session-1', workspace: 'files', folderId: 'folder-1' },
    })
    fs.mkdirSync(host.workspaceDir, { recursive: true })
    fs.writeFileSync(
      path.join(host.workspaceDir, 'shot.png'),
      Buffer.from('89504e470d0a1a0a', 'hex'),
    )
    await stubScreenshot('shot.png')

    const result = await (await screenshotTool(host)).execute('shot-call', { action: 'screenshot' })

    expect(result.content[0].text).toBe('Saved screenshot to shot.png')
    expect(result.details?.items).toHaveLength(1)
    expect(result.details?.items?.[0]).toMatchObject({
      type: 'image',
      state: 'done',
      mode: 'imageGen',
      settings: {},
      imageUrl: 'aipg-media://folders/session-1/folder-1/shot.png',
      workspacePath: 'shot.png',
      createdAt: expect.any(Number),
    })
  })

  it('copies a Trial Run screenshot into its files folder and serves it from there', async () => {
    const filesDir = path.join(agentDir, 'trial-agent-files')
    const host = hostWith({
      sessionMedia: { workspace: 'trial', agentId: 'trial-agent', filesDir: async () => filesDir },
    })
    fs.mkdirSync(host.workspaceDir, { recursive: true })
    fs.writeFileSync(
      path.join(host.workspaceDir, 'shot.png'),
      Buffer.from('89504e470d0a1a0a', 'hex'),
    )
    await stubScreenshot('shot.png')

    const result = await (
      await screenshotTool(host)
    ).execute('shot-trial', { action: 'screenshot' })

    const item = result.details?.items?.[0] as { imageUrl: string; workspacePath: string }
    expect(item.imageUrl).toBe('aipg-media://trials/trial-agent/files/shot.png')
    expect(item.workspacePath).toBe('shot.png')
    expect(fs.readFileSync(path.join(filesDir, 'shot.png'))).toEqual(
      fs.readFileSync(path.join(host.workspaceDir, 'shot.png')),
    )
  })

  it('skips a capability that cannot run and says why in the log', async () => {
    const resolution = await resolveCapabilities(hostWith({ toolSpecs: [] }), [
      'media',
      'web-debug',
    ])
    expect(resolution.resolved.map(({ capability }) => capability.id)).toEqual(['web-debug'])
  })

  it('registers the webScreenshot tool when website screenshots is enabled', async () => {
    const resolution = await resolveCapabilities(hostWith(), ['web-screenshot'])
    expect(resolution.resolved.map(({ capability }) => capability.id)).toEqual(['web-screenshot'])
    expect(resolution.announcedSkillNames).toEqual([])
    expect(loadedTools(resolution)).toEqual(['webScreenshot'])

    const registry = fakeExtensionApi()
    for (const factory of resolution.extensionFactories) factory(registry.api as never)
    // The tool captures the viewport only: no element targeting, and it says so.
    const webShot = registry.tools.find((tool) => tool.name === 'webScreenshot') as unknown as {
      description: string
      parameters: { properties: Record<string, unknown> }
    }
    expect(webShot.description).toContain('visible area (the viewport)')
    expect(webShot.description).toContain('below the fold')
    expect(webShot.description).toContain('single element')
    expect(webShot.parameters.properties.url).toBeDefined()
    expect(webShot.parameters.properties.width).toBeUndefined()
    expect(webShot.parameters.properties.height).toBeUndefined()
    expect(webShot.parameters.properties.text).toBeUndefined()
    expect(webShot.parameters.properties.selector).toBeUndefined()
  })

  it('shows a website screenshot to the user without inlining it for the model', async () => {
    const host = hostWith()
    const shot = path.join(host.workspaceDir, 'generated', 'shot.png')
    fs.mkdirSync(path.dirname(shot), { recursive: true })
    fs.writeFileSync(shot, Buffer.from('89504e470d0a1a0a', 'hex'))
    const { captureWebsite } = await import('../../agent/agentBrowser.ts')
    vi.mocked(captureWebsite).mockResolvedValue({
      text: 'Saved screenshot to generated/shot.png',
      screenshotPath: 'generated/shot.png',
    })
    const send = vi.fn()
    const { setKernelEventWindow } = await import('../../kernel/kernelBus')
    setKernelEventWindow({ isDestroyed: () => false, webContents: { send } } as never)
    const { agentTurns } = await import('../../agent/piAgentState')
    agentTurns.set(host.sessionId, {
      sessionId: host.sessionId,
      turnId: 'turn-1',
      abort: new AbortController(),
      live: null,
    })

    const resolution = await resolveCapabilities(host, ['web-screenshot'])
    const registry = fakeExtensionApi()
    for (const factory of resolution.extensionFactories) factory(registry.api as never)
    const webScreenshot = registry.tools.find(
      (tool) => tool.name === 'webScreenshot',
    ) as unknown as {
      execute: (
        id: string,
        params: unknown,
      ) => Promise<{ content: { text: string }[]; details?: unknown }>
    }
    const result = await webScreenshot.execute('call-1', { url: 'https://example.com' })

    expect(send).toHaveBeenCalledWith(
      'kernel:event',
      expect.objectContaining({
        type: 'agent-tool-image',
        sessionId: host.sessionId,
        turnId: 'turn-1',
        toolCallId: 'call-1',
        dataUri: expect.stringMatching(/^data:image\/png;base64,/),
        label: 'generated/shot.png',
      }),
    )
    expect(result.content[0].text).toBe('Saved screenshot to generated/shot.png')
    expect(result.content).toHaveLength(1)
    // No Session media target: the tool result stays the plain text it was.
    expect(result.details).toBeUndefined()
    agentTurns.delete(host.sessionId)
  })

  it('pulls in required capabilities when a skills bundle is enabled', async () => {
    const resolution = await resolveCapabilities(hostWith(), ['game-studio'])
    expect(resolution.resolved.map(({ capability }) => capability.id)).toEqual([
      'web-debug',
      'media',
      'game-studio',
    ])
    expect(resolution.announcedSkillNames).toContain('html-game-studio')
  })

  // The one-shot game preset: the same library card tool, none of the workflow
  // around it, and a session shape the manager reads off the resolution.
  it('reports the session shape a capability that owns the session asks for', async () => {
    const resolution = await resolveCapabilities(hostWith(), ['game-studio-quick'])

    expect(resolution.resolved.map(({ capability }) => capability.id)).toEqual([
      'game-studio-quick',
    ])
    expect(resolution.skillSources).toEqual([])
    // One tool, one file: everything this run produces is `index.html`, and the
    // hand-off to Game Agent is written on the strength of that.
    expect(resolution.ownSession).toEqual({
      baseTools: ['write'],
      writableFiles: ['index.html'],
    })
    expect(resolution.planningEnd).toBe('first-write')
    // The turn is split in two, so the harness has a build request to send.
    expect(resolution.planHandoff).toMatch(/index\.html/)

    const registry = fakeExtensionApi()
    for (const factory of resolution.extensionFactories) factory(registry.api as never)
    // The library card, plus the way out: a one-shot run cannot revise the game
    // it wrote, so it can offer to hand it to Game Agent instead.
    expect(registry.tools.map((tool) => tool.name)).toEqual(['game', 'offer_game_agent'])
    // The session Game Agent takes over in starts empty, so the summary asked
    // for here is the only account of the game it ever gets.
    const offer = registry.tools.find((tool) => tool.name === 'offer_game_agent') as {
      parameters?: { required?: string[] }
    }
    expect(offer.parameters?.required).toEqual(['reason', 'summary'])
  })

  it('leaves the iterative game preset planning on disk, with the full session', async () => {
    const resolution = await resolveCapabilities(hostWith(), ['game-studio'])
    expect(resolution.ownSession).toBeUndefined()
    expect(resolution.planningEnd).toBe('plan-file')
  })

  // Game Agent already has the tools the offer buys, so offering it would only
  // give the model a way to interrupt itself.
  it('offers the switch to Game Agent only from the one-shot preset', async () => {
    const resolution = await resolveCapabilities(hostWith(), ['game-studio'])
    const registry = fakeExtensionApi()
    for (const factory of resolution.extensionFactories) factory(registry.api as never)
    expect(registry.tools.map((tool) => tool.name)).not.toContain('offer_game_agent')
  })

  it('refuses to mix two session-shaping capabilities', async () => {
    await expect(
      resolveCapabilities(hostWith(), ['game-studio', 'game-studio-quick']),
    ).rejects.toThrow(/game-studio, game-studio-quick/)
  })

  it('attaches MCP servers as capabilities of their own', async () => {
    const resolution = await resolveCapabilities(hostWith(), ['mcp:web'])
    expect(loadedTools(resolution)).toEqual(['mcp__web__search'])
  })

  it('names agent MCP tools per server, so two servers can share a tool name', async () => {
    const resolution = await resolveCapabilities(hostWith(), ['mcp:web', 'mcp:shop'])
    expect(loadedTools(resolution)).toEqual(['mcp__web__search', 'mcp__shop__search'])
  })

  it('parks lazy-eligible tools when the context window is tight', async () => {
    const resolution = await resolveCapabilities(hostWith({ contextWindow: 1024 }), [
      'media',
      'web-debug',
      'game-studio',
    ])

    expect(resolution.dormantIds).toEqual(['web-debug', 'media'])
    expect(resolution.hiddenToolNames).toEqual(['browser', 'media'])
    // Dormant capabilities are described in one line each instead of a schema,
    // and their skills are not advertised until they are activated.
    expect(capabilitiesPromptSection(resolution.availability)).toContain('<capability id="media">')
    expect(resolution.announcedSkillNames).toEqual(['html-game-studio'])
    expect(resolution.skillSources.map((skill) => skill.name)).toContain('media-generation')

    // The meta-tool is the way back to them, so it comes with the dormant set.
    const registry = fakeExtensionApi()
    for (const factory of resolution.extensionFactories) factory(registry.api as never)
    expect(registry.tools.map((tool) => tool.name)).toContain(CAPABILITIES_TOOL_NAME)
  })

  it('never parks a capability whose value is its lifecycle hooks', async () => {
    const resolution = await resolveCapabilities(hostWith({ contextWindow: 1024 }), [
      'media',
      'web-debug',
      'memory',
    ])
    expect(resolution.dormantIds).toContain('media')
    expect(resolution.dormantIds).not.toContain('memory')
  })
})

describe('the switched-off section of the instructions', () => {
  const switchedOff = (id: string, label: string, summary: string, tools: string[]) => ({
    capability: { id, label, summary },
    tools: tools.map((name) => ({ name })),
    state: 'switched-off' as const,
  })

  it('says what a requestable Capability does, so a request can be matched to it', () => {
    const section = capabilitiesPromptSection([
      switchedOff('web-screenshot', 'Website screenshots', 'Open a web page and save a picture.', [
        'web_screenshot',
      ]),
    ] as never)

    expect(section).toContain(
      '<capability id="web-screenshot">Website screenshots: Open a web page and save a picture.</capability>',
    )
    expect(section).toContain('Before telling the user you cannot do something')
  })

  it('offers Channel notifications for a request to have a file sent', () => {
    const notify = capabilityCatalog(['notify']).find((capability) => capability.id === 'notify')
    expect(notify?.summary).toMatch(/messages and files/)
    expect(notify?.summary).toMatch(/sent to them on a Channel/)
  })

  it('says what a switched-off Tool does', () => {
    const section = capabilitiesPromptSection([], [], [
      {
        name: 'generateImage',
        label: 'Generate media',
        state: 'switched-off',
        capabilityId: 'media',
        summary: 'creates a new image or video from a text prompt',
      },
    ] as never)

    expect(section).toContain(
      '<tool id="generateImage">Generate media: creates a new image or video from a text prompt</tool>',
    )
  })

  it('names only the label of one the user alone can switch on', () => {
    const section = capabilitiesPromptSection([
      switchedOff('files', 'Files and shell', 'Read and write files.', []),
    ] as never)

    expect(section).not.toContain('Read and write files.')
  })
})

describe('the capabilities meta-tool', () => {
  const resolvedEntry = (id: string, toolNames: string[]) => ({
    capability: { id, label: id, summary: `${id} summary` },
    tools: toolNames.map((name) => ({ name })),
    skills: [{ name: `${id}-skill`, description: 'd', body: 'b' }],
  })

  async function callTool(
    api: ReturnType<typeof fakeExtensionApi>,
    dormantIds: string[],
    params: Record<string, unknown>,
  ) {
    const availability = [
      resolvedEntry('media', ['media']),
      resolvedEntry('web-debug', ['browser']),
    ].map(({ capability, tools }) => ({
      capability,
      tools,
      state: dormantIds.includes(capability.id) ? 'held-back' : 'active',
    }))
    // The session starts with the eager capabilities' tools already active.
    api.api.setActiveTools(
      availability
        .filter(({ state }) => state === 'active')
        .flatMap(({ tools }) => tools.map((tool) => tool.name)),
    )
    const extension = createCapabilitiesExtension({
      sessionId: 'session-1',
      availability: availability as never,
      skillLocations: { media: ['media-skill/SKILL.md'] },
      promptSection: true,
    })
    extension.factory(api.api as never)
    const tool = api.tools.find(
      (candidate) => candidate.name === CAPABILITIES_TOOL_NAME,
    ) as unknown as {
      execute: (id: string, params: unknown) => Promise<{ content: { text: string }[] }>
    }
    const result = await tool.execute('call-1', params)
    return result.content[0].text
  }

  it('lists every capability with its load state', async () => {
    const api = fakeExtensionApi()
    const text = await callTool(api, ['media'], { action: 'list' })
    expect(text).toContain('media (not loaded)')
    expect(text).toContain('web-debug (loaded)')
  })

  it('activates a dormant capability and points at its skill', async () => {
    const api = fakeExtensionApi()
    const text = await callTool(api, ['media'], { action: 'activate', id: 'media' })
    expect(text).toContain('Activated "media"')
    expect(text).toContain('media-skill/SKILL.md')
    expect(api.activeTools()).toContain('media')
  })

  it('answers instead of failing when there is nothing to activate', async () => {
    const api = fakeExtensionApi()
    expect(await callTool(api, ['media'], { action: 'activate', id: 'web-debug' })).toContain(
      'already loaded',
    )
    expect(await callTool(api, ['media'], { action: 'activate' })).toContain('needs an "id"')
  })
})

describe('the memory capability', () => {
  it('pins the settings the app depends on', () => {
    const config = memoryTestables.hermesConfig('/memory')
    // The subprocess review transport shells out to a `pi` CLI the app does not
    // ship, and the memory dir must stay inside the app's own agent dir.
    expect(config.reviewTransport).toBe('direct')
    expect(config.memoryDir).toBe('/memory')
    expect(config.memoryMode).toBe('policy-only')
  })

  it('reads the skills the extension wrote, global and per project', () => {
    const write = (dir: string, name: string, description: string) => {
      fs.mkdirSync(path.join(dir, name), { recursive: true })
      fs.writeFileSync(
        path.join(dir, name, 'SKILL.md'),
        `---\nname: ${name}\ndescription: ${description}\n---\n\nProcedure body\n`,
      )
    }
    write(path.join(agentDir, 'pi-hermes-memory', 'skills'), 'debug-vite', 'Fix vite builds')
    write(path.join(agentDir, 'projects-memory', 'game', 'skills'), 'ship-game', 'Release a game')

    const skills = memoryTestables.readGeneratedSkills(hostWith())
    expect(skills.map((skill) => skill.name).sort()).toEqual(['debug-vite', 'ship-game'])
    expect(skills[0].body).toBe('Procedure body')
  })

  // The extension keeps everything in SQLite, so a build whose native addon was
  // not compiled for Electron would fail on the first memory tool call. The
  // capability has to refuse up front instead.
  it('finds the SQLite addon this build was set up with', () => {
    expect(memoryTestables.nativeBinaryPath()).toMatch(
      /better-sqlite3[\\/](build[\\/]Release[\\/]better_sqlite3|prebuilds[\\/][\w-]+)\.node$/,
    )
  })

  it('ignores a skill file it cannot make sense of', () => {
    const dir = path.join(agentDir, 'pi-hermes-memory', 'skills', 'broken')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'SKILL.md'), 'no frontmatter here\n')
    expect(memoryTestables.readGeneratedSkills(hostWith())).toEqual([])
    expect(memoryTestables.readSkillFile(path.join(dir, 'missing.md'))).toBeUndefined()
  })
})

describe('what identifies a session', () => {
  it('ignores switching a requestable Capability, which is registered either way', () => {
    expect(capabilityRegistrationKey(['media', 'web', 'notify'])).toEqual(
      capabilityRegistrationKey(['media']),
    )
  })

  it('ignores a yes to Media generation, which is registered either way', () => {
    expect(capabilityRegistrationKey(['web', 'media'])).toEqual(capabilityRegistrationKey(['web']))
  })

  it('counts a Capability only a rebuild can add', () => {
    expect(capabilityRegistrationKey(['media', 'memory'])).not.toEqual(
      capabilityRegistrationKey(['media']),
    )
  })

  it('counts everything in a session a Capability shapes, which registers nothing switched off', () => {
    expect(capabilityRegistrationKey(['game-studio', 'web'])).not.toEqual(
      capabilityRegistrationKey(['game-studio']),
    )
  })
})
