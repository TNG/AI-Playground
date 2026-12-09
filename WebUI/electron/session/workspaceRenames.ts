import path from 'node:path'

const renamedListeners = new Set<(from: string, to: string) => void>()
const renamedTo = new Map<string, string>()

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

/** Called after an app-created Workspace folder was renamed on disk. */
export function onWorkspaceRenamed(listener: (from: string, to: string) => void): () => void {
  renamedListeners.add(listener)
  return () => renamedListeners.delete(listener)
}

export function emitWorkspaceRenamed(from: string, to: string): void {
  renamedTo.delete(path.resolve(to))
  renamedTo.set(path.resolve(from), path.resolve(to))
  for (const listener of renamedListeners) listener(from, to)
}

/**
 * `hostPath` under the current name of a Workspace renamed since this launch; unchanged when it
 * names no renamed folder. A harness that keeps its own transcript still holds the old name.
 */
export function followWorkspaceRenames(hostPath: string): string {
  let current = path.resolve(hostPath)
  let moved = false
  for (let hops = 0; hops <= renamedTo.size; hops++) {
    const from = [...renamedTo.keys()].find((former) => isWithin(former, current))
    if (!from) break
    current = path.join(renamedTo.get(from)!, path.relative(from, current))
    moved = true
  }
  return moved ? current : hostPath
}
