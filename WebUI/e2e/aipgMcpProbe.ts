import fs from 'node:fs'
import path from 'node:path'
import { type ElectronApplication, expect } from '@playwright/test'
import { parse as parseYaml } from 'yaml'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'

// An MCP client on AIPG's `aipg` server (aipgMcpServer.ts), connected the way Hermes' dashboard
// connects: what it lists between AIPG turns is what a dashboard chat is built with.

export type AipgMcpProbe = {
  toolNames(): Promise<string[]>
  /** tools/list_changed notifications received since connecting. */
  readonly listChanges: number
  close(): Promise<void>
}

type AipgServerEntry = { url?: string; headers?: { Authorization?: string } }

/** Connect with the URL and key AIPG wrote into the test userData's Hermes `config.yaml`. */
export async function connectAipgMcp(electronApp: ElectronApplication): Promise<AipgMcpProbe> {
  const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const configFile = path.join(userData, 'hermes', 'config.yaml')
  const config = parseYaml(fs.readFileSync(configFile, 'utf-8')) as {
    mcp_servers?: { aipg?: AipgServerEntry }
  }
  const server = config.mcp_servers?.aipg
  expect(server?.url, 'Hermes config.yaml should declare the aipg MCP server').toBeTruthy()

  const client = new Client({ name: 'aipg-e2e-probe', version: '1.0.0' })
  let listChanges = 0
  client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
    listChanges += 1
  })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(server!.url!), {
      requestInit: { headers: { Authorization: server!.headers?.Authorization ?? '' } },
    }),
  )
  return {
    toolNames: async () => (await client.listTools()).tools.map((tool) => tool.name).sort(),
    get listChanges() {
      return listChanges
    },
    close: () => client.close(),
  }
}
