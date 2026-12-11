import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { AgentModeTurnConfig, AgentToolSpec } from '@/types/agentIpc'
import type { MediaTurnSource } from '../../agent/capabilities/mediaTurnSource'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir(), isPackaged: false, getAppPath: () => os.tmpdir() },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => {}, on: () => {} },
}))

const setIdleTurn = vi.fn()
vi.mock('../../agent/hermes/aipgMcpServer.ts', () => ({
  startAipgMcpServer: async () => ({ url: 'mcp', key: 'k', setTurn: vi.fn(), setIdleTurn }),
}))
vi.mock('../../agent/hermes/hermesLlmProxy.ts', () => ({
  startHermesLlmProxy: async () => ({ url: 'llm', key: 'k', setIdleTarget: vi.fn() }),
}))
vi.mock('../../agent/hermes/hermesProxyTarget.ts', () => ({ hermesProxyTarget: () => ({}) }))
vi.mock('../../agent/piSessionLifecycle.ts', () => ({
  storedAttachmentsFolder: async () => ({ reference: 'attachments', dir: os.tmpdir() }),
  sessionMediaOf: () => undefined,
}))

type ToolsFor = (
  config: AgentModeTurnConfig,
  workspaceDir: string,
  attachments: unknown,
  media: MediaTurnSource,
) => Promise<{ tools: { name: string }[] }>
const aipgToolsFor = vi.fn<ToolsFor>(async () => ({ tools: [{ name: 'media' }] }))
vi.mock('../../agent/hermes/hermesAipgTools.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../agent/hermes/hermesAipgTools.ts')>()),
  aipgToolsFor: (...args: Parameters<ToolsFor>) => aipgToolsFor(...args),
}))

const { setHermesIdleTarget, wireHermesService } =
  await import('../../agent/hermes/hermesIntegration.ts')
const { holdMediaSpecialist, releaseMediaSpecialist } =
  await import('../../agent/capabilities/mediaSpecialistCatalog.ts')

const SESSION = 'aipg-agent-dashboard'

const GENERATE: AgentToolSpec = {
  name: 'generateImage',
  description: 'generate',
  inputSchema: { type: 'object' },
  allowedWorkflows: ['Draft Image'],
  switchedOffWorkflows: ['Fancy'],
}
const EDIT_OFF: AgentToolSpec = {
  name: 'editImage',
  description: 'edit',
  inputSchema: { type: 'object' },
  switchedOffTool: 'editImage',
}
const CATALOG = {
  system: 'specialist',
  toolSpecs: [],
  repairData: {
    comfyUI: { names: ['Draft Image'], defaultWorkflow: 'Draft Image', switchedOff: ['Fancy'] },
  },
}

wireHermesService({
  setIntegrationProvider: () => {},
  setDashboardHooks: () => {},
  showModel: async () => {},
} as never)

// Chats typed in Hermes' own web UI reach AIPG's tools while no AIPG turn runs.
describe("the Hermes dashboard's AIPG tools", () => {
  const newWorkspace = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-dashboard-'))

  async function serve(
    target: { sessionId?: string; workspaceDir?: string } = {},
  ): Promise<Parameters<ToolsFor>> {
    aipgToolsFor.mockClear()
    setIdleTurn.mockClear()
    await setHermesIdleTarget({
      sessionId: target.sessionId ?? SESSION,
      workspaceDir: target.workspaceDir ?? newWorkspace(),
      harness: 'hermes',
      modelConfig: { source: 'local', model: 'm', backend: 'llamaCPP', baseUrl: 'http://x' },
      toolSpecs: [GENERATE, EDIT_OFF],
      mediaAgent: CATALOG,
    })
    await vi.waitFor(() => expect(setIdleTurn).toHaveBeenCalledWith(expect.anything()))
    return aipgToolsFor.mock.calls[0]
  }

  it('bring their own media specialist, which survives an AIPG turn of the Session', async () => {
    const [, , , media] = await serve()

    holdMediaSpecialist(SESSION, 'turn-1', null)
    releaseMediaSpecialist(SESSION, 'turn-1')

    expect(media.specialist()?.catalog).toEqual(CATALOG)
  })

  it('offer only what is switched on, and ask the user nothing', async () => {
    const [config, , , media] = await serve()

    expect(config.toolSpecs).toEqual([
      {
        name: 'generateImage',
        description: 'generate',
        inputSchema: { type: 'object' },
        allowedWorkflows: ['Draft Image'],
      },
    ])
    expect(media.specialist()?.enableGate).toBeUndefined()
    expect(media.directMedia()?.gate).toBeUndefined()
  })

  it('stay listed while a settings change rebuilds them', async () => {
    const workspaceDir = newWorkspace()
    await serve({ workspaceDir })

    await serve({ workspaceDir })

    expect(setIdleTurn).toHaveBeenCalledTimes(1)
    expect(setIdleTurn).not.toHaveBeenCalledWith(null)
  })

  it("are withdrawn before another Session's tools build", async () => {
    const workspaceDir = newWorkspace()
    await serve({ workspaceDir })

    await serve({ sessionId: 'aipg-agent-other', workspaceDir })

    expect(setIdleTurn.mock.calls[0]).toEqual([null])
    expect(setIdleTurn).toHaveBeenCalledTimes(2)
  })

  it('are withdrawn when no Session is open', async () => {
    await serve()
    setIdleTurn.mockClear()

    await setHermesIdleTarget(null)

    await vi.waitFor(() => expect(setIdleTurn).toHaveBeenCalledWith(null))
  })
})
