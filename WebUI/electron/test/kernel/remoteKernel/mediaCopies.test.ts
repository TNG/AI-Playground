import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { copyFileName, createMediaCopies } from '../../../kernel/remoteKernel/mediaCopies'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'media-copies-'))

function copies(body: (url: string) => Response) {
  const fetch = vi.fn(async (url: string) => body(url))
  return { fetch, copies: createMediaCopies({ fetch, dir: () => dir }) }
}

describe('thin-client media copies', () => {
  it("writes the workstation's bytes into a local file of the same name", async () => {
    const { copies: media, fetch } = copies(() => new Response('png bytes'))

    const file = await media.ofUrl('aipg-media://media/castle%20at%20night.png')

    expect(fetch).toHaveBeenCalledWith('aipg-media://media/castle%20at%20night.png')
    expect(path.basename(file)).toBe('castle at night.png')
    expect(file.startsWith(dir)).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toBe('png bytes')
  })

  it('keeps two files of the same name apart', async () => {
    const { copies: media } = copies((url) => new Response(url))

    const first = await media.ofUrl('aipg-media://media/a/out.png')
    const second = await media.ofUrl('aipg-media://media/b/out.png')

    expect(first).not.toBe(second)
    expect(fs.readFileSync(first, 'utf8')).toBe('aipg-media://media/a/out.png')
  })

  it('fails on a file the workstation would not send', async () => {
    const { copies: media } = copies(() => new Response('', { status: 404 }))

    await expect(media.ofUrl('aipg-media://media/gone.png')).rejects.toThrow(
      'The workstation could not send gone.png (404)',
    )
  })

  it('names a copy after a ComfyUI view URL and never leaves its folder', () => {
    expect(copyFileName('http://127.0.0.1:1/svc/s/4900/view?filename=img_01.png&type=output')).toBe(
      'img_01.png',
    )
    expect(copyFileName('aipg-media://media/..%2F..%2Fsecret.txt')).toBe('secret.txt')
    expect(copyFileName('aipg-media://media/..')).toBe('file')
  })
})
