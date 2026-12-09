import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import type { Message, TranscriptContext } from '@earendil-works/pi-ai'
import type { ComfyUiPreset } from '@/lib/presetSchemas'
import type { AgentToolSpec } from '@/types/agentIpc'
import type { MediaAgentCatalog } from '@/types/chatIpc'
import type { ArtifactRunResult } from '../../artifact/runner'

// Case A — Media generation switched off — on a real Pi session driven by the pi-ai faux
// provider. The Media Specialist's model is scripted; the artifact run and the renderer's
// answers are stubbed.

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aipg-media-capability-'))

vi.mock('electron', () => ({
  app: { getPath: () => tempRoot, isPackaged: false, getAppPath: () => tempRoot },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => {}, on: () => {} },
  net: {},
}))

vi.mock('../../observability/logger.ts', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('../../chat/chatModelMain', () => ({ createMainChatModel: vi.fn() }))

vi.mock('../../observability/laminar', () => ({
  noteLlamaCppChatTimings: vi.fn(),
  noteMainChatTurnContext: vi.fn(),
  markDelegatedMediaRun: vi.fn(),
}))

const submitArtifactRun = vi.fn<(payload: unknown) => Promise<ArtifactRunResult>>()
vi.mock('../../kernel/orchestrator', () => ({
  runMediaRequest: async <T>(fn: () => Promise<T>) => fn(),
  submitArtifactRun: (payload: unknown) => submitArtifactRun(payload),
  cancelArtifactRun: vi.fn(),
}))

vi.mock('../../agent/piCustomTools.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../agent/piCustomTools.ts')>()),
  saveGeneratedMediaToWorkspace: async (result: unknown) => result,
}))

const pi = await import('@earendil-works/pi-coding-agent')
const { fauxProvider, fauxAssistantMessage, fauxToolCall, fauxText } =
  await import('@earendil-works/pi-ai')
const { resolveCapabilities } = await import('../../agent/capabilities/index.ts')
const { hideCapabilityTools } = await import('../../agent/capabilities/hiddenTools.ts')
const { setToolBridgeWindow, submitAgentToolResult } = await import('../../agent/piCustomTools.ts')
const { agentTurns } = await import('../../agent/piAgentState.ts')
const { createMainChatModel } = await import('../../chat/chatModelMain')
const { setMediaCatalogProvider } = await import('../../artifact/inProcessComfy')
const { holdMediaSpecialist, releaseMediaSpecialist } =
  await import('../../agent/capabilities/mediaSpecialistCatalog')
const { holdDirectMediaTurn, releaseDirectMediaTurn } =
  await import('../../agent/capabilities/directMediaTurn.ts')
const { ENABLE_REQUEST_TOOL } = await import('@/types/agentCapabilities')
const { turnMediaSource } = await import('../../agent/capabilities/mediaTurnSource')

type Host = Parameters<typeof resolveCapabilities>[0]
type RendererCall = { toolName: string; input: Record<string, unknown> }

const SESSION_ID = 'harness-1'
const TURN_ID = 'turn-1'

let rendererCalls: RendererCall[] = []

setToolBridgeWindow({
  webContents: {
    send: (_channel: string, payload: RendererCall & { requestId: string }) => {
      rendererCalls.push({ toolName: payload.toolName, input: payload.input })
      queueMicrotask(() => submitAgentToolResult(payload.requestId, { enabled: true }))
    },
  },
} as never)

function preset(name: string): ComfyUiPreset {
  return {
    type: 'comfy',
    backend: 'comfyui',
    name,
    category: 'create-images',
    toolCategory: 'create-images',
    settings: [],
    comfyUiApiWorkflow: {},
  } as unknown as ComfyUiPreset
}

const workflowSchema = (names: string[]) => ({
  type: 'object',
  properties: { workflow: { type: 'string', enum: names }, prompt: { type: 'string' } },
})

const MEDIA_SPEC: AgentToolSpec = {
  name: 'media',
  description: 'Create or transform media via a media specialist.',
  inputSchema: { type: 'object', properties: { request: { type: 'string' } } },
}

const GENERATE_SPEC: AgentToolSpec = {
  name: 'generateImage',
  description: 'Generate an image.',
  inputSchema: workflowSchema(['Draft', 'Fancy']),
  defaultWorkflow: 'Draft',
  allowedWorkflows: ['Draft'],
  switchedOffWorkflows: ['Fancy'],
  switchedOffTool: 'comfyUI',
}

/** Generate media and the Fancy Media Preset are both switched off. */
const SPECIALIST_CATALOG: MediaAgentCatalog = {
  system: 'You are the media specialist.',
  toolSpecs: [
    { name: 'comfyUI', description: 'Create images', inputSchema: workflowSchema(['Draft']) },
  ],
  repairData: {
    comfyUI: {
      names: ['Draft'],
      defaultWorkflow: 'Draft',
      switchedOff: ['Fancy'],
      toolSwitchedOff: true,
    },
  },
}

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
}

const stream = (...parts: Record<string, unknown>[]) => ({
  stream: simulateReadableStream({
    chunks: [{ type: 'stream-start', warnings: [] }, ...parts] as never[],
    chunkDelayInMs: 0,
  }),
})

/** A Media Specialist that runs the named preset, then reports. */
function specialistRunning(workflow: string) {
  let step = 0
  const model = new MockLanguageModelV3({
    doStream: async () =>
      step++ === 0
        ? stream(
            {
              type: 'tool-call',
              toolCallId: 's1',
              toolName: 'comfyUI',
              input: JSON.stringify({ workflow, prompt: 'a castle' }),
            },
            { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage },
          )
        : stream(
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: 'Made the castle.' },
            { type: 'text-end', id: 't' },
            { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
          ),
  })
  vi.mocked(createMainChatModel).mockReturnValue(model)
}

function presetsRun(): string[] {
  return submitArtifactRun.mock.calls.map(
    ([payload]) => (payload as { preset: { name: string } }).preset.name,
  )
}

afterAll(() => fs.rmSync(tempRoot, { recursive: true, force: true }))

beforeEach(() => {
  vi.clearAllMocks()
  rendererCalls = []
  agentTurns.clear()
  setMediaCatalogProvider(async () => ({
    comfy: new Map([preset('Draft'), preset('Fancy')].map((p) => [p.name, p])),
    chat: new Map(),
  }))
  submitArtifactRun.mockImplementation(async (payload) => ({
    state: 'completed',
    items: [
      {
        id: 'i1',
        type: 'image',
        state: 'done',
        mode: 'imageGen',
        imageUrl: 'aipg-media://castle.png',
        settings: { preset: (payload as { preset: { name: string } }).preset.name },
      },
    ] as ArtifactRunResult['items'],
  }))
})

afterEach(() => {
  releaseMediaSpecialist(SESSION_ID)
  releaseDirectMediaTurn(SESSION_ID)
})

function hostWith(toolSpecs: AgentToolSpec[]): Host {
  return {
    sessionId: SESSION_ID,
    media: turnMediaSource(SESSION_ID),
    workspaceDir: fs.mkdtempSync(path.join(tempRoot, 'ws-')),
    agentDir: path.join(tempRoot, 'agent'),
    toolSpecs,
    keepModelsLoaded: false,
  }
}

type SeenRequest = { system: string; tools: string[]; toolResults: string[] }

function seen(context: TranscriptContext): SeenRequest {
  const messages = context.messages as (Message & Record<string, unknown>)[]
  const system = messages
    .filter((message) => message.role === 'system')
    .map((message) => JSON.stringify(message))
    .join('\n')
  const toolNames = new Set<string>()
  for (const match of system.matchAll(/"name":"([a-zA-Z_]+)"/g)) toolNames.add(match[1])
  const toolResults = messages
    .filter((message) => message.role === 'toolResult')
    .map((message) => JSON.stringify(message.content))
  return { system, tools: [...toolNames], toolResults }
}

async function startTurn(host: Host, enabledIds: string[]) {
  const faux = fauxProvider({
    models: [{ id: 'faux-model', contextWindow: 32768, maxTokens: 1024 }],
  })
  const runtime = await pi.ModelRuntime.create({
    authPath: path.join(tempRoot, 'auth.json'),
    modelsPath: null,
  })
  runtime.registerNativeProvider(faux.provider)
  await runtime.setRuntimeApiKey(faux.provider.id, 'unused')
  const model = runtime.getModel(faux.provider.id, 'faux-model')!

  const resolution = await resolveCapabilities(host, enabledIds)
  const resourceLoader = new pi.DefaultResourceLoader({
    cwd: host.workspaceDir,
    agentDir: host.agentDir,
    noExtensions: true,
    noSkills: true,
    skillsOverride: () => ({ skills: [], diagnostics: [] }),
    extensionFactories: resolution.extensionFactories,
  })
  await resourceLoader.reload()
  const { session } = await pi.createAgentSession({
    cwd: host.workspaceDir,
    agentDir: host.agentDir,
    model,
    modelRuntime: runtime,
    settingsManager: pi.SettingsManager.inMemory(),
    sessionManager: pi.SessionManager.inMemory(host.workspaceDir),
    resourceLoader,
    noTools: 'builtin',
  })
  await session.bindExtensions({ mode: 'rpc' } as never)
  hideCapabilityTools(session, resolution)
  agentTurns.set(SESSION_ID, { sessionId: SESSION_ID, turnId: TURN_ID } as never)

  const requests: SeenRequest[] = []
  const recorded =
    (respond: () => ReturnType<typeof fauxAssistantMessage>) => (context: TranscriptContext) => {
      requests.push(seen(context))
      return respond()
    }
  return { session, faux, requests, recorded, resolution }
}

const callTool = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage(fauxToolCall(name, args), { stopReason: 'toolUse' })

const enableRequests = () =>
  rendererCalls.filter((call) => call.toolName === ENABLE_REQUEST_TOOL).map((call) => call.input)

describe('Case A: an image request with Media generation switched off', () => {
  it('names Media generation as one the user can be asked to switch on', async () => {
    const { session, faux, requests, recorded } = await startTurn(hostWith([MEDIA_SPEC]), [])
    faux.setResponses([recorded(() => fauxAssistantMessage(fauxText('Hi.')))])
    await session.prompt('Hello')

    expect(requests[0].tools).toEqual(['capabilities'])
    expect(requests[0].system).toMatch(
      /<switched_off>[^]*id=\\"media\\">Media generation: Generate and transform/,
    )
    expect(requests[0].system).not.toMatch(/id=\\"media\\">Media generation —/)
  }, 30000)

  it('with delegation on, asks for each thing it switches on, in order, and makes the image in the same Turn', async () => {
    holdMediaSpecialist(SESSION_ID, TURN_ID, {
      catalog: SPECIALIST_CATALOG,
      chatModel: { backend: 'llamaCPP', modelId: 'm', baseUrl: 'http://127.0.0.1:39101' },
      keepModelsLoaded: false,
    })
    specialistRunning('Fancy')
    const { session, faux, requests, recorded } = await startTurn(hostWith([MEDIA_SPEC]), [])
    faux.setResponses([
      recorded(() => callTool('capabilities', { action: 'activate', id: 'media' })),
      recorded(() => callTool('media', { request: 'a castle with the Fancy preset' })),
      recorded(() => fauxAssistantMessage(fauxText('Here is your castle.'))),
    ])

    await session.prompt('Make me an image of a castle with the Fancy preset')

    expect(enableRequests()).toEqual([
      { kind: 'capability', name: 'media', label: 'Media generation' },
      { kind: 'tool', name: 'comfyUI' },
      { kind: 'mediaPreset', name: 'Fancy' },
    ])
    expect(requests[0].tools).not.toContain('media')
    expect(requests[1].tools).toContain('media')
    expect(presetsRun()).toEqual(['Fancy'])
  }, 30000)

  it('keeps the session after a yes, with the media tool callable in the next Turn', async () => {
    const { session, faux, requests, recorded, resolution } = await startTurn(
      hostWith([MEDIA_SPEC]),
      [],
    )
    faux.setResponses([
      recorded(() => callTool('capabilities', { action: 'activate', id: 'media' })),
      recorded(() => fauxAssistantMessage(fauxText('Switched on.'))),
    ])
    await session.prompt('Switch on images, please')

    expect(resolution.followSettings(session, ['media'])).toBe(true)
    agentTurns.set(SESSION_ID, { sessionId: SESSION_ID, turnId: 'turn-2' } as never)
    faux.setResponses([recorded(() => fauxAssistantMessage(fauxText('Ready.')))])
    await session.prompt('Now a castle')

    expect(requests.at(-1)!.tools).toContain('media')
    expect(enableRequests()).toHaveLength(1)
  }, 30000)

  it('with delegation off, asks for each thing it switches on, in order, and makes the image in the same Turn', async () => {
    holdDirectMediaTurn(SESSION_ID, TURN_ID, [GENERATE_SPEC])
    const { session, faux, requests, recorded } = await startTurn(hostWith([GENERATE_SPEC]), [])
    faux.setResponses([
      recorded(() => callTool('capabilities', { action: 'activate', id: 'generateImage' })),
      recorded(() => callTool('generateImage', { workflow: 'Fancy', prompt: 'a castle' })),
      recorded(() => fauxAssistantMessage(fauxText('Here is your castle.'))),
    ])

    await session.prompt('Make me an image of a castle with the Fancy preset')

    expect(enableRequests()).toEqual([
      { kind: 'capability', name: 'media', label: 'Media generation' },
      { kind: 'tool', name: 'comfyUI' },
      { kind: 'mediaPreset', name: 'Fancy' },
    ])
    expect(requests[0].tools).not.toContain('generateImage')
    expect(requests[1].tools).toContain('generateImage')
    expect(presetsRun()).toEqual(['Fancy'])
  }, 30000)

  it('with delegation off, keeps Generate media hidden when Media generation alone is switched on', async () => {
    holdDirectMediaTurn(SESSION_ID, TURN_ID, [GENERATE_SPEC])
    const { session, faux, requests, recorded } = await startTurn(hostWith([GENERATE_SPEC]), [])
    faux.setResponses([
      recorded(() => callTool('capabilities', { action: 'activate', id: 'media' })),
      recorded(() => fauxAssistantMessage(fauxText('Media on.'))),
    ])
    await session.prompt('Switch on images, please')

    expect(enableRequests()).toEqual([
      { kind: 'capability', name: 'media', label: 'Media generation' },
    ])
    expect(requests[1].tools).not.toContain('generateImage')
    expect(requests[1].toolResults.at(-1)).toContain('generateImage')
  }, 30000)
})

const EDIT_SPEC: AgentToolSpec = {
  name: 'editImage',
  description: 'Transform an image.',
  inputSchema: workflowSchema(['Restyle']),
  allowedWorkflows: ['Restyle'],
  switchedOffTool: 'comfyUiImageEdit',
}

const DIRECT_TOOLS = [
  { tool: 'generateImage', label: 'Generate media', spec: GENERATE_SPEC },
  { tool: 'editImage', label: 'Transform image', spec: EDIT_SPEC },
]

describe('a switched-off direct image Tool with delegation off', () => {
  it.each(DIRECT_TOOLS)(
    'adds no $tool definition while $label is off, and names it',
    async ({ spec, label }) => {
      holdDirectMediaTurn(SESSION_ID, TURN_ID, [spec])
      const { session, faux, requests, recorded } = await startTurn(hostWith([spec]), ['media'])
      faux.setResponses([recorded(() => fauxAssistantMessage(fauxText('Hi.')))])
      await session.prompt('Hello')

      expect(requests[0].tools).toEqual(['capabilities'])
      expect(requests[0].system).toMatch(new RegExp(`<switched_off>[^]*${label}`))
    },
    30000,
  )

  it.each(DIRECT_TOOLS)(
    'asks one Enable Request for $label, and a yes makes $tool callable in the same Turn',
    async ({ tool, spec }) => {
      holdDirectMediaTurn(SESSION_ID, TURN_ID, [spec])
      const { session, faux, requests, recorded } = await startTurn(hostWith([spec]), ['media'])
      faux.setResponses([
        recorded(() => callTool('capabilities', { action: 'activate', id: tool })),
        recorded(() => fauxAssistantMessage(fauxText('On.'))),
      ])
      await session.prompt('Make me an image')

      expect(enableRequests()).toEqual([{ kind: 'tool', name: spec.switchedOffTool }])
      expect(requests[0].tools).not.toContain(tool)
      expect(requests[1].tools).toContain(tool)
    },
    30000,
  )

  it('runs a switched-on Media Preset after the yes without asking again', async () => {
    holdDirectMediaTurn(SESSION_ID, TURN_ID, [GENERATE_SPEC])
    const { session, faux, recorded } = await startTurn(hostWith([GENERATE_SPEC]), ['media'])
    faux.setResponses([
      recorded(() => callTool('capabilities', { action: 'activate', id: 'generateImage' })),
      recorded(() => callTool('generateImage', { workflow: 'Draft', prompt: 'a castle' })),
      recorded(() => fauxAssistantMessage(fauxText('Here is your castle.'))),
    ])
    await session.prompt('Make me an image of a castle')

    expect(enableRequests()).toEqual([{ kind: 'tool', name: 'comfyUI' }])
    expect(presetsRun()).toEqual(['Draft'])
  }, 30000)

  it('still asks for a switched-off Media Preset the call names', async () => {
    holdDirectMediaTurn(SESSION_ID, TURN_ID, [GENERATE_SPEC])
    const { session, faux, recorded } = await startTurn(hostWith([GENERATE_SPEC]), ['media'])
    faux.setResponses([
      recorded(() => callTool('capabilities', { action: 'activate', id: 'generateImage' })),
      recorded(() => callTool('generateImage', { workflow: 'Fancy', prompt: 'a castle' })),
      recorded(() => fauxAssistantMessage(fauxText('Here is your castle.'))),
    ])
    await session.prompt('Make me an image of a castle with the Fancy preset')

    expect(enableRequests()).toEqual([
      { kind: 'tool', name: 'comfyUI' },
      { kind: 'mediaPreset', name: 'Fancy' },
    ])
    expect(presetsRun()).toEqual(['Fancy'])
  }, 30000)

  it('keeps the session after a yes, with generateImage callable in the next Turn', async () => {
    holdDirectMediaTurn(SESSION_ID, TURN_ID, [GENERATE_SPEC])
    const { session, faux, requests, recorded, resolution } = await startTurn(
      hostWith([GENERATE_SPEC]),
      ['media'],
    )
    faux.setResponses([
      recorded(() => callTool('capabilities', { action: 'activate', id: 'generateImage' })),
      recorded(() => fauxAssistantMessage(fauxText('Switched on.'))),
    ])
    await session.prompt('Switch on images, please')

    const { switchedOffTool: _off, ...nowOn } = GENERATE_SPEC
    expect(resolution.followSettings(session, ['media'], [nowOn])).toBe(true)
    agentTurns.set(SESSION_ID, { sessionId: SESSION_ID, turnId: 'turn-2' } as never)
    faux.setResponses([recorded(() => fauxAssistantMessage(fauxText('Ready.')))])
    await session.prompt('Now a castle')

    expect(requests.at(-1)!.tools).toContain('generateImage')
    expect(enableRequests()).toHaveLength(1)
  }, 30000)
})
