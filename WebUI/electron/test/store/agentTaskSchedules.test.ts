import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { isReactive } from 'vue'
import type { ChatPreset } from '@/assets/js/store/presets'
import type { AgentSessionSettings } from '@/types/agentSessionIpc'
import type { AgentSessionSchedule, AgentTask, AgentTaskSchedule } from '@/types/agentTaskIpc'
import type { KernelEvent, KernelSnapshot } from '@/types/kernelEvents'

// Giving an Agent a Schedule in a Session: the Agents store validates it, works out its Next Run
// and saves both as that Session's Schedule on the Agent. Driven through the Agents store against
// the real Agent store, with a fake electronAPI and a pinned clock.

const AGENT: ChatPreset = {
  type: 'chat',
  category: 'chat',
  name: 'Agent',
  backends: ['llamaCPP'],
  agentPreset: true,
  agentWorkspace: 'pick',
  systemPrompt: 'You are the agent.',
} as ChatPreset

vi.mock('@/assets/js/store/presets', () => ({
  usePresets: () => ({ presets: [AGENT], activePresetWithVariant: AGENT }),
}))

vi.mock('@/assets/js/store/presetSwitching', () => ({
  usePresetSwitching: () => ({ switchPreset: vi.fn(async () => ({ success: true })) }),
}))

const missingModel = { repo_id: 'Template-27B', type: 'ggufLLM', backend: 'llama_cpp' }
const getMissingLlmModels = vi.hoisted(() => vi.fn(async (): Promise<unknown[]> => []))
const checkModelAlreadyLoaded = vi.hoisted(() => vi.fn(async (): Promise<unknown[]> => []))
const requestDownload = vi.hoisted(() => vi.fn(async (_models: unknown[]) => {}))

vi.mock('@/assets/js/permissions/permissions', () => ({
  requestDownload: (models: unknown[]) => requestDownload(models),
}))

vi.mock('@/assets/js/store/textInference', () => ({
  useTextInference: () => ({
    backend: 'llamaCPP',
    activeModel: 'Live-9B',
    settingsPerPreset: {},
    embeddingBackend: 'llamaCPP',
    getMissingLlmModels,
    inferenceForSettings: () => ({ inference: { backend: 'llamaCPP', activeModel: 'Stored-27B' } }),
    bindSessionSettings: vi.fn(),
    loadSettingsForActivePreset: vi.fn(),
    settingsAvailability: {
      models: [],
      embeddingModels: [],
      services: [],
      cloudEnabled: false,
      cloudProviderIds: [],
      embeddingBackend: 'llamaCPP',
    },
  }),
  backendToAipgBackendName: { llamaCPP: 'llama_cpp', openVINO: 'openvino' },
}))

vi.mock('@/assets/js/store/models', () => ({
  useModels: () => ({ checkModelAlreadyLoaded }),
}))

vi.mock('@/assets/js/store/cloudMode', () => ({
  useCloudMode: () => ({}),
  CLOUD_DEFAULT_MODEL: 'test-model',
}))

vi.mock('@/assets/js/store/developerSettings', () => ({
  useDeveloperSettings: () => ({ keepModelsLoaded: false }),
}))

vi.mock('@/assets/js/store/demoMode', () => ({ useDemoMode: () => ({ enabled: false }) }))

const errorsReport = vi.hoisted(() => vi.fn())
vi.mock('@/assets/js/store/errors', () => ({ useErrors: () => ({ report: errorsReport }) }))

vi.mock('@/assets/js/store/i18n', () => ({
  useI18N: () => ({ langName: 'en-US', state: {} }),
}))

vi.mock('@/assets/js/toast', () => ({ show: vi.fn() }))

vi.mock('@/assets/js/tools/agentBridge', () => ({ getAgentToolSpecs: () => [] }))

const TEMPLATE: AgentSessionSettings = {
  backend: 'llamaCPP',
  model: 'Template-27B',
  capabilities: ['files'],
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE

const task = (id: string, overrides: Partial<AgentTask> = {}): AgentTask => ({
  id,
  name: `Task ${id}`,
  sessionRef: SESSION,
  settingsTemplate: TEMPLATE,
  steps: [{ id: `${id}-s0`, prompt: 'one' }],
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
})

let storedTasks: AgentTask[]

const saveTask = vi.fn(async (_task: AgentTask) => ({ success: true as boolean, error: '' }))

const originalTz = process.env.TZ

const SESSION = 'session-1'
let runHarnesses = 0

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  setActivePinia(createPinia())
  storedTasks = []
  saveTask.mockImplementation(async () => ({ success: true, error: '' }))
  getMissingLlmModels.mockResolvedValue([])
  checkModelAlreadyLoaded.mockResolvedValue([])
  const storage = new Map<string, string>()
  const storageShim = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
    removeItem: (key: string) => void storage.delete(key),
  }
  globalThis.localStorage = storageShim as unknown as Storage
  globalThis.sessionStorage = storageShim as unknown as Storage
  globalThis.window = {
    electronAPI: {
      onKernelEvent: vi.fn((_listener: (event: KernelEvent) => void) => () => {}),
      getKernelSnapshot: vi.fn(async (): Promise<KernelSnapshot> => ({
        scope: { kind: 'global' },
        sequence: 5,
        state: {
          services: [],
          agentTurns: [],
          activeArtifactRun: null,
          chatTurns: [],
          activities: [],
          inferenceProfile: null,
        },
      })),
      existsPath: vi.fn(async () => true),
      sessions: {
        open: vi.fn(async (id: string) => ({
          success: true,
          session: {
            id,
            title: '',
            renamed: false,
            createdAt: 1,
            updatedAt: 1,
            presetsUsed: [],
            timeline: [],
          },
          missingFiles: [],
          lastPreset: null,
        })),
        delete: vi.fn(async () => ({ success: true })),
        create: vi.fn(async () => ({
          success: true,
          session: {
            id: 'session-created-1',
            title: '',
            renamed: false,
            createdAt: 1,
            updatedAt: 1,
            presetsUsed: [],
          },
        })),
        rename: vi.fn(async (id: string, title: string) => ({
          success: true,
          session: {
            id,
            title,
            renamed: false,
            createdAt: 1,
            updatedAt: 1,
            presetsUsed: [],
          },
        })),
        taskRunHarness: vi.fn(async () => ({
          success: true,
          harness: {
            harnessSessionId: `aipg-agent-run-${++runHarnesses}`,
            workspaceDir: '/work/task',
          },
        })),
        saveTimelineMessages: vi.fn(async () => ({ success: true })),
      },
      agentMode: {
        sessionDocuments: vi.fn(async () => []),
        startTurn: vi.fn(async () => ({ success: true })),
        cancel: vi.fn(),
        saveSession: vi.fn(async () => ({ success: true })),
        onExecuteTool: vi.fn(() => () => {}),
        submitToolResult: vi.fn(),
        deleteSession: vi.fn(async () => ({ success: true })),
        bootstrapSessions: vi.fn(async () => ({ status: 'ok', activeSessionId: '', sessions: [] })),
        migrateSessions: vi.fn(),
        saveActiveSessionId: vi.fn(async () => ({ success: true })),
        readWorkspaceState: vi.fn(async () => ({
          success: true,
          section: { workspaceDir: '/work/open', lastWorkspaceByKind: { pick: '/work/open' } },
        })),
        migrateWorkspaceState: vi.fn(async () => ({ success: true })),
        writeWorkspaceState: vi.fn(async () => ({ success: true })),
        readTasks: vi.fn(async () => ({ success: true, tasks: storedTasks })),
        saveTask,
        deleteTask: vi.fn(async () => ({ success: true })),
        readDrafts: vi.fn(async () => ({ success: true, drafts: [] })),
        saveDraft: vi.fn(async () => ({ success: true })),
        deleteDraft: vi.fn(async () => ({ success: true })),
        trialRunHarness: vi.fn(async (agentId: string) => ({
          success: true,
          harness: {
            harnessSessionId: 'aipg-agent-trial',
            workspaceDir: `/trials/${agentId}/files`,
          },
        })),
        discardTrialRun: vi.fn(async () => ({ success: true })),
        readTrialRuns: vi.fn(async () => ({ success: true, trialRuns: [] })),
        saveTrialRun: vi.fn(async () => ({ success: true })),
      },
      getLocaleSettings: vi.fn(async () => ({ languageOverride: null })),
      games: { read: vi.fn(async () => null), list: vi.fn(async () => []) },
    },
  } as unknown as Window & typeof globalThis
})

afterEach(async () => {
  vi.useRealTimers()
  process.env.TZ = originalTz
  const { unregisterAgentModeIpc } = await import('@/assets/js/store/agentModeIpc')
  unregisterAgentModeIpc()
})

const { useAgentMode } = await import('@/assets/js/store/agentMode')
const { useAgentTasks } = await import('@/assets/js/store/agentTasks')
const { useSessions } = await import('@/assets/js/store/sessions')

const openSessionRef = () => useSessions().openSessionId ?? ''

const openSession = (id: string) => useSessions().open(id)

async function readyStores(...stored: AgentTask[]) {
  storedTasks = stored
  const agentMode = useAgentMode()
  await agentMode.init()
  await openSession(SESSION)
  const tasks = useAgentTasks()
  await tasks.init()
  return { agentMode, tasks }
}

const lastSavedTask = (id: string) =>
  saveTask.mock.calls.map(([saved]) => saved).findLast((saved) => saved.id === id)

const NOW = Date.UTC(2026, 9, 15, 12, 0)

const schedule = (overrides: Partial<AgentTaskSchedule> = {}): AgentTaskSchedule => ({
  every: 2,
  unit: 'hours',
  startAt: NOW + 30 * MINUTE,
  enabled: true,
  ...overrides,
})

/** An Agent's Schedule as saved for one Session. */
const saved = (
  fields: AgentTaskSchedule,
  nextRunAt?: number,
  sessionRef = SESSION,
): AgentSessionSchedule => ({
  sessionRef,
  ...fields,
  ...(nextRunAt !== undefined ? { nextRunAt } : {}),
})

describe('giving a Task a Schedule', () => {
  it('saves the Schedule with its first slot as the Next Run', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(task('t1'))

    expect(await tasks.setSchedule('t1', schedule(), openSessionRef())).toMatchObject({ ok: true })

    expect(lastSavedTask('t1')).toMatchObject({
      schedules: [saved(schedule(), NOW + 30 * MINUTE)],
    })
    expect(tasks.taskSchedule('t1', openSessionRef())).toEqual({
      schedule: schedule(),
      nextRunAt: NOW + 30 * MINUTE,
    })
  })

  it('takes a start in the past to mean the next slot after now', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(task('t1'))

    await tasks.setSchedule(
      't1',
      schedule({ startAt: NOW - 5 * HOUR - 15 * MINUTE }),
      openSessionRef(),
    )

    // Slots at -5h15, -3h15, -1h15, then +45 minutes.
    expect(tasks.taskSchedule('t1', openSessionRef()).nextRunAt).toBe(NOW + 45 * MINUTE)
    expect(lastSavedTask('t1')?.schedules?.[0].nextRunAt).toBe(NOW + 45 * MINUTE)
  })

  it('does not run at a slot that is exactly now', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(task('t1'))

    await tasks.setSchedule(
      't1',
      schedule({ every: 10, unit: 'minutes', startAt: NOW }),
      openSessionRef(),
    )

    expect(tasks.taskSchedule('t1', openSessionRef()).nextRunAt).toBe(NOW + 10 * MINUTE)
  })

  it('replaces an earlier Schedule', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(task('t1', { schedules: [saved(schedule(), NOW + HOUR)] }))

    await tasks.setSchedule(
      't1',
      schedule({ every: 1, unit: 'days', startAt: NOW + 3 * HOUR }),
      openSessionRef(),
    )

    expect(tasks.taskSchedule('t1', openSessionRef())).toEqual({
      schedule: schedule({ every: 1, unit: 'days', startAt: NOW + 3 * HOUR }),
      nextRunAt: NOW + 3 * HOUR,
    })
  })

  it.each([
    ['fewer than five minutes', { every: 4, unit: 'minutes' }, 'too-short'],
    ['a count below one', { every: 0, unit: 'hours' }, 'invalid-count'],
    ['a count that is not whole', { every: 1.5, unit: 'days' }, 'invalid-count'],
    ['no start time', { startAt: Number.NaN }, 'missing-start'],
  ] as const)('rejects %s and saves nothing', async (_case, overrides, problem) => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(task('t1'))

    expect(await tasks.setSchedule('t1', schedule(overrides), openSessionRef())).toEqual({
      ok: false,
      reason: 'invalid',
      problem,
    })

    expect(saveTask).not.toHaveBeenCalled()
    expect(tasks.taskSchedule('t1', openSessionRef())).toEqual({})
  })

  it('is not held back by a missing model and starts no download', async () => {
    vi.setSystemTime(NOW)
    getMissingLlmModels.mockResolvedValue([{ ...missingModel, already_loaded: false }])
    checkModelAlreadyLoaded.mockResolvedValue([{ ...missingModel, already_loaded: false }])
    const { tasks } = await readyStores(task('t1'))

    expect(await tasks.setSchedule('t1', schedule(), openSessionRef())).toMatchObject({ ok: true })

    expect(lastSavedTask('t1')).toMatchObject({ schedules: [saved(schedule())] })
    expect(requestDownload).not.toHaveBeenCalled()
  })

  it('accepts exactly five minutes', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(task('t1'))

    expect(
      await tasks.setSchedule('t1', schedule({ every: 5, unit: 'minutes' }), openSessionRef()),
    ).toMatchObject({
      ok: true,
    })
  })

  it('refuses a Task that does not exist', async () => {
    const { tasks } = await readyStores(task('t1'))

    expect(await tasks.setSchedule('nope', schedule(), openSessionRef())).toEqual({
      ok: false,
      reason: 'no-task',
    })
    expect(saveTask).not.toHaveBeenCalled()
  })

  it('keeps the previous Schedule when the save fails', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(task('t1', { schedules: [saved(schedule(), NOW + HOUR)] }))
    saveTask.mockImplementation(async () => ({ success: false, error: 'disk full' }))

    expect(await tasks.setSchedule('t1', schedule({ every: 3 }), openSessionRef())).toEqual({
      ok: false,
      reason: 'persist-failed',
    })

    expect(tasks.taskSchedule('t1', openSessionRef())).toEqual({
      schedule: schedule(),
      nextRunAt: NOW + HOUR,
    })
  })
})

describe('pausing a Schedule', () => {
  it('keeps a disabled Schedule but no Next Run', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(task('t1', { schedules: [saved(schedule(), NOW + HOUR)] }))

    await tasks.setSchedule('t1', schedule({ enabled: false }), openSessionRef())

    expect(tasks.taskSchedule('t1', openSessionRef())).toEqual({
      schedule: schedule({ enabled: false }),
    })
    expect(lastSavedTask('t1')?.schedules).toEqual([saved(schedule({ enabled: false }))])
  })

  it('works out the Next Run again when re-enabled', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(task('t1'))
    await tasks.setSchedule('t1', schedule({ enabled: false }), openSessionRef())

    vi.setSystemTime(NOW + 3 * HOUR)
    await tasks.setSchedule('t1', schedule(), openSessionRef())

    // Slots at +30m, +2h30, +4h30.
    expect(tasks.taskSchedule('t1', openSessionRef()).nextRunAt).toBe(NOW + 4 * HOUR + 30 * MINUTE)
  })
})

describe('removing a Schedule', () => {
  it('saves the Task without Schedule or Next Run', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(task('t1', { schedules: [saved(schedule(), NOW + HOUR)] }))

    expect(await tasks.removeSchedule('t1', openSessionRef())).toBe(true)

    expect(tasks.taskSchedule('t1', openSessionRef())).toEqual({})
    const written = lastSavedTask('t1')!
    expect(written).not.toHaveProperty('schedules')
    expect(written).toMatchObject({ name: 'Task t1', steps: [{ prompt: 'one' }] })
  })
})

describe('a Schedule and the rest of the Task', () => {
  it('reads a saved Schedule after a restart', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(
      task('t1', { schedules: [saved(schedule(), NOW + 30 * MINUTE)] }),
      task('t2'),
    )

    expect(tasks.taskSchedule('t1', openSessionRef())).toEqual({
      schedule: schedule(),
      nextRunAt: NOW + 30 * MINUTE,
    })
    expect(tasks.taskSchedule('t2', openSessionRef())).toEqual({})
  })

  it('keeps the Schedule and Next Run when the Agent’s Draft is saved', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(task('t1', { schedules: [saved(schedule(), NOW + HOUR)] }))

    await tasks.editDraft('t1', { steps: [{ id: 'n1', prompt: 'reworded' }] })
    expect((await tasks.saveAgentDraft('t1')).ok).toBe(true)

    expect(lastSavedTask('t1')).toMatchObject({
      steps: [{ prompt: 'reworded' }],
      schedules: [saved(schedule(), NOW + HOUR)],
    })
    expect(tasks.taskSchedule('t1', openSessionRef())).toEqual({
      schedule: schedule(),
      nextRunAt: NOW + HOUR,
    })
  })
})

describe('Schedules of one Agent in several Sessions', () => {
  it('keeps a Schedule per Session, each with its own Next Run', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(task('t1'))
    const hourly = schedule({ every: 1, unit: 'hours' })
    const daily = schedule({ every: 1, unit: 'days', startAt: NOW + 3 * HOUR })

    await tasks.setSchedule('t1', hourly, openSessionRef())
    await openSession('session-2')
    await tasks.setSchedule('t1', daily, openSessionRef())

    expect(tasks.taskSchedule('t1', openSessionRef())).toEqual({
      schedule: daily,
      nextRunAt: NOW + 3 * HOUR,
    })
    await openSession(SESSION)
    expect(tasks.taskSchedule('t1', openSessionRef())).toEqual({
      schedule: hourly,
      nextRunAt: NOW + 30 * MINUTE,
    })
    expect(lastSavedTask('t1')?.schedules).toEqual([
      saved(hourly, NOW + 30 * MINUTE),
      saved(daily, NOW + 3 * HOUR, 'session-2'),
    ])
  })

  it('pauses only the open Session’s Schedule', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(
      task('t1', {
        schedules: [saved(schedule(), NOW + HOUR), saved(schedule(), NOW + HOUR, 'session-2')],
      }),
    )

    await tasks.setSchedule('t1', schedule({ enabled: false }), openSessionRef())

    expect(lastSavedTask('t1')?.schedules).toEqual([
      saved(schedule({ enabled: false })),
      saved(schedule(), NOW + HOUR, 'session-2'),
    ])
  })

  it('removes only the open Session’s Schedule', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(
      task('t1', {
        schedules: [saved(schedule(), NOW + HOUR), saved(schedule(), NOW + HOUR, 'session-2')],
      }),
    )

    await openSession('session-2')
    expect(await tasks.removeSchedule('t1', openSessionRef())).toBe(true)

    expect(tasks.taskSchedule('t1', openSessionRef())).toEqual({})
    expect(lastSavedTask('t1')?.schedules).toEqual([saved(schedule(), NOW + HOUR)])
  })

  it('does not tie the Agent to the Session it is scheduled in', async () => {
    vi.setSystemTime(NOW)
    const { sessionRef: _none, ...unbound } = task('t1')
    const { tasks } = await readyStores(unbound)

    await tasks.setSchedule('t1', schedule(), openSessionRef())

    expect(lastSavedTask('t1')).not.toHaveProperty('sessionRef')
    expect(lastSavedTask('t1')?.schedules).toEqual([saved(schedule(), NOW + 30 * MINUTE)])
  })

  it('counts the Sessions the Agent is scheduled in, paused ones too', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(
      task('t1', {
        schedules: [
          saved(schedule(), NOW + HOUR),
          saved(schedule(), NOW + HOUR, 'session-2'),
          saved(schedule({ enabled: false }), undefined, 'session-3'),
        ],
      }),
      task('t2', { schedules: [saved(schedule(), NOW + HOUR, 'session-2')] }),
      task('t3'),
    )

    expect(tasks.scheduledSessionCount('t1')).toBe(3)
    expect(tasks.scheduledSessionCount('t2')).toBe(1)
    expect(tasks.scheduledSessionCount('t3')).toBe(0)
  })

  it('marks every Session holding a Schedule, paused ones apart', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(
      task('t1', {
        sessionRef: 'session-made-in',
        schedules: [
          saved(schedule(), NOW + HOUR, 'session-2'),
          saved(schedule({ enabled: false }), undefined, 'session-3'),
          saved(schedule({ enabled: false }), undefined, 'session-4'),
        ],
      }),
      task('t2', { schedules: [saved(schedule(), NOW + HOUR, 'session-4')] }),
    )

    expect(Object.fromEntries(tasks.scheduledSessions)).toEqual({
      'session-2': 'active',
      'session-3': 'paused',
      'session-4': 'active',
    })
  })
})

describe('scheduling an Agent from the Agent Library', () => {
  it('adds the Schedule to the chosen Session, not the open one', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(task('t1'))
    await openSession('session-2')
    await openSession(SESSION)

    expect(await tasks.addSchedule('t1', 'session-2', schedule())).toMatchObject({ ok: true })

    expect(lastSavedTask('t1')?.schedules).toEqual([
      saved(schedule(), NOW + 30 * MINUTE, 'session-2'),
    ])
    expect(tasks.taskSchedule('t1', openSessionRef())).toEqual({})
  })

  it('refuses a Session that already schedules the Agent, paused or not', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(
      task('t1', { schedules: [saved(schedule({ enabled: false }))] }),
    )

    expect(await tasks.addSchedule('t1', SESSION, schedule({ every: 3 }))).toEqual({
      ok: false,
      reason: 'already-scheduled',
    })
    expect(saveTask).not.toHaveBeenCalled()
    expect(tasks.taskSchedule('t1', openSessionRef())).toEqual({
      schedule: schedule({ enabled: false }),
    })
  })

  it('refuses a Session that does not exist', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(task('t1'))

    expect(await tasks.addSchedule('t1', 'session-gone', schedule())).toEqual({
      ok: false,
      reason: 'no-session',
    })
    expect(saveTask).not.toHaveBeenCalled()
  })

  it('refuses an Agent that exists only as a Draft', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores()
    const draft = await tasks.createAgentDraft()
    await tasks.editDraft(draft.agentId, { name: 'Unsaved', steps: [{ id: 's', prompt: 'go' }] })

    expect(await tasks.addSchedule(draft.agentId, SESSION, schedule())).toEqual({
      ok: false,
      reason: 'no-task',
    })
    expect(saveTask).not.toHaveBeenCalled()
    expect(tasks.schedulableSessions(draft.agentId)).toEqual([])
  })

  it('offers only the Sessions that do not schedule the Agent yet', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(
      task('t1', { schedules: [saved(schedule({ enabled: false }), undefined, 'session-2')] }),
    )
    await openSession('session-2')
    await openSession('session-3')

    const offered = tasks.schedulableSessions('t1').map((session) => session.id)
    expect(offered.sort()).toEqual([SESSION, 'session-3'])
  })

  it('lists each of the Agent’s Schedules with its Session and Next Run', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(
      task('t1', {
        schedules: [
          saved(schedule(), NOW + HOUR),
          saved(schedule({ enabled: false }), undefined, 'session-2'),
        ],
      }),
    )

    expect(tasks.agentSchedules('t1')).toEqual([
      { sessionRef: SESSION, schedule: schedule(), nextRunAt: NOW + HOUR },
      { sessionRef: 'session-2', schedule: schedule({ enabled: false }) },
    ])
    expect(tasks.agentSchedules('nope')).toEqual([])
  })

  it('lists the Agents scheduled in a Session, paused ones too', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(
      task('t1', { schedules: [saved(schedule(), NOW + HOUR)] }),
      task('t2', { schedules: [saved(schedule({ enabled: false }))] }),
      task('t3', { schedules: [saved(schedule(), NOW + HOUR, 'session-2')] }),
    )

    expect(tasks.agentsScheduledIn(SESSION)).toEqual(['t1', 't2'])
    expect(tasks.agentsScheduledIn('session-2')).toEqual(['t3'])
  })
  it('pauses, changes and removes a chosen Session’s Schedule without saving the Draft', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(
      task('t1', {
        schedules: [saved(schedule(), NOW + HOUR), saved(schedule(), NOW + HOUR, 'session-2')],
      }),
    )
    await tasks.editDraft('t1', { steps: [{ id: 'd', prompt: 'draft only' }] })

    await tasks.setSchedule('t1', schedule({ enabled: false }), 'session-2')
    expect(lastSavedTask('t1')).toMatchObject({
      steps: [{ prompt: 'one' }],
      schedules: [
        saved(schedule(), NOW + HOUR),
        saved(schedule({ enabled: false }), undefined, 'session-2'),
      ],
    })

    await tasks.setSchedule('t1', schedule({ every: 3 }), 'session-2')
    expect(tasks.taskSchedule('t1', 'session-2').schedule).toEqual(schedule({ every: 3 }))

    expect(await tasks.removeSchedule('t1', 'session-2')).toBe(true)
    expect(lastSavedTask('t1')).toMatchObject({
      steps: [{ prompt: 'one' }],
      schedules: [saved(schedule(), NOW + HOUR)],
    })
    expect(tasks.libraryAgents.find((agent) => agent.id === 't1')).toMatchObject({
      hasDraft: true,
      steps: [{ prompt: 'draft only' }],
    })
  })
})

describe('scheduling an Agent into a new Session', () => {
  const perRun = (
    sessionRef: string,
    at?: number,
    fields: AgentTaskSchedule = schedule(),
  ): AgentSessionSchedule => ({
    sessionRef,
    ...fields,
    ...(at !== undefined ? { nextRunAt: at } : {}),
    newSessionEachRun: true,
  })

  it('adds a per-run Schedule that needs no Session, keyed by a synthetic id', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(task('t1'))

    expect(await tasks.addNewSessionSchedule('t1', schedule())).toMatchObject({ ok: true })

    expect(lastSavedTask('t1')?.schedules).toEqual([
      {
        ...schedule(),
        sessionRef: expect.stringMatching(/^schedule-new-/),
        nextRunAt: NOW + 30 * MINUTE,
        newSessionEachRun: true,
      },
    ])
    expect(window.electronAPI.sessions.create).not.toHaveBeenCalled()
    expect(tasks.sessionSchedules(SESSION)).toEqual([])
  })

  it('allows several per-run Schedules at once, each with its own key', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(task('t1'))

    expect(await tasks.addNewSessionSchedule('t1', schedule())).toMatchObject({ ok: true })
    expect(await tasks.addNewSessionSchedule('t1', schedule({ every: 3 }))).toMatchObject({
      ok: true,
    })

    const keys = (lastSavedTask('t1')?.schedules ?? []).map((entry) => entry.sessionRef)
    expect(keys).toHaveLength(2)
    expect(new Set(keys).size).toBe(2)
  })

  it('keeps a per-run Schedule through a Session deletion that ends another', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(
      task('t1', {
        schedules: [perRun('schedule-new-keep', NOW + HOUR), saved(schedule(), NOW + HOUR)],
      }),
    )

    await useSessions().remove(SESSION)

    await vi.waitFor(() => expect(tasks.taskSchedule('t1', SESSION)).toEqual({}))
    expect(tasks.agentSchedules('t1').map((entry) => entry.sessionRef)).toEqual([
      'schedule-new-keep',
    ])
  })

  it('creates, names and schedules a dedicated new Session', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(task('t1'))

    expect(await tasks.addScheduleToNewSession('t1', schedule())).toMatchObject({ ok: true })

    expect(window.electronAPI.sessions.create).toHaveBeenCalledWith(undefined, {
      defaultCapabilities: ['files'],
    })
    // The contextBridge cannot clone the reactive array the Template lives in.
    const sent = vi.mocked(window.electronAPI.sessions.create).mock.calls[0][1]
    expect(isReactive(sent?.defaultCapabilities)).toBe(false)
    expect(window.electronAPI.sessions.rename).toHaveBeenCalledWith('session-created-1', 'Task t1')
    expect(lastSavedTask('t1')?.schedules).toEqual([
      saved(schedule(), NOW + 30 * MINUTE, 'session-created-1'),
    ])
    expect(tasks.agentSchedules('t1').map((entry) => entry.sessionRef)).toEqual([
      'session-created-1',
    ])
  })

  it("gives the dedicated Session Assistant's defaults when the Template names no capabilities", async () => {
    vi.setSystemTime(NOW)
    const { agentMode, tasks } = await readyStores(
      task('t1', { settingsTemplate: { backend: 'llamaCPP', model: 'Template-27B' } }),
    )

    expect(await tasks.addScheduleToNewSession('t1', schedule())).toMatchObject({ ok: true })

    expect(window.electronAPI.sessions.create).toHaveBeenCalledWith(undefined, {
      defaultCapabilities: agentMode.agentDefaults().capabilities,
    })
  })

  it('keeps a per-run Schedule per-run when it is edited', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(
      task('t1', { schedules: [perRun('schedule-new-a', NOW + HOUR)] }),
    )

    await tasks.setSchedule('t1', schedule({ every: 3 }), 'schedule-new-a')

    expect(lastSavedTask('t1')?.schedules).toEqual([
      perRun('schedule-new-a', NOW + 30 * MINUTE, schedule({ every: 3 })),
    ])
  })

  it('reports and refuses when the dedicated Session cannot be created', async () => {
    vi.setSystemTime(NOW)
    vi.mocked(window.electronAPI.sessions.create).mockResolvedValue({
      success: false,
      error: 'no space',
    })
    const { tasks } = await readyStores(task('t1'))

    expect(await tasks.addScheduleToNewSession('t1', schedule())).toEqual({
      ok: false,
      reason: 'no-session',
    })

    expect(errorsReport).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'agent-library/schedule-session-create-failed' }),
    )
    expect(saveTask).not.toHaveBeenCalled()
  })
})

describe('scheduling Agents from a Session', () => {
  it('lists every Agent’s Schedule in the Session with its Next Run', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(
      task('t1', { schedules: [saved(schedule(), NOW + HOUR)] }),
      task('t2', { schedules: [saved(schedule({ enabled: false }))] }),
      task('t3', { schedules: [saved(schedule(), NOW + HOUR, 'session-2')] }),
    )

    expect(tasks.sessionSchedules(SESSION)).toEqual([
      { agentId: 't1', schedule: schedule(), nextRunAt: NOW + HOUR },
      { agentId: 't2', schedule: schedule({ enabled: false }) },
    ])
    expect(tasks.sessionSchedules('session-gone')).toEqual([])
  })

  it('offers only the saved Agents the Session does not schedule yet', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(
      task('t1', { schedules: [saved(schedule({ enabled: false }))] }),
      task('t2'),
    )
    const draft = await tasks.createAgentDraft()
    await tasks.editDraft(draft.agentId, { name: 'Unsaved', steps: [{ id: 's', prompt: 'go' }] })

    expect(tasks.schedulableAgents(SESSION).map((agent) => agent.id)).toEqual(['t2'])
    expect(tasks.schedulableAgents('session-gone')).toEqual([])
  })
})

describe('deleting an Agent', () => {
  it('removes its Schedules in every Session', async () => {
    vi.setSystemTime(NOW)
    const { tasks } = await readyStores(
      task('t1', {
        schedules: [saved(schedule(), NOW + HOUR), saved(schedule(), NOW + HOUR, 'session-2')],
      }),
    )

    expect(await tasks.deleteTask('t1')).toBe(true)

    expect(window.electronAPI.agentMode.deleteTask).toHaveBeenCalledWith('t1')
    expect(tasks.scheduledSessions.size).toBe(0)
    expect(tasks.scheduledSessionCount('t1')).toBe(0)
  })
})

describe('slots across a daylight-saving change', () => {
  // Berlin moves from CET (UTC+1) to CEST (UTC+2) at 02:00 on Sunday 29 March 2026.
  const berlin = (day: number, hour: number) => Date.UTC(2026, 2, day, hour - (day >= 29 ? 2 : 1))

  it.each([
    ['days', 1, berlin(30, 8)],
    ['weeks', 1, berlin(4 + 31, 8)],
  ] as const)('keeps the wall-clock time for %s', async (unit, every, expected) => {
    process.env.TZ = 'Europe/Berlin'
    const start = berlin(28, 8)
    vi.setSystemTime(unit === 'days' ? berlin(30, 7) : berlin(30, 12))
    const { tasks } = await readyStores(task('t1'))

    await tasks.setSchedule('t1', schedule({ every, unit, startAt: start }), openSessionRef())

    expect(tasks.taskSchedule('t1', openSessionRef()).nextRunAt).toBe(expected)
    expect(new Date(expected).getHours()).toBe(8)
  })

  it('keeps fixed durations for hours', async () => {
    process.env.TZ = 'Europe/Berlin'
    const start = berlin(28, 8)
    vi.setSystemTime(berlin(30, 7))
    const { tasks } = await readyStores(task('t1'))

    await tasks.setSchedule(
      't1',
      schedule({ every: 24, unit: 'hours', startAt: start }),
      openSessionRef(),
    )

    // 48 hours after 08:00 CET is 09:00 CEST.
    expect(tasks.taskSchedule('t1', openSessionRef()).nextRunAt).toBe(start + 48 * HOUR)
    expect(new Date(start + 48 * HOUR).getHours()).toBe(9)
  })
})
