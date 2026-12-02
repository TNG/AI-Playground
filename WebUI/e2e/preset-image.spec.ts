import { test } from './fixtures'
import { MainPage } from './pages/MainPage'
import type { PromptBarMode } from './pages/MainPage'
import type { ComfyOutput } from './appDriver'
import { skipIfTooHeavy } from './hardware'

// One smoke test per image preset (create-images → Image Gen, edit-images → Image
// Edit). Install backends, select the preset, load the fixture image into any
// reference-image slot the preset requires, generate, and assert the expected
// output media with no generation error. A preset not offered in the running
// product mode skips itself (see AppDriver.runComfyPreset).

type ImageCase = {
  preset: string
  mode: PromptBarMode
  needsImage?: boolean
  output?: ComfyOutput // defaults to 'image'
  /** Its canvas is composed in the Outpaint editor, as a user does before generating. */
  outpaint?: boolean
  /** Gated by the app's high-memory warning; skipped on a small GPU. */
  heavy?: boolean
}

const CREATE_PROMPT =
  'A muscular, friendly, goofy surfer-dude lizard character for an animated film'
const EDIT_PROMPT = 'Give this character sunglasses and classic surfer hair'

const IMAGE_PRESETS: ImageCase[] = [
  // create-images (text-to-image, no input)
  { preset: 'Draft Image', mode: 'Image Gen' },
  { preset: 'HD Image', mode: 'Image Gen' },
  { preset: 'Pro Image', mode: 'Image Gen', heavy: true },
  { preset: 'Pro 2 Image', mode: 'Image Gen', heavy: true },
  { preset: 'Pro 3 Image', mode: 'Image Gen', heavy: true },
  // 213 s per step on an 8 GB GPU: its weights are swapped in and out on every step.
  { preset: 'ERNIE Image', mode: 'Image Gen', heavy: true },
  // 'Acer VisionArt' is intentionally excluded: it requires the AcerPartner/VisionArt
  // ComfyUI node, which talks to an external Acer "AICO" socket service only present on
  // Acer hardware. Without it the node hangs on socket recv (WinError 10057) and the
  // generation never completes, timing out this smoke test. Re-enable only on a machine
  // running the Acer AICO service.
  { preset: 'Manual', mode: 'Image Gen' },
  // create-images that need a reference image
  { preset: 'Control Face', mode: 'Image Gen', needsImage: true },
  // edit-images (all need an input image)
  { preset: 'Colorize', mode: 'Image Edit', needsImage: true },
  { preset: 'Change Face', mode: 'Image Edit', needsImage: true },
  { preset: 'Sketch to Photo', mode: 'Image Edit', needsImage: true },
  { preset: 'Edit By Prompt', mode: 'Image Edit', needsImage: true, heavy: true },
  { preset: 'Edit by Prompt 2', mode: 'Image Edit', needsImage: true, heavy: true },
  { preset: 'Edit by Prompt 3', mode: 'Image Edit', needsImage: true, heavy: true },
  { preset: 'Inpaint', mode: 'Image Edit', needsImage: true },
  { preset: 'Outpaint', mode: 'Image Edit', needsImage: true, outpaint: true },
  { preset: 'Upscale', mode: 'Image Edit', needsImage: true },
  {
    preset: 'Image To 3D Model',
    mode: 'Image Edit',
    needsImage: true,
    output: 'model3d',
    heavy: true,
  },
]

test.describe('Image presets', () => {
  for (const { preset, mode, needsImage, output, heavy, outpaint } of IMAGE_PRESETS) {
    // Skipped at describe scope, so a skipped preset never launches the app.
    test.describe(() => {
      if (heavy) skipIfTooHeavy(`"${preset}"`)
      const tag = heavy ? ['@heavy'] : []
      test(`"${preset}" preset generates ${output ?? 'an image'}`, { tag }, async ({ app }) => {
        test.setTimeout(40 * 60_000)
        await app.installAllBackends()
        await app.runComfyPreset({
          mode,
          preset,
          output: output ?? 'image',
          prompt: mode === 'Image Edit' ? EDIT_PROMPT : CREATE_PROMPT,
          needsImage,
          outpaint,
          timeout: MainPage.IMAGE_TIMEOUT,
        })
      })
    })
  }
})
