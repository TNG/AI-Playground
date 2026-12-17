export type ModelName = { family: string; quant?: string; label: string }

export type ModelNameOverrides = { displayName?: string; quant?: string }

const EXTENSION = /\.(gguf|bin|safetensors)$/i
const SHARD = /-\d{5}-of-\d{5}$/
const OPENVINO_SUFFIX = /-ov$/i
// A quant only counts after a `-` or `.`, so `t5xxl_fp16` keeps its whole name.
const QUANT = /[-.]((?:UD-)?(?:I?Q\d\w*|MXFP4|BF16|F16|F32)|int4(?:-cw)?|int8|fp16)$/i

/** `owner/repo/sub/file.gguf` or its on-disk `owner---repo/...` form, as a person reads it. */
export function modelName(name: string, overrides: ModelNameOverrides = {}): ModelName {
  const file = name.replace(/\\/g, '/').replace(/---/g, '/').split('/').at(-1) || name
  const stem = file.replace(EXTENSION, '').replace(SHARD, '').replace(OPENVINO_SUFFIX, '')
  const match = QUANT.exec(stem)
  const family = overrides.displayName ?? (match ? stem.slice(0, match.index) : stem)
  const quant = overrides.quant ?? match?.[1]
  return { family, quant, label: quant ? `${family} · ${quant}` : family }
}
