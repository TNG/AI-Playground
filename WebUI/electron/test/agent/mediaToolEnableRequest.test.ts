import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import os from 'node:os'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import type { ComfyUiPreset } from '@/lib/presetSchemas'
import type { MediaAgentCatalog } from '@/types/chatIpc'
import { ENABLE_REQUEST_TOOL } from '@/types/agentCapabilities'
import type { ArtifactRunResult } from '../../artifact/runner'

// An Enable Request for a switched-off media Tool (Generate media / Transform image), asked by the
// Media Specialist's run when it calls that Tool: the `media` tool, the specialist runner and the
// in-process Comfy run are real; the model is scripted, the artifact run and the answer stubbed.

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: vi.fn(() => os.tmpdir()) },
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

vi.mock('../../agent/piRuntime.ts', () => ({
  loadPi: async () => ({ defineTool: (definition: unknown) => definition }),
}))

const executeToolInRenderer = vi.fn()
vi.mock('../../agent/piCustomTools.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../agent/piCustomTools.ts')>()
  return {
    ...actual,
    executeToolInRenderer: (...args: unknown[]) => executeToolInRenderer(...args),
    saveGeneratedMediaToWorkspace: async (result: unknown) => result,
  }
})

const { createMainChatModel } = await import('../../chat/chatModelMain')
const { setMediaCatalogProvider } = await import('../../artifact/inProcessComfy')
const { buildDelegatedMediaTool } = await import('../../agent/capabilities/mediaDelegation')
const { holdMediaSpecialist, releaseMediaSpecialist, mediaSpecialistOf } =
  await import('../../agent/capabilities/mediaSpecialistCatalog')
const { turnMediaSource } = await import('../../agent/capabilities/mediaTurnSource')

const SESSION = 'aipg-agent-s1-Assistant'
const SWITCHED_OFF_TOOL = 'switched off in this Session'
const SOURCE = 'data:image/png;base64,iVBORw0KGgo='

function preset(name: string, category: 'create-images' | 'edit-images'): ComfyUiPreset {
  return {
    type: 'comfy',
    backend: 'comfyui',
    name,
    category,
    toolCategory: category,
    settings: [],
    comfyUiApiWorkflow: {},
  } as unknown as ComfyUiPreset
}

const workflowSchema = (names: string[]) => ({
  type: 'object',
  properties: { workflow: { type: 'string', enum: names }, prompt: { type: 'string' } },
})

function catalog(off: 'comfyUI' | 'comfyUiImageEdit'): MediaAgentCatalog {
  return {
    system: 'You are the media specialist.',
    toolSpecs: [
      { name: 'comfyUI', description: 'Create images', inputSchema: workflowSchema(['Draft']) },
      {
        name: 'comfyUiImageEdit',
        description: 'Edit images',
        inputSchema: workflowSchema(['Edit By Prompt']),
      },
    ],
    repairData: {
      comfyUI: {
        names: ['Draft'],
        defaultWorkflow: 'Draft',
        ...(off === 'comfyUI' ? { toolSwitchedOff: true } : {}),
      },
      comfyUiImageEdit: {
        names: ['Edit By Prompt'],
        defaultWorkflow: 'Edit By Prompt',
        ...(off === 'comfyUiImageEdit' ? { toolSwitchedOff: true } : {}),
      },
    },
  }
}

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
}

function stream(...parts: Record<string, unknown>[]) {
  return {
    stream: simulateReadableStream({
      chunks: [{ type: 'stream-start', warnings: [] }, ...parts] as never[],
      chunkDelayInMs: 0,
    }),
  }
}

type Call = { tool: 'comfyUI' | 'comfyUiImageEdit'; workflow: string }

const callTool = ({ tool, workflow }: Call, id: string) =>
  stream(
    {
      type: 'tool-call',
      toolCallId: id,
      toolName: tool,
      input: JSON.stringify({ workflow, prompt: 'a castle' }),
    },
    { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage },
  )

const reply = (text: string) =>
  stream(
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: text },
    { type: 'text-end', id: 't' },
    { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
  )

type Seen = { system: string; tools: string[]; toolResults: unknown[] }

/** A specialist that makes each of `calls` in turn, then reports. */
function scriptedSpecialist(calls: Call[]): Seen[] {
  const seen: Seen[] = []
  let step = 0
  const model = new MockLanguageModelV3({
    doStream: async ({ prompt, tools }) => {
      const system = prompt.find((m) => m.role === 'system')?.content
      seen.push({
        system: typeof system === 'string' ? system : '',
        tools: (tools ?? []).map((t) => t.name),
        toolResults: prompt
          .filter((m) => m.role === 'tool')
          .flatMap((m) => m.content)
          .map((part) => ('output' in part ? part.output : undefined)),
      })
      const call = calls[step]
      step++
      return call ? callTool(call, `c${step}`) : reply('Done.')
    },
  })
  vi.mocked(createMainChatModel).mockReturnValue(model)
  return seen
}

async function mediaTool() {
  const spec = { name: 'media', description: 'media', inputSchema: { type: 'object' } }
  const tool = await buildDelegatedMediaTool(
    {
      sessionId: SESSION,
      media: turnMediaSource(SESSION),
      workspaceDir: os.tmpdir(),
      toolSpecs: [spec],
      agentDir: os.tmpdir(),
      keepModelsLoaded: false,
    },
    spec,
  )
  return tool as unknown as {
    execute: (
      id: string,
      params: unknown,
      signal: AbortSignal,
    ) => Promise<{ details?: { failure?: unknown } }>
  }
}

type Submitted = { preset: { name: string } }

function presetsRun(): string[] {
  return submitArtifactRun.mock.calls.map(([payload]) => (payload as Submitted).preset.name)
}

function hold(off: 'comfyUI' | 'comfyUiImageEdit') {
  holdMediaSpecialist(SESSION, 'turn-1', {
    catalog: catalog(off),
    chatModel: { backend: 'llamaCPP', modelId: 'm', baseUrl: 'http://127.0.0.1:39101' },
    keepModelsLoaded: false,
  })
}

const signal = new AbortController().signal

beforeEach(() => {
  vi.clearAllMocks()
  setMediaCatalogProvider(async () => ({
    comfy: new Map(
      [preset('Draft', 'create-images'), preset('Edit By Prompt', 'edit-images')].map((p) => [
        p.name,
        p,
      ]),
    ),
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
        settings: { preset: (payload as Submitted).preset.name },
      },
    ],
  }))
})

afterEach(() => releaseMediaSpecialist(SESSION))

describe('Enable Request for a switched-off media Tool', () => {
  it("keeps Generate media in the Media Specialist's tools, marked switched off", async () => {
    hold('comfyUI')
    const seen = scriptedSpecialist([])
    await (await mediaTool()).execute('m1', { request: 'make a castle' }, signal)

    expect(seen[0].tools).toEqual(['comfyUI', 'comfyUiImageEdit'])
    expect(seen[0].system).toContain(`comfyUI (${SWITCHED_OFF_TOOL}`)
    expect(seen[0].system).not.toContain(`comfyUiImageEdit (${SWITCHED_OFF_TOOL}`)
  })

  it('asks for Generate media and on yes creates the image in the same run', async () => {
    hold('comfyUI')
    scriptedSpecialist([{ tool: 'comfyUI', workflow: 'Draft' }])
    executeToolInRenderer.mockResolvedValue({ enabled: true })

    await (await mediaTool()).execute('m1', { request: 'make a castle' }, signal)

    expect(executeToolInRenderer).toHaveBeenCalledTimes(1)
    expect(executeToolInRenderer).toHaveBeenCalledWith(
      SESSION,
      ENABLE_REQUEST_TOOL,
      { kind: 'tool', name: 'comfyUI' },
      'm1',
      expect.anything(),
    )
    expect(presetsRun()).toEqual(['Draft'])
  })

  it("shows the Session's next media call Generate media as switched on", async () => {
    hold('comfyUI')
    scriptedSpecialist([{ tool: 'comfyUI', workflow: 'Draft' }])
    executeToolInRenderer.mockResolvedValue({ enabled: true })
    const tool = await mediaTool()
    await tool.execute('m1', { request: 'make a castle' }, signal)

    const seen = scriptedSpecialist([{ tool: 'comfyUI', workflow: 'Draft' }])
    await tool.execute('m2', { request: 'make another' }, signal)

    expect(executeToolInRenderer).toHaveBeenCalledTimes(1)
    expect(seen[0].system).not.toContain(SWITCHED_OFF_TOOL)
    expect(mediaSpecialistOf(SESSION)?.catalog.repairData?.comfyUI?.toolSwitchedOff).toBeFalsy()
    expect(presetsRun()).toEqual(['Draft', 'Draft'])
  })

  it('on no returns the neutral declined result and does not ask again in that run', async () => {
    hold('comfyUI')
    const seen = scriptedSpecialist([
      { tool: 'comfyUI', workflow: 'Draft' },
      { tool: 'comfyUI', workflow: 'Draft' },
    ])
    executeToolInRenderer.mockResolvedValue({ enabled: false })

    const result = await (await mediaTool()).execute('m1', { request: 'make a castle' }, signal)

    expect(executeToolInRenderer).toHaveBeenCalledTimes(1)
    expect(submitArtifactRun).not.toHaveBeenCalled()
    expect(seen[2].toolResults).toHaveLength(2)
    for (const output of seen[2].toolResults) {
      expect(JSON.stringify(output)).toContain('"declined":true')
    }
    expect(result.details?.failure).toEqual({ state: 'cancelled' })
  })

  it('asks for Transform image and on yes edits the image in the same run', async () => {
    hold('comfyUiImageEdit')
    scriptedSpecialist([{ tool: 'comfyUiImageEdit', workflow: 'Edit By Prompt' }])
    executeToolInRenderer.mockResolvedValue({ enabled: true })

    await (
      await mediaTool()
    ).execute('m1', { request: 'make the sky red', sourceImagePath: SOURCE }, signal)

    expect(executeToolInRenderer).toHaveBeenCalledWith(
      SESSION,
      ENABLE_REQUEST_TOOL,
      { kind: 'tool', name: 'comfyUiImageEdit' },
      'm1',
      expect.anything(),
    )
    expect(presetsRun()).toEqual(['Edit By Prompt'])
  })

  it('asks nothing when the specialist uses the switched-on Tool', async () => {
    hold('comfyUiImageEdit')
    scriptedSpecialist([{ tool: 'comfyUI', workflow: 'Draft' }])

    await (await mediaTool()).execute('m1', { request: 'make a castle' }, signal)

    expect(executeToolInRenderer).not.toHaveBeenCalled()
    expect(presetsRun()).toEqual(['Draft'])
  })
})
