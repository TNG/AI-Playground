import type { AgentHarness } from '@/lib/agentHarness'

export type FolderView<F> = {
  folders: F[]
  /** A Choose folder… control replaces adding and starring. */
  choose: boolean
  locked: boolean
  /** Folders kept on the Session or Agent but not shown. */
  hidden: number
  /** Pi's controls for the other folders (adding, overriding, their hint) show. */
  listsOthers: boolean
}

/** What a folder surface shows of the folders in effect, for the Harness they run under. */
export function folderViewOf<F extends { workspace: boolean }>(input: {
  folders: readonly F[]
  harness: AgentHarness
  locked?: boolean
  mayChoose?: boolean
  /** The picked Agent whose Run uses these folders: a fresh Harness Session on its own Harness. */
  agent?: { harness: AgentHarness }
}): FolderView<F> {
  const harness = input.agent?.harness ?? input.harness
  if (harness !== 'hermes') {
    return {
      folders: [...input.folders],
      choose: false,
      locked: false,
      hidden: 0,
      listsOthers: true,
    }
  }
  const locked = !input.agent && input.locked === true
  const folders = input.folders.filter((folder) => folder.workspace)
  return {
    folders,
    choose: !locked && input.mayChoose === true,
    locked,
    hidden: input.folders.length - folders.length,
    listsOthers: false,
  }
}
