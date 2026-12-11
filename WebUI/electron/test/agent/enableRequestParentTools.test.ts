import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message, TranscriptContext } from '@earendil-works/pi-ai'
import type { AgentToolSpec } from '@/types/agentIpc'

// Enable Requests for the Tools of Media generation the assistant calls itself (Text To Speech,
// Speech To Text, Capture screenshot), on a real Pi session driven by the pi-ai faux provider.

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aipg-enable-parent-tools-'))

vi.mock('electron', () => ({
  app: { getPath: () => tempRoot, isPackaged: false, getAppPath: () => tempRoot },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => {}, on: () => {} },
  net: {},
}))

vi.mock('../../observability/logger.ts', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const askRenderer = vi.fn(async (body: { kind: string }) =>
  body.kind === 'speech-transcribe'
    ? { text: 'hello there' }
    : {
        engine: 'kokoro',
        voice: 'af_heart',
        mediaType: 'audio/wav',
        audioBase64: Buffer.from('RIFF').toString('base64'),
      },
)
vi.mock('../../chat/chatAsk.ts', () => ({
  askRenderer: (body: { kind: string }) => askRenderer(body),
}))

vi.mock('../../persist/audioFiles.ts', () => ({
  saveGeneratedAudioFile: async () => path.join(tempRoot, 'audio.wav'),
}))

const capture = vi.fn(async () => ({ ok: true, message: 'Captured the screen.' }))
vi.mock('../../chat/chatScreenshotTool.ts', () => ({
  executeChatScreenshotTool: () => capture(),
}))

const pi = await import('@earendil-works/pi-coding-agent')
const { fauxProvider, fauxAssistantMessage, fauxToolCall, fauxText } =
  await import('@earendil-works/pi-ai')
const { resolveCapabilities } = await import('../../agent/capabilities/index.ts')
const { hideCapabilityTools } = await import('../../agent/capabilities/hiddenTools.ts')
const { setToolBridgeWindow, submitAgentToolResult } = await import('../../agent/piCustomTools.ts')
const { agentTurns } = await import('../../agent/piAgentState.ts')
const { ENABLE_REQUEST_TOOL } = await import('@/types/agentCapabilities')
const { turnMediaSource } = await import('../../agent/capabilities/mediaTurnSource')

type Host = Parameters<typeof resolveCapabilities>[0]
type RendererCall = { toolName: string; input: Record<string, unknown> }

const SESSION_ID = 'harness-1'

let rendererCalls: RendererCall[] = []
let answer = true

setToolBridgeWindow({
  webContents: {
    send: (_channel: string, payload: RendererCall & { requestId: string }) => {
      rendererCalls.push({ toolName: payload.toolName, input: payload.input })
      queueMicrotask(() => submitAgentToolResult(payload.requestId, { enabled: answer }))
    },
  },
} as never)

afterAll(() => fs.rmSync(tempRoot, { recursive: true, force: true }))

beforeEach(() => {
  rendererCalls = []
  answer = true
  askRenderer.mockClear()
  capture.mockClear()
  agentTurns.clear()
})

const OBJECT_SCHEMA = { type: 'object', properties: {} }

function spec(name: string, extra: Partial<AgentToolSpec> = {}): AgentToolSpec {
  return { name, description: `The ${name} tool.`, inputSchema: OBJECT_SCHEMA, ...extra }
}

const switchedOff = (name: string, extra: Partial<AgentToolSpec> = {}) =>
  spec(name, { switchedOffTool: name, ...extra })

function hostWith(overrides: Partial<Host> = {}): Host {
  const workspaceDir = fs.mkdtempSync(path.join(tempRoot, 'ws-'))
  fs.mkdirSync(path.join(workspaceDir, 'attachments'))
  fs.writeFileSync(path.join(workspaceDir, 'attachments', 'note.wav'), 'RIFF')
  return {
    sessionId: SESSION_ID,
    media: turnMediaSource(SESSION_ID),
    workspaceDir,
    agentDir: path.join(tempRoot, 'agent'),
    toolSpecs: [],
    keepModelsLoaded: false,
    ...overrides,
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
  for (const match of system.matchAll(/"name":"([A-Za-z_]+)"/g)) toolNames.add(match[1])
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
  agentTurns.set(SESSION_ID, { sessionId: SESSION_ID, turnId: 'turn-1' } as never)

  const requests: SeenRequest[] = []
  const recorded =
    (respond: (request: SeenRequest) => ReturnType<typeof fauxAssistantMessage>) =>
    (context: TranscriptContext) => {
      const request = seen(context)
      requests.push(request)
      return respond(request)
    }
  return { session, faux, requests, recorded, resolution }
}

/** The latest copy of a list in the instructions: a reused session carries each Turn's. */
const section = (system: string, tag: string) =>
  [...system.matchAll(new RegExp(`<${tag}>(.*?)</${tag}>`, 'g'))].at(-1)?.[1] ?? ''

const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage(fauxToolCall(name, args), { stopReason: 'toolUse' })
const activate = (id: string) => call('capabilities', { action: 'activate', id })

type ToolArgs = Parameters<typeof fauxToolCall>[1]

const PARENT_TOOLS: { tool: string; args: ToolArgs; prompt: string; ran: () => void }[] = [
  {
    tool: 'synthesizeTextToSpeech',
    args: { text: 'Hello there.' },
    prompt: 'Read this aloud: Hello there.',
    ran: () => expect(askRenderer).toHaveBeenCalledOnce(),
  },
  {
    tool: 'transcribeAudio',
    args: { sourceAudioPath: 'attachments/note.wav' },
    prompt: 'Transcribe attachments/note.wav',
    ran: () => expect(askRenderer).toHaveBeenCalledOnce(),
  },
  {
    tool: 'captureScreenshot',
    args: {},
    prompt: 'Take a screenshot.',
    ran: () => expect(capture).toHaveBeenCalledOnce(),
  },
]

describe('an Enable Request for a switched-off Tool of Media generation', () => {
  it.each(PARENT_TOOLS)(
    'asks once for $tool, and a yes makes it callable in the same Turn',
    async ({ tool, args, prompt, ran }) => {
      const host = hostWith({
        supportsVision: true,
        toolSpecs: [spec('media'), switchedOff(tool)],
      })
      const { session, faux, requests, recorded } = await startTurn(host, ['media'])
      faux.setResponses([
        recorded(() => activate(tool)),
        recorded(() => call(tool, args)),
        recorded(() => fauxAssistantMessage(fauxText('Done.'))),
      ])

      await session.prompt(prompt)

      expect(rendererCalls.filter((c) => c.toolName === ENABLE_REQUEST_TOOL)).toEqual([
        { toolName: ENABLE_REQUEST_TOOL, input: { kind: 'tool', name: tool } },
      ])
      expect(requests[0].tools).not.toContain(tool)
      expect(requests[1].tools).toContain(tool)
      ran()
    },
    30000,
  )

  it('keeps the Tool hidden after a no, and does not ask again in that Turn', async () => {
    answer = false
    const host = hostWith({ toolSpecs: [spec('media'), switchedOff('synthesizeTextToSpeech')] })
    const { session, faux, requests, recorded } = await startTurn(host, ['media'])
    faux.setResponses([
      recorded(() => activate('synthesizeTextToSpeech')),
      recorded(() => activate('synthesizeTextToSpeech')),
      recorded(() => fauxAssistantMessage(fauxText('Here it is as text.'))),
    ])

    await session.prompt('Read this aloud.')

    expect(rendererCalls).toHaveLength(1)
    expect(requests.every((r) => !r.tools.includes('synthesizeTextToSpeech'))).toBe(true)
    expect(requests[2].toolResults.at(-1)).toContain('declined')
  }, 30000)

  it('names Text To Speech in the instructions as switched off while media stays callable', async () => {
    const host = hostWith({ toolSpecs: [spec('media'), switchedOff('synthesizeTextToSpeech')] })
    const { session, faux, requests, recorded } = await startTurn(host, ['media'])
    faux.setResponses([recorded(() => fauxAssistantMessage(fauxText('Hi.')))])
    await session.prompt('Hello')

    expect(section(requests[0].system, 'switched_off')).toContain('Text To Speech')
    expect(requests[0].tools).toContain('media')
  }, 30000)

  it('names Text To Speech with its reason when no speech engine is set up, and never asks', async () => {
    const reason = 'No Text To Speech engine is set up.'
    const host = hostWith({
      toolSpecs: [
        spec('media'),
        switchedOff('synthesizeTextToSpeech', { unavailableReason: reason }),
      ],
    })
    const { session, faux, requests, recorded } = await startTurn(host, ['media'])
    faux.setResponses([
      recorded(() => activate('synthesizeTextToSpeech')),
      recorded(() => fauxAssistantMessage(fauxText('I cannot speak it.'))),
    ])
    await session.prompt('Read this aloud.')

    expect(rendererCalls).toEqual([])
    expect(requests[0].system).toContain(reason)
    expect(section(requests[0].system, 'switched_off')).not.toContain('Text To Speech')
    expect(requests[1].toolResults.at(-1)).toContain(reason)
    expect(requests[1].tools).not.toContain('synthesizeTextToSpeech')
  }, 30000)

  it('names Capture screenshot as unavailable for a model without vision', async () => {
    const host = hostWith({ toolSpecs: [spec('media'), switchedOff('captureScreenshot')] })
    const { session, faux, requests, recorded } = await startTurn(host, ['media'])
    faux.setResponses([
      recorded(() => activate('captureScreenshot')),
      recorded(() => fauxAssistantMessage(fauxText('I cannot see.'))),
    ])
    await session.prompt('Take a screenshot.')

    expect(rendererCalls).toEqual([])
    expect(section(requests[0].system, 'unavailable')).toContain('Capture screenshot')
    expect(requests[1].tools).not.toContain('captureScreenshot')
  }, 30000)

  it('adds no tool definitions for switched-off speech Tools (the NPU case)', async () => {
    const host = hostWith({
      toolSpecs: [switchedOff('synthesizeTextToSpeech'), switchedOff('transcribeAudio')],
    })
    const { session, faux, requests, recorded } = await startTurn(host, ['media'])
    faux.setResponses([recorded(() => fauxAssistantMessage(fauxText('Hi.')))])
    await session.prompt('Hello')

    expect(requests[0].tools).toEqual(['capabilities'])
  }, 30000)

  it('keeps the session after a yes, and the Tool stays on in the next Turn', async () => {
    const host = hostWith({ toolSpecs: [spec('media'), switchedOff('synthesizeTextToSpeech')] })
    const { session, faux, requests, recorded, resolution } = await startTurn(host, ['media'])
    faux.setResponses([
      recorded(() => activate('synthesizeTextToSpeech')),
      recorded(() => fauxAssistantMessage(fauxText('Switched on.'))),
    ])
    await session.prompt('Read this aloud.')

    const nowOn = [spec('media'), spec('synthesizeTextToSpeech')]
    expect(resolution.followSettings(session, ['media'], nowOn)).toBe(true)
    agentTurns.set(SESSION_ID, { sessionId: SESSION_ID, turnId: 'turn-2' } as never)
    faux.setResponses([recorded(() => fauxAssistantMessage(fauxText('Again.')))])
    await session.prompt('And this one?')

    const turn2 = requests.at(-1)!
    expect(turn2.tools).toContain('synthesizeTextToSpeech')
    expect(section(turn2.system, 'switched_off')).not.toContain('Text To Speech')
  }, 30000)

  it('shows a Tool switched on in Session Settings between Turns, without asking', async () => {
    const host = hostWith({ toolSpecs: [spec('media'), switchedOff('transcribeAudio')] })
    const { session, faux, requests, recorded, resolution } = await startTurn(host, ['media'])
    faux.setResponses([recorded(() => fauxAssistantMessage(fauxText('Hi.')))])
    await session.prompt('Hello')

    expect(
      resolution.followSettings(session, ['media'], [spec('media'), spec('transcribeAudio')]),
    ).toBe(true)
    agentTurns.set(SESSION_ID, { sessionId: SESSION_ID, turnId: 'turn-2' } as never)
    faux.setResponses([recorded(() => fauxAssistantMessage(fauxText('Listening.')))])
    await session.prompt('Transcribe this.')

    expect(requests[0].tools).not.toContain('transcribeAudio')
    expect(requests[1].tools).toContain('transcribeAudio')
    expect(rendererCalls).toEqual([])
  }, 30000)

  it('asks for a rebuild when a Tool is switched off in Session Settings', async () => {
    const host = hostWith({ toolSpecs: [spec('media'), spec('synthesizeTextToSpeech')] })
    const { resolution, session } = await startTurn(host, ['media'])

    expect(
      resolution.followSettings(
        session,
        ['media'],
        [spec('media'), switchedOff('synthesizeTextToSpeech')],
      ),
    ).toBe(false)
    expect(
      resolution.followSettings(
        session,
        ['media'],
        [spec('media'), spec('synthesizeTextToSpeech')],
      ),
    ).toBe(true)
  }, 30000)

  it('asks for Media generation and then the Tool, when both are switched off', async () => {
    const host = hostWith({ toolSpecs: [spec('media'), switchedOff('synthesizeTextToSpeech')] })
    const { session, faux, requests, recorded } = await startTurn(host, ['web'])
    faux.setResponses([
      recorded(() => activate('synthesizeTextToSpeech')),
      recorded(() => fauxAssistantMessage(fauxText('Both on.'))),
    ])
    await session.prompt('Read this aloud.')

    expect(rendererCalls.map((c) => c.input)).toEqual([
      { kind: 'capability', name: 'media', label: 'Media generation' },
      { kind: 'tool', name: 'synthesizeTextToSpeech' },
    ])
    expect(requests[0].tools).not.toContain('media')
    expect(requests[1].tools).toEqual(expect.arrayContaining(['media', 'synthesizeTextToSpeech']))
  }, 30000)

  it('keeps a switched-off Tool hidden when Media generation alone is switched on', async () => {
    const host = hostWith({ toolSpecs: [spec('media'), switchedOff('synthesizeTextToSpeech')] })
    const { session, faux, requests, recorded } = await startTurn(host, ['web'])
    faux.setResponses([
      recorded(() => activate('media')),
      recorded(() => fauxAssistantMessage(fauxText('Media on.'))),
    ])
    await session.prompt('Draw a castle.')

    expect(rendererCalls).toHaveLength(1)
    expect(requests[1].tools).toContain('media')
    expect(requests[1].tools).not.toContain('synthesizeTextToSpeech')
  }, 30000)
})

describe('a Game Agent session', () => {
  it('registers no switched-off Tool and has nothing to ask for', async () => {
    const host = hostWith({
      supportsVision: true,
      toolSpecs: [
        spec('media'),
        switchedOff('synthesizeTextToSpeech'),
        switchedOff('captureScreenshot'),
      ],
    })
    const { session, faux, requests, recorded, resolution } = await startTurn(host, ['game-studio'])
    faux.setResponses([recorded(() => fauxAssistantMessage(fauxText('Hi.')))])
    await session.prompt('Make me a game.')

    expect(requests[0].tools).toContain('media')
    expect(requests[0].tools).not.toContain('capabilities')
    expect(requests[0].tools).not.toContain('synthesizeTextToSpeech')
    expect(requests[0].system).not.toContain('<switched_off>')
    expect(resolution.hiddenToolNames).toEqual([])
  }, 30000)
})
