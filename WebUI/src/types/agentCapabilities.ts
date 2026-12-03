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

/** Capabilities a Hermes turn cannot carry: Pi extensions and Pi-only session shapes. */
export const HERMES_UNSUPPORTED_CAPABILITY_IDS: readonly string[] = [
  'memory',
  'web-debug',
  GAME_STUDIO_ID,
  GAME_STUDIO_QUICK_ID,
]

/** The Capabilities that shape their session (`shapesSession` in main); it offers nothing off. */
export const SESSION_SHAPING_CAPABILITY_IDS: readonly string[] = [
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

/** Not a model-facing tool: main asks the window an Enable Request for one switched-off item. */
export const ENABLE_REQUEST_TOOL = 'enableRequest'

/** What one Enable Request would switch on in the asking Session. */
export type EnableTarget =
  | { kind: 'mediaPreset'; name: string }
  | { kind: 'tool'; name: string }
  | { kind: 'capability'; name: string; label: string }

export type EnableAnswer = { enabled: boolean }

/** How a model's tool catalog marks a Media Preset switched off in the Session. */
export const SWITCHED_OFF_MEDIA_PRESET_NOTE =
  'switched off — use it when the request names it or asks for what only it does; otherwise use a switched-on one'

/** The catalog section naming switched-off Media Presets; `caller` is who asks by calling. */
export function switchedOffMediaPresetsSection(presets: readonly string[], caller: string): string {
  if (presets.length === 0) return ''
  const lines = presets.map((name) => `- ${name} (${SWITCHED_OFF_MEDIA_PRESET_NOTE})`)
  return (
    `\n\nMedia Presets switched off in this Session. Calling ${caller} with one asks the user ` +
    `to switch it on:\n${lines.join('\n')}`
  )
}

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
