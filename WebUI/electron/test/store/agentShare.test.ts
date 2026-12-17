import { describe, expect, it } from 'vitest'
import {
  AGENT_SHARE_SCHEMA_VERSION,
  AgentShareSettingsSchema,
  agentShareFromTask,
  parseAgentShare,
  serializeAgentShare,
} from '@/types/agentShare'
import type { AgentTask } from '@/types/agentTaskIpc'

function savedTask(): AgentTask {
  return {
    id: 'task-1',
    name: 'Weekly Digest',
    description: ' Summarize my notes ',
    image: 'data:image/png;base64,abc',
    sessionRef: 'session-1',
    settingsTemplate: {
      backend: 'llamaCPP',
      cloudProviderId: 'openrouter',
      device: { id: 'gpu-0' },
      devices: {},
      model: 'Qwen3.5-4B',
      folderOverrides: {
        folders: [{ id: 'f-1', hostPath: '/home/me/notes', slug: 'notes', access: 'read-write' }],
      },
      temperature: 0.7,
    },
    steps: [
      { id: 'step-1', prompt: 'Read the notes folder and write a digest.' },
      { id: 'step-2', prompt: 'Send it by email.' },
    ],
    createdAt: 1,
    updatedAt: 2,
    lastOutcome: { kind: 'completed', at: 3 },
    activeRuns: [{ sessionId: 's-1', sessionRef: 'session-1' }],
    schedules: [{ every: 1, unit: 'days', startAt: 4, enabled: true, sessionRef: 'session-1' }],
    startableFromChannel: true,
  }
}

describe('agentShareFromTask', () => {
  it('wraps the definition in the envelope', () => {
    const file = agentShareFromTask(savedTask())
    expect(file.kind).toBe('aipg-agent')
    expect(file.schemaVersion).toBe(AGENT_SHARE_SCHEMA_VERSION)
    expect(file.agent.name).toBe('Weekly Digest')
    expect(file.agent.description).toBe('Summarize my notes')
    expect(file.agent.image).toBe('data:image/png;base64,abc')
    expect(file.agent.startableFromChannel).toBe(true)
    expect(file.agent.steps).toEqual([
      { prompt: 'Read the notes folder and write a digest.' },
      { prompt: 'Send it by email.' },
    ])
  })

  it('keeps portable settings and drops the machine-local ones', () => {
    const { settingsTemplate } = agentShareFromTask(savedTask()).agent
    expect(settingsTemplate.backend).toBe('llamaCPP')
    expect(settingsTemplate.model).toBe('Qwen3.5-4B')
    expect(settingsTemplate.temperature).toBe(0.7)
    const stripped = settingsTemplate as Record<string, unknown>
    expect(stripped).not.toHaveProperty('cloudProviderId')
    expect(stripped).not.toHaveProperty('device')
    expect(stripped).not.toHaveProperty('devices')
    expect(stripped).not.toHaveProperty('folderOverrides')
  })

  // Version 1's file format is frozen: a field joins it only by joining the allowlist
  // (ADR 0025), so export parses through the same schema import does.
  it('exports only the allowlist\u2019s fields, however the Task grew', () => {
    const task = savedTask()
    task.settingsTemplate = { ...task.settingsTemplate, machineLocalLater: 'x' } as never
    const exported = Object.keys(agentShareFromTask(task).agent.settingsTemplate)
    expect(exported).not.toContain('machineLocalLater')
    expect(exported.every((key) => key in AgentShareSettingsSchema.shape)).toBe(true)
  })

  it("never carries this machine's state", () => {
    const file = JSON.stringify(agentShareFromTask(savedTask()))
    for (const gone of [
      '"id"',
      '"sessionRef"',
      '"createdAt"',
      '"updatedAt"',
      '"lastOutcome"',
      '"activeRuns"',
      '"schedules"',
      '"hostPath"',
    ]) {
      expect(file).not.toContain(gone)
    }
  })

  it('names an unnamed Agent', () => {
    expect(agentShareFromTask({ ...savedTask(), name: '  ' }).agent.name).toBe('Agent')
  })

  it('omits the optional fields it does not have', () => {
    const file = agentShareFromTask({ ...savedTask(), description: undefined, image: undefined })
    expect(file.agent).not.toHaveProperty('description')
    expect(file.agent).not.toHaveProperty('image')
  })
})

describe('parseAgentShare', () => {
  it('round-trips what serializeAgentShare writes', () => {
    const task = savedTask()
    expect(parseAgentShare(serializeAgentShare(agentShareFromTask(task)))).toEqual(
      agentShareFromTask(task).agent,
    )
  })

  it('rejects other JSON, a wrong kind and an unknown version', () => {
    expect(parseAgentShare('not json')).toBeNull()
    expect(parseAgentShare('{"type":"chat","name":"a preset"}')).toBeNull()
    expect(parseAgentShare('{"kind":"aipg-workflow","schemaVersion":1,"agent":{}}')).toBeNull()
    expect(
      parseAgentShare(
        JSON.stringify({
          kind: 'aipg-agent',
          schemaVersion: AGENT_SHARE_SCHEMA_VERSION + 1,
          agent: { name: 'A', settingsTemplate: {}, steps: [] },
        }),
      ),
    ).toBeNull()
  })

  it('accepts the bare minimum', () => {
    const minimal = JSON.stringify({
      kind: 'aipg-agent',
      schemaVersion: AGENT_SHARE_SCHEMA_VERSION,
      agent: { name: 'A', settingsTemplate: {}, steps: [{ prompt: 'Go' }] },
    })
    expect(parseAgentShare(minimal)?.name).toBe('A')
  })
})
