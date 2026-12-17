import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import type { AgentToolSpec } from '@/types/agentIpc'
import type { ChatModelConfig } from '@/types/chatIpc'

// The `media` tool runs the nested specialist in-process (step 12). Main
// still resolves workspace paths to data URIs on the way in and saves
// generated media into the workspace on the way out.

const runMediaAgentInMainMock =
  vi.fn<(request: unknown, signal?: AbortSignal) => Promise<unknown>>()
const saveMediaMock = vi.fn<(result: unknown, workspaceDir: string) => Promise<unknown>>()

vi.mock('../../observability/logger.ts', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('../../agent/piRuntime.ts', () => ({
  loadPi: async () => ({ defineTool: (definition: unknown) => definition }),
}))

vi.mock('../../chat/mediaAgentRunner.ts', () => ({
  runMediaAgentInMain: (request: unknown, signal?: AbortSignal) =>
    runMediaAgentInMainMock(request, signal),
}))

vi.mock('../../agent/piCustomTools.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../agent/piCustomTools.ts')>()
  return {
    ...actual,
    saveGeneratedMediaToWorkspace: saveMediaMock,
  }
})

const { buildDelegatedMediaTool } = await import('../../agent/capabilities/mediaDelegation.ts')
const { holdMediaSpecialist, releaseMediaSpecialist } =
  await import('../../agent/capabilities/mediaSpecialistCatalog.ts')
const { ownedMediaSource, turnMediaSource } =
  await import('../../agent/capabilities/mediaTurnSource.ts')

const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-delegation-'))

const MEDIA_SPEC: AgentToolSpec = {
  name: 'media',
  description: 'create or transform media',
  inputSchema: { type: 'object' },
  workspacePathInputs: ['sourceImagePath'],
}

const CHAT_MODEL: ChatModelConfig = {
  backend: 'llamaCPP',
  modelId: 'test-model',
  baseUrl: 'http://127.0.0.1:39101',
}

const MEDIA_AGENT = {
  system: 'You are the media specialist.',
  toolSpecs: [{ name: 'comfyUI', description: 'create', inputSchema: { type: 'object' } }],
  repairData: { comfyUI: { names: ['W1'], defaultWorkflow: 'W1' } },
}

function hostWith(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: 'session-1',
    workspaceDir,
    toolSpecs: [MEDIA_SPEC],
    agentDir: workspaceDir,
    keepModelsLoaded: false,
    media: turnMediaSource('session-1'),
    ...overrides,
  }
}

function specialistResult(images: unknown[] = []) {
  return {
    text: 'Made it.',
    steps: [{ toolName: 'comfyUI', input: { workflow: 'W1' }, output: { images } }],
  }
}

describe('mediaDelegation (in-process media tool)', () => {
  beforeEach(() => {
    holdMediaSpecialist('session-1', 'turn-1', {
      catalog: MEDIA_AGENT,
      chatModel: CHAT_MODEL,
      keepModelsLoaded: false,
    })
    runMediaAgentInMainMock.mockReset()
    saveMediaMock.mockReset().mockImplementation(async (result) => result)
  })

  afterEach(() => releaseMediaSpecialist('session-1'))

  it('runs the specialist in main and saves the condensed result', async () => {
    runMediaAgentInMainMock.mockResolvedValueOnce(
      specialistResult([{ id: '1', type: 'image', imageUrl: 'aipg-media://castle.png' }]),
    )
    const tool = (await buildDelegatedMediaTool(hostWith(), MEDIA_SPEC)) as unknown as {
      name: string
      execute: (id: string, params: unknown, signal: AbortSignal) => Promise<unknown>
    }
    const controller = new AbortController()

    await tool.execute('call-1', { request: 'a castle' }, controller.signal)

    expect(tool.name).toBe('media')
    expect(runMediaAgentInMainMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runKey: 'call-1',
        request: 'a castle',
        system: MEDIA_AGENT.system,
        model: CHAT_MODEL,
        toolSpecs: MEDIA_AGENT.toolSpecs,
        keepModelsLoaded: false,
        origin: 'agent',
        // The awaiting turn occupies the GPU as text under this key; without it
        // the nested run waits for its own parent and never starts.
        conversationKey: 'session-1',
      }),
      controller.signal,
    )
    expect(saveMediaMock).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: 'Made it.',
        images: [{ id: '1', type: 'image', imageUrl: 'aipg-media://castle.png' }],
      }),
      workspaceDir,
      undefined,
      'session-1',
    )
  })

  it('returns the model the slim result and the transcript the items and steps', async () => {
    const video = { id: 'v', type: 'video', videoUrl: 'aipg-media://clip.mp4' }
    const model = { id: 'm', type: 'model3d', model3dUrl: 'aipg-media://shape.glb' }
    runMediaAgentInMainMock.mockResolvedValueOnce(specialistResult([video, model]))
    const tool = (await buildDelegatedMediaTool(hostWith(), MEDIA_SPEC)) as unknown as {
      execute: (id: string, params: unknown, signal: AbortSignal) => Promise<unknown>
    }

    const result = (await tool.execute(
      'call-1',
      { request: 'a clip and a model' },
      new AbortController().signal,
    )) as { content: { type: string; text: string }[]; details?: unknown }

    // The parent model's context carries no media URLs; the transcript's items keep them.
    expect(JSON.parse(result.content[0].text)).toEqual({
      summary: 'Made it.',
      steps: ['comfyUI (W1): produced 2 video, model3d'],
      images: [
        { id: 'v', type: 'video' },
        { id: 'm', type: 'model3d' },
      ],
    })
    expect(result.details).toEqual({
      items: [
        { ...video, mode: 'imageGen', settings: {}, state: 'done' },
        { ...model, mode: 'imageGen', settings: {}, state: 'done' },
      ],
      steps: ['comfyUI (W1): produced 2 video, model3d'],
    })
  })

  it('tells the transcript where the saved items landed in the workspace', async () => {
    const video = { id: 'v', type: 'video', videoUrl: 'aipg-media://media/clip.mp4' }
    const model = { id: 'm', type: 'model3d', model3dUrl: 'aipg-media://media/shape.glb' }
    runMediaAgentInMainMock.mockResolvedValueOnce(specialistResult([video, model]))
    const appMedia = fs.mkdtempSync(path.join(os.tmpdir(), 'app-media-'))
    fs.writeFileSync(path.join(appMedia, 'clip.mp4'), 'mp4-bytes')
    const filesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-files-'))
    fs.writeFileSync(path.join(filesDir, 'clip.mp4'), 'earlier-clip')
    const actual = await vi.importActual<typeof import('../../agent/piCustomTools.ts')>(
      '../../agent/piCustomTools.ts',
    )
    actual.setAppMediaPathResolver((url) =>
      path.join(appMedia, decodeURIComponent(new URL(url).pathname)),
    )
    saveMediaMock.mockImplementationOnce((result, dir) =>
      actual.saveGeneratedMediaToWorkspace(result, dir, {
        sessionRef: 'session-1',
        workspace: 'files',
        folderId: 'folder-ws',
      }),
    )
    const host = hostWith({ workspaceDir: filesDir })
    const tool = (await buildDelegatedMediaTool(host, MEDIA_SPEC)) as unknown as {
      execute: (id: string, params: unknown, signal: AbortSignal) => Promise<unknown>
    }

    const result = (await tool.execute(
      'call-1',
      { request: 'a clip and a model' },
      new AbortController().signal,
    )) as { details: { items: { workspacePath?: string }[] } }

    expect(result.details.items.map((item) => item.workspacePath)).toEqual([
      'clip-1.mp4',
      undefined,
    ])
    actual.setAppMediaPathResolver(null)
  })

  it('keeps the folder-served URLs out of the model content, which names files by path', async () => {
    runMediaAgentInMainMock.mockResolvedValueOnce(
      specialistResult([
        {
          id: '1',
          type: 'image',
          imageUrl: 'aipg-media://media/castle.png',
          mode: 'imageGen',
          settings: { preset: 'Draft Image', prompt: 'a castle' },
        },
      ]),
    )
    const appMedia = fs.mkdtempSync(path.join(os.tmpdir(), 'app-media-'))
    fs.writeFileSync(path.join(appMedia, 'castle.png'), 'png-bytes')
    const filesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-files-'))
    const actual = await vi.importActual<typeof import('../../agent/piCustomTools.ts')>(
      '../../agent/piCustomTools.ts',
    )
    actual.setAppMediaPathResolver((url) =>
      path.join(appMedia, decodeURIComponent(new URL(url).pathname)),
    )
    saveMediaMock.mockImplementationOnce((result, dir) =>
      actual.saveGeneratedMediaToWorkspace(result, dir, {
        sessionRef: 'session-1',
        workspace: 'files',
        folderId: 'folder-ws',
      }),
    )
    const host = hostWith({ workspaceDir: filesDir })
    const tool = (await buildDelegatedMediaTool(host, MEDIA_SPEC)) as unknown as {
      execute: (id: string, params: unknown, signal: AbortSignal) => Promise<unknown>
    }

    const result = (await tool.execute(
      'call-1',
      { request: 'a castle' },
      new AbortController().signal,
    )) as {
      content: { type: string; text: string }[]
      details: { items: Record<string, unknown>[] }
    }

    // The model names files by their saved paths: the folder-served URLs — and with them the
    // Session and folder ids — stay out of its context, so it never quotes a UUID to the user.
    const content = JSON.parse(result.content[0].text) as {
      images: Record<string, unknown>[]
      savedFiles: string[]
    }
    expect(content.savedFiles).toEqual(['castle.png'])
    expect(content.images[0].imageUrl).toBeUndefined()
    expect(result.content[0].text).not.toContain('aipg-media://folders/')
    // The transcript's item keeps the folder-served URL the UI displays the image from.
    expect(result.details.items[0].imageUrl).toBe(
      'aipg-media://folders/session-1/folder-ws/castle.png',
    )
    actual.setAppMediaPathResolver(null)
  })

  it('keeps the step lines and the failure of a run that produced nothing', async () => {
    runMediaAgentInMainMock.mockResolvedValueOnce({
      text: '',
      steps: [
        {
          toolName: 'comfyUI',
          input: { workflow: 'W1' },
          output: { success: false, message: 'oom' },
        },
      ],
    })
    const tool = (await buildDelegatedMediaTool(hostWith(), MEDIA_SPEC)) as unknown as {
      execute: (id: string, params: unknown, signal: AbortSignal) => Promise<unknown>
    }

    const result = (await tool.execute(
      'call-1',
      { request: 'x' },
      new AbortController().signal,
    )) as {
      details?: unknown
    }

    expect(result.details).toEqual({
      items: [],
      steps: ['comfyUI (W1): failed — oom'],
      failure: { state: 'failed', error: 'oom' },
    })
  })

  it('says the download was declined, and keeps the decline for the next media call', async () => {
    const declinedMessage =
      'The user declined the download of the models for the "W1" workflow, so it is unavailable.'
    runMediaAgentInMainMock.mockResolvedValue({
      text: 'Tried again with another workflow, which also failed.',
      steps: [
        {
          toolName: 'comfyUI',
          input: { workflow: 'W1' },
          output: { success: false, declined: true, message: declinedMessage },
        },
        {
          toolName: 'comfyUI',
          input: { workflow: 'W2' },
          output: { success: false, message: 'oom' },
        },
      ],
    })
    const tool = (await buildDelegatedMediaTool(hostWith(), MEDIA_SPEC)) as unknown as {
      execute: (id: string, params: unknown, signal: AbortSignal) => Promise<unknown>
    }
    const signal = new AbortController().signal

    const result = (await tool.execute('call-1', { request: 'x' }, signal)) as {
      content: Array<{ text: string }>
    }
    await tool.execute('call-2', { request: 'y' }, signal)

    expect(JSON.parse(result.content[0].text)).toMatchObject({
      success: false,
      declined: true,
      message: declinedMessage,
    })
    const [first, second] = runMediaAgentInMainMock.mock.calls.map(
      ([request]) => (request as { declinedWorkflows?: Set<string> }).declinedWorkflows,
    )
    expect(first).toBeInstanceOf(Set)
    expect(second).toBe(first)
  })

  it('keeps the full generation settings in the transcript items but out of the model content', async () => {
    const dynamicSettings = [
      {
        type: 'number',
        label: 'Guidance Scale',
        nodeTitle: 'Node',
        nodeInput: 'guidance',
        displayed: true,
        modifiable: true,
        defaultValue: 7,
        current: 7.5,
      },
    ]
    runMediaAgentInMainMock.mockResolvedValueOnce(
      specialistResult([
        {
          id: '1',
          type: 'image',
          imageUrl: 'aipg-media://castle.png',
          mode: 'imageGen',
          settings: { preset: 'Draft Image', prompt: 'a castle', inferenceSteps: 20, seed: 42 },
          dynamicSettings,
        },
      ]),
    )
    const tool = (await buildDelegatedMediaTool(hostWith(), MEDIA_SPEC)) as unknown as {
      execute: (id: string, params: unknown, signal: AbortSignal) => Promise<unknown>
    }

    const result = (await tool.execute(
      'call-1',
      { request: 'a castle, 20 steps' },
      new AbortController().signal,
    )) as {
      content: { type: string; text: string }[]
      details: { items: Record<string, unknown>[] }
    }

    // The parent model's context keeps only the prompt and workflow name per item.
    const content = JSON.parse(result.content[0].text) as { images: Record<string, unknown>[] }
    expect(content.images[0].settings).toEqual({ prompt: 'a castle', preset: 'Draft Image' })
    expect(content.images[0].dynamicSettings).toBeUndefined()
    // The transcript's items carry the full generation settings and dynamic inputs.
    expect(result.details.items[0].settings).toEqual({
      preset: 'Draft Image',
      prompt: 'a castle',
      inferenceSteps: 20,
      seed: 42,
    })
    expect(result.details.items[0].dynamicSettings).toEqual(dynamicSettings)
  })

  it('resolves a workspace source path to a data URI before the specialist run', async () => {
    fs.writeFileSync(path.join(workspaceDir, 'shot.png'), Buffer.from('89504e470d0a1a0a', 'hex'))
    runMediaAgentInMainMock.mockResolvedValueOnce(specialistResult())
    const tool = (await buildDelegatedMediaTool(hostWith(), MEDIA_SPEC)) as unknown as {
      execute: (id: string, params: unknown, signal: AbortSignal) => Promise<unknown>
    }

    await tool.execute(
      'call-1',
      { request: 'edit this', sourceImagePath: 'shot.png' },
      new AbortController().signal,
    )

    const request = runMediaAgentInMainMock.mock.calls[0][0] as { sourceImage?: string }
    expect(request.sourceImage).toMatch(/^data:image\/png;base64,/)
  })

  it('forwards the abort signal to the in-process run', async () => {
    runMediaAgentInMainMock.mockResolvedValueOnce(specialistResult())
    const tool = (await buildDelegatedMediaTool(hostWith(), MEDIA_SPEC)) as unknown as {
      execute: (id: string, params: unknown, signal: AbortSignal) => Promise<unknown>
    }
    const controller = new AbortController()

    await tool.execute('call-1', { request: 'x' }, controller.signal)

    expect(runMediaAgentInMainMock.mock.calls[0][1]).toBe(controller.signal)
  })

  it('fails clearly when the turn did not ship a specialist catalog', async () => {
    releaseMediaSpecialist('session-1')
    const tool = (await buildDelegatedMediaTool(hostWith(), MEDIA_SPEC)) as unknown as {
      execute: (id: string, params: unknown, signal: AbortSignal) => Promise<unknown>
    }

    await expect(
      tool.execute('call-1', { request: 'x' }, new AbortController().signal),
    ).rejects.toThrow(/not configured/)
    expect(runMediaAgentInMainMock).not.toHaveBeenCalled()
  })
})

// The Hermes dashboard runs the tool between AIPG turns, so its specialist comes with its tools.
describe('mediaDelegation with a specialist the toolset owns', () => {
  type Execute = { execute: (id: string, p: unknown, s: AbortSignal) => Promise<unknown> }
  const dashboardSource = () =>
    ownedMediaSource({
      sessionId: 'session-1',
      workspaceDir,
      harness: 'hermes',
      modelConfig: {
        source: 'local',
        model: 'dashboard-model',
        backend: 'llamaCPP',
        baseUrl: 'http://127.0.0.1:39101',
      },
      toolSpecs: [MEDIA_SPEC],
      mediaAgent: { ...MEDIA_AGENT, system: 'Dashboard specialist.' },
    })

  beforeEach(() => {
    runMediaAgentInMainMock.mockReset().mockResolvedValue(specialistResult())
    saveMediaMock.mockReset().mockImplementation(async (result) => result)
  })
  afterEach(() => releaseMediaSpecialist('session-1'))

  it('runs with no AIPG turn holding a specialist', async () => {
    const host = hostWith({ media: dashboardSource() })
    const tool = (await buildDelegatedMediaTool(host, MEDIA_SPEC)) as unknown as Execute

    await tool.execute('call-1', { request: 'a dog' }, new AbortController().signal)

    expect(runMediaAgentInMainMock).toHaveBeenCalledWith(
      expect.objectContaining({ system: 'Dashboard specialist.', request: 'a dog' }),
      expect.anything(),
    )
    expect(runMediaAgentInMainMock.mock.calls[0][0]).not.toHaveProperty('enableGate')
  })

  it('keeps its own specialist while, and after, an AIPG turn of the Session holds one', async () => {
    const tool = (await buildDelegatedMediaTool(
      hostWith({ media: dashboardSource() }),
      MEDIA_SPEC,
    )) as unknown as Execute
    holdMediaSpecialist('session-1', 'turn-1', {
      catalog: MEDIA_AGENT,
      chatModel: CHAT_MODEL,
      keepModelsLoaded: false,
    })
    await tool.execute('call-1', { request: 'x' }, new AbortController().signal)
    releaseMediaSpecialist('session-1', 'turn-1')
    await tool.execute('call-2', { request: 'y' }, new AbortController().signal)

    const systems = runMediaAgentInMainMock.mock.calls.map(
      ([request]) => (request as { system: string }).system,
    )
    expect(systems).toEqual(['Dashboard specialist.', 'Dashboard specialist.'])
  })

  it('fails clearly when the dashboard toolset was built without a catalog', async () => {
    const source = ownedMediaSource({
      sessionId: 'session-1',
      workspaceDir,
      modelConfig: { source: 'local', model: 'm', backend: 'llamaCPP', baseUrl: 'http://x' },
    })
    const tool = (await buildDelegatedMediaTool(
      hostWith({ media: source }),
      MEDIA_SPEC,
    )) as unknown as Execute

    await expect(
      tool.execute('call-1', { request: 'x' }, new AbortController().signal),
    ).rejects.toThrow(/not configured/)
  })
})
