import { describe, expect, it } from 'vitest'
import {
  describeSettingsProblem,
  harnessModeProblemOnly,
  sessionSettingsProblems,
  type SessionSettingsAvailability,
} from '@/lib/sessionSettingsProblems'

const available = (
  overrides: Partial<SessionSettingsAvailability> = {},
): SessionSettingsAvailability => ({
  models: [
    { name: 'Qwen3-9B', type: 'llamaCPP' },
    { name: 'Phi-4', type: 'openVINO' },
  ],
  embeddingModels: [{ name: 'bge-small', type: 'llamaCPP' }],
  services: [
    { backend: 'llamaCPP', isSetUp: true, devices: [{ id: 'GPU.0', uuid: 'u-arc' }] },
    { backend: 'openVINO', isSetUp: true, devices: [{ id: 'GPU.1', uuid: 'u-igpu' }] },
  ],
  cloudEnabled: true,
  cloudProviderIds: ['zai'],
  mcpServerIds: ['blender'],
  embeddingBackend: 'llamaCPP',
  ...overrides,
})

const fields = (problems: { field: string }[]) => problems.map((p) => p.field)

describe('sessionSettingsProblems', () => {
  it('finds nothing wrong with usable settings', () => {
    const settings = {
      backend: 'llamaCPP' as const,
      model: 'Qwen3-9B',
      devices: { 'llamacpp-backend': { id: 'GPU.0', uuid: 'u-arc' } },
      capabilities: ['rag', 'mcp:blender'],
      embeddingModel: 'bge-small',
    }
    expect(sessionSettingsProblems(settings, available())).toEqual([])
  })

  it('names a model that is no longer in the catalog for its backend', () => {
    const problems = sessionSettingsProblems({ backend: 'llamaCPP', model: 'Phi-4' }, available())
    expect(problems).toEqual([{ field: 'model', value: 'Phi-4' }])
  })

  it('does not count a catalog model that is merely not downloaded', () => {
    // The catalog lists models whether or not they are on disk; the download dialog handles it.
    expect(
      sessionSettingsProblems({ backend: 'llamaCPP', model: 'Qwen3-9B' }, available()),
    ).toEqual([])
  })

  it('names a backend that is not installed', () => {
    const problems = sessionSettingsProblems(
      { backend: 'openVINO', model: 'Phi-4' },
      available({
        services: [{ backend: 'openVINO', isSetUp: false, devices: [{ id: 'GPU.1' }] }],
      }),
    )
    expect(fields(problems)).toEqual(['backend'])
  })

  it('names a Session device this machine cannot serve, and resolves by uuid', () => {
    expect(
      sessionSettingsProblems(
        { backend: 'llamaCPP', devices: { 'llamacpp-backend': { id: 'GPU.7' } } },
        available(),
      ),
    ).toEqual([{ field: 'device', value: 'GPU.7' }])
    // A re-enumerated device keeps its uuid: same accelerator, not a problem.
    expect(
      sessionSettingsProblems(
        {
          backend: 'llamaCPP',
          devices: { 'llamacpp-backend': { id: 'GPU.0-renamed', uuid: 'u-arc' } },
        },
        available(),
      ),
    ).toEqual([])
  })

  it('names cloud when Cloud Mode is off, and a removed provider', () => {
    expect(
      fields(sessionSettingsProblems({ backend: 'cloud' }, available({ cloudEnabled: false }))),
    ).toEqual(['backend'])
    expect(
      sessionSettingsProblems({ backend: 'cloud', cloudProviderId: 'gone' }, available()),
    ).toEqual([{ field: 'cloudProvider', value: 'gone' }])
  })

  it('names an enabled MCP server that no longer exists', () => {
    expect(sessionSettingsProblems({ capabilities: ['mcp:removed', 'web'] }, available())).toEqual([
      { field: 'mcpServer', value: 'removed' },
    ])
  })

  it('names an embedding model that is gone, only while document search is enabled', () => {
    expect(
      sessionSettingsProblems({ capabilities: ['rag'], embeddingModel: 'gone' }, available()),
    ).toEqual([{ field: 'embeddingModel', value: 'gone' }])
    expect(
      sessionSettingsProblems({ capabilities: [], embeddingModel: 'gone' }, available()),
    ).toEqual([])
  })

  it('skips any check whose list has not loaded yet', () => {
    const settings = {
      backend: 'llamaCPP' as const,
      model: 'Gone',
      devices: { 'llamacpp-backend': { id: 'GPU.9' } },
      capabilities: ['rag', 'mcp:removed'],
      embeddingModel: 'gone',
    }
    const unloaded = available({
      models: [],
      embeddingModels: [],
      services: [{ backend: 'llamaCPP', isSetUp: true, devices: [] }],
      mcpServerIds: null,
    })
    expect(sessionSettingsProblems(settings, unloaded)).toEqual([])
  })

  it('names the Hermes harness when the product mode does not ship it', () => {
    const settings = { harness: 'hermes' as const }
    expect(sessionSettingsProblems(settings, available({ harnessAvailable: false }))).toEqual([
      { field: 'harness', value: 'Hermes Agent' },
    ])
    expect(sessionSettingsProblems(settings, available({ harnessAvailable: true }))).toEqual([])
    // Absent means "not assessed" — chat-preset bags never carry a harness.
    expect(sessionSettingsProblems(settings, available())).toEqual([])
  })

  it('never names a harness for a Pi session, however unavailable Hermes is', () => {
    expect(
      sessionSettingsProblems({ harness: 'pi' }, available({ harnessAvailable: false })),
    ).toEqual([])
  })

  it('words the harness problem as a mode switch, not a settings fix', () => {
    const problem = { field: 'harness', value: 'Hermes Agent' } as const
    expect(describeSettingsProblem(problem, {})).toBe(
      'The Hermes Agent harness is only available in agent box mode. Switch modes in the Component Manager to use it.',
    )
    // The generic template names a {setting} field; the harness wording never does.
    expect(describeSettingsProblem(problem, {})).not.toContain('{')
    expect(
      describeSettingsProblem({ field: 'model', value: 'Gone' }, { AGENT_SETTING_MODEL: 'Model' }),
    ).toBe('Model “Gone” is not installed on this machine.')
  })

  it('words a missing model as not installed, not as no longer available', () => {
    expect(describeSettingsProblem({ field: 'model', value: 'Never' }, {})).toBe(
      'Model “Never” is not installed on this machine.',
    )
    // Other fields keep the generic wording: a backend really was here and is gone.
    expect(describeSettingsProblem({ field: 'backend', value: 'llamaCPP' }, {})).toBe(
      'backend “llamaCPP” is no longer available.',
    )
  })

  it('flags a problem list as harness-only when every problem is the mode gate', () => {
    expect(harnessModeProblemOnly([])).toBe(false)
    expect(harnessModeProblemOnly([{ field: 'harness', value: 'Hermes Agent' }])).toBe(true)
    expect(
      harnessModeProblemOnly([
        { field: 'harness', value: 'Hermes Agent' },
        { field: 'model', value: 'Gone' },
      ]),
    ).toBe(false)
  })
})
