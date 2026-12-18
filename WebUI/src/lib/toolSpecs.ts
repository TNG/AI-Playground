import { z, type ZodType } from 'zod'
import type { ToolSet } from 'ai'
import type { ChatToolSpec } from '@/types/chatIpc'

// ── Serializing a tool catalog for main ──────────────────────────────────────
//
// The renderer decides which tools a turn offers and describes them; main runs
// the bodies. The description crosses as plain JSON Schema, so main can validate
// a tool call and hand the model a catalog without importing anything from here.

/** Best-effort zod → JSON Schema; permissive fallback keeps a turn alive. */
function serializeInputSchema(schema: unknown): Record<string, unknown> {
  if (schema && typeof schema === 'object') {
    const asRecord = schema as Record<string, unknown>
    // provider-utils jsonSchema() wrapper (MCP tools): raw schema rides inside.
    if (asRecord.jsonSchema && typeof asRecord.jsonSchema === 'object') {
      return asRecord.jsonSchema as Record<string, unknown>
    }
    if (typeof (asRecord as { safeParse?: unknown }).safeParse === 'function') {
      try {
        return z.toJSONSchema(schema as ZodType) as Record<string, unknown>
      } catch (error) {
        console.error('Failed to serialize tool input schema:', error)
        return { type: 'object' }
      }
    }
    return asRecord
  }
  return { type: 'object' }
}

/**
 * A ToolSet as the turn request ships it: pure data, no execute closures.
 */
export function serializeToolSet(toolSet: ToolSet): ChatToolSpec[] {
  const specs: ChatToolSpec[] = []
  for (const [name, tool] of Object.entries(toolSet)) {
    const record = tool as unknown as { description?: string; inputSchema?: unknown }
    specs.push({
      name,
      description: record.description ?? '',
      inputSchema: serializeInputSchema(record.inputSchema),
    })
  }
  return specs
}
