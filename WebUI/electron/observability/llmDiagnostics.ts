export const LLM_DIAGNOSTICS_ENV = 'AIPG_LLM_DIAGNOSTICS'
/** Beside the app log: one JSON per Hermes completion in a diagnostics run. */
export const LLM_REQUEST_DUMP_DIR = 'llm-requests'
export const HERMES_BACKGROUND_REVIEW_ENV = 'AIPG_HERMES_BACKGROUND_REVIEW'

type Env = Record<string, string | undefined>

/** Verbose llama-server logging and full request dumps, for one investigation run. */
export function llmDiagnosticsEnabled(env: Env = process.env): boolean {
  return env[LLM_DIAGNOSTICS_ENV] === '1'
}

/**
 * Makes llama-server keep each slot's raw generation for `/slots` and log the tokens on both sides
 * of a prompt-cache mismatch; without it `/slots` leaves the text out.
 */
export function llamaServerDiagnosticsEnv(env: Env = process.env): Record<string, string> {
  return llmDiagnosticsEnabled(env)
    ? { LLAMA_SERVER_SLOTS_DEBUG: '1', LLAMA_SERVER_SLOTS_N_DIFF: '32' }
    : {}
}

/** `off` turns Hermes' post-turn background review off, to A/B its effect on the prompt cache. */
export function hermesBackgroundReviewDisabled(env: Env = process.env): boolean {
  return env[HERMES_BACKGROUND_REVIEW_ENV]?.toLowerCase() === 'off'
}
