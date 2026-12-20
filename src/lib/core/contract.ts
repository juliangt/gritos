/**
 * Issue #431 — the binding contract between the P2P engine (the embeddable
 * core) and its host application. The engine NEVER imports the app's global
 * Zustand stores, the i18n runtime, React or any component module; instead
 * it
 *
 * - READS host state through a narrow `CoreStateAdapter` (the snapshot
 *   getters the engine actually needs: rooms, DM channels, settings,
 *   identity, active view, recent rooms), and
 * - WRITES every state change as a structured, typed `CoreEvent` through a
 *   `CoreEventSink`. Events carry domain data and STRUCTURED error/reason
 *   codes — never pre-translated, locale-bound UI strings; the host
 *   resolves codes into its own copy (the Gritos SPA maps them onto the
 *   Zustand stores and the i18n dictionaries in `src/bootstrap`).
 *
 * `CoreEventSink.emit` is a SYNCHRONOUS contract: the host must apply the
 * event to its state before the call returns, so engine-internal
 * read-after-write sequences and event ordering keep their exact today
 * semantics.
 *
 * This module is pure: no runtime imports (the imports below are
 * `import type`, fully erased), no DOM, no React, no Zustand, no i18n. Both
 * sides depend on it; it depends on neither (the same neutral registry
 * pattern as the joinRoom factory seam in the room manager).
 */

import type { PeerChannelCompat } from '../p2p/protocol'
import type {
  ActiveView,
  DmChannel,
  Identity,
  Message,
  Peer,
  Room,
  RoomStatus,
  Settings,
} from './types'

// ---------------------------------------------------------------------------
// Structured codes — the engine speaks in codes, the host speaks in copy
// ---------------------------------------------------------------------------

/**
 * Structured error codes the engine reports through `error` events (and
 * attaches to the thrown `*Error` classes). The host maps each code onto
 * its own message copy; the codes themselves are stable API.
 */
export type CoreErrorCode =
  /** The build has no `VITE_TRYSTERO_APP_ID`; joins cannot work (#90). */
  | 'missing_app_id'
  /** Joining would exceed the host-configured active-room cap (RF-02). */
  | 'room_limit_reached'
  /** The user's "no relays" direct mode blocks this join (#291). */
  | 'direct_mode_join_blocked'
  /** The requested room name is not a valid room name (RF-01). */
  | 'room_name_invalid'
  /** The requested nickname is not valid (RF-01). */
  | 'invalid_nickname'
  /** The room's relays/trackers are unreachable (§10.3 heuristic verdict). */
  | 'relay_unreachable'
  /**
   * A configured relay entry failed validation (issue #432). Params:
   * `entry` (the rejected string) and `reason` (the `RelayEntryReason`
   * from `src/lib/validateSettings.ts`: malformed / not-allowed /
   * legacy-tracker / duplicate / full).
   */
  | 'invalid_relay'
  /**
   * A runtime-configuration field has an invalid value or type (issue
   * #432). Params: `field` (the rejected `GritosConfig` key) plus, where
   * meaningful, `index` (the offending array position).
   */
  | 'invalid_config'
  /**
   * Issue #434 — a second live client was requested while one is already
   * running (the engine is module-state-based: Trystero swarms, the net
   * watcher and the binding registry are process-wide singletons, so one
   * client per page is the honest contract). Params: none. The fix is
   * `client.destroy()` on the live instance first — the guard is a
   * guardrail, not a lock: it never blocks a creation after a teardown.
   */
  | 'already_initialized'
  /**
   * Issue #435 — an optional capability module (`withDirectMessages` and
   * siblings) was attached to a client that already carries it: one
   * attachment per module per client, so a second `withX(client)` on the
   * same instance throws instead of silently stacking duplicate
   * subscriptions. Params: `module` (the capability name, e.g. `'dm'`).
   * The fix is using the already-attached handle (the first `withX` call's
   * return value) or a fresh client.
   */
  | 'module_already_attached'
  /**
   * Issue #435 — an optional capability module was attached to a client
   * that is already destroyed (`destroy()`/`panic()` ran): capabilities
   * attach only to a LIVE client, never a dead one. Params: none. The fix
   * is creating a fresh client with `createGritosClient()` first.
   */
  | 'client_destroyed'
  /**
   * Issue #436 — an app-data send was DROPPED SAFELY (never thrown): the
   * `withData` capability surfaces the structured verdict through its
   * `data.on('error')` stream. Params: `reason` — `unknown-room` (the room
   * id is not joined), `invalid-topic` (fails the topic gate: charset,
   * 64-char cap, or a reserved protocol action name), `invalid-payload`
   * (not JSON-encodable / not bytes), `oversized` (over
   * MAX_APP_DATA_PAYLOAD_BYTES — rejected whole, never truncated) or
   * `rate-limited` (the per-minute send budget is exhausted). Plus `roomId`
   * and `topic` where known. Locale-free by contract: the host renders the
   * copy (or ignores the drop — best-effort app data usually does).
   */
  | 'app_data_rejected'

/**
 * System-line codes for the local feed lines the engine produces (peer
 * join/leave, UI mute/unmute, the failed-decrypt placeholder). The HOST
 * renders the copy — the engine never carries the words.
 */
export type CoreSystemLineCode =
  /** A peer joined the room. Params: `nickname`. */
  | 'join'
  /** A peer left the room. Params: `nickname`. */
  | 'leave'
  /** The local user muted a peer. Params: `nickname`. */
  | 'mute'
  /** The local user unmuted a peer. Params: `nickname`. */
  | 'unmute'
  /** A row arrived that could not be decrypted (RF-05 placeholder). */
  | 'encrypted_placeholder'

/** A copy-resolution instruction: code + interpolation params (locale-free). */
export interface CoreLocalizedText {
  readonly code: CoreSystemLineCode
  readonly params?: Readonly<Record<string, string>>
}

/**
 * Base of the engine's thrown errors: the message stays a NEUTRAL,
 * locale-free fallback (the code itself) while `code`/`params` are the
 * stable structured API the host renders through its own copy (the SPA
 * maps the codes onto the `errors.*` i18n keys in the bootstrap). The
 * classic `instanceof` subclasses (RoomLimitError & co.) keep their names
 * and constructor signatures.
 */
export class CoreError extends Error {
  readonly code: CoreErrorCode
  readonly params: Readonly<Record<string, string | number>>

  constructor(code: CoreErrorCode, params?: Readonly<Record<string, string | number>>) {
    super(code)
    this.name = 'CoreError'
    this.code = code
    this.params = params ?? {}
  }
}

// ---------------------------------------------------------------------------
// CoreEvent — the typed domain events the engine emits
// ---------------------------------------------------------------------------

/**
 * The typed event union. It mirrors the domain writes the engine performs,
 * grouped per slice: identity/app shell, rooms (status, peers, messages,
 * receipts, typing, presence latches), DM channels (the room-backed and
 * signal-swarm `dms` slice plus the trackerless `manualDms` slice),
 * settings commands, system lines and errors. Payloads are the neutral
 * domain types — the host persists them wherever it wants.
 */
export type CoreEvent =
  // -- identity & app shell ------------------------------------------------
  | { readonly type: 'identity:set'; readonly identity: Identity }
  | { readonly type: 'recent_rooms:set'; readonly rooms: readonly string[] }
  | { readonly type: 'active_view:set'; readonly view: ActiveView | null }
  // -- rooms ----------------------------------------------------------------
  | { readonly type: 'room:upserted'; readonly room: Room }
  | { readonly type: 'room:removed'; readonly roomId: string }
  | { readonly type: 'room:status'; readonly roomId: string; readonly status: RoomStatus }
  | { readonly type: 'room:topic'; readonly roomId: string; readonly topic: string | null }
  | {
      readonly type: 'room:typing'
      readonly roomId: string
      readonly peerId: string
      /** `null` clears the peer's typing entry. */
      readonly at: number | null
    }
  | { readonly type: 'room:peer_added'; readonly roomId: string; readonly peer: Peer }
  | {
      readonly type: 'room:peer_updated'
      readonly roomId: string
      readonly peerId: string
      readonly patch: Partial<Peer>
    }
  | { readonly type: 'room:peer_removed'; readonly roomId: string; readonly peerId: string }
  | { readonly type: 'room:peerless_hint'; readonly roomId: string; readonly hint: boolean }
  | { readonly type: 'room:direct_peer_lost'; readonly roomId: string; readonly lost: boolean }
  | {
      readonly type: 'room:ice_blocked'
      readonly roomId: string
      readonly blocked: boolean
      readonly turnConfigured?: boolean
    }
  | { readonly type: 'room:net_recovering'; readonly roomId: string; readonly recovering: boolean }
  | { readonly type: 'room:mode_mismatch'; readonly roomId: string; readonly mismatch: boolean }
  | { readonly type: 'room:handshake_failure'; readonly roomId: string }
  | {
      readonly type: 'room:history_share_offer'
      readonly roomId: string
      readonly peerId: string
      readonly n: number
    }
  | { readonly type: 'room:history_share_ask_clear'; readonly roomId: string }
  // -- room messages & receipts --------------------------------------------
  | {
      readonly type: 'message:appended'
      readonly roomId: string
      readonly message: Message
      /**
       * Present when the row's `text` is host copy (the RF-05 placeholder):
       * the host MUST overwrite `message.text` with its rendering of the
       * code before applying the event. Absent = the text is final content.
       */
      readonly localizedText?: CoreLocalizedText
    }
  | {
      readonly type: 'message:recovered_appended'
      readonly roomId: string
      readonly message: Message
      readonly localizedText?: CoreLocalizedText
    }
  | { readonly type: 'message:delivered'; readonly roomId: string; readonly ids: readonly string[] }
  | { readonly type: 'message:queued_sent'; readonly roomId: string; readonly ids: readonly string[] }
  | {
      readonly type: 'message:reactions_applied'
      readonly roomId: string
      readonly ids: readonly string[]
      readonly emoji: string
      readonly reactorId: string
      readonly on: boolean
    }
  // -- system lines (copy resolved by the host) -----------------------------
  | {
      readonly type: 'system:line'
      readonly roomId: string
      readonly line: CoreLocalizedText
      /** The prebuilt system row; the host fills its localized `text`. */
      readonly message: Message
    }
  // -- DM channels (room-backed + signal-swarm share the `dms` slice) -------
  | {
      readonly type: 'dm:channel_ensured'
      readonly channelKey: string
      readonly peerNick: string
      readonly peerFingerprint: string | null
      /**
       * Which slice action the host applies: 'room' for the Trystero-peerId
       * room-backed channels, 'global' for the signal-swarm channels keyed
       * by canonical fingerprint (the store marks them `global: true`).
       */
      readonly scope: 'room' | 'global'
    }
  | {
      readonly type: 'dm:message_appended'
      readonly channelKey: string
      readonly message: Message
      readonly localizedText?: CoreLocalizedText
    }
  | {
      readonly type: 'dm:messages_delivered'
      readonly channelKey: string
      readonly ids: readonly string[]
    }
  | { readonly type: 'dm:queued_sent'; readonly channelKey: string; readonly ids: readonly string[] }
  | {
      readonly type: 'dm:reactions_applied'
      readonly channelKey: string
      readonly ids: readonly string[]
      readonly emoji: string
      readonly reactorId: string
      readonly on: boolean
    }
  | { readonly type: 'dm:typing'; readonly channelKey: string; readonly at: number | null }
  | { readonly type: 'dm:available'; readonly channelKey: string; readonly available: boolean }
  | {
      readonly type: 'dm:compat'
      readonly channelKey: string
      readonly compat: PeerChannelCompat
    }
  | { readonly type: 'dm:key_changed'; readonly channelKey: string; readonly keyChanged: boolean }
  | { readonly type: 'dm:verified'; readonly channelKey: string; readonly verified: boolean }
  | { readonly type: 'dm:gate'; readonly channelKey: string; readonly dmGate: boolean }
  // -- trackerless manual channels (the `manualDms` slice) ------------------
  | {
      readonly type: 'manual_dm:channel_ensured'
      readonly channelKey: string
      readonly peerNick: string
      readonly peerFingerprint: string | null
    }
  | {
      readonly type: 'manual_dm:message_appended'
      readonly channelKey: string
      readonly message: Message
      readonly localizedText?: CoreLocalizedText
    }
  | {
      readonly type: 'manual_dm:messages_delivered'
      readonly channelKey: string
      readonly ids: readonly string[]
    }
  | { readonly type: 'manual_dm:available'; readonly channelKey: string; readonly available: boolean }
  | { readonly type: 'manual_dm:typing'; readonly channelKey: string; readonly at: number | null }
  | {
      readonly type: 'manual_dm:key_changed'
      readonly channelKey: string
      readonly keyChanged: boolean
    }
  | {
      readonly type: 'manual_dm:verified'
      readonly channelKey: string
      readonly verified: boolean
    }
  // -- settings commands (the host stores the decision) ----------------------
  | { readonly type: 'settings:global_dm'; readonly on: boolean }
  /**
   * Issue #435 — the DM capability's acceptance-policy write (`dmPolicy`):
   * the host records the decision wherever its settings live (the SDK
   * client's memory-only record, the SPA's persisted store). The engine
   * reads the field LIVE on every gate check, so the write needs no
   * separate engine notification.
   */
  | { readonly type: 'settings:dm_policy'; readonly policy: 'everyone' | 'contacts' }
  /**
   * Issue #435 — the calls capability's quality-preference write
   * (`callQuality`): 'auto' follows the engine's adaptive ladder; a named
   * tier pins it exactly. The host records the decision; the engine's
   * `setQualityPref` seam carries the live re-apply.
   */
  | {
      readonly type: 'settings:call_quality'
      readonly pref: 'auto' | 'audio-only' | 'low' | 'medium' | 'high'
    }
  /**
   * Issue #435 — the calls capability's preferred-capture-devices write
   * (issue #400's pair). `null` is a VALUE (the browser default). The host
   * records the pair together so it can never be half-updated; the engine's
   * `setPreferredCaptureDevices` seam carries the live re-read.
   */
  | {
      readonly type: 'settings:preferred_devices'
      readonly cameraId: string | null
      readonly micId: string | null
    }
  // -- errors (structured codes, never localized copy) -----------------------
  | {
      readonly type: 'error'
      readonly code: CoreErrorCode
      readonly roomId?: string
      readonly params?: Readonly<Record<string, string | number>>
    }

/**
 * The sink the engine writes through. Implementations MUST apply each event
 * synchronously (see the module docblock) and stay resilient: an event the
 * host does not understand can be ignored, but a throw propagates into the
 * engine's call site exactly like the store write it replaces.
 */
export interface CoreEventSink {
  emit(event: CoreEvent): void
}

/**
 * The read side of the contract: the state snapshots the engine consumes.
 * Getters return the CURRENT host state (the engine re-reads them at every
 * use — there is no caching in the core), so live host updates (settings
 * edits, store resets in tests) are observed immediately, exactly like the
 * direct `getState()` reads they replace.
 */
export interface CoreStateAdapter {
  /** The live room records, keyed by room id. */
  getRooms(): Record<string, Room>
  /** The room-backed + signal-swarm DM channels, keyed by channel key. */
  getDms(): Record<string, DmChannel>
  /** The trackerless manual DM channels, keyed `manual:<fingerprint>`. */
  getManualDms(): Record<string, DmChannel>
  /** The current settings record. */
  getSettings(): Settings
  /** The focused view, when any. */
  getActiveView(): ActiveView | null
  /** The session identity, when established. */
  getIdentity(): Identity | null
  /** Recent room names, most-recent-first. */
  getRecentRooms(): string[]
  /** The last-seen nickname of a muted fingerprint, or null when unknown. */
  getMutedNickname(fingerprint: string): string | null
  /**
   * Commands with a RESULT (the host's answer steers the engine's control
   * flow, so they cannot be fire-and-forget events). Everything else the
   * engine writes flows through the sink as events.
   */
  muteFingerprint(fingerprint: string, nickname: string): boolean
  unmuteFingerprint(fingerprint: string): boolean
  /** Removes every expired message from all feeds; returns the removed ids. */
  sweepExpiredMessages(now: number): string[]
  /**
   * Test-support only: restores the host's stores to their pristine state
   * (the SPA adapter mirrors the previous direct `INITIAL_APP_STATE` /
   * `DEFAULT_SETTINGS` resets). Optional — a host without test stores may
   * leave it undefined.
   */
  resetStoresForTests?(): void
}

// ---------------------------------------------------------------------------
// The binding registry — neutral module state, one binding per runtime
// ---------------------------------------------------------------------------

let eventSink: CoreEventSink | null = null
let stateAdapter: CoreStateAdapter | null = null

/**
 * Installs the host's event sink. The SPA binds its store-forwarding sink
 * in `src/bootstrap`; an SDK host binds its own. Re-binding replaces the
 * previous sink (the registration is idempotent under repeated binds).
 */
export function setCoreEventSink(sink: CoreEventSink | null): void {
  eventSink = sink
}

/** The installed sink, or null while unbound (before host bootstrap). */
export function getCoreEventSink(): CoreEventSink | null {
  return eventSink
}

/**
 * Installs the host's state adapter (see `setCoreEventSink`). `null`
 * unbinds — used only by tests that exercise the unbound engine.
 */
export function setCoreStateAdapter(adapter: CoreStateAdapter | null): void {
  stateAdapter = adapter
}

/** The installed adapter, or null while unbound (before host bootstrap). */
export function getCoreStateAdapter(): CoreStateAdapter | null {
  return stateAdapter
}

/**
 * The engine's read entry: returns the bound adapter or THROWS a
 * configuration error. The engine is unusable unbound by design — a silent
 * null would turn every state read into a crash far from the cause.
 */
export function coreState(): CoreStateAdapter {
  if (stateAdapter === null) {
    throw new Error(
      'P2P core used without a bound state adapter: bind the host first (bindGritosCore / setCoreStateAdapter)',
    )
  }
  return stateAdapter
}

/**
 * The engine's write entry: emits one event through the bound sink. The
 * synchronous contract means the host's state is updated when this returns.
 * Throws when unbound, mirroring `coreState`.
 */
export function emitCoreEvent(event: CoreEvent): void {
  if (eventSink === null) {
    throw new Error(
      'P2P core used without a bound event sink: bind the host first (bindGritosCore / setCoreEventSink)',
    )
  }
  eventSink.emit(event)
}

/** Test-support: unbinds both halves (tests that exercise the raw engine). */
export function resetCoreBindingsForTests(): void {
  eventSink = null
  stateAdapter = null
}
