import { z } from 'zod'
import type { AgentTask } from './agentTaskIpc'
import { AgentSessionSettingsSchema } from './agentSessionIpc'

/** An Agent file: one Agent's definition, shared between installs. */
export const AGENT_SHARE_SCHEMA_VERSION = 1

// Machine-local settings never travel: a shared folder path would mount a folder on the
// reader's machine that they never picked, and device ids and cloud accounts are not ours to name.
// An allowlist, not an omit of the machine-local ones: a new Session-settings field stays out of
// the file format until it is added here together with a version bump (ADR 0025).
export const AgentShareSettingsSchema = AgentSessionSettingsSchema.pick({
  backend: true,
  model: true,
  contextSize: true,
  contextSizeEdited: true,
  thinkingEnabled: true,
  planningThinkingOnly: true,
  capabilities: true,
  harness: true,
  embeddingModel: true,
  toolDelegationEnabled: true,
  builtinToolEnablement: true,
  builtinToolPresetEnablement: true,
  builtinToolDefaultPresets: true,
  maxTokens: true,
  temperature: true,
  temperatureFromModel: true,
  reasoningEffort: true,
  reasoningEffortFromModel: true,
  systemPrompt: true,
  metricsEnabled: true,
  numAssistantTokens: true,
  speakReplies: true,
})
export type AgentShareSettings = z.infer<typeof AgentShareSettingsSchema>

export const AgentShareSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  /** An inline PNG, as the editor writes it; a file must not point the importing renderer
   *  at a URL whose loading would disclose this machine to the file's author. */
  image: z
    .string()
    .regex(/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/)
    .optional(),
  /** `/agents` on a Channel lists and starts it; false when absent. */
  startableFromChannel: z.boolean().optional(),
  settingsTemplate: AgentShareSettingsSchema,
  // The editor's save rules (saveBlocker): at least one Step, and none blank — so an
  // imported Agent can never run with no instructions.
  steps: z.array(z.object({ prompt: z.string().refine((prompt) => prompt.trim() !== '') })).min(1),
})
export type AgentShare = z.infer<typeof AgentShareSchema>

/** The envelope makes the file recognizable and keeps the published format migratable. */
export const AgentShareEnvelopeSchema = z.object({
  kind: z.literal('aipg-agent'),
  schemaVersion: z.literal(AGENT_SHARE_SCHEMA_VERSION),
  agent: AgentShareSchema,
})
export type AgentShareEnvelope = z.infer<typeof AgentShareEnvelopeSchema>

/** The definition an Agent file carries: no ids, runs, Schedules, outcome or Session links. */
export function agentShareFromTask(task: AgentTask): AgentShareEnvelope {
  return {
    kind: 'aipg-agent',
    schemaVersion: AGENT_SHARE_SCHEMA_VERSION,
    agent: {
      name: task.name.trim() || 'Agent',
      ...(task.description?.trim() ? { description: task.description.trim() } : {}),
      ...(task.image ? { image: task.image } : {}),
      ...(task.startableFromChannel !== undefined
        ? { startableFromChannel: task.startableFromChannel }
        : {}),
      // The same allowlist import parses with: export cannot carry a field the file's own
      // schema does not name (ADR 0025).
      settingsTemplate: AgentShareSettingsSchema.parse(task.settingsTemplate),
      steps: task.steps.map(({ prompt }) => ({ prompt })),
    },
  }
}

export function serializeAgentShare(envelope: AgentShareEnvelope): string {
  return `${JSON.stringify(envelope, null, 2)}\n`
}

/** Parse an Agent file; null when the text is not one. */
export function parseAgentShare(text: string): AgentShare | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  const parsed = AgentShareEnvelopeSchema.safeParse(raw)
  return parsed.success ? parsed.data.agent : null
}

/** A new Agent from an Agent file: fresh ids, no runs — the name is the caller's to dedupe. */
export function taskFromAgentShare(share: AgentShare, name: string): AgentTask {
  const now = Date.now()
  return {
    id: crypto.randomUUID(),
    name,
    ...(share.description ? { description: share.description } : {}),
    ...(share.image ? { image: share.image } : {}),
    ...(share.startableFromChannel !== undefined
      ? { startableFromChannel: share.startableFromChannel }
      : {}),
    settingsTemplate: share.settingsTemplate,
    steps: share.steps.map(({ prompt }) => ({ id: crypto.randomUUID(), prompt })),
    createdAt: now,
    updatedAt: now,
  }
}
