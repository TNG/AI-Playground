import path from 'node:path'
import { parse as parseYaml } from 'yaml'
import { HERMES_MIN_CONTEXT } from '@/lib/agentHarness'

export { HERMES_MIN_CONTEXT }

/** The model id Hermes is given before any turn has chosen one; the proxy rewrites every id. */
export const HERMES_PROXY_MODEL = 'aipg-local'

/**
 * The `providers:` key the LLM proxy is declared under. Hermes' model picker refuses to switch on
 * a bare `provider: custom`; a named entry is what it resolves. `aipg` is a built-in Hermes provider.
 */
export const HERMES_PROXY_PROVIDER = 'ai-playground'

/** Name of the AIPG MCP server inside Hermes' config, and so the prefix of its tools there. */
export const HERMES_AIPG_MCP_SERVER = 'aipg'

export type HermesEndpoint = { url: string; key: string }

export type HermesConfigInput = {
  llm: HermesEndpoint
  mcp?: HermesEndpoint
  contextLength: number
  /** The id the Webapp shows and its picker selects; the proxy routes by it, not Hermes. */
  model?: string
  workspaceDir?: string
  /** Absent means on, which is what Pi gives a preset that does not own its prompt. */
  fileTools?: boolean
  /**
   * Hermes' tool search, which hides tools behind tool_search/tool_call. Off makes every tool
   * direct: a small local model rarely writes tool_call's nested JSON correctly. Absent keeps
   * Hermes' default.
   */
  toolSearch?: boolean
  /**
   * The checkout's config schema version. Hermes reads an unstamped config as too old to migrate,
   * one stamped below its own re-runs migrations, and one above it as written by a newer Hermes.
   */
  configVersion?: number
  /** The gateway's Webapp listener; Hermes accepts no port 0 and reads it only at startup. */
  webappPort?: number
}

/** `hermes-acp` minus everything that reads or writes the disk or runs code. */
const HERMES_TOOLSETS_WITHOUT_FILES = [
  'web',
  'vision',
  'skills',
  'todo',
  'memory',
  'session_search',
]

// Hermes' `OFFER_VERSION` (shared_metrics_consent.py): a "No thanks" stamped lower is asked again.
const HERMES_METRICS_OFFER_VERSION = 2

/**
 * Hermes' `config.yaml`. It copies `terminal.cwd` into its environment only at gateway startup,
 * so a run in another folder needs a restart (`startForRun`). JSON is valid YAML, so no YAML
 * writer is needed.
 */
export function buildHermesConfig(input: HermesConfigInput): Record<string, unknown> {
  const baseUrl = `${input.llm.url}/v1`
  const config: Record<string, unknown> = {
    ...(input.configVersion !== undefined && { _config_version: input.configVersion }),
    model: {
      default: input.model ?? HERMES_PROXY_MODEL,
      provider: `custom:${HERMES_PROXY_PROVIDER}`,
      base_url: baseUrl,
      api_key: input.llm.key,
      context_length: Math.max(input.contextLength, HERMES_MIN_CONTEXT),
      // Without it a pick in the Webapp switches only that chat, and never reaches the Session.
      persist_switch_by_default: true,
    },
    providers: {
      [HERMES_PROXY_PROVIDER]: {
        name: 'AI Playground',
        base_url: baseUrl,
        api_key: input.llm.key,
        transport: 'openai_chat',
      },
    },
    // The after-turn skill/memory review is an invisible extra turn over the whole conversation:
    // minutes of GPU per turn on a local model, an extra paid turn on a cloud one.
    auxiliary: { background_review: { enabled: false } },
    platform_toolsets: {
      api_server: [
        ...(input.fileTools === false ? HERMES_TOOLSETS_WITHOUT_FILES : ['hermes-acp']),
        input.mcp ? HERMES_AIPG_MCP_SERVER : 'no_mcp',
      ],
    },
    // A summary written ahead is an extra model call that competes with the turn for the one local
    // model; plugin auto-updates install code unattended.
    compression: { prepare_ahead: false },
    plugins: { auto_apply: false },
    // The rewrite on every run would drop a user's answer, so the dashboard would ask forever.
    telemetry: {
      shared_metrics: { enabled: false, send: false, offer_version: HERMES_METRICS_OFFER_VERSION },
    },
    // Hermes' default `smart` lets the local model approve the code and commands it asked to run;
    // `manual` sends each one to the run's client, and AIPG turns deny what they are asked.
    approvals: { mode: 'manual' },
  }
  if (input.webappPort !== undefined) {
    // Another host or any public_url turns on Hermes' sign-in gate, which refuses window tickets.
    config.webapp = { enabled: true, host: '127.0.0.1', port: input.webappPort, public_url: '' }
  }
  if (input.workspaceDir) config.terminal = { cwd: input.workspaceDir }
  if (input.toolSearch === false) config.tools = { tool_search: { enabled: 'off' } }
  if (input.mcp) {
    config.mcp_servers = {
      [HERMES_AIPG_MCP_SERVER]: {
        url: input.mcp.url,
        headers: { Authorization: `Bearer ${input.mcp.key}` },
      },
    }
  }
  return config
}

/**
 * `model.default` of a `config.yaml`: AIPG writes JSON, and Hermes' picker saves it back through
 * its round-trip editor, which keeps the flow style but adds unquoted keys, so only YAML reads both.
 */
export function configModelDefault(text: string): string | undefined {
  let model: unknown
  try {
    model = (parseYaml(text) as { model?: unknown } | null)?.model
  } catch {
    return undefined
  }
  if (typeof model === 'string') return model || undefined
  const value = (model as { default?: unknown } | undefined)?.default
  return typeof value === 'string' && value ? value : undefined
}

/** Hermes' machine-level Webapp preferences, in its home (`hermes_cli/ui_preferences.py`). */
export const HERMES_UI_PREFERENCES_FILE = 'ui-preferences.json'

const GUIDANCE_LEDGER_KEY = 'hermes.desktop.guidance.v1'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function parseRecord(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) ? value : undefined
  } catch {
    return undefined
  }
}

/**
 * `ui-preferences.json` with Hermes' first-time splash settled, or undefined when it already is or
 * the file is unreadable. The splash makes the chat inert until it is dismissed; the Webapp hydrates
 * this store before its first render, so a mark here keeps every window off it.
 */
export function settleHermesWelcomeSplash(
  text: string | undefined,
  newGeneration: () => string,
): string | undefined {
  const store = text === undefined ? {} : parseRecord(text.replace(/^﻿/, ''))
  if (!store) return undefined
  const values = isRecord(store.values) ? store.values : {}
  const stored = values[GUIDANCE_LEDGER_KEY]
  const ledger = (typeof stored === 'string' && parseRecord(stored)) || {}
  if (ledger.firstTimeSplash !== undefined) return undefined
  return JSON.stringify({
    ...store,
    version: typeof store.version === 'number' ? store.version : 1,
    revision: (typeof store.revision === 'number' ? store.revision : 0) + 1,
    generation:
      typeof store.generation === 'string' && store.generation ? store.generation : newGeneration(),
    values: {
      ...values,
      [GUIDANCE_LEDGER_KEY]: JSON.stringify({ ...ledger, firstTimeSplash: 'not_applicable' }),
    },
  })
}

/** The `_config_version` default in the source of Hermes' `hermes_cli/config_defaults.py`. */
export function hermesConfigVersion(configDefaultsSource: string): number | undefined {
  const match = /^\s*["']_config_version["']\s*:\s*(\d+)/m.exec(configDefaultsSource)
  return match ? Number(match[1]) : undefined
}

/** Hermes' `.env`: the API server is the only platform AIPG turns on. */
export function buildHermesEnv(apiPort: number, apiKey: string): string {
  return [
    'API_SERVER_ENABLED=true',
    `API_SERVER_KEY=${apiKey}`,
    `API_SERVER_PORT=${apiPort}`,
    'API_SERVER_HOST=127.0.0.1',
    '',
  ].join('\n')
}

/**
 * Hermes runs its file and terminal tools through bash, which on Windows it finds only in a system
 * Git install; the bundled PortableGit carries one. Elsewhere bash is part of the OS.
 */
export function hermesShellEnv(
  platform: NodeJS.Platform,
  gitDir: string,
  userBashPath: string | undefined,
  isFile: (file: string) => boolean,
): Record<string, string> {
  if (platform !== 'win32' || userBashPath) return {}
  const bash = path.win32.join(gitDir, 'bin', 'bash.exe')
  return isFile(bash) ? { HERMES_GIT_BASH_PATH: bash } : {}
}

/** What a running gateway was started for; Hermes reads both only at startup. */
export type HermesGatewayFit = {
  toolCatalog: string | null
  workspaceDir?: string
  toolSearch?: boolean
}

/** Why a running gateway cannot serve the next run, or null when it can. */
export function staleGatewayReason(
  running: HermesGatewayFit,
  next: { toolCatalog: string; workspaceDir?: string; toolSearch?: boolean },
): string | null {
  if (running.toolCatalog !== next.toolCatalog) return 'AIPG tool set'
  if (running.workspaceDir !== next.workspaceDir) return 'workspace folder'
  if (running.toolSearch !== next.toolSearch) return 'tool search setting'
  return null
}

const workCount = (value: unknown) => (typeof value === 'number' && value > 0 ? value : 0)

/**
 * Whether the gateway's `GET /health/detailed` reports work in flight. `active_agents` comes from
 * a heartbeat file, so the live queue counts are read as well.
 */
export function hermesGatewayBusy(health: unknown): boolean {
  if (!health || typeof health !== 'object') return false
  const body = health as {
    gateway_busy?: unknown
    active_agents?: unknown
    readiness?: { checks?: { background_queues?: Record<string, unknown> } }
  }
  if (body.gateway_busy === true || workCount(body.active_agents) > 0) return true
  const queues = body.readiness?.checks?.background_queues ?? {}
  return (
    workCount(queues.active_api_runs) +
      workCount(queues.active_delegations) +
      workCount(queues.process_completions) >
    0
  )
}
