import type { ChannelArgs, ChannelResult } from '@/types/ipcChannels'
import type { ChannelKind } from './types'

export type ChannelSendAction = ChannelArgs<'channel:send'>[1]
export type ChannelSendResult = ChannelResult<'channel:send'>
export type ChannelSend = (
  kind: ChannelKind,
  action: ChannelSendAction,
  payload: Record<string, unknown>,
) => Promise<ChannelSendResult>

// The adapters run in main (the Channels dispatcher) and in the window (download and speech
// messages); main installs its own transport, the window keeps the IPC bridge.
// Kept on globalThis: main's production bundle holds two copies of this module, so module state
// set by the kernel never reached the adapters, which stayed on the window bridge.
const TRANSPORT_KEY = '__aipgChannelTransport'
type TransportHolder = { [TRANSPORT_KEY]?: ChannelSend }

export function setChannelTransport(send: ChannelSend): void {
  ;(globalThis as TransportHolder)[TRANSPORT_KEY] = send
}

export function channelSend(
  kind: ChannelKind,
  action: ChannelSendAction,
  payload: Record<string, unknown>,
): Promise<ChannelSendResult> {
  const send = (globalThis as TransportHolder)[TRANSPORT_KEY]
  return send
    ? send(kind, action, payload)
    : window.electronAPI.channels.send(kind, action, payload)
}
