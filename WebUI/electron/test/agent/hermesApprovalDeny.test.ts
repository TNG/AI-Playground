import { describe, expect, it } from 'vitest'
import { denyHermesApproval, type HermesRunFetch } from '../../agent/hermes/hermesApprovalDeny'

type Call = { route: string; method: string; body?: unknown }

function hermes(status: Response | (() => never), answer: Response = new Response('{}')) {
  const calls: Call[] = []
  const fetchRun: HermesRunFetch = async (route, init) => {
    const method = init?.method ?? 'GET'
    calls.push({ route, method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) })
    if (method === 'GET') return typeof status === 'function' ? status() : status
    return answer
  }
  return { calls, fetchRun }
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })

describe('denying a Hermes approval', () => {
  it("sends the run's execution generation, which Hermes' session authority requires", async () => {
    const { calls, fetchRun } = hermes(
      json({ status: 'waiting_for_approval', execution_generation: 3 }),
    )
    expect(await denyHermesApproval(fetchRun, 'run_1', 'prompt-9')).toBeUndefined()
    expect(calls.at(-1)).toEqual({
      route: '/v1/runs/run_1/approval',
      method: 'POST',
      body: { choice: 'deny', request_id: 'prompt-9', execution_generation: 3 },
    })
  })

  it('still denies a run whose status has no generation', async () => {
    for (const status of [json({ status: 'waiting_for_approval' }), json({}, 404)]) {
      const { calls, fetchRun } = hermes(status)
      await denyHermesApproval(fetchRun, 'run_1', 'r1')
      expect(calls.at(-1)?.body).toEqual({ choice: 'deny', request_id: 'r1' })
    }
  })

  it('still denies when the status cannot be read', async () => {
    const { calls, fetchRun } = hermes(() => {
      throw new Error('connection reset')
    })
    await denyHermesApproval(fetchRun, 'run_1', 'r1')
    expect(calls.at(-1)?.method).toBe('POST')
  })

  it('says why Hermes refused the deny', async () => {
    const refusal = json({ error: { code: 'invalid_params' } }, 400)
    const { fetchRun } = hermes(json({ execution_generation: 1 }), refusal)
    expect(await denyHermesApproval(fetchRun, 'run_1', 'r1')).toMatch(/^HTTP 400: .*invalid_params/)
  })
})
