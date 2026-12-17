import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { WebContents } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { showSaveDialog } = vi.hoisted(() => ({ showSaveDialog: vi.fn() }))

vi.mock('electron', () => ({
  app: { getPath: vi.fn() },
  BrowserWindow: { fromWebContents: vi.fn(() => null) },
  dialog: { showSaveDialog },
  nativeImage: {},
  shell: {},
}))

vi.mock('../../observability/logger', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const { saveBytesFile, saveFileCopy } = await import('../../adapters/osFileActions')

const sender = {} as WebContents

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code })
}

async function pickDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'os-file-actions-'))
  showSaveDialog.mockReset()
  return dir
}

function pickPath(file: string): void {
  showSaveDialog.mockResolvedValue({ canceled: false, filePath: file })
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('saveBytesFile', () => {
  it('writes the bytes where the user picked, leaving no temp file', async () => {
    const dir = await pickDir()
    const file = path.join(dir, 'agent.json')
    pickPath(file)

    const saved = await saveBytesFile(
      sender,
      new TextEncoder().encode('{"kind":"aipg-agent"}'),
      path.join(dir, 'default.json'),
    )

    expect(saved).toBe(file)
    expect(await fs.readFile(file, 'utf8')).toBe('{"kind":"aipg-agent"}')
    expect(await fs.readdir(dir)).toEqual(['agent.json'])
  })

  it('keeps an existing file when the write fails', async () => {
    const dir = await pickDir()
    const file = path.join(dir, 'agent.json')
    await fs.writeFile(file, 'old', 'utf8')
    pickPath(file)
    vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(errno('EFBIG'))

    await expect(
      saveBytesFile(sender, new TextEncoder().encode('new'), path.join(dir, 'default.json')),
    ).rejects.toThrow('EFBIG')

    expect(await fs.readFile(file, 'utf8')).toBe('old')
    expect(await fs.readdir(dir)).toEqual(['agent.json'])
  })

  it('treats a canceled dialog as a quiet no-op', async () => {
    const dir = await pickDir()
    showSaveDialog.mockResolvedValue({ canceled: true, filePath: undefined })

    expect(
      await saveBytesFile(sender, new TextEncoder().encode('new'), path.join(dir, 'default.json')),
    ).toBeNull()

    expect(await fs.readdir(dir)).toEqual([])
  })
})

describe('saveFileCopy', () => {
  it('copies the file to the picked path, replacing what was there', async () => {
    const dir = await pickDir()
    const source = path.join(dir, 'source.png')
    const target = path.join(dir, 'copy.png')
    await fs.writeFile(source, 'image bytes')
    await fs.writeFile(target, 'old')
    pickPath(target)

    await saveFileCopy(sender, source)

    expect(await fs.readFile(target, 'utf8')).toBe('image bytes')
    expect(await fs.readdir(dir)).toEqual(['copy.png', 'source.png'])
  })

  it('keeps an existing target when the copy fails', async () => {
    const dir = await pickDir()
    const source = path.join(dir, 'source.png')
    const target = path.join(dir, 'copy.png')
    await fs.writeFile(source, 'image bytes')
    await fs.writeFile(target, 'old')
    pickPath(target)
    vi.spyOn(fs, 'copyFile').mockRejectedValueOnce(errno('EACCES'))

    await expect(saveFileCopy(sender, source)).rejects.toThrow('EACCES')

    expect(await fs.readFile(target, 'utf8')).toBe('old')
    expect(await fs.readdir(dir)).toEqual(['copy.png', 'source.png'])
  })
})
