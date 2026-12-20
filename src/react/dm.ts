/**
 * Issue #439 — `useGritosDm(peerId)`: the react companion hook over the
 * OPTIONAL E2EE direct-messages capability (`withDirectMessages`, issue
 * #435 — the `@gritos/core/dm` subpath). Web3 / P2P trade negotiation: the
 * room-backed, TOFU-pinned, sealed-v4 channel with one peer, surfaced as
 * react state.
 *
 * THE ATTACHMENT IS SHARED (the `useGritosData` discipline): one
 * `withDirectMessages` per live client, one module-state singleton, the
 * handle handed back as `dm` for the flows this hook does not wrap (the
 * knock swarm, policy, verification — see `DirectMessagesCapability`).
 *
 * STATE DISCIPLINE (the core hooks' rules): the capability handle AND the
 * channel record ride `useSyncExternalStore` — the channel snapshot
 * re-reads `dm.channel(peerId)` (reference-stable between engine writes)
 * and wakes on the `dm:*` events of the BASE `client.on` stream (the
 * capability adds no event logic of its own) plus the manual notifier for
 * own sends (own echoes emit no `dm:message`).
 *
 * This module is the `@gritos/react/dm` subpath (see
 * `packages/react/package.json`'s exports map) — it is deliberately NOT
 * re-exported from the package entry, so an embedder that never imports
 * the companion never carries the capability's code.
 */

import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { withDirectMessages } from '@gritos/core/dm'
import type { DirectMessagesCapability, DmSendOptions, DmSendResult } from '@gritos/core/dm'
import type { DmChannel, GritosClient, Message } from '@gritos/core'
import { createStoreNotifier, useClientOrNull } from './hooks'

/** The per-client shared attachment (one `withDirectMessages` per client). */
interface DmAttachment {
  readonly capability: DirectMessagesCapability
  refs: number
}

const attachments = new WeakMap<GritosClient, DmAttachment>()

/** Wakes the capability store after an attach (or a failed one). */
const DM_NOTIFIER = createStoreNotifier()

/** Wakes the channel store after an own send (own echoes emit no event). */
const DM_CHANNEL_NOTIFIER = createStoreNotifier()

/** The stable empty feed (no re-render churn on the empty shape). */
const EMPTY_MESSAGES: readonly Message[] = []

/**
 * Attaches (or reuses) the shared capability for one client. Returns the
 * handle, or `null` when the attach failed (`client_destroyed` /
 * `module_already_attached`): the failure is reported on the console, the
 * hook degrades to a null capability and never takes the tree down from
 * inside an effect.
 */
function acquireDmCapability(client: GritosClient): DirectMessagesCapability | null {
  const existing = attachments.get(client)
  if (existing !== undefined) return existing.capability
  try {
    const extended = withDirectMessages(client)
    const entry: DmAttachment = { capability: extended.dm, refs: 0 }
    attachments.set(client, entry)
    return entry.capability
  } catch (error: unknown) {
    console.error('[gritos] useGritosDm could not attach the dm capability:', error)
    return null
  }
}

/** The return shape of `useGritosDm` (see the hook's JSDoc). */
export interface UseGritosDmResult {
  /**
   * The live channel record for `peerId` (availability, compat, key-change
   * warning, verification mark, unread...), or `null` before the channel
   * exists (open it with `open()` or let the peer open it).
   */
  readonly channel: DmChannel | null
  /** The channel's feed (the engine's 500-row FIFO; empty when unknown). */
  readonly messages: readonly Message[]
  /**
   * Opens (or reuses) the room-backed channel with the peer: `true` when
   * the peer shares an active room, `false` otherwise (opens nothing).
   * Throws when the provider has no client yet.
   */
  open(): boolean
  /**
   * Sends a sealed v4 DM (the capability's `send` passthrough): resolves
   * with the envelope, or `null` when refused (no identity, unknown or
   * incompatible peer, oversized text). A peer that is merely away gets
   * the QUEUED echo visible in `messages` with `queued: true`.
   */
  send(text: string, options?: DmSendOptions): Promise<DmSendResult>
  /** Sends the DM typing indicator (best-effort, directed). */
  sendTyping(active: boolean): void
  /**
   * The SHARED attached capability (null while the provider has no client
   * or the attach failed): the escape hatch for the policy/knock/
   * verification flows this hook does not wrap.
   */
  readonly dm: DirectMessagesCapability | null
}

/** The `dm:*` events that can touch a channel record (all carry channelKey). */
const DM_CHANNEL_EVENTS = [
  'dm:channel',
  'dm:message',
  'dm:receipt',
  'dm:availability',
  'dm:compat',
  'dm:key_changed',
  'dm:verified',
  'dm:gate',
  'dm:reaction',
] as const

/**
 * The direct-messages companion hook (see the module docblock). The
 * channel key for a room-backed conversation IS the transport `peerId`.
 */
export function useGritosDm(peerId: string): UseGritosDmResult {
  const client = useClientOrNull()

  // The shared capability as a store snapshot (the attach effect writes,
  // the notifier signals).
  const capabilitySubscribe = useCallback((onChange: () => void) => {
    if (client === null) return () => {}
    return DM_NOTIFIER.subscribe(client, onChange)
  }, [client])
  const getCapability = useCallback((): DirectMessagesCapability | null => {
    if (client === null) return null
    return attachments.get(client)?.capability ?? null
  }, [client])
  const dm = useSyncExternalStore(
    capabilitySubscribe,
    getCapability,
    (): DirectMessagesCapability | null => null,
  )

  useEffect(() => {
    if (client === null) return
    acquireDmCapability(client)
    // Wake the store whatever the outcome: the snapshot (handle or null)
    // is authoritative.
    DM_NOTIFIER.notify(client)
  }, [client])

  // The channel record as a store snapshot: `dm:*` events (filtered by
  // channelKey — the room-backed key IS peerId) plus the manual wake for
  // own sends.
  const channelSubscribe = useCallback((onChange: () => void) => {
    if (client === null) return () => {}
    const unsubs = DM_CHANNEL_EVENTS.map((event) =>
      client.on(event, (payload) => {
        if (payload.channelKey === peerId) onChange()
      }),
    )
    const offManual = DM_CHANNEL_NOTIFIER.subscribe(client, onChange)
    return () => {
      for (const unsub of unsubs) unsub()
      offManual()
    }
  }, [client, peerId])
  const getChannel = useCallback((): DmChannel | null => {
    if (dm === null) return null
    return dm.channel(peerId)
  }, [dm, peerId])
  const channel = useSyncExternalStore(channelSubscribe, getChannel, (): DmChannel | null => null)

  const open = useCallback((): boolean => {
    if (dm === null) throw new Error('useGritosDm().open() ran before the provider had a client')
    return dm.open(peerId)
  }, [dm, peerId])

  const send = useCallback(
    async (text: string, options?: DmSendOptions): Promise<DmSendResult> => {
      if (dm === null || client === null) {
        throw new Error('useGritosDm().send() ran before the provider had a client')
      }
      const result = await dm.send(peerId, text, options)
      // The echo (sent or queued) is the CLIENT's write — wake the store.
      DM_CHANNEL_NOTIFIER.notify(client)
      return result
    },
    [dm, peerId, client],
  )

  const sendTyping = useCallback(
    (active: boolean): void => {
      if (dm === null) return
      dm.sendTyping(peerId, active)
    },
    [dm, peerId],
  )

  return { channel, messages: channel?.messages ?? EMPTY_MESSAGES, open, send, sendTyping, dm }
}
