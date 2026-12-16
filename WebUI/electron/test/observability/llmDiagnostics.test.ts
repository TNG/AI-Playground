import { describe, expect, it } from 'vitest'
import { llamaServerDiagnosticsEnv } from '../../observability/llmDiagnostics.ts'

describe('llamaServerDiagnosticsEnv', () => {
  it('turns on llama-server slot debugging only in a diagnostics run', () => {
    expect(llamaServerDiagnosticsEnv({ AIPG_LLM_DIAGNOSTICS: '1' })).toEqual({
      LLAMA_SERVER_SLOTS_DEBUG: '1',
      LLAMA_SERVER_SLOTS_N_DIFF: '32',
    })
    expect(llamaServerDiagnosticsEnv({})).toEqual({})
  })
})
