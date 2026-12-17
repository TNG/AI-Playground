import path from 'node:path'
import type { IpcFail } from '@/types/ipcChannels'
import { isDevicePreferenceSection } from '@/types/ipcRouting'
import type { ClientOverrides } from './dispatch'
import type { MediaCopies } from './mediaCopies'

/** Why a workstation-desktop action does nothing on a thin client; the UI disables it first. */
export const OPENS_ON_WORKSTATION =
  'This opens on the workstation, not on this device. Use it on the workstation.'

export type ThinClientOverrideDeps = {
  copies: MediaCopies
  /** `shell.openPath`: '' on success, the OS error text otherwise. */
  openPath: (filePath: string) => Promise<string>
  reveal: (filePath: string) => unknown
  /** Show a workstation page (`aipg-media://games/…`) in a window on this device. */
  openPage: (url: string, title: string) => void
  /** A file on this device, or null when the path names none (e.g. a workstation path). */
  readLocalFile: (filePath: string) => Promise<Uint8Array | null>
}

const refused = (): IpcFail => ({ success: false, error: OPENS_ON_WORKSTATION })

const failure = (error: unknown): IpcFail => ({
  success: false,
  error: error instanceof Error ? error.message : String(error),
})

/** The served page of a game whose folder is `dir` on the workstation. */
export function gamePageUrl(dir: string, entryPath: string): string {
  const segment = (value: string) => encodeURIComponent(path.basename(value.replace(/\\/g, '/')))
  return `aipg-media://games/${segment(dir)}/${segment(entryPath)}`
}

export const ARCADE_PAGE_URL = 'aipg-media://games/index.html'

/**
 * On a thin client, rows that would open something on the workstation's screen either do it on
 * this device from a copy fetched over the link, or do nothing and say why.
 */
export function buildThinClientOverrides(deps: ThinClientOverrideDeps): ClientOverrides {
  async function openCopy(file: string): Promise<{ success: true } | IpcFail> {
    const error = await deps.openPath(file)
    return error ? { success: false, error } : { success: true }
  }

  return {
    invoke: {
      'sessions:openArtifact': async ({ args: [, url] }) => {
        try {
          return await openCopy(await deps.copies.ofUrl(url))
        } catch (error) {
          return failure(error)
        }
      },
      'agentMode:sessionFileAction': async ({ args, forward }) => {
        const [sessionId, filePath, action] = args
        if (action === 'delete') return forward('agentMode:sessionFileAction', ...args)
        try {
          const sent = await forward('agentMode:sessionFileBytes', sessionId, filePath)
          if (!sent.success) return sent
          const copy = await deps.copies.ofBytes(`${sessionId}\n${filePath}`, sent.name, sent.bytes)
          if (action === 'open') return await openCopy(copy)
          await deps.reveal(copy)
          return { success: true }
        } catch (error) {
          return failure(error)
        }
      },
      'games:play': async ({ args: [dir], forward }) => {
        try {
          const game = await forward('games:read', dir)
          if (!game) return { success: false, error: `Not a game folder: ${dir}` }
          deps.openPage(gamePageUrl(game.dir, game.entryPath), game.name)
          return { success: true }
        } catch (error) {
          return failure(error)
        }
      },
      'games:openArcade': async () => {
        deps.openPage(ARCADE_PAGE_URL, 'Arcade')
        return { success: true, path: ARCADE_PAGE_URL }
      },
      // Device sections come from this device's own file, the rest from the workstation's.
      'preferences:read': async ({ local, forward }) => {
        const [shared, own] = await Promise.all([forward('preferences:read'), local()])
        if (!shared.success) return shared
        const sections: Record<string, unknown> = {}
        for (const [name, value] of Object.entries(shared.sections)) {
          if (!isDevicePreferenceSection(name)) sections[name] = value
        }
        for (const [name, value] of Object.entries(own.success ? own.sections : {})) {
          if (isDevicePreferenceSection(name)) sections[name] = value
        }
        return { success: true, sections }
      },
      'preferences:migrate': async ({ args, local, forward }) =>
        isDevicePreferenceSection(args[0]) ? local() : forward('preferences:migrate', ...args),
      'preferences:write': async ({ args, local, forward }) =>
        isDevicePreferenceSection(args[0]) ? local() : forward('preferences:write', ...args),
      // A document picked or dropped here: the workstation indexes the bytes, not this path.
      addDocumentToRAGList: async ({ args: [document, phisonKmConfig], forward }) => {
        const bytes = await deps.readLocalFile(document.filepath)
        if (!bytes) return forward('addDocumentToRAGList', document, phisonKmConfig)
        const uploaded = await forward('ragDocuments:upload', document.filename, bytes)
        if (!uploaded.success) throw new Error(uploaded.error)
        return forward(
          'addDocumentToRAGList',
          { ...document, filepath: uploaded.path },
          phisonKmConfig,
        )
      },
      'games:openFolder': async () => undefined,
      'sessions:openFolder': async () => refused(),
      'agentMode:openWorkspaceFolder': async () => refused(),
      'agentMode:openTaskFolder': async () => refused(),
      showModelInFolder: async () => refused(),
      'comfyui:openInBrowser': async () => refused(),
      'hermes:openDashboard': async () => refused(),
    },
    send: {
      'mcp:openConfig': () => undefined,
      'mcp:openConfigInFolder': () => undefined,
    },
  }
}
