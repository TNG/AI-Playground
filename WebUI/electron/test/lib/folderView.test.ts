import { describe, expect, it } from 'vitest'
import { folderViewOf } from '@/lib/folderView'
import { workspaceChipOf } from '@/lib/workspaceChip'
import type { SessionFolderList } from '@/types/sessionIpc'

const folderList: SessionFolderList = {
  workspaceId: 'folder-project',
  folders: [
    {
      id: 'folder-workspace',
      hostPath: '/docs/AI-Playground/Sessions/2026-11-19 New session',
      access: 'read-write',
      slug: 'files',
      appCreated: true,
    },
    { id: 'folder-project', hostPath: '/Users/me/Poster', access: 'read-write', slug: 'poster' },
  ],
}

const papers = {
  id: 'f1',
  hostPath: '/Users/me/Papers',
  slug: 'papers',
  access: 'read-only' as const,
}

const researcher = {
  id: 'agent-1',
  name: 'Researcher',
  overrides: {
    workspace: { id: 'w1', hostPath: '/Users/me/Site', slug: 'site' },
    folders: [papers],
  },
}

const settingsRows = [
  { id: 'folder-workspace', workspace: false },
  { id: 'folder-project', workspace: true },
]

function chipFolders(agent?: Parameters<typeof workspaceChipOf>[0]['agent']) {
  return workspaceChipOf({ games: false, folderList, agent })?.folders ?? []
}

const piControls = { choose: false, locked: false, hidden: 0, listsOthers: true }

describe('the folder view', () => {
  it('shows every folder of a Pi Session in Settings, in list order, with nothing hidden', () => {
    expect(folderViewOf({ folders: settingsRows, harness: 'pi', mayChoose: true })).toEqual({
      folders: settingsRows,
      ...piControls,
    })
  })

  it("shows the chip's folders of a Pi Session, the Workspace first", () => {
    const view = folderViewOf({ folders: chipFolders(), harness: 'pi', locked: true })
    expect(view.folders.map((folder) => [folder.name, folder.workspace])).toEqual([
      ['Poster', true],
      ['2026-11-19 New session', false],
    ])
    expect(view).toMatchObject(piControls)
  })

  it("shows the picked Agent's own folders on a Pi Session", () => {
    const view = folderViewOf({ folders: chipFolders(researcher), harness: 'pi' })
    expect(view.folders.map((folder) => [folder.name, folder.workspace, folder.agentId])).toEqual([
      ['Site', true, 'agent-1'],
      ['Papers', false, 'agent-1'],
    ])
    expect(view.hidden).toBe(0)
  })

  it('shows a Hermes Session only its Workspace, offering Choose folder… where it may', () => {
    expect(folderViewOf({ folders: settingsRows, harness: 'hermes', mayChoose: true })).toEqual({
      folders: [{ id: 'folder-project', workspace: true }],
      choose: true,
      locked: false,
      hidden: 1,
      listsOthers: false,
    })
  })

  it('never offers choosing where the surface may not choose', () => {
    const view = folderViewOf({ folders: chipFolders(), harness: 'hermes' })
    expect(view.folders.map((folder) => folder.name)).toEqual(['Poster'])
    expect(view).toMatchObject({ choose: false, locked: false, hidden: 1, listsOthers: false })
  })

  it('locks the Workspace of a Hermes Session after its first turn, offering no choice', () => {
    for (const mayChoose of [true, false]) {
      expect(
        folderViewOf({ folders: settingsRows, harness: 'hermes', locked: true, mayChoose }),
      ).toEqual({
        folders: [{ id: 'folder-project', workspace: true }],
        choose: false,
        locked: true,
        hidden: 1,
        listsOthers: false,
      })
    }
  })

  it('hides nothing on a Hermes Session whose only folder is the Workspace', () => {
    const only = [{ id: 'folder-project', workspace: true }]
    expect(folderViewOf({ folders: only, harness: 'hermes', mayChoose: true }).hidden).toBe(0)
  })

  it("follows the picked Agent's Harness, never locked, whatever the Session's", () => {
    const onPi = folderViewOf({
      folders: chipFolders(researcher),
      harness: 'hermes',
      locked: true,
      agent: { harness: 'pi' },
    })
    expect(onPi.folders.map((folder) => folder.name)).toEqual(['Site', 'Papers'])
    expect(onPi).toMatchObject(piControls)

    const onHermes = folderViewOf({
      folders: chipFolders(researcher),
      harness: 'pi',
      locked: true,
      agent: { harness: 'hermes' },
    })
    expect(onHermes.folders.map((folder) => folder.name)).toEqual(['Site'])
    expect(onHermes).toMatchObject({ choose: false, locked: false, hidden: 1, listsOthers: false })
  })

  it("keeps an Agent's Workspace override under Hermes, hiding and counting its other folders", () => {
    const rows = [
      { id: 'w1', workspace: true },
      { id: 'f1', workspace: false },
      { id: 'f2', workspace: false },
    ]
    expect(folderViewOf({ folders: rows, harness: 'hermes' })).toEqual({
      folders: [{ id: 'w1', workspace: true }],
      choose: false,
      locked: false,
      hidden: 2,
      listsOthers: false,
    })
  })

  it('shows every override of an Agent on Pi, with nothing hidden', () => {
    const rows = [
      { id: 'w1', workspace: true },
      { id: 'f1', workspace: false },
    ]
    expect(folderViewOf({ folders: rows, harness: 'pi' })).toEqual({ folders: rows, ...piControls })
  })
})
