import type { AipgMcpToolResult } from './aipgMcpServer.ts'

// What AIPG's tools produced for chats typed in Hermes' dashboard, held until the mirror records
// the turn: Hermes' transcript only keeps a text preview of a tool result, and none of the media.

type Pending = { results: Map<string, AipgMcpToolResult[]>; media: string[] }

const pending = new Map<string, Pending>()
const toolNames = new Map<string, string[]>()

function entryOf(sessionId: string): Pending {
  let entry = pending.get(sessionId)
  if (!entry) {
    entry = { results: new Map(), media: [] }
    pending.set(sessionId, entry)
  }
  return entry
}

/** AIPG's tool names as the renderer knows them, for telling Hermes' `mcp__aipg__*` calls apart. */
export function setDashboardToolNames(sessionId: string, names: string[]): void {
  toolNames.set(sessionId, names)
}

export function recordDashboardToolResult(
  sessionId: string,
  toolName: string,
  result: AipgMcpToolResult,
): void {
  const results = entryOf(sessionId).results
  results.set(toolName, [...(results.get(toolName) ?? []), result])
}

export function recordDashboardMedia(sessionId: string, files: string[]): void {
  const media = entryOf(sessionId).media
  for (const file of files) if (!media.includes(file)) media.push(file)
}

export type DashboardTurnExtras = {
  toolNames: string[]
  takeResult: (toolName: string) => AipgMcpToolResult | undefined
  takeMedia: () => string[]
}

export function dashboardTurnExtras(sessionId: string): DashboardTurnExtras {
  return {
    toolNames: toolNames.get(sessionId) ?? [],
    takeResult: (toolName) => pending.get(sessionId)?.results.get(toolName)?.shift(),
    takeMedia: () => {
      const entry = pending.get(sessionId)
      if (!entry) return []
      const media = entry.media
      entry.media = []
      return media
    },
  }
}

export function resetDashboardResultsForTest(): void {
  pending.clear()
  toolNames.clear()
}
