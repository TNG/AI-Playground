export const LLM_DIAGNOSTICS_ENV = 'AIPG_LLM_DIAGNOSTICS'
/** Beside the app log: one JSON per Hermes completion in a diagnostics run. */
export const LLM_REQUEST_DUMP_DIR = 'llm-requests'
export const HERMES_BACKGROUND_REVIEW_ENV = 'AIPG_HERMES_BACKGROUND_REVIEW'

type Env = Record<string, string | undefined>

/** Verbose llama-server logging and full request dumps, for one investigation run. */
export function llmDiagnosticsEnabled(env: Env = process.env): boolean {
  return env[LLM_DIAGNOSTICS_ENV] === '1'
}

/** `off` turns Hermes' post-turn background review off, to A/B its effect on the prompt cache. */
export function hermesBackgroundReviewDisabled(env: Env = process.env): boolean {
  return env[HERMES_BACKGROUND_REVIEW_ENV]?.toLowerCase() === 'off'
}
