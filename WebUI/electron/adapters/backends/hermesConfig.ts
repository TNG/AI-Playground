import { HERMES_MIN_CONTEXT } from '@/lib/agentHarness'

export { HERMES_MIN_CONTEXT }

/** The model id Hermes sends; the LLM proxy replaces it with the model AIPG has loaded. */
export const HERMES_PROXY_MODEL = 'aipg-local'

/** Name of the AIPG MCP server inside Hermes' config, and so the prefix of its tools there. */
export const HERMES_AIPG_MCP_SERVER = 'aipg'

export type HermesEndpoint = { url: string; key: string }

export type HermesConfigInput = {
  llm: HermesEndpoint
  mcp?: HermesEndpoint
  contextLength: number
  workspaceDir?: string
  /** Absent means on, which is what Pi gives a preset that does not own its prompt. */
  fileTools?: boolean
  /**
   * Hermes' tool search, which hides tools behind tool_search/tool_call. Off makes every tool
   * direct: a small local model rarely writes tool_call's nested JSON correctly. Absent keeps
   * Hermes' default.
   */
  toolSearch?: boolean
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
  const config: Record<string, unknown> = {
    model: {
      default: HERMES_PROXY_MODEL,
      provider: 'custom',
      base_url: `${input.llm.url}/v1`,
      api_key: input.llm.key,
      context_length: Math.max(input.contextLength, HERMES_MIN_CONTEXT),
    },
    platform_toolsets: {
      api_server: [
        ...(input.fileTools === false ? HERMES_TOOLSETS_WITHOUT_FILES : ['hermes-acp']),
        input.mcp ? HERMES_AIPG_MCP_SERVER : 'no_mcp',
      ],
    },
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
