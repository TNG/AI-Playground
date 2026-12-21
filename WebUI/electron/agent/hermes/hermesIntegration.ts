import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  hermesDashboardError,
  hermesDashboardProblemOf,
  type HermesBackendService,
} from '../../adapters/backends/hermesBackendService.ts'
import { cloudProviderKey } from '../../adapters/cloudUpstream.ts'
import { resolveModels } from '../../adapters/remoteUpdates.ts'
import { ensureChatBackendReady } from '../../chat/chatReadiness.ts'
import { emitHermesDashboard, emitHermesModelPicked } from '../../kernel/kernelBus.ts'
import { finishTextRequest, submitTextRequest } from '../../kernel/orchestrator.ts'
import { appShutdown } from '../../kernel/shutdown.ts'
import { readPreferenceSection } from '../../persist/preferencesFile.ts'
import { appLoggerInstance } from '../../observability/logger.ts'
import type { HermesIdleTargetRequest } from '@/types/agentIpc'
import { startHermesLlmProxy, type HermesLlmProxy } from './hermesLlmProxy.ts'
import { startAipgMcpServer, type AipgMcpServer } from './aipgMcpServer.ts'
import { storedAttachmentsFolder } from '../piSessionLifecycle.ts'
import { aipgToolsFor, withoutSwitchedOffMedia } from './hermesAipgTools.ts'
import { ownedMediaSource } from '../capabilities/mediaTurnSource.ts'
import { onGeneratedMedia } from '../generatedMedia.ts'
import { agentTurns } from '../piAgentState.ts'
import { onWorkspaceRenamed } from '../../session/workspaceRenames.ts'
import {
  recordDashboardMedia,
  recordDashboardToolResult,
  setDashboardToolNames,
} from './hermesDashboardResults.ts'
import {
  cloudHermesModelIds,
  cloudProviderIdOf,
  cloudProviderLabels,
  localHermesModelIds,
  type DownloadedModels,
} from './hermesModelCatalog.ts'
import type { HermesDashboardTarget } from './hermesDashboardWindow.ts'
import { parseHermesModelId } from './hermesModelId.ts'
import { HERMES_OPEN_STARTED, hermesOpenLog, type HermesOpenStep } from './hermesOpenLog.ts'
import { hermesProxyTarget } from './hermesProxyTarget.ts'
import { mirrorHermesSession, recentHermesSessions } from './hermesSessionMirror.ts'

export type HermesIntegration = { proxy: HermesLlmProxy; mcp: AipgMcpServer }

const LOG_SOURCE = 'hermes-agent'
const MIRROR_POLL_MS = 3000

let service: HermesBackendService | null = null
let integration: Promise<HermesIntegration> | null = null
let downloadedModels: (() => DownloadedModels) | null = null

const newKey = () => randomBytes(32).toString('hex')

/** Main's model scans, wired once the paths manager exists. */
export function setHermesModelSource(source: () => DownloadedModels): void {
  downloadedModels = source
}

const readCloudMode = () => readPreferenceSection('cloudMode').catch(() => null)

async function listHermesModels(): Promise<string[]> {
  const local = downloadedModels
    ? localHermesModelIds(await resolveModels(), downloadedModels())
    : []
  const cloud = cloudHermesModelIds(await readCloudMode(), (id) => Boolean(cloudProviderKey(id)))
  return [...local, ...cloud]
}

/** How Hermes' model list names a cloud provider; see `cloudProviderLabels`. */
export async function hermesCloudProviderLabel(
  modelConfig: HermesIdleTargetRequest['modelConfig'],
): Promise<string | undefined> {
  if (modelConfig.source !== 'cloud') return undefined
  return cloudProviderLabels(await readCloudMode()).get(modelConfig.providerId)
}

async function emitPick(id: string): Promise<void> {
  const choice = parseHermesModelId(id)
  if (!choice) {
    appLoggerInstance.info(`Hermes picked ${id}, which AIPG cannot serve`, LOG_SOURCE)
    return
  }
  if (choice.backend !== 'cloud') {
    emitHermesModelPicked(choice)
    return
  }
  const providerId = cloudProviderIdOf(await readCloudMode(), choice.providerId)
  if (providerId) emitHermesModelPicked({ ...choice, providerId })
}

/** Both loopback servers Hermes calls back into, started once per app run on first use. */
export function hermesIntegration(): Promise<HermesIntegration> {
  integration ??= (async () => {
    const [proxy, mcp] = await Promise.all([
      startHermesLlmProxy(newKey(), {
        listModels: listHermesModels,
        log: (line) => appLoggerInstance.info(`LLM proxy ${line}`, LOG_SOURCE),
      }),
      startAipgMcpServer(newKey()),
    ])
    appShutdown.register({
      name: 'hermes integration servers',
      run: async () => {
        stopMirrorPoll()
        await Promise.all([proxy.close(), mcp.close()])
      },
    })
    return { proxy, mcp }
  })()
  return integration
}

// ── Turns typed in the Webapp: mirrored into their AIPG Session while the gateway serves it ──

let mirrorPoll: ReturnType<typeof setInterval> | null = null
let polling = false
const seenStamps = new Map<string, string>()

async function pollMirror(): Promise<void> {
  if (polling) return
  polling = true
  try {
    const access = service?.webappAccess()
    if (!access) return
    for (const session of await recentHermesSessions(access)) {
      if (seenStamps.get(session.id) === session.stamp) continue
      seenStamps.set(session.id, session.stamp)
      await mirrorHermesSession(session.rootId ?? session.id, access)
    }
  } finally {
    polling = false
  }
}

function startMirrorPoll(): void {
  if (mirrorPoll) return
  mirrorPoll = setInterval(() => void pollMirror(), MIRROR_POLL_MS)
  void pollMirror()
}

function stopMirrorPoll(): void {
  if (mirrorPoll) clearInterval(mirrorPoll)
  mirrorPoll = null
  seenStamps.clear()
}

export function wireHermesService(next: HermesBackendService): void {
  service = next
  next.setIntegrationProvider(async () => {
    const { proxy, mcp } = await hermesIntegration()
    return { llm: { url: proxy.url, key: proxy.key }, mcp: { url: mcp.url, key: mcp.key } }
  })
  next.setDashboardHooks({
    onModelPicked: (id) => void emitPick(id),
    onWebappServing: (serving) => {
      if (serving) {
        startMirrorPoll()
        return
      }
      stopMirrorPoll()
      if (!opening) emitHermesDashboard({ status: 'idle' })
    },
  })
}

onWorkspaceRenamed((from, to) => service?.followWorkspaceRename(from, to))

export function hermesService(): HermesBackendService | null {
  return service
}

let opening: Promise<void> | null = null
let openingFor: string | undefined

/**
 * Opens Hermes' Webapp once the gateway serves it, on the given Harness Session when Hermes has it.
 * Clicks while it opens share that one open, which ends on the Session asked for last.
 */
export function openHermesDashboard(
  harnessSessionId: string | undefined,
  open: (target: HermesDashboardTarget, step: (message: string) => void) => Promise<void>,
): Promise<void> {
  openingFor = harnessSessionId
  opening ??= (async () => {
    try {
      for (;;) {
        const sessionId = openingFor
        const step = hermesOpenLog(sessionId)
        const startedAt = Date.now()
        const seconds = () => `${((Date.now() - startedAt) / 1000).toFixed(1)} s`
        step(HERMES_OPEN_STARTED)
        try {
          const target = await hermesWebappTarget(sessionId, step)
          if (openingFor !== sessionId) {
            step('superseded by an open for another Session')
            continue
          }
          emitHermesDashboard({ status: 'ready' })
          await open(target, step)
          step(`opened in ${seconds()}`)
        } catch (error) {
          const problem = hermesDashboardProblemOf(error)
          const message = error instanceof Error ? error.message : String(error)
          step(`failed after ${seconds()}: ${problem ? `[${problem}] ` : ''}${message}`, 'warn')
          throw error
        }
        if (openingFor === sessionId) return
      }
    } catch (error) {
      emitHermesDashboard({ status: service?.webappAccess() ? 'ready' : 'idle' })
      throw error
    }
  })().finally(() => {
    opening = null
  })
  return opening
}

/** A fresh one-use launch link (a tab signs in only through it) and the Harness Session's route. */
async function hermesWebappTarget(
  harnessSessionId: string | undefined,
  step: HermesOpenStep,
): Promise<HermesDashboardTarget> {
  if (!service) throw hermesDashboardError('not-installed', 'Hermes Agent is not available')
  const { baseUrl, headers } = await service.ensureWebapp(
    (phase) => emitHermesDashboard({ status: 'starting', phase }),
    step,
  )
  const chat = await harnessSessionRoute(baseUrl, headers, harnessSessionId)
  if (chat) step('Hermes has the Harness Session; opening its route')
  else if (harnessSessionId) {
    step(`Hermes has no Harness Session ${harnessSessionId}; opening its start page`)
  }
  const response = await fetch(`${baseUrl}/api/webapp/window-ticket`, {
    method: 'POST',
    headers,
    signal: AbortSignal.timeout(5000),
  })
  if (response.status === 404) {
    throw hermesDashboardError('outdated', 'Hermes has no window-ticket endpoint (HTTP 404)')
  }
  const { ticket } = response.ok
    ? ((await response.json().catch(() => ({}))) as { ticket?: unknown })
    : {}
  if (typeof ticket !== 'string') {
    throw new Error(`Hermes refused a window ticket (HTTP ${response.status})`)
  }
  step('window ticket minted')
  const launch = `${baseUrl}/webapp/launch#${new URLSearchParams({ ticket })}`
  return chat ? { launch, chat } : { launch }
}

/** The Webapp's route to the given Harness Session, when Hermes has it. */
async function harnessSessionRoute(
  baseUrl: string,
  headers: Record<string, string>,
  harnessSessionId: string | undefined,
): Promise<string | undefined> {
  if (!harnessSessionId) return undefined
  const id = encodeURIComponent(harnessSessionId)
  const known = await fetch(`${baseUrl}/api/sessions/${id}`, {
    headers,
    signal: AbortSignal.timeout(5000),
  })
    .then((response) => response.ok)
    .catch(() => false)
  return known ? `${baseUrl}/#/${id}` : undefined
}

// ── The open Hermes Session's model, for chats typed in Hermes' Webapp ──

/** Holds the GPU and loads the model for one Webapp request, as a turn would. */
async function admitDashboardRequest(
  request: HermesIdleTargetRequest,
  readiness: NonNullable<HermesIdleTargetRequest['readiness']>,
  signal: AbortSignal,
): Promise<() => void> {
  const runId = `hermes-dashboard-${randomUUID()}`
  await submitTextRequest(
    { runId, conversationKey: request.sessionId, needsGpu: true, work: 'agent' },
    signal,
  )
  try {
    await ensureChatBackendReady(readiness, {
      abortSignal: signal,
      skipGpuAdmission: true,
      conversationKey: request.sessionId,
    })
  } catch (error) {
    finishTextRequest(runId)
    throw error
  }
  return () => finishTextRequest(runId)
}

let idleTools: {
  sessionId: string
  workspaceDir: string
  abort: AbortController
  stopMedia: () => void
} | null = null
let idleToolsBuild = 0

/** Media saved into the workspace while no AIPG turn runs there is the Webapp turn's. */
function collectDashboardMedia(sessionId: string, workspaceDir: string): () => void {
  return onGeneratedMedia((savedIn, relativePaths, sessionCopies) => {
    if (agentTurns.has(sessionId) || path.resolve(savedIn) !== workspaceDir) return
    const saved =
      sessionCopies.length > 0
        ? sessionCopies
        : relativePaths.map((relativePath) => path.resolve(workspaceDir, relativePath))
    recordDashboardMedia(sessionId, saved)
  })
}

/** The Session's AIPG tools, as its next turn would get them; media they make lands in its folder. */
async function serveIdleTools(mcp: AipgMcpServer, request: HermesIdleTargetRequest | null) {
  const build = (idleToolsBuild += 1)
  const retire = (previous: typeof idleTools) => {
    previous?.abort.abort()
    previous?.stopMedia()
  }
  const clear = () => {
    retire(idleTools)
    idleTools = null
    mcp.setIdleTurn(null)
  }
  if (!request || !fs.existsSync(request.workspaceDir)) {
    clear()
    return
  }
  try {
    const workspaceDir = fs.realpathSync(path.resolve(request.workspaceDir))
    // A settings change keeps the old tools listed while the new ones build: clearing first tells
    // Hermes there are none. Another Session's or folder's tools must not serve that gap.
    if (
      idleTools &&
      (idleTools.sessionId !== request.sessionId || idleTools.workspaceDir !== workspaceDir)
    ) {
      clear()
    }
    const attachments = await storedAttachmentsFolder(request, workspaceDir)
    const config = withoutSwitchedOffMedia(request)
    const { tools } = await aipgToolsFor(
      config,
      workspaceDir,
      attachments,
      ownedMediaSource(config),
    )
    if (build !== idleToolsBuild) return
    const { sessionId } = request
    setDashboardToolNames(
      sessionId,
      tools.map((tool) => tool.name),
    )
    const abort = new AbortController()
    const previous = idleTools
    idleTools = {
      sessionId,
      workspaceDir,
      abort,
      stopMedia: collectDashboardMedia(sessionId, workspaceDir),
    }
    mcp.setIdleTurn({
      tools,
      workspaceDir,
      signal: abort.signal,
      onResult: (toolName, result) => recordDashboardToolResult(sessionId, toolName, result),
    })
    retire(previous)
  } catch (error) {
    appLoggerInstance.warn(`Hermes Webapp tools unavailable: ${error}`, LOG_SOURCE)
    if (build === idleToolsBuild) clear()
  }
}

export async function setHermesIdleTarget(request: HermesIdleTargetRequest | null): Promise<void> {
  if (!service) return
  const { proxy, mcp } = await hermesIntegration()
  void serveIdleTools(mcp, request)
  if (!request) {
    proxy.setIdleTarget(null)
    return
  }
  const target = hermesProxyTarget(
    request.modelConfig,
    request.readiness?.llmModelName,
    {},
    await hermesCloudProviderLabel(request.modelConfig),
  )
  const readiness = request.readiness
  proxy.setIdleTarget({
    ...target,
    ...(readiness
      ? { prepare: (signal) => admitDashboardRequest(request, readiness, signal) }
      : {}),
  })
  if (target.id) await service.showModel(target.id)
}
