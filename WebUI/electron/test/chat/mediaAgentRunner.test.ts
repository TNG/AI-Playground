import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import os from 'node:os'
import type { KernelEvent } from '@/types/kernelEvents'
import type { ChatToolSpec, MediaAgentRunRequest } from '@/types/chatIpc'

// Main-side media specialist runner (step 12): the nested tool loop runs in
// main, inner Comfy tools execute in-process against the Artifact runner.
// Driven here with a scripted mock model; assertions cover the wiring — the
// in-process payload (source image, origin, keepModelsLoaded), shipped repair
// data coercing a bogus workflow, progress on the kernel stream, and cancel
// aborting the in-process run.

vi.mock('../../observability/logger.ts', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('../../chat/chatModelMain', () => ({
  createMainChatModel: vi.fn(),
}))

vi.mock('../../adapters/mcp/mcpManager', () => ({
  listMcpServers: vi.fn(),
  getMcpServerStatus: vi.fn(),
}))

vi.mock('../../observability/laminar', () => ({
  noteLlamaCppChatTimings: vi.fn(),
  noteMainChatTurnContext: vi.fn(),
  markDelegatedMediaRun: vi.fn(),
}))

vi.mock('../../kernel/orchestrator', () => ({
  runMediaRequest: async <T>(fn: () => Promise<T>) => fn(),
}))

const runInProcessComfyToolMock = vi.fn()
vi.mock('../../artifact/inProcessComfy', () => ({
  runInProcessComfyTool: (...args: unknown[]) => runInProcessComfyToolMock(...args),
}))

vi.mock('../../agent/piRuntime.ts', () => ({
  loadPi: async () => ({ defineTool: (definition: unknown) => definition }),
}))

const { runMediaAgentInMain, cancelMediaAgentRun, guidelinesSection } =
  await import('../../chat/mediaAgentRunner')
const { createMainChatModel } = await import('../../chat/chatModelMain')
const { setKernelEventWindow, resetKernelBusForTest, onKernelEvent } =
  await import('../../kernel/kernelBus')
const { buildDelegatedMediaTool } = await import('../../agent/capabilities/mediaDelegation')
const { holdMediaSpecialist, releaseMediaSpecialist, replaceMediaSpecialistCatalog } =
  await import('../../agent/capabilities/mediaSpecialistCatalog')
const { turnMediaSource } = await import('../../agent/capabilities/mediaTurnSource')

type SentPayload = Record<string, unknown>

function fakeWindow(): { win: BrowserWindow; sent: SentPayload[] } {
  const sent: SentPayload[] = []
  const win = {
    isDestroyed: () => false,
    webContents: {
      send: (channel: string, payload: SentPayload) => void sent.push({ channel, ...payload }),
    },
  } as unknown as BrowserWindow
  return { win, sent }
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

function toolCallResponse(toolName: string, input: Record<string, unknown>, id: string) {
  return stream(
    { type: 'tool-call', toolCallId: id, toolName, input: JSON.stringify(input) },
    { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage },
  )
}

function textResponse(text: string) {
  return stream(
    { type: 'text-start', id: 't0' },
    { type: 'text-delta', id: 't0', delta: text },
    { type: 'text-end', id: 't0' },
    { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
  )
}

const TOOL_SPEC: ChatToolSpec = {
  name: 'comfyUI',
  description: 'Create images',
  inputSchema: { type: 'object', properties: { workflow: { type: 'string' } } },
}

function runRequest(overrides: Partial<MediaAgentRunRequest> = {}): MediaAgentRunRequest {
  return {
    runKey: 'media-run:test',
    request: 'a castle image',
    sourceImage: 'data:image/png;base64,aGk=',
    system: 'You are the media specialist.',
    toolSpecs: [TOOL_SPEC],
    repairData: { comfyUI: { names: ['W1'], defaultWorkflow: 'W1' } },
    model: {
      backend: 'llamaCPP',
      modelId: 'test-model',
      baseUrl: 'http://127.0.0.1:39101',
    },
    ...overrides,
  }
}

let events: KernelEvent[]
let detachTap: () => void

beforeEach(() => {
  vi.clearAllMocks()
  resetKernelBusForTest()
  events = []
  detachTap = onKernelEvent((event) => void events.push(event))
  const window = fakeWindow()
  setKernelEventWindow(window.win)
  runInProcessComfyToolMock.mockResolvedValue({
    images: [
      {
        id: 'i1',
        type: 'image',
        imageUrl: 'aipg-media://castle.png',
        mode: 'imageGen',
        settings: { preset: 'W1', width: 512, height: 512, bulky: 'x'.repeat(40) },
        dynamicSettings: [
          { type: 'number', label: 'Guidance Scale', nodeInput: 'guidance', current: 7.5 },
        ],
      },
    ],
  })
})

afterEach(() => {
  detachTap()
  vi.unstubAllGlobals()
})

function mediaEvents() {
  return events
    .filter(
      (e): e is Extract<KernelEvent, { type: 'media-agent-event' }> =>
        e.type === 'media-agent-event',
    )
    .map((e) => e.event)
}

describe('runMediaAgentInMain', () => {
  it('runs the nested loop with in-process Comfy and the nested history', async () => {
    let call = 0
    const seen: unknown[] = []
    const model = new MockLanguageModelV3({
      doStream: async ({ prompt }) => {
        seen.push(prompt)
        call++
        if (call === 1) return toolCallResponse('comfyUI', { workflow: 'W1' }, 'c1')
        return textResponse('Made the castle.')
      },
    })
    vi.mocked(createMainChatModel).mockReturnValue(model)

    const result = await runMediaAgentInMain(runRequest())

    expect(runInProcessComfyToolMock).toHaveBeenCalledTimes(1)
    expect(runInProcessComfyToolMock.mock.calls[0][0]).toMatchObject({
      kind: 'create',
      args: { workflow: 'W1' },
      origin: 'agent',
      keepModelsLoaded: false,
      // The inner call owns the run; the delegating media call collects it.
      owner: { kind: 'tool', toolCallId: 'c1', parentToolCallId: runRequest().runKey },
    })

    expect(result.text).toBe('Made the castle.')
    expect(result.steps).toHaveLength(1)
    // The captured steps are the transcript's items: the full generation
    // settings and dynamic inputs survive for the parent tool's details.
    expect(result.steps[0].output).toMatchObject({
      images: [
        {
          id: 'i1',
          type: 'image',
          imageUrl: 'aipg-media://castle.png',
          // The workflow name and requested size survive the slim, so a settled
          // turn can still name and frame its images.
          settings: { preset: 'W1', width: 512, height: 512 },
          dynamicSettings: [
            { type: 'number', label: 'Guidance Scale', nodeInput: 'guidance', current: 7.5 },
          ],
        },
      ],
    })
    // The specialist's own context sees only the slim result.
    expect(JSON.stringify(seen[1])).not.toContain('bulky')
    expect(JSON.stringify(seen[1])).not.toContain('dynamicSettings')

    const progress = mediaEvents()
    expect(progress.filter((e) => e.type === 'phase')).toEqual([
      { type: 'phase', phase: 'planning' },
      { type: 'phase', phase: 'running-tool' },
      { type: 'phase', phase: 'planning' },
    ])
    expect(progress.filter((e) => e.type === 'tool-start')).toHaveLength(1)
    expect(progress.filter((e) => e.type === 'tool-finish')).toHaveLength(1)
    expect(
      progress.some((e) => e.type === 'narration-delta' && e.text === 'Made the castle.'),
    ).toBe(true)
    expect(progress.at(-1)).toEqual({ type: 'run-end', state: 'done' })
  })

  it('keeps the size report the inner tool produced visible to the specialist', async () => {
    runInProcessComfyToolMock.mockResolvedValue({
      images: [{ id: 'i1', type: 'image', imageUrl: 'aipg-media://castle.png', mode: 'imageGen' }],
      size: '512x512',
      sizeNotice:
        'Requested 600x600, but the "W1" workflow supports a fixed set of sizes and used 512x512. Tell the user which size was actually used.',
    })
    let call = 0
    const model = new MockLanguageModelV3({
      doStream: async () => {
        call++
        if (call === 1) return toolCallResponse('comfyUI', { workflow: 'W1' }, 'c1')
        return textResponse('Made the castle.')
      },
    })
    vi.mocked(createMainChatModel).mockReturnValue(model)

    const result = await runMediaAgentInMain(runRequest())

    expect(result.steps[0].output).toMatchObject({
      size: '512x512',
      sizeNotice: expect.stringContaining('used 512x512'),
    })
  })

  it('tags renderer-origin runs with the parent conversation key', async () => {
    let call = 0
    const model = new MockLanguageModelV3({
      doStream: async () => {
        call++
        if (call === 1) return toolCallResponse('comfyUI', { workflow: 'W1' }, 'c1')
        return textResponse('Done.')
      },
    })
    vi.mocked(createMainChatModel).mockReturnValue(model)

    await runMediaAgentInMain(runRequest({ conversationKey: 'conv-1', keepModelsLoaded: true }))

    expect(runInProcessComfyToolMock.mock.calls[0][0]).toMatchObject({
      origin: 'renderer',
      conversationKey: 'conv-1',
      keepModelsLoaded: true,
    })
  })

  it('fills the default workflow when the model sends a blank one', async () => {
    let call = 0
    const model = new MockLanguageModelV3({
      doStream: async () => {
        call++
        if (call === 1) return toolCallResponse('comfyUI', { workflow: '' }, 'c1')
        return textResponse('Done.')
      },
    })
    vi.mocked(createMainChatModel).mockReturnValue(model)

    await runMediaAgentInMain(runRequest())

    expect(runInProcessComfyToolMock.mock.calls[0][0]).toMatchObject({
      args: { workflow: 'W1' },
    })
  })

  it('fails a named-but-unknown workflow visibly instead of coercing it to the default', async () => {
    let call = 0
    const model = new MockLanguageModelV3({
      doStream: async () => {
        call++
        if (call === 1) return toolCallResponse('comfyUI', { workflow: 'bogus' }, 'c1')
        return textResponse('Done.')
      },
    })
    vi.mocked(createMainChatModel).mockReturnValue(model)

    await runMediaAgentInMain(runRequest())

    expect(runInProcessComfyToolMock).not.toHaveBeenCalled()
    const followUp = JSON.stringify(model.doStreamCalls[1].prompt)
    expect(followUp).toContain('Invalid workflow')
    expect(followUp).toContain('bogus')
    expect(followUp).toContain('Valid Media Presets: W1')
  })

  it("ships the turn's enabled workflows with each inner call, so main can refuse others", async () => {
    let call = 0
    const model = new MockLanguageModelV3({
      doStream: async () => {
        call++
        if (call === 1) return toolCallResponse('comfyUI', { workflow: 'W1' }, 'c1')
        return textResponse('Done.')
      },
    })
    vi.mocked(createMainChatModel).mockReturnValue(model)

    await runMediaAgentInMain(runRequest())

    expect(runInProcessComfyToolMock.mock.calls[0][0]).toMatchObject({
      allowedWorkflows: ['W1'],
    })
  })

  it('tells the specialist a download was declined, and remembers it across the session', async () => {
    let call = 0
    const model = new MockLanguageModelV3({
      doStream: async () => {
        call++
        if (call === 1) return toolCallResponse('comfyUI', { workflow: 'W1' }, 'c1')
        return textResponse('The user declined the download.')
      },
    })
    vi.mocked(createMainChatModel).mockReturnValue(model)
    runInProcessComfyToolMock.mockResolvedValue({
      success: false,
      declined: true,
      message: 'The user declined the download. Do not call comfyUI with this workflow again.',
      images: [],
    })
    const declinedWorkflows = new Set<string>()

    const result = await runMediaAgentInMain({ ...runRequest(), declinedWorkflows })

    expect(runInProcessComfyToolMock.mock.calls[0][0]).toMatchObject({
      toolName: 'comfyUI',
      declinedWorkflows,
    })
    expect(result.steps[0].output).toMatchObject({ success: false, declined: true })
  })

  describe('with a Source Image and the edit tool', () => {
    const EDIT_SPEC: ChatToolSpec = { ...TOOL_SPEC, name: 'comfyUiImageEdit' }
    const PLACEHOLDER = 'A source image is attached for the edit tools; you cannot see it.'

    function editModel() {
      let call = 0
      const model = new MockLanguageModelV3({
        doStream: async () => {
          call++
          if (call === 1) return toolCallResponse('comfyUiImageEdit', { workflow: 'Upscale' }, 'c1')
          return textResponse('Upscaled.')
        },
      })
      vi.mocked(createMainChatModel).mockReturnValue(model)
      return model
    }

    function editRequest(supportsVision: boolean): MediaAgentRunRequest {
      const base = runRequest()
      return {
        ...base,
        request: 'upscale this image',
        toolSpecs: [EDIT_SPEC],
        repairData: { comfyUiImageEdit: { names: ['Upscale'], defaultWorkflow: 'Upscale' } },
        model: { ...base.model, supportsVision },
      }
    }

    type SentPart = { type: string; text?: string }

    function sentParts(model: MockLanguageModelV3): SentPart[] {
      return model.doStreamCalls.flatMap((c) =>
        c.prompt.flatMap<SentPart>((m) => (typeof m.content === 'string' ? [] : m.content)),
      )
    }

    it('keeps the image out of a non-vision model request but hands it to ComfyUI', async () => {
      const model = editModel()

      await runMediaAgentInMain(editRequest(false))

      const parts = sentParts(model)
      expect(model.doStreamCalls).toHaveLength(2)
      expect(parts.some((p) => p.type === 'file')).toBe(false)
      expect(parts).toContainEqual(expect.objectContaining({ type: 'text', text: PLACEHOLDER }))
      expect(runInProcessComfyToolMock.mock.calls[0][0]).toMatchObject({
        kind: 'edit',
        source: 'data:image/png;base64,aGk=',
      })
    })

    it('still shows the image to a vision model', async () => {
      const model = editModel()

      await runMediaAgentInMain(editRequest(true))

      const parts = sentParts(model)
      expect(parts.some((p) => p.type === 'file')).toBe(true)
      expect(parts.some((p) => p.type === 'text' && p.text === PLACEHOLDER)).toBe(false)
    })
  })

  it('cancel aborts a pending in-process run and the specialist settles as a failure', async () => {
    let call = 0
    const model = new MockLanguageModelV3({
      doStream: async () => {
        call++
        if (call === 1) return toolCallResponse('comfyUI', { workflow: 'W1' }, 'c1')
        return textResponse('Stopped.')
      },
    })
    vi.mocked(createMainChatModel).mockReturnValue(model)

    runInProcessComfyToolMock.mockImplementation(
      ({ signal }: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          const fail = () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          }
          if (signal?.aborted) {
            fail()
            return
          }
          signal?.addEventListener('abort', fail, { once: true })
        }),
    )

    const run = runMediaAgentInMain(runRequest())
    await vi.waitFor(() => {
      if (runInProcessComfyToolMock.mock.calls.length === 0) {
        throw new Error('in-process run not started yet')
      }
    })
    cancelMediaAgentRun('media-run:test')

    await expect(run).rejects.toThrow()
    const progress = mediaEvents()
    expect(progress.at(-1)).toEqual({ type: 'run-end', state: 'failed' })
    expect(progress.filter((e) => e.type === 'run-end')).toHaveLength(1)
    expect(() => cancelMediaAgentRun('media-run:unknown')).not.toThrow()
  })
})

describe('Media Specialist catalog per Session', () => {
  const MEDIA_SPEC = {
    name: 'media',
    description: 'create or transform media',
    inputSchema: { type: 'object' },
  }
  const model = runRequest().model

  function catalog(system: string, workflow: string) {
    return {
      system,
      toolSpecs: [{ ...TOOL_SPEC, description: `Create images with ${workflow}` }],
      repairData: { comfyUI: { names: [workflow], defaultWorkflow: workflow } },
    }
  }

  async function mediaToolFor(sessionId: string) {
    const tool = await buildDelegatedMediaTool(
      {
        sessionId,
        media: turnMediaSource(sessionId),
        workspaceDir: os.tmpdir(),
        toolSpecs: [MEDIA_SPEC],
        agentDir: os.tmpdir(),
        keepModelsLoaded: false,
      },
      MEDIA_SPEC,
    )
    return tool as unknown as {
      execute: (id: string, params: unknown, signal: AbortSignal) => Promise<unknown>
    }
  }

  function scriptedSpecialist() {
    const seen: { system: string; tools: string[] }[] = []
    let call = 0
    const specialist = new MockLanguageModelV3({
      doStream: async ({ prompt, tools }) => {
        call++
        const system = prompt.find((m) => m.role === 'system')?.content
        seen.push({
          system: typeof system === 'string' ? system : '',
          tools: (tools ?? []).map((t) => ('description' in t ? (t.description ?? '') : '')),
        })
        return call % 2 === 1 ? toolCallResponse('comfyUI', {}, `c${call}`) : textResponse('Done.')
      },
    })
    vi.mocked(createMainChatModel).mockReturnValue(specialist)
    return seen
  }

  function workflowsRun(): unknown[] {
    return runInProcessComfyToolMock.mock.calls.map(
      ([call]) => (call as { args: { workflow: string } }).args.workflow,
    )
  }

  beforeEach(() => {
    runInProcessComfyToolMock.mockResolvedValue({ images: [] })
  })

  afterEach(() => {
    releaseMediaSpecialist('session-a')
    releaseMediaSpecialist('session-b')
  })

  it('gives two Sessions running Turns at once their own catalog', async () => {
    const seen = scriptedSpecialist()
    holdMediaSpecialist('session-a', 'turn-a', {
      catalog: catalog('Specialist for A', 'WA'),
      chatModel: model,
      keepModelsLoaded: false,
    })
    holdMediaSpecialist('session-b', 'turn-b', {
      catalog: catalog('Specialist for B', 'WB'),
      chatModel: model,
      keepModelsLoaded: false,
    })
    const [toolA, toolB] = await Promise.all([mediaToolFor('session-a'), mediaToolFor('session-b')])
    const signal = new AbortController().signal

    await toolA.execute('a1', { request: 'a castle' }, signal)
    await toolB.execute('b1', { request: 'a castle' }, signal)

    expect(seen[0]).toEqual({ system: 'Specialist for A', tools: ['Create images with WA'] })
    expect(seen[2]).toEqual({ system: 'Specialist for B', tools: ['Create images with WB'] })
    expect(workflowsRun()).toEqual(['WA', 'WB'])
  })

  it("shows a catalog replaced mid-Turn to that Session's next media call only", async () => {
    const seen = scriptedSpecialist()
    holdMediaSpecialist('session-a', 'turn-a', {
      catalog: catalog('Specialist for A', 'WA'),
      chatModel: model,
      keepModelsLoaded: false,
    })
    holdMediaSpecialist('session-b', 'turn-b', {
      catalog: catalog('Specialist for B', 'WB'),
      chatModel: model,
      keepModelsLoaded: false,
    })
    const toolA = await mediaToolFor('session-a')
    const toolB = await mediaToolFor('session-b')
    const signal = new AbortController().signal

    await toolA.execute('a1', { request: 'a castle' }, signal)
    expect(replaceMediaSpecialistCatalog('session-a', catalog('Widened for A', 'WA2'))).toBe(true)
    await toolA.execute('a2', { request: 'a castle' }, signal)
    await toolB.execute('b1', { request: 'a castle' }, signal)

    expect(seen.map((s) => s.system)).toEqual([
      'Specialist for A',
      'Specialist for A',
      'Widened for A',
      'Widened for A',
      'Specialist for B',
      'Specialist for B',
    ])
    expect(workflowsRun()).toEqual(['WA', 'WA2', 'WB'])
  })

  it('drops the catalog when its Turn ends, and leaves a newer Turn of that Session alone', async () => {
    scriptedSpecialist()
    const setup = { catalog: catalog('Specialist for A', 'WA'), chatModel: model }
    holdMediaSpecialist('session-a', 'turn-1', { ...setup, keepModelsLoaded: false })
    const tool = await mediaToolFor('session-a')
    const signal = new AbortController().signal

    releaseMediaSpecialist('session-a', 'turn-1')
    await expect(tool.execute('a1', { request: 'x' }, signal)).rejects.toThrow(/not configured/)
    expect(replaceMediaSpecialistCatalog('session-a', setup.catalog)).toBe(false)

    holdMediaSpecialist('session-a', 'turn-2', { ...setup, keepModelsLoaded: false })
    releaseMediaSpecialist('session-a', 'turn-1')
    await tool.execute('a2', { request: 'x' }, signal)
    expect(workflowsRun()).toEqual(['WA'])
  })
})

describe('guidelinesSection', () => {
  const guidelines = [
    { workflow: 'Draft Image', text: 'draft tips', isDefault: true },
    { workflow: 'Pro 3 Image', text: 'long captions', isDefault: false },
    { workflow: 'LTX-2.3', text: 'video tips', isDefault: false },
  ]

  it("adds the defaults' guidelines and those of any workflow the request names", () => {
    const section = guidelinesSection(guidelines, 'Make a poster with the pro 3 image preset')
    expect(section).toContain('- Draft Image: draft tips')
    expect(section).toContain('- Pro 3 Image: long captions')
    expect(section).not.toContain('LTX-2.3')
  })

  it('always adds a guideline that defines a prompt token', () => {
    const withToken = [
      ...guidelines,
      { workflow: 'Edit by Prompt 3', text: 'refer to the input as <Picture 1>', isDefault: false },
    ]
    expect(guidelinesSection(withToken, 'a detailed edit')).toContain('- Edit by Prompt 3:')
  })

  it('adds nothing without guidelines', () => {
    expect(guidelinesSection(undefined, 'anything')).toBe('')
  })
})
