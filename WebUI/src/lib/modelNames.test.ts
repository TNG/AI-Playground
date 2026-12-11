import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { modelName } from './modelNames'

describe('modelName', () => {
  it('drops the shard suffix and extension of a split GGUF', () => {
    expect(
      modelName(
        'unsloth/Qwen4-35B-A3B-GGUF/UD-Q4_K_XL/Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf',
      ),
    ).toEqual({ family: 'Qwen4-35B-A3B', quant: 'UD-Q4_K_XL', label: 'Qwen4-35B-A3B · UD-Q4_K_XL' })
  })

  it('splits the OpenVINO precision off and drops the -ov suffix', () => {
    expect(modelName('OpenVINO/Qwen3-8B-int4-cw-ov').label).toBe('Qwen3-8B · int4-cw')
    expect(modelName('OpenVINO/Qwen3.5-9B-int4-ov').label).toBe('Qwen3.5-9B · int4')
  })

  it('reads lowercase quants and the on-disk spelling', () => {
    expect(modelName('HuggingFaceTB---smollm2\\smollm2-1.7b-instruct-q4_k_m.gguf').label).toBe(
      'smollm2-1.7b-instruct · q4_k_m',
    )
  })

  it('keeps a name with no recognisable quant whole', () => {
    expect(modelName('comfy/models/t5xxl_fp16.safetensors')).toEqual({
      family: 't5xxl_fp16',
      quant: undefined,
      label: 't5xxl_fp16',
    })
    expect(modelName('single').label).toBe('single')
  })

  it('lets catalog overrides win', () => {
    expect(
      modelName('org/repo/odd-name.gguf', { displayName: 'Nice Model', quant: 'Q4_K_M' }).label,
    ).toBe('Nice Model · Q4_K_M')
  })

  it('gives every catalog LLM a clean label with a quant', () => {
    const catalog = JSON.parse(
      readFileSync(path.resolve(__dirname, '../../external/models.json'), 'utf-8'),
    ) as { name: string; type: string }[]
    const llms = catalog.filter((m) => m.type === 'llamaCPP' || m.type === 'openVINO')
    expect(llms).not.toHaveLength(0)
    for (const { name } of llms) {
      const { label, quant } = modelName(name)
      expect(label, name).not.toMatch(/\.gguf|-of-|-ov$/)
      expect(quant, name).toBeTruthy()
    }
  })
})
