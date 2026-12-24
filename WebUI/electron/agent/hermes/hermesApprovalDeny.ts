export type HermesRunFetch = (route: string, init?: RequestInit) => Promise<Response>

async function executionGeneration(
  fetchRun: HermesRunFetch,
  runId: string,
): Promise<number | undefined> {
  try {
    const response = await fetchRun(`/v1/runs/${runId}`)
    if (!response.ok) return undefined
    const generation = ((await response.json()) as { execution_generation?: unknown })
      .execution_generation
    return Number.isInteger(generation) ? (generation as number) : undefined
  } catch {
    return undefined
  }
}

/**
 * Denies a pending approval of a Hermes run; resolves with why Hermes refused, or undefined.
 * A run on Hermes' session authority accepts only `{request_id, execution_generation, choice}`,
 * and its approval event carries no generation, so it is read from the run's status first.
 */
export async function denyHermesApproval(
  fetchRun: HermesRunFetch,
  runId: string,
  requestId: unknown,
): Promise<string | undefined> {
  const generation = await executionGeneration(fetchRun, runId)
  const body = {
    choice: 'deny',
    request_id: requestId,
    ...(generation === undefined ? {} : { execution_generation: generation }),
  }
  try {
    const response = await fetchRun(`/v1/runs/${runId}/approval`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
    if (response.ok) return undefined
    return `HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`
  } catch (error) {
    return String(error)
  }
}
