import { z } from 'zod'
import type { AgentTask } from './agentTaskIpc'
import { AgentSessionSettingsSchema } from './agentSessionIpc'

/** An Agent file: one Agent's definition, shared between installs. */
export const AGENT_SHARE_SCHEMA_VERSION = 1

// Machine-local settings never travel: a shared folder path would mount a folder on the
// reader's machine that they never picked, and device ids and cloud accounts are not ours to name.
export const AgentShareSettingsSchema = AgentSessionSettingsSchema.omit({
  cloudProviderId: true,
  device: true,
  devices: true,
  folderOverrides: true,
})
export type AgentShareSettings = z.infer<typeof AgentShareSettingsSchema>

export const AgentShareSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  /** A data URI, shown beside the Agent's name. */
  image: z.string().optional(),
  /** `/agents` on a Channel lists and starts it; false when absent. */
  startableFromChannel: z.boolean().optional(),
  settingsTemplate: AgentShareSettingsSchema,
  steps: z.array(z.object({ prompt: z.string() })),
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
  const {
    cloudProviderId: _cloudProviderId,
    device: _device,
    devices: _devices,
    folderOverrides: _folderOverrides,
    ...settingsTemplate
  } = task.settingsTemplate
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
      settingsTemplate,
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
