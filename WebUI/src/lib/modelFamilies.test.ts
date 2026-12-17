import { describe, expect, it } from 'vitest'
import { groupModelFamilies } from './modelFamilies'

const llama = (name: string) => ({ name, type: 'llamaCPP' })

describe('groupModelFamilies', () => {
  const qwen4 = [
    llama('unsloth/Qwen4-35B-A3B-GGUF/UD-Q3_K_XL/Qwen4-35B-A3B-UD-Q3_K_XL-00001-of-00002.gguf'),
    llama('unsloth/Qwen4-35B-A3B-GGUF/UD-Q4_K_XL/Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf'),
    llama('unsloth/Qwen4-35B-A3B-GGUF/UD-Q5_K_M/Qwen4-35B-A3B-UD-Q5_K_M-00001-of-00002.gguf'),
  ]

  it('puts every quant of a model on one row, in catalog order', () => {
    const [family] = groupModelFamilies(qwen4)
    expect(family.family).toBe('Qwen4-35B-A3B')
    expect(family.quants.map((q) => q.quant)).toEqual(['UD-Q3_K_XL', 'UD-Q4_K_XL', 'UD-Q5_K_M'])
  })

  it('defaults to the Q4 quant, unless one of the family is selected', () => {
    expect(groupModelFamilies(qwen4)[0].defaultEntry).toBe(qwen4[1])
    expect(groupModelFamilies(qwen4, qwen4[2].name)[0].defaultEntry).toBe(qwen4[2])
  })

  it('falls back to the first quant when there is no Q4', () => {
    const only = [llama('a/gpt-oss-20b-GGUF/gpt-oss-20b-Q8_0.gguf')]
    expect(groupModelFamilies(only)[0].defaultEntry).toBe(only[0])
  })

  it('joins the same model from two repos and keeps backends apart', () => {
    const families = groupModelFamilies([
      llama('unsloth/gpt-oss-20b-GGUF/gpt-oss-20b-Q8_0.gguf'),
      { name: 'OpenVINO/gpt-oss-20b-int4-ov', type: 'openVINO' },
      llama('ggml-org/gpt-oss-20b-GGUF/gpt-oss-20b-MXFP4.gguf'),
    ])
    expect(families.map((f) => [f.key, f.quants.map((q) => q.quant)])).toEqual([
      ['llamaCPP:gpt-oss-20b', ['Q8_0', 'MXFP4']],
      ['openVINO:gpt-oss-20b', ['int4']],
    ])
  })

  it('names the repo on chips whose quant appears twice in a family', () => {
    const [family] = groupModelFamilies([
      llama('unsloth/Qwen3.6-35B-A3B-MTP-GGUF/Qwen3.6-35B-A3B-UD-Q5_K_M.gguf'),
      llama('unsloth/Qwen3.6-35B-A3B-MTP-GGUF/Qwen3.6-35B-A3B-UD-Q3_K_XL.gguf'),
      llama('unsloth---Qwen3.6-35B-A3B-GGUF/Qwen3.6-35B-A3B-UD-Q5_K_M.gguf'),
    ])
    expect(family.quants.map((q) => q.chip)).toEqual([
      'UD-Q5_K_M · Qwen3.6-35B-A3B-MTP-GGUF',
      'UD-Q3_K_XL',
      'UD-Q5_K_M · Qwen3.6-35B-A3B-GGUF',
    ])
  })

  it('only offers the quants it was given', () => {
    expect(groupModelFamilies(qwen4.slice(2))[0].quants).toHaveLength(1)
  })

  it('groups by the catalog override when one is set', () => {
    const [family] = groupModelFamilies([
      { ...llama('a/b/odd-one.gguf'), displayName: 'Nice', quant: 'Q4_K_M' },
      { ...llama('a/b/odd-two.gguf'), displayName: 'Nice', quant: 'Q8_0' },
    ])
    expect(family.quants.map((q) => q.quant)).toEqual(['Q4_K_M', 'Q8_0'])
  })
})
