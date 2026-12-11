import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { comfyUiExtraModelPathsYaml } from '../../../adapters/backends/comfyUiModelPaths'

const ROOT = path.resolve('/aipg/models/ComfyUI')
const slash = (dir: string) => path.resolve(dir).replace(/\\/g, '/')

/** The yaml's folders, as ComfyUI reads them: one directory per line of each block. */
function folders(yaml: string): Record<string, string[]> {
  const result: Record<string, string[]> = {}
  let current = ''
  for (const line of yaml.split('\n').slice(1)) {
    const header = line.match(/^ {2}(\w+): \|$/)
    if (header) result[(current = header[1])] = []
    else if (line.trim()) result[current].push(line.trim())
  }
  return result
}

describe('ComfyUI extra model paths', () => {
  it('searches only the default root when model_config points there too', () => {
    const yaml = comfyUiExtraModelPathsYaml(
      { checkpoints: path.join(ROOT, 'checkpoints'), lora: path.join(ROOT, 'loras') },
      ROOT,
    )
    expect(folders(yaml).checkpoints).toEqual([slash(path.join(ROOT, 'checkpoints'))])
    expect(folders(yaml).loras).toEqual([
      slash(path.join(ROOT, 'loras')),
      slash(path.join(ROOT, 'lora')),
    ])
  })

  it('searches a moved directory first, and the default root after it', () => {
    const moved = path.resolve('/elsewhere/checkpoints')
    const yaml = comfyUiExtraModelPathsYaml({ checkpoints: moved }, ROOT)
    expect(folders(yaml).checkpoints).toEqual([slash(moved), slash(path.join(ROOT, 'checkpoints'))])
  })

  it('maps model_config keys onto the ComfyUI folder they fill', () => {
    const yaml = comfyUiExtraModelPathsYaml(
      {
        nsfwdetector: '/x/nsfw',
        faceswap: '/x/face',
        upscale: '/x/up',
        clip: '/x/clip',
        unet: '/x/unet',
      },
      ROOT,
    )
    const found = folders(yaml)
    expect(found.nsfw_detector[0]).toBe(slash('/x/nsfw'))
    expect(found.insightface[0]).toBe(slash('/x/face'))
    expect(found.upscale_models[0]).toBe(slash('/x/up'))
    expect(found.text_encoders[0]).toBe(slash('/x/clip'))
    expect(found.diffusion_models[0]).toBe(slash('/x/unet'))
  })

  it('keeps the folders model_config has no key for under the default root', () => {
    const found = folders(comfyUiExtraModelPathsYaml({}, ROOT))
    expect(found.embeddings).toEqual([slash(path.join(ROOT, 'embeddings'))])
    expect(found.checkpoints).toEqual([slash(path.join(ROOT, 'checkpoints'))])
  })
})
