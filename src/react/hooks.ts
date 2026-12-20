/**
 * Issue #439 — the core hooks of `@gritos/react`: the typed context
 * accessor (`useGritosClient`) and the four stateful hooks over the
 * headless client (`useGritosRoom`, `useGritosMessages`,
 * `useGritosPresence`, `useGritosIdentity`).
 *
 * Design rules (all shared by every hook in the adapter):
 *
 * - THE CLIENT IS CONTEXT STATE, NEVER RENDER STATE: `GritosProvider`
 *   creates the client inside a mount effect (creation starts timers and
 *   takes the engine's process-wide binding — it must never run during
 *   render or server render). Every hook therefore tolerates a `null`
 *   client: before the provider's effect ran, and during server rendering,
 *   the hooks return their idle shape instead of touching the engine.
 * - THE CLIENT'S STATE IS AN EXTERNAL STORE: every store-derived field
 *   (room record, feed, presence, identity, capability handles) is read
 *   through `useSyncExternalStore` — the snapshot functions re-read the
 *   client's own state (reference-stable between engine writes, so React's
 *   snapshot comparison is exact), the subscribe functions ride
 *   `client.on(...)` (the typed consumer stream of issue #434) plus a
 *   per-client manual notifier for the writes that emit no event (own
 *   echoes). No hook keeps a shadow copy of the engine's books, so no
 *   event can desynchronize them, and no hook calls setState during
 *   render or synchronously inside an effect.
 * - TRANSIENT PAYLOADS ARE KEYED STATE: event-carried values that are NOT
 *   store state (the latest room-scoped error, the latest app-data frame)
 *   live in useState written ONLY from subscription/event callbacks, keyed
 *   by their scope (room name, room+topic) so a scope change invalidates
 *   the stale value without a synchronous reset.
 * - SUBSCRIPTIONS ARE TORN DOWN on unmount and on every dependency change
 *   (`roomId`, `peerId`, the client instance itself) —
 *   `useSyncExternalStore` owns that lifecycle for store fields, effects
 *   own it for the rest.
 * - NOTHING OUTLIVES THE COMPONENT: async tails resolving after an unmount
 *   find empty listener sets (the notify is a no-op) and React discards
 *   the setState.
 *
 * This module imports the client TYPES and runtime from the PACKAGE
 * specifier `@gritos/core` on purpose (the react build externalizes it —
 * one client instance per page, the engine's one-live-client guardrail);
 * the root tsconfig paths-map the specifier to the source entry so fresh
 * checkouts typecheck without a built core dist.
 */

import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type {
  ClientConfig,
  ClientError,
  ClientIdentity,
  ClientRoomHandle,
  ClientSentMessage,
  GritosClient,
  JoinRoomOptions,
  SendMessageOptions,
} from '@gritos/core'
import type { Message, Peer, Room } from '@gritos/core'

// ---------------------------------------------------------------------------
// The context (issue #439)
// ---------------------------------------------------------------------------

/**
 * The context's DEFAULT value: no provider above this component. The
 * sentinel (not null) is what lets `useGritosClient` throw a precise
 * "outside a provider" error while still returning null INSIDE a provider
 * whose client is simply not created yet.
 */
const NO_PROVIDER: unique symbol = Symbol('gritos-no-provider')

/**
 * The client context `GritosProvider` renders. `null` while the provider
 * has not created the client yet (first render, server render) or could
 * not own one (the engine's one-client-per-page guardrail — another host
 * already holds the slot; the provider degrades to null and reports the
 * conflict on the console rather than crashing the host tree).
 */
export const ClientContext = createContext<GritosClient | null | typeof NO_PROVIDER>(NO_PROVIDER)

/**
 * The context accessor every hook builds on: the live client or `null`.
 * Not exported from the package entry — `useGritosClient` is the public
 * face of this read.
 */
export function useClientOrNull(): GritosClient | null {
  const client = useContext(ClientContext)
  return client === NO_PROVIDER ? null : client
}

/**
 * The client from context.
 *
 * - OUTSIDE a `<GritosProvider>`: throws a clear `Error` (a programming
 *   error — there is no client to reach).
 * - INSIDE a provider: the live client, or `null` on the very first render
 *   pass (the provider creates the client in a mount effect, never during
 *   render — see the module docblock) and after an ownership conflict.
 *   Effects never run server-side, so under SSR this is always `null` —
 *   guard with a falsy check, or call it from event handlers (which only
 *   exist on the client).
 */
export function useGritosClient(): GritosClient | null {
  const client = useContext(ClientContext)
  if (client === NO_PROVIDER) {
    throw new Error(
      'useGritosClient() found no Gritos client: it must be used inside <GritosProvider> (or receive a `client` prop there).',
    )
  }
  return client
}

// ---------------------------------------------------------------------------
// Shared plumbing
// ---------------------------------------------------------------------------

/** Stable idle values (no re-render churn on the empty shapes). */
const EMPTY_PEERS: readonly Peer[] = []
const EMPTY_TYPING: readonly string[] = []
const EMPTY_MESSAGES: readonly Message[] = []

/** The no-op unsubscribe (the null-client subscribe). */
function unsubscribeNothing(): void {}

/**
 * A per-client manual notification registry: the seam that wakes
 * `useSyncExternalStore` consumers when the CLIENT's state changed without
 * emitting a consumer event (own echoes, capability attachments, identity
 * writes — the engine keeps several books off the `client.on` stream on
 * purpose). Listeners are keyed per client, so a dead client's registry
 * dies with it and an unmounted consumer's unsubscribe empties the set —
 * a notification racing an unmount is a no-op.
 */
export interface StoreNotifier {
  /** Registers one wake-up listener for `client`; returns the unsubscriber. */
  subscribe(client: GritosClient, onChange: () => void): () => void
  /** Wakes every registered listener of `client` (snapshot-safe). */
  notify(client: GritosClient): void
}

/** Creates one notifier registry (see `StoreNotifier`). */
export function createStoreNotifier(): StoreNotifier {
  const listeners = new WeakMap<GritosClient, Set<() => void>>()
  return {
    subscribe(client, onChange) {
      let set = listeners.get(client)
      if (set === undefined) {
        set = new Set()
        listeners.set(client, set)
      }
      set.add(onChange)
      return () => {
        set.delete(onChange)
      }
    },
    notify(client) {
      const set = listeners.get(client)
      if (set === undefined) return
      for (const listener of [...set]) listener()
    },
  }
}

/**
 * The feed notifier: `useGritosMessages().send()` wakes it after the
 * client appended the local echo (own echoes emit no `message:received`).
 */
export const FEED_NOTIFIER = createStoreNotifier()

/**
 * Maps a join failure onto the hook's `GritosRoomError` shape: the
 * engine's `CoreError` carries its code/params verbatim; a foreign error
 * degrades to `code: 'unknown'`.
 */
function joinErrorOf(cause: unknown): GritosRoomError {
  if (cause instanceof Error && 'code' in cause) {
    const code = (cause as { code: unknown }).code
    if (typeof code === 'string' && code !== 'unknown') {
      return { code: code as ClientError['code'], params: (cause as ClientError).params }
    }
  }
  return { code: 'unknown' }
}

// ---------------------------------------------------------------------------
// useGritosRoom
// ---------------------------------------------------------------------------

/** The status union of `useGritosRoom`: `'idle'` until (re)joined. */
export type GritosRoomStatus = 'idle' | Room['status']

/**
 * The room hook's error record: the engine's structured `ClientError`
 * (event payloads, `CoreError` join failures), or the `{ code: 'unknown' }`
 * degradation for a join failure the engine did not classify.
 */
export type GritosRoomError = ClientError | { readonly code: 'unknown' }

/** The return shape of `useGritosRoom` (see the hook's JSDoc). */
export interface UseGritosRoomResult {
  /** `'idle'` until joined, then the room's live `'searching' | 'connected' | 'error'`. */
  readonly status: GritosRoomStatus
  /** The derived room id once known (joined here, or already live under this name), else `null`. */
  readonly roomId: string | null
  /** The room's live peer list (empty while idle). */
  readonly peers: readonly Peer[]
  /**
   * The latest room-scoped structured error: an `error` event for this
   * room, or the rejection of the last failed `join()` (see
   * `GritosRoomError`). Cleared by the next `join()`; a stale value from
   * another room name is never shown.
   */
  readonly error: GritosRoomError | null
  /**
   * Joins `roomName` with the hook's current options and resolves with the
   * room handle. Idempotent at the client level (re-joining a live room
   * resolves with the same handle, emitting nothing). Rejects with the
   * engine's structured error AFTER recording it in `error` — catch it or
   * read the state, never both required. Rejects when the provider has no
   * client yet.
   */
  join(): Promise<ClientRoomHandle>
  /**
   * Leaves the room (resolves once the mesh is closed and the record
   * dropped; the `room:left` event drives the state reset). When a
   * `join()` is still in flight, `leave()` awaits it first — so an
   * unmount during a pending join can never strand the room. Leaving while
   * idle resolves immediately (the client's leave is idempotent).
   */
  leave(): Promise<void>
}

/**
 * The room lifecycle hook: joins, status, peers and errors for ONE room
 * name. The room itself is CLIENT state (it outlives the component): the
 * hook never leaves on unmount — call `leave()` explicitly, or use
 * `<GritosChat>` for the auto-join/auto-leave prototype behavior.
 *
 * A room already joined under this name (by the host or a sibling hook)
 * is picked up on mount: `roomId`/`status`/`peers` derive from the live
 * record instead of demanding a fresh `join()`.
 */
export function useGritosRoom(roomName: string, options?: JoinRoomOptions): UseGritosRoomResult {
  const client = useClientOrNull()

  // The store fields ride the room RECORD snapshot (reference-stable
  // between engine writes — the exact change signal for React).
  const subscribe = useCallback((onChange: () => void) => {
    if (client === null) return unsubscribeNothing
    const unsubs = [
      client.on('room:joined', onChange),
      client.on('room:left', onChange),
      client.on('room:status', onChange),
      client.on('peer:joined', onChange),
      client.on('peer:left', onChange),
      client.on('peer:updated', onChange),
      client.on('peer:latency', onChange),
    ]
    return () => {
      for (const unsub of unsubs) unsub()
    }
  }, [client])
  const getSnapshot = useCallback((): Room | null => {
    if (client === null) return null
    return client.getRooms().find((entry) => entry.name === roomName) ?? null
  }, [client, roomName])
  const room = useSyncExternalStore(subscribe, getSnapshot, (): Room | null => null)

  const status: GritosRoomStatus = room === null ? 'idle' : room.status
  const roomId = room?.id ?? null
  const peers = room?.peers ?? EMPTY_PEERS

  // The transient error (an event-carried value, keyed by room name so a
  // hook re-targeted at another name never shows the old room's error).
  const [errorEntry, setErrorEntry] = useState<{ name: string; error: GritosRoomError } | null>(null)
  const error = errorEntry !== null && errorEntry.name === roomName ? errorEntry.error : null
  useEffect(() => {
    if (client === null) return unsubscribeNothing
    const unsub = client.on('error', (payload) => {
      if (payload.roomId !== undefined && payload.roomId === roomId) {
        setErrorEntry({ name: roomName, error: payload })
      }
    })
    return unsub
  }, [client, roomId, roomName])

  // The in-flight join handle: `leave()` awaits it (the unmount-during-join
  // sequencing). Written only inside join/leave — never during render.
  const joinPromiseRef = useRef<Promise<ClientRoomHandle> | null>(null)

  const join = useCallback((): Promise<ClientRoomHandle> => {
    if (client === null) {
      return Promise.reject(new Error('useGritosRoom().join() ran before the provider had a client'))
    }
    setErrorEntry(null)
    const pending = client.joinRoom(roomName, options).catch((cause: unknown) => {
      setErrorEntry({ name: roomName, error: joinErrorOf(cause) })
      throw cause
    })
    joinPromiseRef.current = pending
    void pending.catch(() => {}).finally(() => {
      if (joinPromiseRef.current === pending) joinPromiseRef.current = null
    })
    return pending
  }, [client, roomName, options])

  const leave = useCallback((): Promise<void> => {
    if (client === null) return Promise.resolve()
    const pending = joinPromiseRef.current
    const finish = (handle: ClientRoomHandle | null): Promise<void> => {
      // The FRESH room id comes from the awaited join's handle — the
      // closure's `roomId` predates the join when leave() ran early.
      const id = handle !== null ? handle.roomId : roomId
      if (id === null) return Promise.resolve()
      return client.leaveRoom(id).catch(() => {})
    }
    if (pending === null) return finish(null)
    // An in-flight join first (the unmount-during-join sequencing); a
    // failed join leaves nothing to leave.
    return pending.then(finish, () => finish(null))
  }, [client, roomId])

  return { status, roomId, peers, error, join, leave }
}

// ---------------------------------------------------------------------------
// useGritosMessages
// ---------------------------------------------------------------------------

/** The return shape of `useGritosMessages` (see the hook's JSDoc). */
export interface UseGritosMessagesResult {
  /** The room's live feed (the engine's 500-row FIFO; empty when unknown). */
  readonly messages: readonly Message[]
  /**
   * Sends a chat message (the client's `sendMessage` passthrough — same
   * options, same `null` refusal semantics). The local echo is the
   * CLIENT's write (no `message:received` event fires for own echoes), so
   * the send wakes the feed store afterwards: exactly one row per send,
   * never a double append. Throws when the provider has no client yet.
   */
  send(text: string, options?: SendMessageOptions): ClientSentMessage | null
  /** Toggles an emoji reaction (the client's `toggleReaction` passthrough). */
  react(messageId: string, emoji: string): boolean
  /** Broadcasts the room's session-only topic (`null` clears). */
  setTopic(topic: string | null): void
  /** Asks the room's peers for recent history; `true` when the ask was sent. */
  requestHistory(n?: number): boolean
}

/** The feed events (every client-state write that can touch a room feed). */
const FEED_EVENTS = [
  'message:received',
  'message:expired',
  'message:receipt',
  'message:reaction',
  'history:recovered',
  'room:left',
] as const

/**
 * The message feed hook for one joined room id. State IS the client's
 * feed: the snapshot re-reads `getRoom(roomId).messages` (reference-stable
 * between writes) and the subscription listens to every feed toucher on
 * the typed stream, plus the manual wake for own sends.
 */
export function useGritosMessages(roomId: string): UseGritosMessagesResult {
  const client = useClientOrNull()

  const subscribe = useCallback((onChange: () => void) => {
    if (client === null) return unsubscribeNothing
    const unsubs = FEED_EVENTS.map((event) => client.on(event, onChange))
    const offManual = FEED_NOTIFIER.subscribe(client, onChange)
    return () => {
      for (const unsub of unsubs) unsub()
      offManual()
    }
  }, [client])
  const getSnapshot = useCallback((): readonly Message[] => {
    if (client === null) return EMPTY_MESSAGES
    return client.getRoom(roomId)?.messages ?? EMPTY_MESSAGES
  }, [client, roomId])
  const messages = useSyncExternalStore(
    subscribe,
    getSnapshot,
    (): readonly Message[] => EMPTY_MESSAGES,
  )

  const send = useCallback(
    (text: string, options?: SendMessageOptions): ClientSentMessage | null => {
      if (client === null) throw new Error('useGritosMessages().send() ran before the provider had a client')
      const receipt = client.sendMessage(roomId, text, options)
      // The echo landed in the client state synchronously (no event):
      // wake the store so the snapshot re-read shows exactly one row.
      FEED_NOTIFIER.notify(client)
      return receipt
    },
    [client, roomId],
  )

  const react = useCallback(
    (messageId: string, emoji: string): boolean => {
      if (client === null) return false
      // The optimistic toggle rides the sink: `message:reaction` fires and
      // the store wakes on its own.
      return client.toggleReaction(roomId, messageId, emoji)
    },
    [client, roomId],
  )

  const setTopic = useCallback(
    (topic: string | null): void => {
      if (client === null) return
      client.setTopic(roomId, topic)
    },
    [client, roomId],
  )

  const requestHistory = useCallback(
    (n?: number): boolean => {
      if (client === null) return false
      return client.requestHistory(roomId, n)
    },
    [client, roomId],
  )

  return { messages, send, react, setTopic, requestHistory }
}

// ---------------------------------------------------------------------------
// useGritosPresence
// ---------------------------------------------------------------------------

/** The return shape of `useGritosPresence` (see the hook's JSDoc). */
export interface UseGritosPresenceResult {
  /** The room's live peer list (empty while the room is unknown). */
  readonly peers: readonly Peer[]
  /**
   * The peerIds currently signalling typing (sorted for stable rendering —
   * the engine's 4 s TTL and `at: null` clears are mirrored through the
   * `typing` events).
   */
  readonly typingPeers: readonly string[]
  /** Sends the local typing indicator (`false` clears it). */
  setTyping(active: boolean): void
}

/** One presence snapshot (the peers + the derived typing set). */
interface PresenceSnapshot {
  readonly peers: readonly Peer[]
  readonly typingPeers: readonly string[]
}

const EMPTY_PRESENCE: PresenceSnapshot = { peers: EMPTY_PEERS, typingPeers: EMPTY_TYPING }

/**
 * The typing derivation cache, keyed by the engine's typing RECORD object
 * (recreated on every write): `useSyncExternalStore` demands a
 * referentially stable snapshot, and `Object.keys().sort()` per read would
 * allocate a fresh array every time.
 */
const typingCache = new WeakMap<object, readonly string[]>()

function typingPeersOf(record: Record<string, number>): readonly string[] {
  const cached = typingCache.get(record)
  if (cached !== undefined) return cached
  const derived = Object.keys(record).sort()
  typingCache.set(record, derived)
  return derived
}

/** The presence snapshot cache, keyed by the room record (same rule). */
const presenceCache = new WeakMap<object, PresenceSnapshot>()

function presenceSnapshotOf(room: Room | null): PresenceSnapshot {
  if (room === null) return EMPTY_PRESENCE
  const cached = presenceCache.get(room)
  if (cached !== undefined) return cached
  const built: PresenceSnapshot = { peers: room.peers, typingPeers: typingPeersOf(room.typing) }
  presenceCache.set(room, built)
  return built
}

/**
 * The presence hook for one joined room id: peers and typing indicators,
 * one snapshot per room record (see `useGritosRoom` for the store
 * discipline). `setTyping` sends the wire signal; the hook holds no mirror
 * of the own indicator (the engine's `typing` events carry PEERS' signals
 * only).
 */
export function useGritosPresence(roomId: string): UseGritosPresenceResult {
  const client = useClientOrNull()

  const subscribe = useCallback((onChange: () => void) => {
    if (client === null) return unsubscribeNothing
    const unsubs = [
      client.on('peer:joined', onChange),
      client.on('peer:left', onChange),
      client.on('peer:updated', onChange),
      client.on('peer:latency', onChange),
      client.on('typing', onChange),
      client.on('room:left', onChange),
    ]
    return () => {
      for (const unsub of unsubs) unsub()
    }
  }, [client])
  const getSnapshot = useCallback((): PresenceSnapshot => {
    if (client === null) return EMPTY_PRESENCE
    return presenceSnapshotOf(client.getRoom(roomId))
  }, [client, roomId])
  const presence = useSyncExternalStore(
    subscribe,
    getSnapshot,
    (): PresenceSnapshot => EMPTY_PRESENCE,
  )

  const setTyping = useCallback(
    (active: boolean): void => {
      if (client === null) return
      client.sendTyping(roomId, active)
    },
    [client, roomId],
  )

  return { peers: presence.peers, typingPeers: presence.typingPeers, setTyping }
}

// ---------------------------------------------------------------------------
// useGritosIdentity
// ---------------------------------------------------------------------------

/**
 * The identity notifier: the engine's identity writes ride the internal
 * `identity:set` (UNMAPPED on the consumer stream — the client exposes no
 * identity event), so the hook's own mutators wake the store manually;
 * `room:joined` (the lazy first-identity path) rides the subscription.
 */
const IDENTITY_NOTIFIER = createStoreNotifier()

/** The return shape of `useGritosIdentity` (see the hook's JSDoc). */
export interface UseGritosIdentityResult {
  /** The session nickname, or `''` before an identity exists. */
  readonly nickname: string
  /** The canonical fingerprint, or `null` before an identity exists. */
  readonly fingerprint: string | null
  /**
   * Changes the nickname (the client's `setNickname` passthrough — throws
   * the structured `invalid_nickname` on a bad name) and refreshes the
   * hook state.
   */
  setNickname(name: string): void
  /**
   * Regenerates the cryptographic identity (the client's
   * `regenerateIdentity` passthrough) and refreshes the hook state.
   * Resolves with the new identity (or `null` when none existed).
   */
  regenerate(): Promise<ClientIdentity | null>
}

/**
 * The session identity hook. The identity is read as a store snapshot
 * (`client.getIdentity()` — reference-stable between writes) and woken by
 * the subscription on `room:joined` (the identity is created lazily by the
 * FIRST identity-establishing call — `joinRoom` or `setNickname`) plus the
 * hook's own `setNickname`/`regenerate` writes. Identity changes made by
 * OTHER code paths (the host driving `client.setNickname` directly)
 * surface on the next such wake.
 */
export function useGritosIdentity(): UseGritosIdentityResult {
  const client = useClientOrNull()

  const subscribe = useCallback((onChange: () => void) => {
    if (client === null) return unsubscribeNothing
    const offManual = IDENTITY_NOTIFIER.subscribe(client, onChange)
    const unsub = client.on('room:joined', onChange)
    return () => {
      offManual()
      unsub()
    }
  }, [client])
  const getSnapshot = useCallback((): ClientIdentity | null => {
    return client?.getIdentity() ?? null
  }, [client])
  const identity = useSyncExternalStore(
    subscribe,
    getSnapshot,
    (): ClientIdentity | null => null,
  )

  const setNickname = useCallback(
    (name: string): void => {
      if (client === null) return
      const before = client.getIdentity()
      client.setNickname(name)
      // With an EXISTING identity the engine's write is synchronous — one
      // notify shows it. The FIRST establishment is async keygen
      // (`void ensureSessionIdentity(nick)` — the identity:set lands on
      // the client state a few ms later, with no consumer event), so the
      // lazy case retries on a short bounded timer; an unmounted hook's
      // notifies are no-ops (empty listener sets).
      if (before === null && client.getIdentity() === null) {
        let ticks = 0
        const retry = (): void => {
          if (client.getIdentity() !== null || ticks >= 20) {
            IDENTITY_NOTIFIER.notify(client)
            return
          }
          ticks += 1
          setTimeout(retry, 50)
        }
        setTimeout(retry, 50)
      }
      IDENTITY_NOTIFIER.notify(client)
    },
    [client],
  )

  const regenerate = useCallback(async (): Promise<ClientIdentity | null> => {
    if (client === null) return null
    const next = await client.regenerateIdentity()
    // The async tail racing an unmount finds an empty listener set — a
    // no-op, never a dangling setState.
    IDENTITY_NOTIFIER.notify(client)
    return next
  }, [client])

  return {
    nickname: identity?.nickname ?? '',
    fingerprint: identity?.fingerprint ?? null,
    setNickname,
    regenerate,
  }
}

export type { ClientConfig }
