import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message, TranscriptContext } from '@earendil-works/pi-ai'

// An Enable Request for a switched-off Capability, on a real Pi session driven by the
// pi-ai faux provider: what each model request of one Turn contained is the assertion.

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aipg-enable-request-'))

vi.mock('electron', () => ({
  app: { getPath: () => tempRoot, isPackaged: false, getAppPath: () => tempRoot },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => {}, on: () => {} },
  net: {},
}))

vi.mock('../../observability/logger.ts', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const search = vi.fn(async (query: string) => ({
  query,
  results: [{ title: 'Tomorrow in Berlin', url: 'https://weather.example/berlin', snippet: '' }],
}))
vi.mock('../../adapters/webBrowserManager.ts', () => ({
  search: (query: string) => search(query),
  navigate: vi.fn(),
  interact: vi.fn(),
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
type BridgePayload = RendererCall & { requestId: string; toolCallId: string }

const SESSION_ID = 'harness-1'

let rendererCalls: RendererCall[] = []
let askedUnder: string[] = []
let answer: boolean | 'error' = true

// The main→renderer tool boundary: the window answers every Enable Request with `answer`.
setToolBridgeWindow({
  webContents: {
    send: (_channel: string, payload: BridgePayload) => {
      rendererCalls.push({ toolName: payload.toolName, input: payload.input })
      askedUnder.push(payload.toolCallId)
      queueMicrotask(() =>
        answer === 'error'
          ? submitAgentToolResult(payload.requestId, undefined, 'No answer from the window.')
          : submitAgentToolResult(payload.requestId, { enabled: answer }),
      )
    },
  },
} as never)

afterAll(() => fs.rmSync(tempRoot, { recursive: true, force: true }))

beforeEach(() => {
  rendererCalls = []
  askedUnder = []
  answer = true
  search.mockClear()
  agentTurns.clear()
})

function hostWith(overrides: Partial<Host> = {}): Host {
  return {
    sessionId: SESSION_ID,
    media: turnMediaSource(SESSION_ID),
    workspaceDir: fs.mkdtempSync(path.join(tempRoot, 'ws-')),
    agentDir: path.join(tempRoot, 'agent'),
    toolSpecs: [],
    keepModelsLoaded: false,
    ...overrides,
  }
}

/** What one model request carried: the system text and the names of the tools offered. */
type SeenRequest = { system: string; tools: string[]; toolResults: string[] }

function seen(context: TranscriptContext): SeenRequest {
  const messages = context.messages as (Message & Record<string, unknown>)[]
  const system = messages
    .filter((message) => message.role === 'system')
    .map((message) => JSON.stringify(message))
    .join('\n')
  const toolNames = new Set<string>()
  for (const match of system.matchAll(/"name":"([a-z_]+)"/g)) toolNames.add(match[1])
  const toolResults = messages
    .filter((message) => message.role === 'toolResult')
    .map((message) => JSON.stringify(message.content))
  return { system, tools: [...toolNames], toolResults }
}

async function startTurn(host: Host, enabledIds: string[], turnId = 'turn-1') {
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
  agentTurns.set(SESSION_ID, { sessionId: SESSION_ID, turnId } as never)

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

const activate = (id: string, toolCallId?: string) =>
  fauxAssistantMessage(
    fauxToolCall('capabilities', { action: 'activate', id }, toolCallId ? { id: toolCallId } : {}),
    { stopReason: 'toolUse' },
  )

describe('an Enable Request for a switched-off Capability', () => {
  it('asks once, and after a yes the next request of the same Turn lists the web tools', async () => {
    const { session, faux, requests, recorded } = await startTurn(hostWith(), ['media'])
    faux.setResponses([
      recorded(() => activate('web')),
      recorded(() =>
        fauxAssistantMessage(fauxToolCall('web_search', { query: 'weather Berlin' }), {
          stopReason: 'toolUse',
        }),
      ),
      recorded(() => fauxAssistantMessage(fauxText('Sunny.'))),
    ])

    await session.prompt('What is the weather in Berlin tomorrow?')

    expect(rendererCalls).toEqual([
      {
        toolName: ENABLE_REQUEST_TOOL,
        input: { kind: 'capability', name: 'web', label: 'Web access' },
      },
    ])
    expect(requests).toHaveLength(3)
    expect(requests[0].tools).toEqual(['capabilities'])
    expect(requests[1].tools.sort()).toEqual(
      ['capabilities', 'web_fetch', 'web_interact', 'web_save_image', 'web_search'].sort(),
    )
    expect(search).toHaveBeenCalledWith('weather Berlin')
    expect(requests[2].toolResults.join('\n')).toContain('Tomorrow in Berlin')
  }, 30000)

  it('keeps the tools hidden after a no, and answers a repeat in that Turn without asking', async () => {
    answer = false
    const { session, faux, requests, recorded } = await startTurn(hostWith(), ['media'])
    faux.setResponses([
      recorded(() => activate('web')),
      recorded(() => activate('web')),
      recorded(() => fauxAssistantMessage(fauxText('I cannot look that up.'))),
    ])

    await session.prompt('What is the weather in Berlin tomorrow?')

    expect(rendererCalls).toHaveLength(1)
    expect(requests.every((request) => !request.tools.includes('web_search'))).toBe(true)
    expect(requests[2].toolResults.at(-1)).toContain('declined')
    expect(search).not.toHaveBeenCalled()
  }, 30000)

  it('counts an Enable Request the window could not answer as no, and the Turn finishes', async () => {
    answer = 'error'
    const { session, faux, requests, recorded } = await startTurn(hostWith(), ['media'])
    faux.setResponses([
      recorded(() => activate('web')),
      recorded(() => fauxAssistantMessage(fauxText('I could not look that up.'))),
    ])

    await session.prompt('What is the weather in Berlin tomorrow?')

    expect(rendererCalls).toHaveLength(1)
    expect(requests).toHaveLength(2)
    expect(requests[1].tools).not.toContain('web_search')
    expect(requests[1].toolResults.at(-1)).toContain('declined')
  }, 30000)

  it('asks each Enable Request of a Turn under the tool call that asked it', async () => {
    answer = false
    const { session, faux, recorded } = await startTurn(hostWith(), ['media'])
    faux.setResponses([
      recorded(() => activate('web', 'call-web')),
      recorded(() => activate('notify', 'call-notify')),
      recorded(() => fauxAssistantMessage(fauxText('Neither, then.'))),
    ])

    await session.prompt('Search the web and ping me.')

    expect(askedUnder).toEqual(['call-web', 'call-notify'])
  }, 30000)

  it('asks again in a later Turn after an earlier no', async () => {
    answer = false
    const { session, faux, recorded } = await startTurn(hostWith(), ['media'])
    faux.setResponses([
      recorded(() => activate('web')),
      recorded(() => fauxAssistantMessage(fauxText('Without the web, then.'))),
    ])
    await session.prompt('Search the web for the weather.')
    agentTurns.set(SESSION_ID, { sessionId: SESSION_ID, turnId: 'turn-2' } as never)
    faux.setResponses([
      recorded(() => activate('web')),
      recorded(() => fauxAssistantMessage(fauxText('Still no.'))),
    ])
    await session.prompt('Please search the web after all.')

    expect(rendererCalls).toHaveLength(2)
  }, 30000)

  it('names switched-off and unavailable Capabilities in the instructions, and nothing that is on', async () => {
    const { session, faux, requests, recorded } = await startTurn(hostWith({ ownsPrompt: true }), [
      'web',
    ])
    faux.setResponses([recorded(() => fauxAssistantMessage(fauxText('Hi.')))])
    await session.prompt('Hello')

    const { system } = requests[0]
    expect(system).toContain('id=\\"web-debug\\"')
    expect(system).toContain('id=\\"notify\\"')
    expect(system).toContain('id=\\"files\\"')
    expect(system).not.toContain('id=\\"web\\"')
    expect(system).toMatch(/id=\\"rag\\"[^<]*No embedding model selected/)
  }, 30000)

  it('gives a Session with nothing switched off no list and no capabilities tool', async () => {
    const all = ['web', 'web-debug', 'web-screenshot', 'rag', 'notify']
    const { session, faux, requests, recorded } = await startTurn(
      hostWith({ embeddingModel: 'bge-small' }),
      all,
    )
    faux.setResponses([recorded(() => fauxAssistantMessage(fauxText('Hi.')))])
    await session.prompt('Hello')

    expect(requests[0].system).not.toContain('switched off')
    expect(requests[0].tools).not.toContain('capabilities')
  }, 30000)

  it('never asks for Files and shell or an unavailable Capability, and says why', async () => {
    const { session, faux, requests, recorded } = await startTurn(hostWith({ ownsPrompt: true }), [
      'web',
    ])
    faux.setResponses([
      recorded(() => activate('files')),
      recorded(() => activate('rag')),
      recorded(() => fauxAssistantMessage(fauxText('Done.'))),
    ])
    await session.prompt('Write my notes to a file and search my documents.')

    expect(rendererCalls).toEqual([])
    expect(requests[1].toolResults.at(-1)).toContain('Session Settings')
    expect(requests[2].toolResults.at(-1)).toContain('No embedding model selected')
  }, 30000)
})

/** The ids the instructions list under `tag`, as of the latest system section. */
function listed(system: string, tag: string): string[] {
  const lists = [...system.matchAll(new RegExp(`<${tag}>(.*?)</${tag}>`, 'g'))]
  const last = lists.at(-1)?.[1] ?? ''
  return [...last.matchAll(/id=\\"([a-z-]+)\\"/g)].map((match) => match[1])
}

describe('the Turn after an Enable Request', () => {
  const nextTurn = (turnId: string) =>
    agentTurns.set(SESSION_ID, { sessionId: SESSION_ID, turnId } as never)

  it('reuses the session after a yes, keeps the tools and stops calling it switched off', async () => {
    const { session, faux, requests, recorded, resolution } = await startTurn(hostWith(), ['media'])
    faux.setResponses([
      recorded(() => activate('web')),
      recorded(() => fauxAssistantMessage(fauxText('Switched on.'))),
    ])
    await session.prompt('Search the web for the weather.')
    expect(listed(requests[0].system, 'switched_off')).toContain('web')

    expect(resolution.followSettings(session, ['media', 'web'])).toBe(true)
    nextTurn('turn-2')
    faux.setResponses([recorded(() => fauxAssistantMessage(fauxText('Again.')))])
    await session.prompt('And tomorrow?')

    const turn2 = requests.at(-1)!
    expect(turn2.tools).toContain('web_search')
    expect(listed(turn2.system, 'switched_off')).not.toContain('web')
    expect(listed(turn2.system, 'loaded_since')).toEqual(['web'])
    expect(rendererCalls).toHaveLength(1)
  }, 30000)

  it('loads a Capability switched on in Session Settings between Turns, without asking', async () => {
    const { session, faux, requests, recorded, resolution } = await startTurn(hostWith(), ['media'])
    faux.setResponses([recorded(() => fauxAssistantMessage(fauxText('Hi.')))])
    await session.prompt('Hello')

    expect(resolution.followSettings(session, ['media', 'web'])).toBe(true)
    nextTurn('turn-2')
    faux.setResponses([recorded(() => fauxAssistantMessage(fauxText('Searching.')))])
    await session.prompt('Search the web.')

    expect(requests[0].tools).not.toContain('web_search')
    expect(requests[1].tools).toContain('web_search')
    expect(listed(requests[1].system, 'switched_off')).not.toContain('web')
    expect(rendererCalls).toEqual([])
  }, 30000)

  it('asks for a rebuild when a Capability is switched off in Session Settings after a yes', async () => {
    const { session, faux, recorded, resolution } = await startTurn(hostWith(), ['media'])
    faux.setResponses([
      recorded(() => activate('web')),
      recorded(() => fauxAssistantMessage(fauxText('Switched on.'))),
    ])
    await session.prompt('Search the web for the weather.')

    expect(resolution.followSettings(session, ['media'])).toBe(false)
  }, 30000)

  it('changes nothing on a Session whose settings did not change', async () => {
    const { session, faux, requests, recorded, resolution } = await startTurn(hostWith(), ['media'])
    faux.setResponses([recorded(() => fauxAssistantMessage(fauxText('Hi.')))])
    await session.prompt('Hello')
    const before = session.getActiveToolNames()

    expect(resolution.followSettings(session, ['media'])).toBe(true)
    nextTurn('turn-2')
    faux.setResponses([recorded(() => fauxAssistantMessage(fauxText('Hi again.')))])
    await session.prompt('Hello again')

    expect(session.getActiveToolNames()).toEqual(before)
    expect(requests[1].system).toEqual(requests[0].system)
  }, 30000)
})
