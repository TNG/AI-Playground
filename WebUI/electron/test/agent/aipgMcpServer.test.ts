import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import {
  startAipgMcpServer,
  type AipgMcpServer,
  type AipgMcpToolResult,
} from '../../agent/hermes/aipgMcpServer'

// Hermes calls AIPG's media tools over MCP; the server must list the turn's Pi tools, run them,
// and hand the full result (details included) back to the turn runner for the media card.

const KEY = 'mcp-key-0123456789abcdef'
const WORKSPACE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aipg-mcp-')))
const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!()
})
afterAll(() => fs.rmSync(WORKSPACE, { recursive: true, force: true }))

function stubTool(result: AipgMcpToolResult, calls: unknown[]): ToolDefinition {
  return {
    name: 'generateImage',
    label: 'Generate image',
    description: 'Generates an image',
    parameters: {
      type: 'object',
      properties: { prompt: { type: 'string' } },
      required: ['prompt'],
    },
    execute: async (_id: string, args: unknown) => {
      calls.push(args)
      return result
    },
  } as unknown as ToolDefinition
}

async function connect(server: AipgMcpServer, key = KEY): Promise<Client> {
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: { headers: { authorization: `Bearer ${key}` } },
    }),
  )
  cleanup.push(() => client.close())
  return client
}

async function start(): Promise<AipgMcpServer> {
  const server = await startAipgMcpServer(KEY)
  cleanup.push(server.close)
  return server
}

describe('AIPG MCP server for Hermes', () => {
  it('refuses a client without the key', async () => {
    const server = await start()
    await expect(connect(server, 'wrong-key-0123456789abc')).rejects.toThrow()
  })

  it('lists no tools outside a turn and the turn tools inside one', async () => {
    const server = await start()
    const client = await connect(server)
    expect((await client.listTools()).tools).toEqual([])

    server.setTurn({
      tools: [stubTool({ content: [] }, [])],
      workspaceDir: WORKSPACE,
      signal: new AbortController().signal,
      onResult: () => {},
    })
    const { tools } = await client.listTools()
    expect(tools.map((tool) => tool.name)).toEqual(['generateImage'])
    expect(tools[0].inputSchema).toMatchObject({ required: ['prompt'] })
  })

  it('runs a tool and reports its full result to the turn', async () => {
    const server = await start()
    const calls: unknown[] = []
    const results: [string, AipgMcpToolResult][] = []
    const full: AipgMcpToolResult = {
      content: [
        { type: 'text', text: 'Saved images/cover.png' },
        { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
      ],
      details: { items: [{ path: 'images/cover.png' }] },
    }
    server.setTurn({
      tools: [stubTool(full, calls)],
      workspaceDir: WORKSPACE,
      signal: new AbortController().signal,
      onResult: (name, result) => results.push([name, result]),
    })
    const client = await connect(server)
    const reply = await client.callTool({ name: 'generateImage', arguments: { prompt: 'a cat' } })

    expect(calls).toEqual([{ prompt: 'a cat' }])
    expect(reply.content).toEqual([
      { type: 'text', text: 'Saved images/cover.png' },
      { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    ])
    expect(results).toEqual([['generateImage', full]])
  })

  it("runs the open Session's tools for the dashboard's chats, and a turn's own while it runs", async () => {
    const server = await start()
    const idleCalls: unknown[] = []
    const turnCalls: unknown[] = []
    server.setIdleTurn({
      tools: [stubTool({ content: [{ type: 'text', text: 'idle' }] }, idleCalls)],
      workspaceDir: WORKSPACE,
      signal: new AbortController().signal,
      onResult: () => {},
    })
    const client = await connect(server)
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['generateImage'])
    await client.callTool({ name: 'generateImage', arguments: { prompt: 'cheese' } })
    expect(idleCalls).toEqual([{ prompt: 'cheese' }])

    server.setTurn({
      tools: [stubTool({ content: [] }, turnCalls)],
      workspaceDir: WORKSPACE,
      signal: new AbortController().signal,
      onResult: () => {},
    })
    await client.callTool({ name: 'generateImage', arguments: { prompt: 'brie' } })
    expect(turnCalls).toEqual([{ prompt: 'brie' }])
    expect(idleCalls).toHaveLength(1)
  })

  it('tells a connected Hermes when the tools change, so one that listed none picks them up', async () => {
    const server = await start()
    const client = await connect(server)
    expect((await client.listTools()).tools).toEqual([])
    let changes = 0
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      changes += 1
    })
    await client.listTools()

    const turn = {
      tools: [stubTool({ content: [] }, [])],
      workspaceDir: WORKSPACE,
      signal: new AbortController().signal,
      onResult: () => {},
    }
    server.setIdleTurn(turn)
    await vi.waitFor(() => expect(changes).toBe(1))
    server.setTurn(turn)
    server.setTurn(null)
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(['generateImage'])
    expect(changes).toBe(1)
  })

  it('links each saved file over http, which a browser opens without the key', async () => {
    fs.mkdirSync(path.join(WORKSPACE, 'images'), { recursive: true })
    fs.writeFileSync(path.join(WORKSPACE, 'images', 'cover.png'), 'png-bytes')
    const server = await start()
    server.setTurn({
      tools: [
        stubTool(
          {
            content: [{ type: 'text', text: '{"savedFiles":["images/cover.png"]}' }],
            details: {
              items: [{ workspacePath: 'images/cover.png' }, { workspacePath: '../outside.png' }],
            },
          },
          [],
        ),
      ],
      workspaceDir: WORKSPACE,
      signal: new AbortController().signal,
      onResult: () => {},
    })
    const client = await connect(server)
    const reply = await client.callTool({ name: 'generateImage', arguments: { prompt: 'a cat' } })

    const content = reply.content as { type: string; text?: string }[]
    expect(content).toHaveLength(2)
    const links = content[1].text!.match(/http:\/\/\S+/g)!
    expect(links).toHaveLength(1)
    expect(links[0]).toMatch(/\/media\/[0-9a-f]{32}\/cover\.png$/)

    const file = await fetch(links[0])
    expect(file.status).toBe(200)
    expect(file.headers.get('content-type')).toBe('image/png')
    expect(await file.text()).toBe('png-bytes')
    expect((await fetch(links[0].replace(/[0-9a-f]{32}/, '0'.repeat(32)))).status).toBe(404)
  })

  it('answers an unknown tool with an error result', async () => {
    const server = await start()
    const client = await connect(server)
    const reply = await client.callTool({ name: 'missing', arguments: {} })
    expect(reply.isError).toBe(true)
  })
})
