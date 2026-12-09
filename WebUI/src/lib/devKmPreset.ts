import type { ChatPreset } from '@/lib/presetSchemas'

export const DEV_KM_PRESET_NAME = 'aiDAPTIV (test)'

/**
 * aiDAPTIV's Phison KM retrieval on the standard llama.cpp build and a small model, so the
 * document warmup and its KV-cache reuse can be checked on a machine with no Phison SSD.
 */
export const devKmPreset: ChatPreset = {
  type: 'chat',
  category: 'chat',
  name: DEV_KM_PRESET_NAME,
  description:
    'Developer test preset: Phison KM retrieval on standard Llama.cpp, without a Phison SSD.',
  tags: ['Phison', 'test'],
  displayPriority: 0,
  backends: ['llamaCPP'],
  agentPreset: true,
  agentOwnsPrompt: true,
  agentWorkspace: 'pick',
  supportsPhisonKmRag: true,
  defaultRagMode: 'phisonKm',
  enableRAG: true,
  preferredModels: { llamaCPP: 'unsloth/Qwen3.5-4B-GGUF/Qwen3.5-4B-Q4_K_M.gguf' },
  systemPrompt: 'You are a helpful AI assistant.',
  contextSize: 8192,
  requiredModels: [],
  settings: [],
}
