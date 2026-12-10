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

/** Hermes' Docker terminal backend: where its file, terminal and code tools run when sandboxed. */
export type HermesSandboxConfig = {
  volumes: string[]
  /** The working directory inside the container. */
  cwd: string
  image?: string
  /** Docker label that marks the containers as this app's, so they can be removed on stop. */
  label: string
}

export type HermesConfigInput = {
  llm: HermesEndpoint
  mcp?: HermesEndpoint
  contextLength: number
  /** The id the dashboard shows and its picker selects; the proxy routes by it, not Hermes. */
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
  /** Present, the tools run in a container that sees only these volumes. */
  sandbox?: HermesSandboxConfig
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

/**
 * Hermes' `config.yaml`. It copies `terminal.cwd` into its environment only at gateway startup,
 * so a run in another folder needs a restart (`startForRun`). JSON is valid YAML, so no YAML
 * writer is needed.
 */
export function buildHermesConfig(input: HermesConfigInput): Record<string, unknown> {
  const baseUrl = `${input.llm.url}/v1`
  const config: Record<string, unknown> = {
    model: {
      default: input.model ?? HERMES_PROXY_MODEL,
      provider: `custom:${HERMES_PROXY_PROVIDER}`,
      base_url: baseUrl,
      api_key: input.llm.key,
      context_length: Math.max(input.contextLength, HERMES_MIN_CONTEXT),
    },
    providers: {
      [HERMES_PROXY_PROVIDER]: {
        name: 'AI Playground',
        base_url: baseUrl,
        api_key: input.llm.key,
        transport: 'openai_chat',
      },
    },
    platform_toolsets: {
      api_server: [
        ...(input.fileTools === false ? HERMES_TOOLSETS_WITHOUT_FILES : ['hermes-acp']),
        input.mcp ? HERMES_AIPG_MCP_SERVER : 'no_mcp',
      ],
    },
  }
  if (input.sandbox) config.terminal = hermesDockerTerminal(input.sandbox)
  else if (input.workspaceDir) config.terminal = { cwd: input.workspaceDir }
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
 * The `terminal:` section for the sandbox. Mounts are explicit volumes only: with a throwaway
 * container, Hermes ignores `terminal.cwd` as a mount source unless a Hermes client registered it.
 */
function hermesDockerTerminal(sandbox: HermesSandboxConfig): Record<string, unknown> {
  return {
    backend: 'docker',
    cwd: sandbox.cwd,
    ...(sandbox.image ? { docker_image: sandbox.image } : {}),
    docker_volumes: sandbox.volumes,
    docker_mount_cwd_to_workspace: false,
    docker_network: true,
    docker_run_as_host_user: true,
    docker_extra_args: ['--label', sandbox.label],
    container_persistent: false,
  }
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

/** What a running gateway was started for; Hermes reads all of it only at startup. */
export type HermesGatewayFit = {
  toolCatalog: string | null
  workspaceDir?: string
  toolSearch?: boolean
  /** The sandbox's mount fingerprint, or null when the tools run on the host. */
  sandbox: string | null
}

/** Why a running gateway cannot serve the next run, or null when it can. */
export function staleGatewayReason(
  running: HermesGatewayFit,
  next: HermesGatewayFit & { toolCatalog: string },
): string | null {
  if (running.toolCatalog !== next.toolCatalog) return 'AIPG tool set'
  if (running.workspaceDir !== next.workspaceDir) return 'workspace folder'
  if (running.toolSearch !== next.toolSearch) return 'tool search setting'
  if (running.sandbox !== next.sandbox) return 'tool sandbox'
  return null
}
