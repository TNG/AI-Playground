import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useUIStore } from '@/assets/js/store/ui'

describe('Agent Library view', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('forgets the request to show the Trial Run once it has been shown', () => {
    const ui = useUIStore()
    ui.openAgentLibrary({ agentId: 't1', sessionRef: 's1', showTrialRun: true })

    ui.trialRunShown()

    expect(ui.agentLibrary).toEqual({ agentId: 't1', sessionRef: 's1' })
  })

  it('leaves a closed Library closed when the Trial Run is reported shown', () => {
    const ui = useUIStore()
    ui.trialRunShown()
    expect(ui.agentLibrary).toBeNull()
  })

  it('drops the request to show the Trial Run when another Agent is selected', () => {
    const ui = useUIStore()
    ui.openAgentLibrary({ agentId: 't1', showTrialRun: true })

    ui.selectLibraryAgent('t2')

    expect(ui.agentLibrary).toEqual({ agentId: 't2' })
  })

  it('reopens on the Agent last worked on, not the top of the list', () => {
    const ui = useUIStore()
    ui.openAgentLibrary()
    ui.selectLibraryAgent('t2')

    ui.closeAgentLibrary()
    ui.toggleAgentLibrary()

    expect(ui.agentLibrary).toEqual({ agentId: 't2' })
  })

  it('remembers an explicitly named Agent across a close and reopen', () => {
    const ui = useUIStore()
    ui.openAgentLibrary({ agentId: 't1' })

    ui.closeAgentLibrary()
    ui.openAgentLibrary()

    expect(ui.agentLibrary).toEqual({ agentId: 't1' })
  })

  it('forgets the remembered Agent when the selected one is deleted', () => {
    const ui = useUIStore()
    ui.openAgentLibrary()
    ui.selectLibraryAgent('t1')
    ui.selectLibraryAgent(undefined)

    ui.closeAgentLibrary()
    ui.openAgentLibrary()

    expect(ui.agentLibrary).toEqual({})
  })

  it('reveals the remembered Agent when its button opens the Library over App Settings', () => {
    const ui = useUIStore()
    ui.openAgentLibrary({ agentId: 't1' })
    ui.closeAgentLibrary()
    ui.openAppSettings()

    ui.toggleAgentLibrary()

    expect(ui.agentLibrary).toEqual({ agentId: 't1' })
  })

  it('remembers the editor tab of each Agent separately, defaulting to Steps', () => {
    const ui = useUIStore()
    ui.openAgentLibrary()

    ui.rememberLibraryTab('t1', 'attributes')
    ui.rememberLibraryTab('t2', 'schedules')

    expect(ui.libraryTabOf('t1')).toBe('attributes')
    expect(ui.libraryTabOf('t2')).toBe('schedules')
    expect(ui.libraryTabOf('t3')).toBe('steps')
  })
})

describe('Title-bar Agent Library button', () => {
  beforeEach(() => setActivePinia(createPinia()))

  it('closes the Agent Library when its pressed button is clicked again', () => {
    const ui = useUIStore()
    ui.toggleAgentLibrary()
    expect(ui.agentLibrary).toEqual({})

    ui.toggleAgentLibrary()

    expect(ui.agentLibrary).toBeNull()
  })
})
