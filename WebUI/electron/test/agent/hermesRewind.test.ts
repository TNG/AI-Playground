import { execFileSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import * as filesystem from 'fs-extra'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { rewindHermesSession } from '../../agent/hermes/hermesRewind.ts'

// The script runs against stand-ins for Hermes' modules: discovery answers from FAKE_STATES in
// turn, and the gateway holds one prompt at row 5.
const FAKE_MODULES: Record<string, string> = {
  'hermes_constants.py': `
from pathlib import Path
def get_hermes_home():
    return Path(".")
`,
  'hermes_cli/__init__.py': '',
  'hermes_cli/gateway_runtime.py': `
import os
from dataclasses import dataclass
@dataclass
class GatewayDiscovery:
    state: str
    endpoint: object = None
    reason_code: object = None
def discover_gateway_endpoint(home):
    states = os.environ["FAKE_STATES"].split(",")
    seen = int(open("seen").read()) if os.path.exists("seen") else 0
    open("seen", "w").write(str(seen + 1))
    state = states[min(seen, len(states) - 1)]
    return GatewayDiscovery(state, "endpoint" if state == "ready" else None)
`,
  'hermes_cli/gateway_client.py': `
from contextlib import asynccontextmanager
class Client:
    async def rpc(self, method, **params):
        if method == "session.resume":
            return {"revision": 1, "execution_generation": 1, "messages": [
                {"role": "user", "row_id": 5, "display_metadata": {"submission_id": "s"}}]}
        return {"rewound_count": 3}
@asynccontextmanager
async def connect_gateway(endpoint):
    yield Client()
`,
  'session_rules/__init__.py': '',
  'session_rules/turns.py': `
def user_originated_turn_view(message):
    return None
`,
}

function findPython(): string | undefined {
  for (const name of ['python3', 'python']) {
    try {
      return execFileSync(name, ['-c', 'import sys; print(sys.executable)']).toString().trim()
    } catch {
      // Try the next name.
    }
  }
  return undefined
}

const python = findPython()

describe.skipIf(!python)('the Hermes rewind script', () => {
  let dir: string
  const rewind = (states: string) =>
    rewindHermesSession(
      { bin: python!, env: { ...process.env, PYTHONPATH: dir, FAKE_STATES: states }, cwd: dir },
      'aipg-agent-1',
      5,
    )

  beforeEach(async () => {
    dir = await filesystem.mkdtemp(path.join(os.tmpdir(), 'hermes-rewind-'))
    for (const [name, source] of Object.entries(FAKE_MODULES)) {
      await filesystem.outputFile(path.join(dir, name), source)
    }
  })
  afterEach(async () => {
    await filesystem.remove(dir)
  })

  it('waits for a gateway that is still starting, as after an app restart', async () => {
    await expect(rewind('starting,draining,ready')).resolves.toEqual({ rewound: 3 })
  })

  it('names the state of a gateway it cannot use', async () => {
    await expect(rewind('absent')).rejects.toThrow(
      'Hermes could not rewind the session: the Hermes gateway is not ready (absent)',
    )
  })
})
