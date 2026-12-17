import path from 'node:path'

/** A ComfyUI model folder: its subfolders under the default root, and the model_config keys it reads. */
type ComfyFolder = { name: string; defaults: string[]; configKeys: string[] }

const COMFY_FOLDERS: ComfyFolder[] = [
  { name: 'checkpoints', defaults: ['checkpoints'], configKeys: ['checkpoints'] },
  { name: 'loras', defaults: ['loras', 'lora'], configKeys: ['loras', 'lora'] },
  { name: 'vae', defaults: ['vae'], configKeys: ['vae'] },
  { name: 'text_encoders', defaults: ['text_encoders', 'clip'], configKeys: ['clip'] },
  { name: 'clip_vision', defaults: ['clip_vision'], configKeys: ['clip_vision'] },
  {
    name: 'geometry_estimation',
    defaults: ['geometry_estimation'],
    configKeys: ['geometry_estimation'],
  },
  {
    name: 'background_removal',
    defaults: ['background_removal'],
    configKeys: ['background_removal'],
  },
  { name: 'style_models', defaults: ['style_models'], configKeys: [] },
  { name: 'embeddings', defaults: ['embeddings'], configKeys: [] },
  { name: 'diffusers', defaults: ['diffusers'], configKeys: [] },
  { name: 'vae_approx', defaults: ['vae_approx'], configKeys: [] },
  { name: 'controlnet', defaults: ['controlnet', 't2i_adapter'], configKeys: ['controlNet'] },
  { name: 'gligen', defaults: ['gligen'], configKeys: [] },
  {
    name: 'upscale_models',
    defaults: ['upscale_models', 'latent_upscale_models'],
    configKeys: ['upscale'],
  },
  { name: 'hypernetworks', defaults: ['hypernetworks'], configKeys: [] },
  { name: 'photomaker', defaults: ['photomaker'], configKeys: [] },
  { name: 'classifiers', defaults: ['classifiers'], configKeys: [] },
  { name: 'model_patches', defaults: ['model_patches'], configKeys: [] },
  { name: 'audio_encoders', defaults: ['audio_encoders'], configKeys: [] },
  {
    name: 'diffusion_models',
    defaults: ['diffusion_models', 'unet'],
    configKeys: ['diffusion_models', 'unet'],
  },
  { name: 'insightface', defaults: ['insightface'], configKeys: ['faceswap'] },
  { name: 'facerestore_models', defaults: ['facerestore_models'], configKeys: ['facerestore'] },
  { name: 'nsfw_detector', defaults: ['nsfw_detector'], configKeys: ['nsfwdetector'] },
  { name: 'inpaint', defaults: ['inpaint'], configKeys: ['inpaint'] },
]

const forYaml = (dir: string) => path.resolve(dir).replace(/\\/g, '/')

/**
 * ComfyUI's extra_model_paths.yaml: each folder searches the directories model_config points
 * the downloads at first, then the default root, so models already there keep loading.
 */
export function comfyUiExtraModelPathsYaml(
  modelPaths: Record<string, string>,
  defaultRoot: string,
): string {
  const lines = ['aipg:']
  for (const folder of COMFY_FOLDERS) {
    const configured = folder.configKeys.flatMap((key) => modelPaths[key] || [])
    const defaults = folder.defaults.map((sub) => path.join(defaultRoot, sub))
    const dirs = [...new Set([...configured, ...defaults].map(forYaml))]
    lines.push(`  ${folder.name}: |`, ...dirs.map((dir) => `    ${dir}`))
  }
  return `${lines.join('\n')}\n`
}
