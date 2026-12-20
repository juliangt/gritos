/**
 * Issue #436 — `withData(client, opts)`: the OPTIONAL ephemeral app-data
 * capability of the Gritos SDK (the intended `@gritos/core/data` subpath
 * export — see `src/lib/client/capabilities`). A small, bounded,
 * namespaced custom data channel that rides the room's existing WebRTC
 * data channels for lightweight real-time application state — lobby flags,
 * turn updates, cursor presence, polls — with ZERO chat side effects:
 *
 * - `data.sendData(roomId, topic, payload, {to?})` broadcasts (or directs
 *   at one peer) a JSON or binary payload under a namespaced topic.
 *   Best-effort and ephemeral by contract: NO local echo, NO feed row, NO
 *   unread counter, NO receipts, NO typing, NO notifications, NO history
 *   gossip, NO pending queue (a room still hunting for peers delivers
 *   nothing — ephemeral data does not wait), NO resend engine.
 * - `data.onData(roomId, topic, handler)` subscribes per-room, per-topic
 *   (the issue's `onData(topic, handler)`, scoped by roomId: the engine's
 *   action registry and listener seam are per-room, and a per-room
 *   subscription lets one client run several rooms' channels without
 *   cross-talk — the same vocabulary decision `client.on` made). Returns
 *   the unsubscribe function.
 * - `data.on('error', handler)` surfaces the structured, locale-free send
 *   rejections (`app_data_rejected` with a `reason` param) — a rejected
 *   send is DROPPED SAFELY (returns `false`), never thrown, so a game
 *   loop can keep ticking; subscribe-time topic mistakes throw the
 *   structured `CoreError('invalid_config')` instead (a programming
 *   error, not a runtime drop).
 *
 * Safety guardrails (all enforced by the engine/protocol layer, this
 * module adds none and weakens none):
 * - Topic validation (`validateAppDataTopic`): 1..64 chars, namespaced
 *   ASCII identifier charset `[A-Za-z0-9][A-Za-z0-9._:~-]*`, and NEVER a
 *   reserved protocol action name (`RESERVED_PROTOCOL_ACTIONS` — pinned by
 *   tests against the action registry the engine actually registers).
 *   Transport-level collision is impossible by construction: every topic
 *   rides ONE fixed `app-data` wire action, inside a self-describing
 *   binary frame.
 * - Payload size cap: MAX_APP_DATA_PAYLOAD_BYTES (48 KiB, a safe margin
 *   under the 64 KiB transport maximum), rejected whole — never truncated.
 * - Per-peer rolling rate cap (APP_DATA_RATE_CAP 120/min by default, both
 *   directions): receiver-side drops bound any peer's flood; the
 *   sender-side budget keeps a buggy integrator from flooding its own
 *   mesh. Configurable at attach with `maxMessagesPerMinute` (clamped to
 *   [1, APP_DATA_RATE_CAP_MAX] — the defense is never disableable).
 * - Confidentiality parity: in `private`/`sealed` rooms every frame is
 *   sealed with the room key (the SAME non-extractable AES-GCM-256 key
 *   chat uses, raw-byte IV‖ct shape) before it touches the wire — the
 *   topic included, which is STRONGER than chat parity (chat seals the
 *   body, its envelope header travels in the clear). A keyed room only
 *   ever accepts sealed frames. In `public` rooms the frame travels
 *   DTLS-secured but application-plaintext — honest §9.4 semantics
 *   (public-room content is unencrypted by design).
 * - Mute/identity filtering: the receive path drops a muted or
 *   mode-mismatched (ignored) peer's frames BEFORE any parsing — the same
 *   pre-parse gate as chat/DM/file/board content (receivers filter; the
 *   trustless mesh has no host kick). Handlers receive the sender's
 *   transport `peerId` plus its crypto-trusted `fingerprint` (from the
 *   `keys` announce, never self-declared; null until the peer announces
 *   keys), so consumers can key their own trust decisions.
 *
 * Event-surface decision (the #435 vocabulary): this module uses the
 * namespaced sub-emitter (`data.on`) for its error stream, because the
 * engine keeps app-data OUTSIDE the CoreEvent sink by design — it is
 * ephemeral channel state, never a store row, exactly like files/board/
 * calls. Delivery events flow through `onData` subscriptions (one per
 * room+topic), mirroring the board's per-handle `onChange`.
 *
 * LIFECYCLE: attach only to a live client (structured
 * `CoreError('client_destroyed')`; `module_already_attached` on a double
 * attach). Every capability call re-probes liveness and throws the
 * structured code after a teardown — the channel is inert, never a silent
 * no-op. The engine clears its listener registry on any teardown, so even
 * a host that destroys the UNWRAPPED client leaks nothing.
 */

import { CoreError } from '../../core/contract'
import {
  APP_DATA_RATE_CAP,
  APP_DATA_RATE_CAP_MAX,
  configureAppDataRateLimit,
  getAppDataRateCap,
  sendAppData,
  onAppData,
} from '../../p2p/roomManager'
import {
  APP_DATA_TOPIC_MAX_LENGTH,
  MAX_APP_DATA_PAYLOAD_BYTES,
  validateAppDataTopic,
  type AppDataPayload,
} from '../../p2p/protocol'
import type { GritosClient } from '../types'
import {
  assertClientLive,
  beginCapabilityAttach,
  CapabilityEvents,
  createAttachmentRegistry,
  extendClientWith,
  type CapabilityClient,
} from '../capabilities'

/** The module's attachment registry (one attachment per client). */
const attachedClients = createAttachmentRegistry()

/** Options of `withData(client, opts)` — all optional. */
export interface DataOptions {
  /**
   * Re-arms the per-peer rolling app-data cap, per minute, for BOTH
   * directions (receiver drops beyond the cap; the sender-side budget
   * shares the window). Default: the protocol's APP_DATA_RATE_CAP
   * (120/min ≈ 2 sustained messages/s/peer — above the human-paced caps,
   * far below flood rates). Clamped to [1, APP_DATA_RATE_CAP_MAX]: the
   * flood defense is tunable, never disableable. Invalid values throw the
   * structured `CoreError('invalid_config')` at attach, arming nothing.
   * The cap is an engine-runtime setting (process-wide, like every engine
   * configuration): the LAST attach wins, and it reverts to the protocol
   * default on client teardown.
   */
  readonly maxMessagesPerMinute?: number
}

/** The decoded payload of an app-data message (re-exported below). */
export type ClientAppDataPayload = AppDataPayload

/**
 * One accepted app-data message, as `onData` handlers receive it. The
 * `payload` is a `Uint8Array` for a binary send or the parsed JSON value
 * for a JSON send — the same value class the sender handed over.
 */
export interface ClientAppDataEvent {
  /** The room the frame arrived on (always the subscribed room). */
  readonly roomId: string
  /** The sender's transport peerId (DTLS-authenticated, never spoofable). */
  readonly peerId: string
  /**
   * The sender's crypto-trusted fingerprint (SHA-256 over its `keys`
   * announce), or `null` while the peer has not announced keys. NEVER a
   * self-declared value — the presence `fp` string does not feed this.
   */
  readonly fingerprint: string | null
  /** The validated topic (exact match of the subscribed topic). */
  readonly topic: string
  /** The decoded payload (binary bytes or the parsed JSON value). */
  readonly payload: ClientAppDataPayload
}

/** Why `sendData` dropped a send (the structured `reason` param). */
export type ClientAppDataErrorReason =
  | 'unknown-room'
  | 'invalid-topic'
  | 'invalid-payload'
  | 'oversized'
  | 'rate-limited'

/** Payload of `data.on('error', …)` — structured, locale-free, no copy. */
export interface ClientAppDataError {
  /** The stable error code (always `'app_data_rejected'`). */
  readonly code: 'app_data_rejected'
  /** Why the send was dropped (see `ClientAppDataErrorReason`). */
  readonly reason: ClientAppDataErrorReason
  /** The room the send targeted, when known. */
  readonly roomId?: string
  /** The topic the send carried, when syntactically a string. */
  readonly topic?: string
}

/**
 * The app-data capability handle mounted at `client.data` by
 * `withData(client, opts)`.
 */
export interface DataCapability {
  /**
   * Sends one ephemeral app-data message on the joined room's swarm:
   * broadcast, or directed at `options.to` (the transport-level targeting —
   * other peers never receive the bytes). `payload` may be a `Uint8Array`
   * (binary) or any JSON-encodable value. Returns `true` when the frame was
   * accepted for delivery; `false` when it was DROPPED SAFELY — unknown
   * room, invalid topic (charset/length/reserved collision), non-encodable
   * or over-cap payload (rejected whole, never truncated), or an exhausted
   * per-minute send budget — in which case a structured
   * `app_data_rejected` error rides `data.on('error')`. Never throws.
   */
  sendData(
    roomId: string,
    topic: string,
    payload: ClientAppDataPayload | Uint8Array,
    options?: { readonly to?: string },
  ): boolean
  /**
   * Subscribes to app-data messages of exactly `topic` on room `roomId`.
   * Returns the unsubscribe function for THIS registration (idempotent).
   * `topic` is validated at subscribe time — an invalid one throws the
   * structured `CoreError('invalid_config')` (a programming error, never a
   * runtime drop). Subscribing on a room that is not (yet) joined is
   * allowed and simply never fires until that room id carries traffic.
   * Handlers run synchronously inside the engine's receive path, after
   * every gate (mute, size, seal, frame validation, rate cap); a throwing
   * handler is contained and reported, never propagated into the engine.
   */
  onData(roomId: string, topic: string, handler: (event: ClientAppDataEvent) => void): () => void
  /**
   * Subscribes to the capability's structured error stream (currently the
   * one event, `error`). Returns the unsubscribe function.
   */
  on(event: 'error', handler: (error: ClientAppDataError) => void): () => void
}

/** The protocol payload type and caps, re-exported for embedders. */
export { type AppDataPayload, APP_DATA_TOPIC_MAX_LENGTH, MAX_APP_DATA_PAYLOAD_BYTES }

/**
 * Attaches the ephemeral app-data capability to a live client (see the
 * module docblock for the full contract). Returns the client extended with
 * the `data` namespace.
 *
 * Intended subpath mapping (#437): `@gritos/core/data` → this module.
 */
export function withData(client: GritosClient, options: DataOptions = {}): CapabilityClient<'data', DataCapability> {
  // Attach-time configuration: validate BEFORE arming or registering
  // anything (the fail-fast config discipline of #432) — an invalid value
  // throws the structured code and the attach fails whole, consuming no
  // attachment slot.
  if (options.maxMessagesPerMinute !== undefined) {
    const value = options.maxMessagesPerMinute
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < 1 ||
      value > APP_DATA_RATE_CAP_MAX
    ) {
      throw new CoreError('invalid_config', { field: 'maxMessagesPerMinute' })
    }
  }

  const releaseAttach = beginCapabilityAttach(client, 'data', attachedClients)

  if (options.maxMessagesPerMinute !== undefined) {
    configureAppDataRateLimit(options.maxMessagesPerMinute)
  }

  const errors = new CapabilityEvents<{ error: ClientAppDataError }>()

  const capability: DataCapability = {
    sendData(
      roomId: string,
      topic: string,
      payload: ClientAppDataPayload | Uint8Array,
      sendOptions?: { readonly to?: string },
    ): boolean {
      assertClientLive(client)
      const result = sendAppData(roomId, topic, payload, sendOptions?.to)
      if (result !== 'sent') {
        errors.emit('error', {
          code: 'app_data_rejected',
          reason: result,
          roomId,
          ...(typeof topic === 'string' ? { topic } : {}),
        })
        return false
      }
      return true
    },

    onData(
      roomId: string,
      topic: string,
      handler: (event: ClientAppDataEvent) => void,
    ): () => void {
      assertClientLive(client)
      // Subscribe-time validation is a THROW (programming error), unlike
      // the runtime drops of sendData: a malformed subscription must not
      // sit silently dead.
      if (validateAppDataTopic(topic) === null) {
        throw new CoreError('invalid_config', { field: 'topic' })
      }
      const offEngine = onAppData((eventRoomId, peerId, fingerprint, dataTopic, payload) => {
        if (eventRoomId !== roomId || dataTopic !== topic) return
        try {
          handler({ roomId: eventRoomId, peerId, fingerprint, topic: dataTopic, payload })
        } catch (error: unknown) {
          // Containment (the base client's dispatch discipline): a consumer
          // bug must never propagate into the engine's receive path.
          console.error(`[gritos] data '${topic}' handler failed:`, error)
        }
      })
      return offEngine
    },

    on(event: 'error', handler: (error: ClientAppDataError) => void): () => void {
      assertClientLive(client)
      return errors.on(event, handler)
    },
  }

  return extendClientWith(client, 'data', capability, () => {
    errors.clear()
    releaseAttach()
  })
}

/** The protocol default cap, re-exported for embedders' UI hints. */
export { APP_DATA_RATE_CAP, APP_DATA_RATE_CAP_MAX, getAppDataRateCap }
