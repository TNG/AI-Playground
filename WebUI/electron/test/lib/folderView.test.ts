import { describe, expect, it } from 'vitest'
import { folderViewOf, workspaceChipOf } from '@/lib/workspaceChip'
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

const settingsRows = [
  { id: 'folder-workspace', workspace: false },
  { id: 'folder-project', workspace: true },
]

function chipFolders(agent?: Parameters<typeof workspaceChipOf>[0]['agent']) {
  return workspaceChipOf({ games: false, folderList, agent })?.folders ?? []
}

describe('the folder view', () => {
  it('shows every folder of a Pi Session in Settings, in list order, with nothing hidden', () => {
    expect(
      folderViewOf({ folders: settingsRows, harness: 'pi', locked: false, surface: 'settings' }),
    ).toEqual({ folders: settingsRows, choose: false, locked: false, hidden: 0 })
  })

  it("shows the chip's folders of a Pi Session, the Workspace first", () => {
    const view = folderViewOf({
      folders: chipFolders(),
      harness: 'pi',
      locked: true,
      surface: 'chip',
    })
    expect(view.folders.map((folder) => [folder.name, folder.workspace])).toEqual([
      ['Poster', true],
      ['2026-11-19 New session', false],
    ])
    expect(view).toMatchObject({ choose: false, locked: false, hidden: 0 })
  })

  it("shows the picked Agent's own folders on a Pi Session", () => {
    const agent = {
      id: 'agent-1',
      name: 'Researcher',
      overrides: {
        workspace: { id: 'w1', hostPath: '/Users/me/Site', slug: 'site' },
        folders: [papers],
      },
    }
    const view = folderViewOf({
      folders: chipFolders(agent),
      harness: 'pi',
      locked: false,
      surface: 'chip',
    })
    expect(view.folders.map((folder) => [folder.name, folder.workspace, folder.agentId])).toEqual([
      ['Site', true, 'agent-1'],
      ['Papers', false, 'agent-1'],
    ])
    expect(view.hidden).toBe(0)
  })

  it('shows a Hermes Session only its Workspace, offering Choose folder… in Settings', () => {
    expect(
      folderViewOf({
        folders: settingsRows,
        harness: 'hermes',
        locked: false,
        surface: 'settings',
      }),
    ).toEqual({
      folders: [{ id: 'folder-project', workspace: true }],
      choose: true,
      locked: false,
      hidden: 1,
    })
  })

  it('never offers choosing on the chip of a Hermes Session', () => {
    const view = folderViewOf({
      folders: chipFolders(),
      harness: 'hermes',
      locked: false,
      surface: 'chip',
    })
    expect(view.folders.map((folder) => folder.name)).toEqual(['Poster'])
    expect(view).toMatchObject({ choose: false, locked: false, hidden: 1 })
  })

  it('locks the Workspace of a Hermes Session after its first turn, on both surfaces', () => {
    for (const surface of ['settings', 'chip'] as const) {
      expect(
        folderViewOf({ folders: settingsRows, harness: 'hermes', locked: true, surface }),
      ).toEqual({
        folders: [{ id: 'folder-project', workspace: true }],
        choose: false,
        locked: true,
        hidden: 1,
      })
    }
  })

  it('hides nothing on a Hermes Session whose only folder is the Workspace', () => {
    const only = [{ id: 'folder-project', workspace: true }]
    expect(
      folderViewOf({ folders: only, harness: 'hermes', locked: false, surface: 'settings' }).hidden,
    ).toBe(0)
  })

  it("follows the picked Agent's Harness on the chip, never locked, whatever the Session's", () => {
    const agent = {
      id: 'agent-1',
      name: 'Researcher',
      overrides: {
        workspace: { id: 'w1', hostPath: '/Users/me/Site', slug: 'site' },
        folders: [papers],
      },
    }
    const onPi = folderViewOf({
      folders: chipFolders(agent),
      harness: 'hermes',
      locked: true,
      surface: 'chip',
      agent: { harness: 'pi' },
    })
    expect(onPi.folders.map((folder) => folder.name)).toEqual(['Site', 'Papers'])
    expect(onPi).toMatchObject({ choose: false, locked: false, hidden: 0 })

    const onHermes = folderViewOf({
      folders: chipFolders(agent),
      harness: 'pi',
      locked: true,
      surface: 'chip',
      agent: { harness: 'hermes' },
    })
    expect(onHermes.folders.map((folder) => folder.name)).toEqual(['Site'])
    expect(onHermes).toMatchObject({ choose: false, locked: false, hidden: 1 })
  })

  it("keeps an Agent's Workspace override under Hermes, hiding and counting its other folders", () => {
    const rows = [
      { id: 'w1', workspace: true },
      { id: 'f1', workspace: false },
      { id: 'f2', workspace: false },
    ]
    expect(
      folderViewOf({
        folders: rows,
        harness: 'hermes',
        locked: false,
        surface: 'agent',
        agent: { harness: 'hermes' },
      }),
    ).toEqual({ folders: [{ id: 'w1', workspace: true }], choose: false, locked: false, hidden: 2 })
  })

  it('shows every override of an Agent on Pi, with nothing hidden', () => {
    const rows = [
      { id: 'w1', workspace: true },
      { id: 'f1', workspace: false },
    ]
    expect(
      folderViewOf({
        folders: rows,
        harness: 'pi',
        locked: false,
        surface: 'agent',
        agent: { harness: 'pi' },
      }),
    ).toEqual({ folders: rows, choose: false, locked: false, hidden: 0 })
  })
})
