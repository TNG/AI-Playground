export const WEB_CAPABILITY_ID = 'web'
export const NOTIFY_CAPABILITY_ID = 'notify'
export const WEB_SCREENSHOT_CAPABILITY_ID = 'web-screenshot'
/** The file and shell builtins of a preset that owns its prompt; other presets always have them. */
export const FILES_CAPABILITY_ID = 'files'

/** What a new Assistant Session starts with; speech rides on `media`. */
export const DEFAULT_CAPABILITY_IDS = [
  FILES_CAPABILITY_ID,
  'media',
  'rag',
  WEB_CAPABILITY_ID,
  WEB_SCREENSHOT_CAPABILITY_ID,
] as const

/** What a new Agent's Settings Template starts with: everything, file and shell included. */
export const AGENT_TEMPLATE_CAPABILITY_IDS = [
  FILES_CAPABILITY_ID,
  'media',
  'rag',
  WEB_CAPABILITY_ID,
  WEB_SCREENSHOT_CAPABILITY_ID,
  'web-debug',
  'memory',
  NOTIFY_CAPABILITY_ID,
] as const

export const MCP_CAPABILITY_PREFIX = 'mcp:'

export const OVERVIEW_CAPABILITY_ID = 'overview'

export const GAME_STUDIO_ID = 'game-studio'
export const GAME_STUDIO_QUICK_ID = 'game-studio-quick'

/** Capabilities that declare a `planningEnd`, i.e. where "reasoning only during planning" can bite. */
export const PLANNING_PHASE_CAPABILITY_IDS: readonly string[] = [
  GAME_STUDIO_ID,
  GAME_STUDIO_QUICK_ID,
]

/**
 * Renderer-side name of the tool Quick Coder offers the switch to Game Agent
 * with. The offer is a card in the transcript and the switch is Pinia state, so
 * the Pi tool in main only dispatches under this name and the Agent Mode store
 * answers it (`storeTools` in agentModeTurn.ts).
 */
export const OFFER_GAME_AGENT_TOOL = 'offerGameAgent'

/**
 * Renderer-side name of the internal dispatch the rag capability sends before
 * first use: the renderer checks whether the session's embedding model is on
 * disk and, when it is not, prompts for the download via the shared dialog
 * (`storeTools` in agentModeTurn.ts). Not a model-facing tool.
 */
export const RAG_PREPARE_EMBEDDING_MODEL = 'ragPrepareEmbeddingModel'

/** Not a model-facing tool: the screenshot tool asks the window which window to capture. */
export const SCREENSHOT_WINDOW_QUERY = 'screenshotWindow'

/**
 * Renderer-side name of the `enable_tool` dispatch: a session-level agent tool
 * that offers the user an Enable button for a tool the availability block listed
 * as one click away. Main only proxies under this name; the Agent Mode store
 * implements it (`storeTools` in agentModeTurn.ts).
 */
export const ENABLE_TOOL_TOOL = 'enableTool'

export function mcpCapabilityId(serverId: string): string {
  return `${MCP_CAPABILITY_PREFIX}${serverId}`
}

export function mcpServerIdOf(capabilityId: string): string | undefined {
  return capabilityId.startsWith(MCP_CAPABILITY_PREFIX)
    ? capabilityId.slice(MCP_CAPABILITY_PREFIX.length)
    : undefined
}

/**
 * The capabilities a turn asks for. Older persisted sessions (and any caller
 * that has not been updated) carry no list, so they fall back to the defaults
 * plus whatever MCP servers they had attached.
 */
export function enabledCapabilityIds(config: {
  capabilities?: string[]
  mcpServerIds?: string[]
}): string[] {
  const ids = config.capabilities ?? [
    ...DEFAULT_CAPABILITY_IDS,
    ...(config.mcpServerIds ?? []).map((serverId) => mcpCapabilityId(serverId)),
  ]
  return [...new Set(ids)].sort()
}
