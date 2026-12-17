import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

/**
 * A thin client's local copies of workstation files, so opening, dragging or saving one acts on
 * this device. Each source gets its own folder, keyed by a hash, so two files of the same name
 * never overwrite each other; a copy is fetched again on every use, since the file may change.
 */
export type MediaCopies = {
  /** Fetch a media URL (`aipg-media://…`, or a tunnelled backend URL) into a local file. */
  ofUrl: (url: string) => Promise<string>
  /** Write bytes the workstation sent into a local file named `name`. */
  ofBytes: (key: string, name: string, bytes: Uint8Array) => Promise<string>
}

export type MediaCopiesDeps = {
  fetch: (url: string) => Promise<Response>
  dir: () => string
}

/** A file name safe on every OS, from the last segment the source names. */
export function copyFileName(source: string): string {
  let name = source
  try {
    const parsed = new URL(source)
    name = parsed.searchParams.get('filename') ?? parsed.pathname
  } catch {
    // A bare name or path.
  }
  try {
    name = decodeURIComponent(name)
  } catch {
    // Keep the raw segment.
  }
  const base = name
    .replace(/[/\\]+$/, '')
    .split(/[/\\]/)
    .pop()
  const safe = (base ?? '').replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/^\.+$/, '')
  return safe || 'file'
}

export function createMediaCopies(deps: MediaCopiesDeps): MediaCopies {
  async function write(key: string, name: string, bytes: Uint8Array): Promise<string> {
    const folder = path.join(
      deps.dir(),
      createHash('sha256').update(key).digest('hex').slice(0, 16),
    )
    await fs.promises.mkdir(folder, { recursive: true })
    const file = path.join(folder, copyFileName(name))
    await fs.promises.writeFile(file, bytes)
    return file
  }

  return {
    async ofUrl(url) {
      const response = await deps.fetch(url)
      if (!response.ok) {
        throw new Error(`The workstation could not send ${copyFileName(url)} (${response.status})`)
      }
      return write(url, url, new Uint8Array(await response.arrayBuffer()))
    },
    ofBytes: write,
  }
}
