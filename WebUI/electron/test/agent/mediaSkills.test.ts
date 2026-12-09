import { describe, expect, it, vi } from 'vitest'
import os from 'node:os'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: vi.fn(() => os.tmpdir()) },
  BrowserWindow: class {},
  net: {},
}))
vi.mock('../../observability/logger.ts', () => ({
  appLoggerInstance: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
vi.mock('../../agent/piRuntime.ts', () => ({
  loadPi: async () => ({ defineTool: (definition: unknown) => definition }),
}))
vi.mock('../../adapters/hardware/screenCapture.ts', () => ({ captureWindow: vi.fn() }))
vi.mock('../../agent/piCustomTools.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  executeToolInRenderer: vi.fn(),
  sendToolImage: vi.fn(),
}))

const { mediaCapability } = await import('../../agent/capabilities/media.ts')

async function skillsFor(toolNames: string[]) {
  const host = {
    toolSpecs: toolNames.map((name) => ({ name })),
    sessionMedia: { workspace: 'files' },
  }
  return await mediaCapability.buildSkills!(host as never)
}

describe('naming a generated result in a reply', () => {
  for (const [label, toolNames] of [
    ['the delegated media tool', ['media']],
    ['the direct image tools', ['generateImage', 'editImage']],
  ] as const) {
    it(`sends ${label} to the path, not a URL, for image, video and audio`, async () => {
      const skill = (await skillsFor([...toolNames])).find(
        (entry) => entry.name === 'media-generation',
      )!

      expect(skill.body).toContain(
        'name an image, video or audio result by its workspace-relative path',
      )
      expect(skill.body).toContain("neither the preview server's address")
      expect(skill.body).toContain('<img src=')
    })
  }

  it('does the same for a spoken clip', async () => {
    const speech = (await skillsFor(['synthesizeTextToSpeech'])).find(
      (entry) => entry.name === 'speech-audio',
    )!

    expect(speech.body).toContain('plays a synthesized clip back')
    expect(speech.body).toContain('never by a URL')
  })
})

describe('a switched-off direct image tool', () => {
  async function generationSkill(toolSpecs: Array<{ name: string; switchedOffTool?: string }>) {
    const host = { toolSpecs, sessionMedia: { workspace: 'files' } }
    const skills = await mediaCapability.buildSkills!(host as never)
    return skills.find((entry) => entry.name === 'media-generation')!
  }

  it('tells the model to ask for generateImage instead of creating with editImage', async () => {
    const skill = await generationSkill([
      { name: 'generateImage', switchedOffTool: 'comfyUI' },
      { name: 'editImage' },
    ])

    for (const text of [skill.description, skill.body]) {
      expect(text).toContain('`generateImage` is switched off in this Session')
      expect(text).toContain('{"action":"activate","id":"<its name>"}')
      expect(text).toContain('Never use `editImage` to create a new image.')
    }
  })

  it('says nothing about switching on when both tools are on', async () => {
    const skill = await generationSkill([{ name: 'generateImage' }, { name: 'editImage' }])

    expect(skill.description).not.toContain('switched off')
    expect(skill.body).not.toContain('switched off')
  })
})
