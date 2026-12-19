/**
 * Issue #434 — the public type vocabulary of `createGritosClient`, the
 * headless core client API. This is the layer an integrator touches: a
 * small, predictable, framework-agnostic surface over the P2P engine —
 * typed events (`client.on`), promises for the async lifecycle (`joinRoom`,
 * `panic`) and plain values for everything else — with NO React, no
 * Zustand, no i18n and no build-environment reads anywhere in the module.
 *
 * The payload types reuse the engine's neutral domain vocabulary
 * (`src/lib/core/types`: `Room`, `Message`, `Peer`, `Identity`,
 * `RoomStatus`) instead of inventing a parallel one: the events carry the
 * same records the engine writes, so a consumer framework can persist or
 * render them directly.
 *
 * Everything here is JSDoc-complete by contract (the issue's acceptance
 * criteria): these docs are the API's reference manual.
 */

import type { CoreErrorCode } from '../core/contract'
import type {
  DmChannel,
  Identity,
  Message,
  Peer,
  Room,
  RoomStatus,
} from '../core/types'
import type { GritosConfig } from '../core/config'
import type { PeerChannelCompat } from '../p2p/protocol'

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/**
 * The peer history-gossip consent, in either accepted form (the issue's
 * "opt-in `shareHistory` flag/callback"):
 *
 * - `boolean` — the flag form. `true` arms the engine's consent layer: a
 *   validated peer `hist-req` is answered automatically with at most the
 *   last 50 chat messages of that room's in-memory feed (never DMs, never
 *   system lines). `false` (the DEFAULT) is silence: requests surface as
 *   `history:request` events and nothing is shared unless the consumer
 *   answers through `answerHistoryRequest`. The consent rides the client's
 *   own memory-only settings record — it is never persisted anywhere (the
 *   gossip itself is memory-only too: it can only share what a live client
 *   holds).
 * - a function — the callback form. The engine's standing consent stays OFF
 *   (so requests keep surfacing as `history:request` events) and the
 *   callback decides PER REQUEST: returning `true` answers that one request
 *   through the engine's ordinary consent path (same 50-message, chat-only
 *   bounds), returning anything falsy shares nothing. The callback runs
 *   synchronously inside the event dispatch.
 */
export type ShareHistoryConsent = boolean | ((request: ClientHistoryRequest) => boolean)

/**
 * The configuration accepted by `createGritosClient`: the engine's
 * `GritosConfig` (issue #432 — every field optional, validated fail-fast
 * with structured `CoreError` codes) plus the client-level history-gossip
 * consent. See `GritosConfig` for the per-field semantics (appId, relays,
 * iceServers, nickname, maxActiveRooms, autoReconnect, persistence — the
 * zero-trace `'none'` mode is the DEFAULT, so a bare
 * `createGritosClient({ appId: 'my-app' })` writes nothing to any browser
 * storage).
 */
export interface ClientConfig extends GritosConfig {
  /**
   * Opt-in history gossip consent (see `ShareHistoryConsent`). Default:
   * `false` — the default is silence.
   */
  readonly shareHistory?: ShareHistoryConsent
}

// ---------------------------------------------------------------------------
// Room lifecycle
// ---------------------------------------------------------------------------

/** The three Gritos room modes (the issue's `public` / `private` / `sealed`). */
export type ClientRoomMode =
  /**
   * Open discovery: the room id derives from the name alone (§9.4), content
   * travels as plaintext envelopes — honest, unencrypted by design.
   */
  | 'public'
  /**
   * Password room: discovery AND content are keyed from the name+password
   * derivation (§9.4 + §9.3 E2EE). Peers without the password cannot even
   * find the swarm.
   */
  | 'private'
  /**
   * Sealed room (issue #294): PUBLIC discovery id (the swarm is findable)
   * with PBKDF2-passphrase-sealed content — every envelope is sealed
   * client-side under a key derived from the passphrase.
   */
  | 'sealed'

/**
 * The per-mode join options of `client.joinRoom(name, options?)`. The
 * default (no options, or `mode: 'public'`) joins the public swarm of
 * `name`; `mode: 'private'` requires the `password`; `mode: 'sealed'`
 * requires the `passphrase`. The EXISTING domain-separated derivations are
 * used unchanged (`src/lib/crypto/hashes.ts`, `roomKey.ts`) — the client
 * adds no crypto.
 */
export type JoinRoomOptions =
  | { /** Public join — the default when `options` is omitted entirely. */
      mode?: 'public' }
  | { /** Private (password) join: password-derived discovery + E2EE. */
      mode: 'private'
      /** The room password (may be the empty string — a weak but real secret). */
      password: string }
  | { /** Sealed join: public discovery, passphrase-sealed content. */
      mode: 'sealed'
      /** The sealing passphrase (may be the empty string — a weak but real secret). */
      passphrase: string }

/**
 * The handle `joinRoom` resolves with: the derived swarm facts of the room
 * just joined. The full live record (peers, messages, typing, counters)
 * rides the client state — read it through `getRooms()`/`getRoom()` and the
 * typed events.
 */
export interface ClientRoomHandle {
  /** The derived room id (mode-specific hash — spec §9.4 / issue #294). */
  readonly roomId: string
  /** The normalized name, without '#'. */
  readonly name: string
  /** The join mode of THIS swarm (public / private / sealed). */
  readonly mode: ClientRoomMode
  /** The §9.3/§9.4 password fact: true only for private rooms. */
  readonly hasPassword: boolean
  /** The local Trystero peerId on this room's swarm. */
  readonly selfPeerId: string
  /** The connection status at resolve time (starts `'searching'`). */
  readonly status: RoomStatus
}

/**
 * The room's network health, reported through `network:state` events. One
 * value per room, derived from the engine's per-room latches: `ok` is the
 * connected/searching baseline, `recovering` a latched local outage (the
 * browser fired `offline`), `ice_blocked` the WebRTC failure verdict while
 * relays are healthy (CGNAT/firewall), `peer_lost` a room with no peers
 * while direct mode parks the relays.
 */
export type ClientNetworkStateKind = 'ok' | 'recovering' | 'ice_blocked' | 'peer_lost'

// ---------------------------------------------------------------------------
// Messaging
// ---------------------------------------------------------------------------

/** Options of `client.sendMessage(roomId, text, options?)`. All optional. */
export interface SendMessageOptions {
  /**
   * Self-destruct lifetime in whole seconds, 30–3600 inclusive (issue #96;
   * the protocol's own `MIN_MESSAGE_TTL_S`..`MAX_MESSAGE_TTL_S` bounds).
   * The client validates this at the boundary and rejects an out-of-bounds
   * value with a structured `CoreError` (`invalid_config`, `field: 'ttl'`)
   * BEFORE anything is sent or echoed — a bad ttl must not silently degrade
   * into a different message lifetime than the sender asked for. Absent:
   * session-lived (only the 500-message FIFO cap evicts it).
   */
  readonly ttl?: number
  /** Wire id of the message being replied to (issue #388). */
  readonly replyTo?: string
  /** Sender-side plain-text excerpt for the quote header (issue #388). */
  readonly replyExcerpt?: string
  /** Original author's nick for the quote header (issue #388). */
  readonly replyAuthor?: string
}

/** The receipt `sendMessage` returns for a locally echoed message. */
export interface ClientSentMessage {
  /** The envelope/wire id (the correlation key for reactions and replies). */
  readonly id: string
  /** The room the message was echoed into. */
  readonly roomId: string
  /** The envelope timestamp (author clock). */
  readonly ts: number
}

// ---------------------------------------------------------------------------
// Events — the typed consumer event map
// ---------------------------------------------------------------------------

/** Payload of `room:joined` — a NEW room record was created by a join. */
export interface ClientRoomJoined {
  readonly roomId: string
  readonly name: string
  readonly mode: ClientRoomMode
}

/** Payload of `room:left` — the room's mesh was closed and its record dropped. */
export interface ClientRoomLeft {
  readonly roomId: string
}

/** Payload of `room:status` — `'searching' | 'connected' | 'error'`. */
export interface ClientRoomStatus {
  readonly roomId: string
  readonly status: RoomStatus
}

/** Payload of `peer:joined` — a peer's DataChannel joined the room. */
export interface ClientPeerJoined {
  readonly roomId: string
  /** The engine's `Peer` snapshot at join time (nickname refines with presence). */
  readonly peer: Peer
}

/** Payload of `peer:left` — the peer's connection to the room dropped. */
export interface ClientPeerLeft {
  readonly roomId: string
  readonly peerId: string
}

/**
 * Payload of `peer:updated` — any presence patch (nickname, fingerprint,
 * degraded flag) that is not specifically a latency read-out (that one also
 * fires `peer:latency`).
 */
export interface ClientPeerUpdated {
  readonly roomId: string
  readonly peerId: string
  readonly patch: Partial<Peer>
}

/** Payload of `peer:latency` — the RF-06 ping/pong loop's RTT read-out. */
export interface ClientPeerLatency {
  readonly roomId: string
  readonly peerId: string
  /** Last known RTT in ms; `null` marks the peer degraded (3 unanswered pings). */
  readonly latencyMs: number | null
  readonly degraded: boolean
}

/** Payload of `message:received` — a peer's user message landed in a room feed. */
export interface ClientMessageReceived {
  readonly roomId: string
  /** The engine's `Message` row (the same record `getRooms()` now holds). */
  readonly message: Message
}

/** Payload of `message:expired` — TTL due messages were swept from all feeds. */
export interface ClientMessageExpired {
  /** The removed message ids (across rooms and DM feeds). */
  readonly ids: readonly string[]
}

/** Payload of `message:receipt` — own messages were confirmed delivered (RF-03). */
export interface ClientMessageReceipt {
  readonly roomId: string
  /** The own message ids that flipped to `'delivered'`. */
  readonly ids: readonly string[]
}

/** Payload of `message:reaction` — an aggregated emoji reaction was applied. */
export interface ClientMessageReaction {
  readonly roomId: string
  /** The message ids the toggle applied to. */
  readonly ids: readonly string[]
  /** The whitelisted emoji. */
  readonly emoji: string
  /** The reacting peer's transport id (the own toggles carry the local peerId). */
  readonly reactorId: string
  /** `true` when the reaction was added, `false` when removed. */
  readonly on: boolean
}

/** Payload of `typing` — a peer's typing indicator started or was cleared. */
export interface ClientTyping {
  readonly roomId: string
  readonly peerId: string
  /** The typing signal's timestamp; `null` clears the peer's indicator. */
  readonly at: number | null
}

/** Payload of `topic` — the room's session-only topic changed (issue #389). */
export interface ClientTopic {
  readonly roomId: string
  /** The new topic; `null` is the explicit cleared state. */
  readonly topic: string | null
}

/** Payload of `history:recovered` — one row landed through opt-in history gossip. */
export interface ClientHistoryRecovered {
  readonly roomId: string
  /** The recovered `Message` row (carries the `recovered` provenance marker). */
  readonly message: Message
}

/** Payload of `history:request` — a peer asked for this room's recent history. */
export interface ClientHistoryRequest {
  readonly roomId: string
  /** The asking peer's transport id. */
  readonly peerId: string
  /** The requester's own bound (1..50, protocol-validated). */
  readonly n: number
}

/** Payload of `error` — a structured, locale-free engine error code. */
export interface ClientError {
  /** The stable `CoreErrorCode` (the SPA maps codes onto its own copy). */
  readonly code: CoreErrorCode
  /** The room the error belongs to, when room-scoped. */
  readonly roomId?: string
  /** The code's interpolation params, when any. */
  readonly params?: Readonly<Record<string, string | number>>
}

/** Payload of `network:state` — the room's network health verdict changed. */
export interface ClientNetworkState {
  readonly roomId: string
  readonly state: ClientNetworkStateKind
}

// ---------------------------------------------------------------------------
// DM events — the DM-slice consumer stream (issue #435, the mapping #434
// deferred: "the DM capability module will attach its own mapping on the
// same seams"). The engine writes the `dms` slice on every client (DM
// transport is core protocol behavior); these events surface those writes
// to consumers. The `withDirectMessages` capability (issue #435) rides
// exactly this vocabulary — the file/board/call capabilities use namespaced
// sub-emitters instead, because their engines keep state OUTSIDE the
// CoreEvent sink by design (§12.4/§12.7/§12.8 memory-only records).
// ---------------------------------------------------------------------------

/** Payload of `dm:channel` — a DM channel record was created or refreshed. */
export interface ClientDmChannelEvent {
  /** The channel key (transport peerId for room-backed, canonical fingerprint for global). */
  readonly channelKey: string
  /** Which slice action produced it (the `dm:channel_ensured` event's scope). */
  readonly scope: 'room' | 'global'
}

/** Payload of `dm:message` — a PEER's DM message landed in a channel feed. */
export interface ClientDmMessage {
  readonly channelKey: string
  /** The engine's `Message` row (the same record `getDms()` now holds). */
  readonly message: Message
}

/** Payload of `dm:receipt` — own DM messages were confirmed delivered. */
export interface ClientDmReceipt {
  readonly channelKey: string
  /** The own message ids that flipped to `'delivered'`. */
  readonly ids: readonly string[]
}

/** Payload of `dm:typing` — a peer's DM typing indicator started or cleared. */
export interface ClientDmTyping {
  readonly channelKey: string
  /** The typing signal's timestamp; `null` clears the peer's indicator. */
  readonly at: number | null
}

/** Payload of `dm:availability` — the channel's RF-04 availability flipped. */
export interface ClientDmAvailability {
  readonly channelKey: string
  readonly available: boolean
}

/** Payload of `dm:compat` — the channel's build-compatibility verdict changed. */
export interface ClientDmCompat {
  readonly channelKey: string
  readonly compat: PeerChannelCompat
}

/** Payload of `dm:key_changed` — the TOFU pin mismatched the live fingerprint. */
export interface ClientDmKeyChanged {
  readonly channelKey: string
  readonly keyChanged: boolean
}

/** Payload of `dm:verified` — the channel's out-of-band verification mark flipped. */
export interface ClientDmVerified {
  readonly channelKey: string
  readonly verified: boolean
}

/** Payload of `dm:gate` — the peer's contacts-only DM gate bit changed. */
export interface ClientDmGate {
  readonly channelKey: string
  readonly dmGate: boolean
}

/** Payload of `dm:reaction` — an aggregated emoji reaction was applied to DM messages. */
export interface ClientDmReaction {
  readonly channelKey: string
  /** The message ids the toggle applied to. */
  readonly ids: readonly string[]
  /** The whitelisted emoji. */
  readonly emoji: string
  /** The reacting peer's transport id (the own toggles carry the local peerId). */
  readonly reactorId: string
  /** `true` when the reaction was added, `false` when removed. */
  readonly on: boolean
}

/**
 * The typed event map: event name → payload. THE issue's event list — every
 * name is exactly as specified; the payloads reuse the engine's domain
 * vocabulary. `client.on(name, handler)` subscribes; the returned function
 * unsubscribes that one handler.
 */
export interface ClientEventMap {
  /** A NEW room record was created by a join (idempotent re-joins emit nothing). */
  'room:joined': ClientRoomJoined
  /** The room's mesh was closed and its record dropped. */
  'room:left': ClientRoomLeft
  /** The room's connection status changed (`searching`/`connected`/`error`). */
  'room:status': ClientRoomStatus
  /** A peer's DataChannel joined the room. */
  'peer:joined': ClientPeerJoined
  /** A peer left the room. */
  'peer:left': ClientPeerLeft
  /** A peer's presence entry was patched (nickname, fingerprint, degraded). */
  'peer:updated': ClientPeerUpdated
  /** The ping/pong latency loop produced a read-out for a peer. */
  'peer:latency': ClientPeerLatency
  /** A peer's user message landed in a room feed (own echoes do NOT fire it). */
  'message:received': ClientMessageReceived
  /** TTL-due messages were swept from the feeds (the 1 s expiry tick). */
  'message:expired': ClientMessageExpired
  /** Own messages were confirmed delivered by a peer receipt. */
  'message:receipt': ClientMessageReceipt
  /** An aggregated emoji reaction was applied (own or remote). */
  'message:reaction': ClientMessageReaction
  /** A peer's typing indicator started (`at`) or was cleared (`at: null`). */
  typing: ClientTyping
  /** The room's session-only topic changed. */
  topic: ClientTopic
  /** A history-gossip row landed in a room feed (opt-in recovery path). */
  'history:recovered': ClientHistoryRecovered
  /** A peer asked for this room's recent history (consent decision point). */
  'history:request': ClientHistoryRequest
  /** A structured engine error was reported (locale-free code, never copy). */
  error: ClientError
  /** The room's network health verdict changed (recovering/blocked/peer lost/ok). */
  'network:state': ClientNetworkState
  // -- DM slice (issue #435 — see the payload types' docblock) ---------------
  /** A DM channel record was created or refreshed (room-backed + global). */
  'dm:channel': ClientDmChannelEvent
  /** A peer's DM message landed in a channel feed (own echoes do NOT fire it). */
  'dm:message': ClientDmMessage
  /** Own DM messages were confirmed delivered by a peer receipt. */
  'dm:receipt': ClientDmReceipt
  /** A peer's DM typing indicator started (`at`) or was cleared (`at: null`). */
  'dm:typing': ClientDmTyping
  /** The channel's RF-04 availability flipped (peer shares a live room / is on the swarm). */
  'dm:availability': ClientDmAvailability
  /** The channel's build-compatibility verdict changed (compatible/legacy/formatIncompatible). */
  'dm:compat': ClientDmCompat
  /** The channel's pinned fingerprint stopped matching the live one (TOFU warning). */
  'dm:key_changed': ClientDmKeyChanged
  /** The channel's out-of-band verification mark flipped. */
  'dm:verified': ClientDmVerified
  /** The peer's contacts-only DM gate announce bit changed (room-backed channels). */
  'dm:gate': ClientDmGate
  /** An aggregated emoji reaction was applied to DM messages (own or remote). */
  'dm:reaction': ClientDmReaction
}

/** Every subscribable event name (the keys of `ClientEventMap`). */
export type ClientEventName = keyof ClientEventMap

// ---------------------------------------------------------------------------
// The client interface
// ---------------------------------------------------------------------------

/**
 * The identity read: nickname + canonical fingerprint (plus the creation
 * stamp). This is the engine's `Identity` record — the fingerprint is the
 * SHA-256-over-public-key display form (4 groups of 4 hex), the value the
 * mute/TOFU machinery canonicalizes from.
 */
export type ClientIdentity = Identity

/**
 * The headless core client (issue #434): the public, framework-agnostic
 * facade over the Gritos P2P engine. Create ONE per page with
 * `createGritosClient(config)`; tear it down with `destroy()` (or the
 * stronger `panic()`); drive rooms, messages and moderation through the
 * typed methods; observe the world through `on(event, handler)`.
 *
 * Lifecycle rules (all enforced, all tested):
 * - Strict lifecycle: every method throws after `destroy()`/`panic()` —
 *   the client is inert, never a silent no-op.
 * - One live client per page: a second `createGritosClient()` while one is
 *   alive throws the structured `CoreError` `already_initialized` (the
 *   engine's swarms, watchers and bindings are process-wide singletons —
 *   see the factory's JSDoc). `destroy()` frees the slot immediately.
 * - All protocol safety invariants (envelope caps, clock-skew gates,
 *   dedup, rate caps, nickname sanitization) are enforced by the engine
 *   this facade drives — the client adds none and removes none.
 */
export interface GritosClient {
  // -- rooms ----------------------------------------------------------------
  /**
   * Joins the named room in the given mode and resolves with the room
   * handle. The FIRST join of a room emits `room:joined` (then
   * `room:status` as the swarm settles); re-joining an already-joined room
   * id resolves with the same handle and emits nothing. Rejects with the
   * engine's structured errors: `RoomLimitError` (`room_limit_reached`),
   * `RoomNameError` (`room_name_invalid`), `DirectModeError`
   * (`direct_mode_join_blocked`), `MissingAppIdError` (`missing_app_id`).
   */
  joinRoom(name: string, options?: JoinRoomOptions): Promise<ClientRoomHandle>
  /**
   * Leaves the room: closes its WebRTC mesh, frees its timers and drops its
   * record (emitting `room:left`). Resolves when the leave is done, so a
   * leave→join swap can be sequenced. Leaving an unknown room resolves
   * anyway (idempotent, mirroring the engine).
   */
  leaveRoom(roomId: string): Promise<void>
  /**
   * The live room records (the engine's `Room` domain shape: peers,
   * messages under the 500-row FIFO cap, typing, counters, topic). Memory
   * only; a fresh array per call. Ordered by join order.
   */
  getRooms(): readonly Room[]
  /** One live room record, or `null` when that room id is not joined. */
  getRoom(roomId: string): Room | null
  /**
   * The live DM channel records (issue #435 — the state read the
   * `withDirectMessages` capability rides; the engine writes this slice on
   * every client, so the read is harmless without the capability). Covers
   * the room-backed channels (keyed by Trystero peerId) AND the signal-swarm
   * global ones (keyed by canonical fingerprint, marked `global: true`) —
   * the trackerless manual channels (`manual:<fp>`) are out of #435's scope
   * and are NOT included. Memory only; a fresh array per call. The feed rows
   * carry the same `Message` shape the room feeds do.
   */
  getDms(): readonly DmChannel[]

  // -- messaging --------------------------------------------------------------
  /**
   * Sends a chat message to the room (engine `sendChat`): appends the local
   * echo synchronously and dispatches on the wire (parked in the room's
   * pending queue while the room has no DataChannel — §10.3 — flushed on
   * the first peer join). Resolves-ish: returns the sent message's ids
   * synchronously, or `null` when the room is unknown or no session
   * identity exists yet. Delivered receipts arrive later as
   * `message:receipt` events. `options.ttl` is bounds-validated at this
   * boundary (see `SendMessageOptions`); the reply options ride the
   * envelope verbatim (issue #388).
   */
  sendMessage(roomId: string, text: string, options?: SendMessageOptions): ClientSentMessage | null
  /** Sends the room's typing indicator (RFC RF-03); `active: false` clears it. */
  sendTyping(roomId: string, active: boolean): void
  /**
   * Toggles an emoji reaction on a room message (issue #98): applies the
   * optimistic local toggle and broadcasts the `react` payload. Returns
   * `false` when the emoji is not whitelisted or the message id is unknown
   * (the engine's single validation gate applies unchanged). Applies to
   * room messages; the DM twin arrives with the DM capability module.
   */
  toggleReaction(roomId: string, messageId: string, emoji: string): boolean
  /**
   * Broadcasts the room's session-only topic (issue #389): last write wins,
   * any peer's validated update overwrites. `null` clears the topic.
   * `topic` events carry every accepted change, own ones included (the
   * broadcast is not echoed back — the local write is optimistic-free: the
   * topic lands when a peer relays it OR through the caller's own next
   * state read; the engine's fold applies every validated `topic` payload
   * it receives, and the sender's own payload is not re-delivered to
   * itself, so the local room record is updated by the send path only when
   * peers echo it back — read `getRoom()` for the current value).
   */
  setTopic(roomId: string, topic: string | null): void
  /**
   * Asks the room's peers for their recent history (issue #102 phase 3):
   * broadcasts a validated `hist-req` (1/min per-room politeness budget —
   * an exhausted budget returns `false`). Parked while the room has no
   * DataChannel, flushed on the first peer join. Recovered rows arrive as
   * `history:recovered` events. `n` defaults to the protocol max (50).
   */
  requestHistory(roomId: string, n?: number): boolean
  /**
   * Answers the room's LAST pending history request (the `history:request`
   * event's counterpart): replays at most the last `n` (default 50) chat
   * messages of the in-memory feed to the swarm — the consent card's
   * "Share once" path, memory-only gossip. No-op when the room is unknown.
   */
  answerHistoryRequest(roomId: string, n?: number): void
  /**
   * Sets the standing history-gossip consent (see `ShareHistoryConsent`).
   * `true` arms the engine's automatic consent layer; `false` restores
   * silence (pending requests surface as `history:request` events). The
   * value lives in the client's memory-only settings — nothing is persisted.
   */
  setShareHistory(consent: boolean): void

  // -- identity & moderation ---------------------------------------------------
  /**
   * The session identity (nickname + canonical fingerprint), or `null`
   * before the first identity-establishing call (`joinRoom` creates the
   * ephemeral identity lazily; `setNickname` before any join does the
   * same). In the default zero-trace persistence the identity lives
   * strictly in memory and dies with `destroy()`/`panic()`/reload.
   */
  getIdentity(): ClientIdentity | null
  /**
   * Changes the nickname (RF-01): validates with the engine's rules
   * (throwing the structured `invalid_nickname` `CoreError` on a bad name),
   * re-persists the profile, broadcasts presence to every room's peers and
   * re-announces on the signal swarm (spec §12.5) — the #432 seam fires
   * immediately, no host subscription needed. Same-name no-op.
   */
  setNickname(name: string): void
  /**
   * Regenerates the cryptographic identity (RF-07): a fresh ECDH keypair
   * (same nickname), DM key caches dropped, presence + keys re-announced to
   * every peer of every room. Resolves the NEW identity, or `null` when
   * there was no session identity yet. Old-key material is dead on return.
   */
  regenerateIdentity(): Promise<ClientIdentity | null>
  /**
   * Mutes a fingerprint (issue #95): local-only content gate — a muted
   * peer's messages, presence lines and file offers stop being processed.
   * `nickname` is the last-seen label for the local mute bookkeeping;
   * omitted, it is resolved from the joined rooms' peer lists. Returns
   * `false` on a malformed fingerprint or a full list (cap 100, refuses —
   * never evicts). Idempotent re-mutes refresh the label.
   */
  mute(fingerprint: string, nickname?: string): boolean
  /**
   * Lifts a mute (issue #95). Returns `false` when the fingerprint is
   * malformed or was not muted.
   */
  unmute(fingerprint: string): boolean

  // -- events -------------------------------------------------------------------
  /**
   * Subscribes a handler to one typed event (see `ClientEventMap` for the
   * exact payloads). Returns the unsubscribe function for THIS handler —
   * calling it detaches exactly that registration (idempotent, safe to
   * call twice). Handlers run synchronously inside the engine's event
   * dispatch, AFTER the client state has applied the underlying write, so
   * reading `getRooms()` inside a handler sees the triggering record; an
   * exception thrown by a handler is contained (reported, never propagated
   * into the engine's call flow) so a consumer bug cannot corrupt the
   * engine's invariants. `destroy()` detaches every subscription.
   */
  on<K extends ClientEventName>(event: K, handler: (payload: ClientEventMap[K]) => void): () => void

  // -- teardown ------------------------------------------------------------------
  /**
   * Destroys the client (the #433 teardown semantics from the host side):
   * closes every swarm (rooms, signal channel, manual channels), stops the
   * net watcher and the client's timers, drops every `on()` subscription,
   * clears the client's own state and unbinds the engine (restoring any
   * binding that preceded the client). The client is INERT afterwards —
   * every method throws. In the default zero-trace persistence this leaves
   * nothing recoverable in any storage (nothing was ever written there).
   */
  destroy(): void
  /**
   * The panic teardown (RF-08): everything `destroy()` does, PLUS the
   * engine-level wipe (`panicGritosCore`, issue #433) — every active
   * object URL revoked, the engine-owned persistence records (identity,
   * TOFU pins, recents) wiped through the resolved adapter, and in
   * persisted modes the IndexedDB key vault + transport identity cleared
   * under the documented 1.5 s deadline. In the default `'none'` mode the
   * wipe performs ZERO IndexedDB operations (a wipe that opened a database
   * would itself be a trace). Never rejects.
   */
  panic(options?: { readonly wipeDeadlineMs?: number }): Promise<void>
}
