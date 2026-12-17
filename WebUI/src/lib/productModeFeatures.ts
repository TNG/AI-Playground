/**
 * Which renderer agent surfaces a product mode offers. The reduced modes
 * (Essentials, Studio) ship Game Agent and Quick Coder only; the full modes
 * (Agent Box, NVIDIA) also offer Agent Maker (the Agent Library), Overviews
 * and the Hermes harness. null (mode not chosen yet) keeps everything, so a
 * half-hydrated boot never flickers features away.
 */
const REDUCED_AGENT_MODES: readonly ProductMode[] = ['essentials', 'studio']

function isReduced(mode: ProductMode | null): boolean {
  return mode !== null && (REDUCED_AGENT_MODES as readonly string[]).includes(mode)
}

/** Whether the Agent Library (Agent Maker) can be opened at all. */
export function agentMakerAvailable(mode: ProductMode | null): boolean {
  return !isReduced(mode)
}

/** Whether a Session can be Included in Overviews (the Overview feature). */
export function overviewsAvailable(mode: ProductMode | null): boolean {
  return !isReduced(mode)
}

/** Whether the Hermes Agent harness can be picked for a session. */
export function hermesHarnessAvailable(mode: ProductMode | null): boolean {
  return !isReduced(mode)
}
