import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import type {
  ChannelArgs,
  ChannelResult,
  InvokeChannelName,
  SendChannelName,
} from '@/types/ipcChannels'
import { DRIVER_CHANNELS, driverWorkKeys, ipcRoute } from '@/types/ipcRouting'
import { noteWorkOwner } from '../rendererSinks'

type AnyInvokeHandler = (event: IpcMainInvokeEvent, ...args: never[]) => unknown
type AnySendHandler = (event: IpcMainEvent, ...args: never[]) => void

/** Forwards a channel to the workstation when this app runs as a thin client. */
export type RemoteForwarder = {
  invoke: (channel: string, args: unknown[]) => Promise<unknown>
  send: (channel: string, args: unknown[]) => void
}

/** Call a `remote` row on the workstation. */
export type ForwardInvoke = <C extends InvokeChannelName>(
  channel: C,
  ...args: ChannelArgs<C>
) => Promise<ChannelResult<C>>

export type ClientInvokeCall<N extends InvokeChannelName> = {
  args: ChannelArgs<N>
  /** This device's own handler for the row. */
  local: () => Promise<ChannelResult<N>>
  forward: ForwardInvoke
}

/**
 * What a thin client does in place of forwarding (or running locally) a row whose effect
 * belongs on this device — its desktop, its own files — or on neither machine.
 */
export type ClientOverrides = {
  invoke: { [N in InvokeChannelName]?: (call: ClientInvokeCall<N>) => Promise<ChannelResult<N>> }
  send: { [N in SendChannelName]?: (args: ChannelArgs<N>) => void }
}

const invokeHandlers = new Map<string, AnyInvokeHandler>()
const sendHandlers = new Map<string, AnySendHandler>()
let forwarder: RemoteForwarder | null = null
let clientOverrides: ClientOverrides | null = null

/** Must be set before the registries register, so remote rows get forwarders instead. */
export function setRemoteForwarder(next: RemoteForwarder | null): void {
  forwarder = next
}

/** Takes effect only while a forwarder is set, and like it must be set before registration. */
export function setClientOverrides(next: ClientOverrides | null): void {
  clientOverrides = next
}

/** The thin-client override for a row, bound to its local handler; null when there is none. */
export function clientInvokeOverride(
  channel: string,
): ((args: unknown[], local: () => Promise<unknown>) => Promise<unknown>) | null {
  const override = (clientOverrides?.invoke as Record<string, unknown> | undefined)?.[channel] as
    | ((call: { args: unknown[]; local: () => Promise<unknown>; forward: unknown }) => unknown)
    | undefined
  if (!forwarder || !override) return null
  const target = forwarder
  const forward = (name: string, ...args: unknown[]) => {
    if (ipcRoute(name) !== 'remote') throw new Error(`Channel ${name} is not served remotely`)
    return target.invoke(name, args)
  }
  return async (args, local) => override({ args, local, forward })
}

export function clientSendOverride(channel: string): ((args: unknown[]) => void) | null {
  const override = (clientOverrides?.send as Record<string, unknown> | undefined)?.[channel] as
    ((args: unknown[]) => void) | undefined
  return forwarder && override ? override : null
}

export function recordInvokeHandler(channel: string, handler: AnyInvokeHandler): void {
  invokeHandlers.set(channel, handler)
}

export function recordSendHandler(channel: string, handler: AnySendHandler): void {
  sendHandlers.set(channel, handler)
}

export function remoteInvokeForwarder(
  channel: string,
): ((args: unknown[]) => Promise<unknown>) | null {
  if (!forwarder || ipcRoute(channel) !== 'remote') return null
  const target = forwarder
  return (args) => target.invoke(channel, args)
}

export function remoteSendForwarder(channel: string): ((args: unknown[]) => void) | null {
  if (!forwarder || ipcRoute(channel) !== 'remote') return null
  const target = forwarder
  return (args) => target.send(channel, args)
}

export function isDriverChannel(channel: string): boolean {
  return DRIVER_CHANNELS.has(channel)
}

/** The paired device behind a call, or undefined when this app's own window made it. */
export function remoteCallerOf(event: unknown): string | undefined {
  const peerId = (event as { remotePeerId?: unknown } | null)?.remotePeerId
  return typeof peerId === 'string' ? peerId : undefined
}

export type RemoteDispatchError = Error & { status: number }

function dispatchError(message: string, status: number): RemoteDispatchError {
  return Object.assign(new Error(message), { status })
}

export function dispatchErrorStatus(error: unknown): number {
  const status = (error as Partial<RemoteDispatchError> | null)?.status
  return typeof status === 'number' ? status : 500
}

/**
 * Run a remote peer's call through the handler the window's IPC uses. The event is
 * synthetic: its `sender` is this app's window, which is all the remote-routed handlers
 * read off it (window-exists guards); handlers that need the caller's window are `local`.
 */
export async function dispatchRemote(
  peerId: string,
  kind: 'invoke' | 'send',
  channel: string,
  args: unknown[],
  sender: unknown,
): Promise<unknown> {
  if (ipcRoute(channel) !== 'remote') {
    throw dispatchError(`Channel ${channel} is not served remotely`, 403)
  }
  const event = { sender, remotePeerId: peerId }
  if (isDriverChannel(channel)) noteWorkOwner(driverWorkKeys(channel, args), peerId)
  if (kind === 'send') {
    const handler = sendHandlers.get(channel)
    if (!handler) throw dispatchError(`No handler for ${channel}`, 404)
    handler(event as unknown as IpcMainEvent, ...(args as never[]))
    return undefined
  }
  const handler = invokeHandlers.get(channel)
  if (!handler) throw dispatchError(`No handler for ${channel}`, 404)
  return await handler(event as unknown as IpcMainInvokeEvent, ...(args as never[]))
}

export function resetRemoteDispatchForTest(): void {
  invokeHandlers.clear()
  sendHandlers.clear()
  forwarder = null
  clientOverrides = null
}
