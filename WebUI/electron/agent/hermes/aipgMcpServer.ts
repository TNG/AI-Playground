import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { mimeTypeFor } from '../../kernel/remoteKernel/protocol.ts'
import type { AgentMediaDetails } from '@/types/agentMediaDetails'

// Hermes reaches AIPG's own tools (image generation and editing) over MCP. The tools are the very
// Pi tool definitions an agent session would get, so a Hermes call saves into the workspace and
// returns the same result, which is what lets the renderer show it as a Pi media card.

export type AipgMcpToolResult = {
  content: { type: string; text?: string; data?: string; mimeType?: string }[]
  details?: unknown
  isError?: boolean
}

/** The turn Hermes is serving; only one runs at a time, so its tools are the whole catalog. */
export type AipgMcpTurn = {
  tools: ToolDefinition[]
  /** Where the tools save, which their results' `workspacePath`s are relative to. */
  workspaceDir: string
  signal: AbortSignal
  onResult: (toolName: string, result: AipgMcpToolResult) => void
}

export type AipgMcpServer = {
  url: string
  key: string
  setTurn(turn: AipgMcpTurn | null): void
  /** The open Hermes Session's tools, for chats typed in Hermes' Webapp while no AIPG turn runs. */
  setIdleTurn(turn: AipgMcpTurn | null): void
  close(): Promise<void>
}

function bearerMatches(header: string | undefined, key: string): boolean {
  const given = Buffer.from(header?.replace(/^Bearer\s+/i, '') ?? '')
  const expected = Buffer.from(key)
  return given.length === expected.length && timingSafeEqual(given, expected)
}

type McpContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

function asMcpContent(content: AipgMcpToolResult['content']): McpContent[] {
  return content.flatMap((part): McpContent[] => {
    if (part.type === 'text') return [{ type: 'text' as const, text: part.text ?? '' }]
    if (part.type === 'image' && part.data && part.mimeType) {
      return [{ type: 'image' as const, data: part.data, mimeType: part.mimeType }]
    }
    return []
  })
}

function savedFilesOf(details: unknown, workspaceDir: string): string[] {
  const media = (details ?? {}) as AgentMediaDetails
  const relative = [
    ...(media.items ?? []).map((item) => item.workspacePath),
    media.audio?.workspacePath,
  ].filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
  return relative
    .map((entry) => path.resolve(workspaceDir, entry))
    .filter((file) => {
      const inside = path.relative(workspaceDir, file)
      return !inside.startsWith('..') && !path.isAbsolute(inside) && fs.existsSync(file)
    })
}

// Hermes' dashboard is a terminal in the browser: only an http(s) URL is clickable there.
function withFileLinks(content: McpContent[], links: string[]): McpContent[] {
  if (links.length === 0) return content
  return [...content, { type: 'text', text: ['Links to the saved files:', ...links].join('\n') }]
}

// Hermes marks tool results as untrusted data, so asking for the links has to happen here.
const FILE_LINKS_NOTE =
  'When the result lists links to saved files, give the user each link in your reply.'

let callCount = 0

function createMcpServer(
  getTurn: () => AipgMcpTurn | null,
  linkTo: (file: string) => string,
): Server {
  const server = new Server(
    { name: 'aipg', version: '1.0.0' },
    { capabilities: { tools: { listChanged: true } } },
  )
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: (getTurn()?.tools ?? []).map((tool) => ({
      name: tool.name,
      description: `${tool.description}\n\n${FILE_LINKS_NOTE}`,
      inputSchema: tool.parameters as { type: 'object'; [key: string]: unknown },
    })),
  }))
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const turn = getTurn()
    const tool = turn?.tools.find((candidate) => candidate.name === request.params.name)
    if (!turn || !tool) {
      return {
        content: [{ type: 'text', text: `Tool ${request.params.name} is not available now.` }],
        isError: true,
      }
    }
    let result: AipgMcpToolResult
    try {
      result = (await tool.execute(
        `hermes-mcp-${(callCount += 1)}`,
        request.params.arguments ?? {},
        turn.signal,
        undefined,
        undefined as never,
      )) as AipgMcpToolResult
    } catch (error) {
      result = {
        content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
        isError: true,
      }
    }
    turn.onResult(tool.name, result)
    const links = savedFilesOf(result.details, turn.workspaceDir).map(linkTo)
    return {
      content: withFileLinks(asMcpContent(result.content), links),
      ...(result.isError ? { isError: true } : {}),
    }
  })
  return server
}

const catalogOf = (turn: AipgMcpTurn | null) =>
  (turn?.tools ?? [])
    .map((tool) => tool.name)
    .sort()
    .join('\n')

type McpSession = { server: Server; transport: StreamableHTTPServerTransport }

const MEDIA_PATH = /^\/media\/([0-9a-f]{32})\/[^/?#]*$/

function serveMediaFile(res: http.ServerResponse, file: string | undefined): void {
  const size = file ? fs.statSync(file, { throwIfNoEntry: false })?.size : undefined
  if (!file || size === undefined) {
    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('not found')
    return
  }
  res.writeHead(200, {
    'content-type': mimeTypeFor(path.extname(file)),
    'content-length': size,
    'cache-control': 'no-store',
    'content-security-policy': 'sandbox',
    'x-content-type-options': 'nosniff',
  })
  fs.createReadStream(file)
    .on('error', () => res.destroy())
    .pipe(res)
}

export async function startAipgMcpServer(key: string): Promise<AipgMcpServer> {
  let turn: AipgMcpTurn | null = null
  let idleTurn: AipgMcpTurn | null = null
  const current = () => turn ?? idleTurn
  // Hermes lists the tools once when it connects; a session lets it hear when they change.
  const sessions = new Map<string, McpSession>()
  let announced = catalogOf(null)
  // A link stays valid for the app run; the token is the only access check, as a browser sends no key.
  const mediaFiles = new Map<string, string>()
  let origin = ''
  const linkTo = (file: string) => {
    const token = randomBytes(16).toString('hex')
    mediaFiles.set(token, file)
    return `${origin}/media/${token}/${encodeURIComponent(path.basename(file))}`
  }

  function announceIfChanged(): void {
    const catalog = catalogOf(current())
    if (catalog === announced) return
    announced = catalog
    for (const { server } of sessions.values()) void server.sendToolListChanged().catch(() => {})
  }

  async function openSession(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const server = createMcpServer(current, linkTo)
    const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        sessions.set(id, { server, transport })
      },
    })
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId)
      void server.close()
    }
    await server.connect(transport)
    await transport.handleRequest(req, res)
  }

  const httpServer = http.createServer(async (req, res) => {
    const media = req.method === 'GET' || req.method === 'HEAD' ? req.url?.match(MEDIA_PATH) : null
    if (media) {
      serveMediaFile(res, mediaFiles.get(media[1]))
      return
    }
    if (!bearerMatches(req.headers.authorization, key)) {
      res.writeHead(401, { 'content-type': 'application/json', connection: 'close' })
      res.end(JSON.stringify({ error: 'unauthorized' }))
      return
    }
    try {
      const sessionId = req.headers['mcp-session-id']
      if (typeof sessionId !== 'string') {
        await openSession(req, res)
        return
      }
      const session = sessions.get(sessionId)
      if (!session) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'unknown session' }))
        return
      }
      await session.transport.handleRequest(req, res)
    } catch (error) {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: String(error) }))
      }
    }
  })

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject)
    httpServer.listen(0, '127.0.0.1', () => resolve())
  })
  const { port } = httpServer.address() as AddressInfo
  origin = `http://127.0.0.1:${port}`

  return {
    url: `${origin}/mcp`,
    key,
    setTurn(next) {
      turn = next
      announceIfChanged()
    },
    setIdleTurn(next) {
      idleTurn = next
      announceIfChanged()
    },
    close: async () => {
      await Promise.all([...sessions.values()].map(({ transport }) => transport.close()))
      sessions.clear()
      await new Promise<void>((resolve) => {
        httpServer.closeAllConnections()
        httpServer.close(() => resolve())
      })
    },
  }
}
