import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import getPort, { portNumbers } from 'get-port'
import type { WebContents } from 'electron'
import type { KernelEvent } from '@/types/kernelEvents'
import type { ProtectedJsonFile } from '../../../persist/remoteKernelSecrets'
import {
  recordInvokeHandler,
  recordSendHandler,
  resetRemoteDispatchForTest,
} from '../../../kernel/remoteKernel/dispatch'
import { startRemoteKernelHost, type RemoteKernelHost } from '../../../kernel/remoteKernel/host'
import {
  pairWithHost,
  startRemoteKernelClient,
  type PairedTarget,
  type RemoteKernelClient,
} from '../../../kernel/remoteKernel/client'
import {
  PAIRING_ATTEMPTS,
  PAIRING_WINDOW_MS,
  createDeviceRegistry,
  createPairing,
  type DeviceRegistry,
  type PairedDevice,
  type Pairing,
} from '../../../kernel/remoteKernel/pairing'
import {
  createTlsIdentity,
  type StoredIdentity,
  type TlsIdentity,
} from '../../../kernel/remoteKernel/tlsIdentity'
import { deliverPush, resetRendererSinksForTest } from '../../../kernel/rendererSinks'
import { createRemoteKernel, startupProblem } from '../../../kernel/remoteKernel/remoteKernel'
import { LocalSettingsSchema } from '../../../kernel/localSettings'
import type { LanDiscovery } from '../../../adapters/lanDiscovery'

function memoryFile<T>(initial: T | null = null): ProtectedJsonFile<T> {
  let value = initial
  return {
    read: () => value,
    write: (next) => {
      value = next
    },
    remove: () => {
      value = null
    },
  }
}

let identity: TlsIdentity
let otherIdentity: TlsIdentity
let host: RemoteKernelHost
let devices: DeviceRegistry
let pairing: Pairing
let clock = Date.now()
let client: RemoteKernelClient | null = null
let upstream: http.Server | null = null
let mediaFile: string
const taps = new Set<(event: KernelEvent) => void>()
const relayed: KernelEvent[] = []
const pushes: { channel: string; payload: unknown }[] = []
const rehydrate = vi.fn()
const servicePorts = new Set<number>()

function emitKernelEvent(seq: number): void {
  for (const tap of taps) tap({ type: 'activity', seq, scope: { kind: 'global' } } as never)
}

async function startHost(
  tls: TlsIdentity,
  port = 0,
  options: Partial<Parameters<typeof startRemoteKernelHost>[0]> = {},
): Promise<RemoteKernelHost> {
  return startRemoteKernelHost({
    port,
    tls,
    devices,
    pairing,
    hostname: 'workstation-1',
    sender: () => ({ id: 'window' }),
    resolveMediaPath: (url) => (url === 'aipg-media://media/a.png' ? mediaFile : null),
    isServicePort: (port) => servicePorts.has(port),
    onKernelEvent: (tap) => {
      taps.add(tap)
      return () => taps.delete(tap)
    },
    log: () => {},
    ...options,
  })
}

async function pair(code?: string): Promise<PairedTarget> {
  const window = code ? null : await pairing.open()
  return pairWithHost({
    host: '127.0.0.1',
    port: host.port,
    code: code ?? window!.code,
    deviceName: 'laptop',
  })
}

async function connectClient(
  target: PairedTarget,
  options: { streamIdleMs?: number; rpcIdleMs?: number } = {},
): Promise<RemoteKernelClient> {
  client = await startRemoteKernelClient({
    target,
    relayKernelEvent: (event) => relayed.push(event),
    deliverPush: (channel, payload) => pushes.push({ channel, payload }),
    rehydrate,
    log: () => {},
    ...options,
  })
  return client
}

/** A TCP relay whose open connections can go silent, like a Wi-Fi drop: no FIN, no RST. */
async function startRelay(targetPort: number) {
  const links: { a: net.Socket; b: net.Socket; frozen: boolean }[] = []
  let freezeNew = false
  const server = net.createServer((a) => {
    const link = { a, b: net.connect(targetPort, '127.0.0.1'), frozen: freezeNew }
    links.push(link)
    a.on('data', (data) => !link.frozen && link.b.write(data))
    link.b.on('data', (data) => !link.frozen && a.write(data))
    a.on('error', () => {})
    link.b.on('error', () => {})
    a.on('close', () => link.b.destroy())
    link.b.on('close', () => a.destroy())
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: (server.address() as net.AddressInfo).port,
    freezeOpenLinks: () => links.forEach((link) => (link.frozen = true)),
    freezeAll: () => {
      freezeNew = true
      links.forEach((link) => (link.frozen = true))
    },
    stopReadingFromHost: () => links.forEach((link) => link.b.pause()),
    connections: () => links.length,
    close: () => {
      links.forEach((link) => (link.a.destroy(), link.b.destroy()))
      server.close()
    },
  }
}

let relayToClose: { close: () => void } | null = null

function wrongCode(right: string): string {
  return right === '0000' ? '0001' : '0000'
}

beforeAll(async () => {
  identity = await createTlsIdentity(memoryFile<StoredIdentity>(), 'test host').current()
  otherIdentity = await createTlsIdentity(memoryFile<StoredIdentity>(), 'impostor').current()
})

beforeEach(async () => {
  resetRemoteDispatchForTest()
  resetRendererSinksForTest()
  relayed.length = 0
  pushes.length = 0
  rehydrate.mockClear()
  servicePorts.clear()
  clock = Date.now()
  mediaFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aipg-remote-')), 'a.png')
  fs.writeFileSync(mediaFile, Buffer.from([10, 11, 12, 13, 14]))
  devices = createDeviceRegistry(memoryFile<PairedDevice[]>())
  pairing = createPairing({
    devices,
    fingerprint: async () => identity.fingerprint,
    onChange: () => {},
    now: () => clock,
  })
  host = await startHost(identity)
})

afterEach(async () => {
  client?.close()
  client = null
  relayToClose?.close()
  relayToClose = null
  upstream?.close()
  upstream = null
  pairing.close()
  await host.close()
  taps.clear()
})

describe('remote kernel pairing', () => {
  it('pairs with the code the workstation shows and pins its certificate', async () => {
    const target = await pair()
    expect(target.fingerprint).toBe(identity.fingerprint)
    expect(target.hostname).toBe('workstation-1')
    expect(devices.list().map((device) => device.name)).toEqual(['laptop'])
    expect(devices.authenticate(target.token)?.id).toBe(target.deviceId)
    expect(pairing.isOpen()).toBe(false)
  })

  it('refuses a wrong code and closes after the last attempt', async () => {
    const { code } = await pairing.open()
    for (let attempt = 0; attempt < PAIRING_ATTEMPTS; attempt++) {
      await expect(pair(wrongCode(code))).rejects.toThrow('did not match')
    }
    await expect(pair(code)).rejects.toThrow('No pairing attempts left')
    expect(devices.list()).toEqual([])
  })

  it('refuses pairing outside an open window, and once the window has expired', async () => {
    await expect(pair('1234')).rejects.toThrow('No pairing window is open')
    const { code } = await pairing.open()
    clock += PAIRING_WINDOW_MS + 1
    await expect(pair(code)).rejects.toThrow('No pairing window is open')
  })

  it('rejects a workstation whose certificate changed after pairing', async () => {
    const target = await pair()
    const port = host.port
    await host.close()
    host = await startHost(otherIdentity, port)
    recordInvokeHandler('getServices', (() => []) as never)
    const remote = await connectClient(target)
    await expect(remote.forwarder.invoke('getServices', [])).rejects.toThrow(
      'does not match the paired one',
    )
  })

  it('cuts off a revoked device', async () => {
    recordInvokeHandler('getServices', (() => []) as never)
    const target = await pair()
    const remote = await connectClient(target)
    await vi.waitFor(() => expect(remote.status().connection).toBe('connected'))
    devices.revoke(target.deviceId)
    host.disconnectDevice(target.deviceId)
    await vi.waitFor(() => expect(remote.status().connection).toBe('disconnected'))
    await expect(remote.forwarder.invoke('getServices', [])).rejects.toThrow('Unauthorized')
    await vi.waitFor(
      () => expect(remote.status().lastError).toBe('This device is no longer paired'),
      { timeout: 5000 },
    )
  })

  it('cuts the RPCs a revoked device has in flight, not just its stream', async () => {
    let release = () => {}
    const started = vi.fn()
    recordInvokeHandler(
      'getServices',
      (() =>
        new Promise((resolve) => {
          started()
          release = () => resolve(['secret-result'])
        })) as never,
    )
    const target = await pair()
    const remote = await connectClient(target)
    await vi.waitFor(() => expect(remote.status().connection).toBe('connected'))
    const pending = remote.forwarder.invoke('getServices', [])
    await vi.waitFor(() => expect(started).toHaveBeenCalled())
    devices.revoke(target.deviceId)
    host.disconnectDevice(target.deviceId)
    release()
    await expect(pending).rejects.toThrow()
  })
})

function helloStatus(token: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: '127.0.0.1',
        port: host.port,
        path: '/aipg/remote/v1/hello',
        headers: { 'x-aipg-remote-token': token },
        rejectUnauthorized: false,
        agent: false,
      },
      (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      },
    )
    req.on('error', reject)
    req.end()
  })
}

function serviceProxyStatus(token: string, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: '127.0.0.1',
        port: host.port,
        path: `/aipg/remote/v1/svc/${port}/`,
        headers: { 'x-aipg-remote-token': token },
        rejectUnauthorized: false,
        agent: false,
      },
      (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      },
    )
    req.on('error', reject)
    req.end()
  })
}

function tunnelStatus(port: string, route: string, hostName?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: Number(port),
        path: route,
        agent: false,
        headers: hostName ? { host: `${hostName}:${port}` } : {},
      },
      (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      },
    )
    req.on('error', reject)
    req.end()
  })
}

describe('remote kernel startup and rate limiting', () => {
  it('does not lock out a client whose stale token arrives as a burst', async () => {
    const statuses = await Promise.all(Array.from({ length: 25 }, () => helloStatus('stale')))
    expect(new Set(statuses)).toEqual(new Set([401]))
    const guesses = []
    for (let i = 0; i < 12; i++) guesses.push(await helloStatus(`guess-${i}`))
    expect(guesses.at(-1)).toBe(429)
  })

  it('tells a revoked client at startup instead of forwarding into refusals', async () => {
    const target = await pair()
    expect(await startupProblem(target, 1)).toBeNull()
    devices.revoke(target.deviceId)
    expect(await startupProblem(target, 1)).toBe('This device is no longer paired')
  })

  it('keeps retrying a workstation that is not up yet, then reports why', async () => {
    const target = await pair()
    const port = host.port
    await host.close()
    const problem = startupProblem({ ...target, port }, 1)
    await expect(problem).resolves.toMatch(/ECONNREFUSED|connect/)
    host = await startHost(identity, port)
  })
})

describe('remote kernel host + client over pinned TLS', () => {
  it('runs a remote-routed invoke through the recorded handler, bytes and all', async () => {
    const seen: unknown[] = []
    recordInvokeHandler('agentMode:importAttachment', ((
      event: { sender: unknown },
      dir: string,
      name: string,
      bytes: Uint8Array,
    ) => {
      seen.push(event.sender)
      return { success: true, path: `${dir}/${name}`, size: bytes.length }
    }) as never)
    const { forwarder } = await connectClient(await pair())
    const result = await forwarder.invoke('agentMode:importAttachment', [
      '/games/x',
      'sprite.png',
      new Uint8Array([1, 2, 3]),
    ])
    expect(result).toEqual({ success: true, path: '/games/x/sprite.png', size: 3 })
    expect(seen).toEqual([{ id: 'window' }])
  })

  it('refuses a local-routed channel and surfaces handler errors as rejections', async () => {
    recordInvokeHandler('showOpenDialog', (() => ({ canceled: true, filePaths: [] })) as never)
    recordInvokeHandler('getServices', (() => {
      throw new Error('registry not ready')
    }) as never)
    const { forwarder } = await connectClient(await pair())
    await expect(forwarder.invoke('showOpenDialog', [{}])).rejects.toThrow(/not served remotely/)
    await expect(forwarder.invoke('getServices', [])).rejects.toThrow('registry not ready')
  })

  it('dispatches send rows', async () => {
    const listener = vi.fn()
    recordSendHandler('permissions:awaitingUser', listener as never)
    const { forwarder } = await connectClient(await pair())
    forwarder.send('permissions:awaitingUser', [{ conversationKey: 'c1', waiting: true }])
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(1))
    expect(listener.mock.calls[0][1]).toEqual({ conversationKey: 'c1', waiting: true })
  })

  it('streams kernel events and routes pushes to the peer that drives the turn', async () => {
    recordInvokeHandler('sessions:beginTurn', (() => ({ success: true })) as never)
    const remote = await connectClient(await pair())
    await vi.waitFor(() => expect(remote.status().connection).toBe('connected'))
    expect(host.peerCount()).toBe(1)

    emitKernelEvent(7)
    await vi.waitFor(() => expect(relayed.map((event) => event.seq)).toEqual([7]))

    const windowSend = vi.fn()
    const sender = { send: windowSend, isDestroyed: () => false } as unknown as WebContents
    deliverPush(sender, 'permissions:prompt', { requestId: 'p1' } as never)
    await vi.waitFor(() => expect(pushes).toHaveLength(1))
    expect(windowSend).toHaveBeenCalledTimes(1)

    await remote.forwarder.invoke('sessions:beginTurn', ['s1', { conversationKey: 'c1' }])
    deliverPush(sender, 'chat:ask', { requestId: 'q1', conversationKey: 'c1' } as never)
    await vi.waitFor(() => expect(pushes).toHaveLength(2))
    expect(pushes[1]).toEqual({
      channel: 'chat:ask',
      payload: { requestId: 'q1', conversationKey: 'c1' },
    })
    expect(windowSend).toHaveBeenCalledTimes(1)
    deliverPush(sender, 'chat:ask', { requestId: 'q2', conversationKey: 'other' } as never)
    expect(windowSend).toHaveBeenCalledTimes(2)
  })

  it("rewrites the workstation's loopback service URLs onto a tunnel that reaches them", async () => {
    const upstreamPort = await getPort({ port: portNumbers(59500, 59999) })
    const seenHeaders: http.IncomingHttpHeaders[] = []
    upstream = http.createServer((req, res) => {
      seenHeaders.push(req.headers)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ path: req.url }))
    })
    await new Promise<void>((resolve) => upstream!.listen(upstreamPort, '127.0.0.1', resolve))
    servicePorts.add(upstreamPort)
    recordInvokeHandler('getServices', (() => [
      { serviceName: 'ai-backend', baseUrl: `http://127.0.0.1:${upstreamPort}` },
    ]) as never)
    const { forwarder } = await connectClient(await pair())
    const [service] = (await forwarder.invoke('getServices', [])) as { baseUrl: string }[]
    expect(service.baseUrl).toMatch(
      new RegExp(`^http://127\\.0\\.0\\.1:\\d+/svc/[0-9a-f]{48}/${upstreamPort}$`),
    )

    const response = await fetch(`${service.baseUrl}/api/getModelSize?x=1`, {
      headers: { 'X-AIPG-Auth': 'backend-token' },
    })
    expect(await response.json()).toEqual({ path: '/api/getModelSize?x=1' })
    expect(seenHeaders[0]['x-aipg-auth']).toBe('backend-token')
    expect(seenHeaders[0]['x-aipg-remote-token']).toBeUndefined()
  })

  it('keeps the tunnel from other local callers: no secret, or a rebound host name', async () => {
    const upstreamPort = await getPort({ port: portNumbers(59500, 59999) })
    const reached = vi.fn()
    upstream = http.createServer((_req, res) => {
      reached()
      res.end('{}')
    })
    await new Promise<void>((resolve) => upstream!.listen(upstreamPort, '127.0.0.1', resolve))
    servicePorts.add(upstreamPort)
    recordInvokeHandler('getServices', (() => [
      { serviceName: 'ai-backend', baseUrl: `http://127.0.0.1:${upstreamPort}` },
    ]) as never)
    const { forwarder } = await connectClient(await pair())
    const [service] = (await forwarder.invoke('getServices', [])) as { baseUrl: string }[]
    const tunnel = new URL(service.baseUrl)

    const unsecret = await tunnelStatus(tunnel.port, `/svc/${upstreamPort}/api/x`)
    const rebound = await tunnelStatus(tunnel.port, `${tunnel.pathname}/api/x`, 'evil.example')
    const proper = await tunnelStatus(tunnel.port, `${tunnel.pathname}/api/x`)

    expect([unsecret, rebound, proper]).toEqual([404, 404, 200])
    expect(reached).toHaveBeenCalledTimes(1)
  })

  it('proxies only the backend ports this app runs, not any loopback listener', async () => {
    const otherPort = await getPort({ port: portNumbers(49500, 49999) })
    const reached = vi.fn()
    upstream = http.createServer((_req, res) => {
      reached()
      res.end('{}')
    })
    await new Promise<void>((resolve) => upstream!.listen(otherPort, '127.0.0.1', resolve))
    const target = await pair()
    expect(await serviceProxyStatus(target.token, otherPort)).toBe(403)
    expect(reached).not.toHaveBeenCalled()
  })

  it('serves aipg-media files, ranges included', async () => {
    const remote = await connectClient(await pair())
    const whole = await remote.fetchMedia(new Request('aipg-media://media/a.png'))
    expect(whole.status).toBe(200)
    expect(whole.headers.get('content-type')).toBe('image/png')
    expect([...new Uint8Array(await whole.arrayBuffer())]).toEqual([10, 11, 12, 13, 14])

    const part = await remote.fetchMedia(
      new Request('aipg-media://media/a.png', { headers: { range: 'bytes=1-2' } }),
    )
    expect(part.status).toBe(206)
    expect([...new Uint8Array(await part.arrayBuffer())]).toEqual([11, 12])

    const missing = await remote.fetchMedia(new Request('aipg-media://media/../secret'))
    expect(missing.status).toBe(404)
  })

  it('reconnects after the host restarts and asks the renderer to re-hydrate', async () => {
    const remote = await connectClient(await pair())
    await vi.waitFor(() => expect(remote.status().connection).toBe('connected'))
    emitKernelEvent(1)
    await vi.waitFor(() => expect(relayed).toHaveLength(1))

    const port = host.port
    await host.close()
    await vi.waitFor(() => expect(remote.status().connection).toBe('disconnected'))
    host = await startHost(identity, port)
    await vi.waitFor(() => expect(remote.status().connection).toBe('connected'), {
      timeout: 5000,
    })
    expect(rehydrate).toHaveBeenCalledTimes(1)
  })
})

describe('remote kernel link liveness', () => {
  it('notices an event stream that went silent, reconnects and replays the gap', async () => {
    await host.close()
    host = await startHost(identity, 0, { heartbeatMs: 50 })
    const target = await pair()
    const relay = await startRelay(host.port)
    relayToClose = relay
    const remote = await connectClient({ ...target, port: relay.port }, { streamIdleMs: 400 })
    await vi.waitFor(() => expect(remote.status().connection).toBe('connected'))
    emitKernelEvent(1)
    await vi.waitFor(() => expect(relayed).toHaveLength(1))

    relay.freezeOpenLinks()
    emitKernelEvent(2)
    await vi.waitFor(
      () => expect(remote.status().lastError).toBe('The workstation stopped answering'),
      { timeout: 3000 },
    )
    await vi.waitFor(() => expect(relayed.map((event) => event.seq)).toEqual([1, 2]), {
      timeout: 5000,
    })
    expect(remote.status().connection).toBe('connected')
  })

  it('fails an RPC whose link went silent instead of waiting forever', async () => {
    recordInvokeHandler('getServices', (() => []) as never)
    const target = await pair()
    const relay = await startRelay(host.port)
    relayToClose = relay
    const remote = await connectClient({ ...target, port: relay.port }, { rpcIdleMs: 300 })
    await expect(remote.forwarder.invoke('getServices', [])).resolves.toEqual([])
    relay.freezeAll()
    await expect(remote.forwarder.invoke('getServices', [])).rejects.toThrow(/Timed out/)
  })

  it('reuses one pinned connection for RPCs beside the event stream', async () => {
    recordInvokeHandler('getServices', (() => []) as never)
    const target = await pair()
    const relay = await startRelay(host.port)
    relayToClose = relay
    const remote = await connectClient({ ...target, port: relay.port })
    await vi.waitFor(() => expect(remote.status().connection).toBe('connected'))
    for (let call = 0; call < 5; call++) {
      await expect(remote.forwarder.invoke('getServices', [])).resolves.toEqual([])
    }
    expect(relay.connections()).toBe(2)
  })

  it('keeps a slow RPC alive past the idle timeout while the host works on it', async () => {
    await host.close()
    host = await startHost(identity, 0, { heartbeatMs: 50 })
    recordInvokeHandler(
      'setUpService',
      (() => new Promise((resolve) => setTimeout(() => resolve({ done: true }), 1000))) as never,
    )
    const remote = await connectClient(await pair(), { rpcIdleMs: 300 })
    await expect(remote.forwarder.invoke('setUpService', [])).resolves.toEqual({ done: true })
  })
})

describe('remote kernel reconnect replay', () => {
  it('replays the gap after a drop even when no event had arrived before it', async () => {
    const target = await pair()
    const remote = await connectClient(target)
    await vi.waitFor(() => expect(remote.status().connection).toBe('connected'))
    host.disconnectDevice(target.deviceId)
    emitKernelEvent(1)
    await vi.waitFor(() => expect(remote.status().connection).toBe('disconnected'))
    await vi.waitFor(() => expect(remote.status().connection).toBe('connected'), {
      timeout: 5000,
    })
    emitKernelEvent(2)
    await vi.waitFor(() => expect(relayed.map((event) => event.seq)).toEqual([1, 2]))
    expect(rehydrate).not.toHaveBeenCalled()
  })

  it('starts from the bus position the host reports, not from zero', async () => {
    await host.close()
    host = await startHost(identity, 0, { currentSeq: () => 41 })
    const target = await pair()
    const remote = await connectClient(target)
    await vi.waitFor(() => expect(remote.status().connection).toBe('connected'))
    host.disconnectDevice(target.deviceId)
    emitKernelEvent(42)
    await vi.waitFor(() => expect(relayed.map((event) => event.seq)).toEqual([42]), {
      timeout: 5000,
    })
    expect(rehydrate).not.toHaveBeenCalled()
  })
})

/** The frame names an `/events?since=` request opens with, read until the first ping. */
function openingFrames(token: string, since: number): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: '127.0.0.1',
        port: host.port,
        path: `/aipg/remote/v1/events?since=${since}`,
        headers: { 'x-aipg-remote-token': token },
        rejectUnauthorized: false,
        agent: false,
      },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => {
          text += chunk
          if (!text.includes(': ping')) return
          req.destroy()
          resolve([...text.matchAll(/^event: (\w+)$/gm)].map((match) => match[1]))
        })
      },
    )
    req.on('error', (error) => (error.message === 'socket hang up' ? null : reject(error)))
    req.end()
  })
}

describe('remote kernel event backlog', () => {
  it('cuts a peer that stopped reading instead of buffering for it without end', async () => {
    await host.close()
    host = await startHost(identity, 0, { limits: { peerBacklogBytes: 2 * 1024 * 1024 } })
    const target = await pair()
    const relay = await startRelay(host.port)
    relayToClose = relay
    const remote = await connectClient({ ...target, port: relay.port })
    await vi.waitFor(() => expect(remote.status().connection).toBe('connected'))
    expect(host.peerCount()).toBe(1)
    relay.stopReadingFromHost()
    const blob = 'x'.repeat(1024 * 1024)
    for (let seq = 1; seq <= 40; seq++) {
      for (const tap of taps)
        tap({ type: 'activity', seq, scope: { kind: 'global' }, blob } as never)
    }
    await vi.waitFor(() => expect(host.peerCount()).toBe(0), { timeout: 5000 })
  })

  it('keeps replay under its byte cap and has a returning client resync', async () => {
    await host.close()
    host = await startHost(identity, 0, { limits: { replayBytes: 250 * 1024 } })
    const target = await pair()
    const remote = await connectClient(target)
    await vi.waitFor(() => expect(remote.status().connection).toBe('connected'))
    emitKernelEvent(1)
    await vi.waitFor(() => expect(relayed).toHaveLength(1))
    host.disconnectDevice(target.deviceId)
    const blob = 'y'.repeat(100 * 1024)
    for (let seq = 2; seq <= 6; seq++) {
      for (const tap of taps)
        tap({ type: 'activity', seq, scope: { kind: 'global' }, blob } as never)
    }
    await vi.waitFor(() => expect(rehydrate).toHaveBeenCalledTimes(1), { timeout: 5000 })
    expect(relayed.map((event) => event.seq)).toEqual([1])
  })

  it('keeps no replay while no peer is connected or recently gone', async () => {
    await host.close()
    host = await startHost(identity, 0, { heartbeatMs: 50, limits: { replayGraceMs: 100 } })
    const target = await pair()
    emitKernelEvent(1)
    expect(await openingFrames(target.token, 0)).toEqual(['hello', 'resync'])

    await vi.waitFor(() => expect(host.peerCount()).toBe(0))
    emitKernelEvent(2)
    expect(await openingFrames(target.token, 1)).toEqual(['hello', 'kernel'])
    await new Promise((resolve) => setTimeout(resolve, 150))
    emitKernelEvent(3)
    expect(await openingFrames(target.token, 2)).toEqual(['hello', 'resync'])
  })
})

function thinClientKernel(target: PairedTarget, relaunch: () => void) {
  const settings = LocalSettingsSchema.parse({ remoteKernelMode: 'client' })
  const discovery = {
    advertise: async () => {},
    browse: async () => [],
    stop: async () => {},
  } as unknown as LanDiscovery
  return createRemoteKernel({
    settings: () => settings,
    developerMode: () => true,
    persistSettings: () => {},
    files: { tls: memoryFile(), devices: memoryFile(), pairedHost: memoryFile(target) },
    discovery,
    log: () => {},
    relaunch,
    retryDelays: { firstMs: 50, maxMs: 200 },
  })
}

const clientWiring = { relayKernelEvent: () => {}, deliverPush: () => {}, rehydrate: () => {} }

describe('remote kernel client startup and revocation', () => {
  it('does not hold the window long for a workstation that does not answer', async () => {
    const target = await pair()
    const relay = await startRelay(host.port)
    relayToClose = relay
    relay.freezeAll()
    const kernel = thinClientKernel({ ...target, port: relay.port }, () => {})
    const started = Date.now()
    expect(await kernel.startClient(clientWiring)).toBe(false)
    expect(Date.now() - started).toBeLessThan(8000)
    await kernel.close()
  }, 15_000)

  it('keeps trying a workstation that was down at startup and restarts once it answers', async () => {
    const target = await pair()
    const port = host.port
    await host.close()
    const relaunch = vi.fn()
    const kernel = thinClientKernel(target, relaunch)
    expect(await kernel.startClient(clientWiring)).toBe(false)
    expect(kernel.status()).toMatchObject({
      lastError: expect.stringMatching(/retrying/),
      problem: 'retrying',
    })
    host = await startHost(identity, port)
    await vi.waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1), { timeout: 5000 })
    await kernel.close()
  })

  it('stops knocking once the workstation has revoked it', async () => {
    const target = await pair()
    const relay = await startRelay(host.port)
    relayToClose = relay
    const remote = await connectClient({ ...target, port: relay.port })
    await vi.waitFor(() => expect(remote.status().connection).toBe('connected'))
    devices.revoke(target.deviceId)
    host.disconnectDevice(target.deviceId)
    await vi.waitFor(
      () => expect(remote.status().lastError).toBe('This device is no longer paired'),
      { timeout: 5000 },
    )
    const knocks = relay.connections()
    await new Promise((resolve) => setTimeout(resolve, 2500))
    expect(relay.connections()).toBe(knocks)
    expect(remote.status()).toMatchObject({ connection: 'disconnected' })
  }, 15_000)

  it('names a revocation found at startup so Settings can word it', async () => {
    const target = await pair()
    devices.revoke(target.deviceId)
    const relaunch = vi.fn()
    const kernel = thinClientKernel(target, relaunch)
    expect(await kernel.startClient(clientWiring)).toBe(false)
    expect(kernel.status()).toMatchObject({
      connection: 'disconnected',
      problem: 'no-longer-paired',
    })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(relaunch).not.toHaveBeenCalled()
    await kernel.close()
  })
})
