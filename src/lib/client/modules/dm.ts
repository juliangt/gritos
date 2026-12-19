/**
 * Issue #435 — `withDirectMessages(client, opts)`: the OPTIONAL E2EE
 * direct-messages capability of the Gritos SDK (the intended
 * `@gritos/core/dm` subpath export — see `src/lib/client/capabilities`).
 * It exposes, without React/Zustand/i18n, exactly the DM surface the SPA's
 * `DmView`/`DmList`/`ChatInput`/knock-card flows drive today:
 *
 * - ROOM-BACKED conversations (RF-04): `open(peerId)` (the channel opens
 *   through the engine's TOFU-syncing seam), `send(peerId, text, opts?)`
 *   (the sealed v4 send: header-authenticated AES-GCM with
 *   session-ephemeral forward secrecy — the EXISTING crypto path, driven
 *   unmodified), `sendTyping`, plus typed state reads (`channels()` /
 *   `channel(key)`). Delivery receipts, typing, availability, compat,
 *   key-change warnings, verification marks, gate announces and reactions
 *   arrive as typed `dm:*` events on the BASE `client.on` stream (the
 *   mapping lives in the client factory — see `ClientEventMap`); this
 *   module adds no event logic of its own.
 * - THE ACCEPTANCE POLICY (`dmPolicy: 'everyone' | 'contacts'`): the
 *   engine's receiver-side gate (issue #405) reads the field LIVE from the
 *   host settings; `policy()`/`setPolicy()` record the decision through
 *   the `settings:dm_policy` settings command (the client's memory-only
 *   record for an SDK host, the persisted store for the SPA — the same
 *   event both ways). `'contacts'` arms the gate (issue #405's contact
 *   definition: an open channel on any backing, an out-of-band ✓ mark, or
 *   a knock-accepted conversation).
 * - TOFU PINNING / VERIFICATION helpers: `pinStatus(key)` (the pin, its
 *   fingerprint and the ✓ mark — the store is the engine's resolved
 *   persistence adapter, so the zero-trace `'none'` mode pins per-session
 *   in memory), `setVerified(key, verified)` (the out-of-band mark, with
 *   the state mirror the SPA's header writes), `peerFingerprint(peerId)`
 *   (the KEYS-DERIVED fingerprint — the TOFU anchor, never the spoofable
 *   self-declaration) and `verifyContact(peerId, scanned)` (the QR
 *   verification flow's core: parse-free canonical comparison against the
 *   live fingerprint; on match the ✓ mark is stored. The jsqr DECODER is
 *   NOT imported here — a host that wants camera scanning uses its own
 *   decoder and feeds the payload text; the `jsqr` package keeps loading
 *   lazily where it does today, and a host without it never downloads it).
 * - THE OPTIONAL GLOBAL SIGNAL-SWARM FLOW (spec §12.5, opt-in, OFF by
 *   default — the default `createGritosClient` never joins the knock
 *   swarm): `dm.global.setEnabled(true)` joins the well-known swarm
 *   through the engine's settings-bound seam (announcing nickname +
 *   fingerprint to every opt-in peer — the documented cost), `presence()`,
 *   `knock(fp, note?)`, `pendingKnocks()`/`acceptKnock(fp)`/
 *   `rejectKnock(fp)`, `send(fp, …)`/`sendTyping(fp, …)` (signal-backed
 *   channels keyed by canonical fingerprint) and the knock consent seams
 *   `onKnock`/`onKnockResolved` (the ONLY capability-specific listeners:
 *   knocks are consent-flow facts, not engine state writes, so they do not
 *   ride `client.on`).
 *
 * CRYPTO GUARANTEES (the issue's acceptance criterion): this module is a
 * pure capability layer — it imports NO crypto module and changes no
 * derivation. Every send/open/accept path below delegates to the engine
 * seams the SPA already drives (`sendDm`, `sendSignalDm`, `acceptKnock`),
 * which run the untouched v4 header-authenticated sealing
 * (`src/lib/crypto/dm.ts`), the session-ephemeral forward-secrecy
 * derivation (`src/lib/crypto/sessionEphemeral.ts`) and the TOFU pin
 * discipline (`src/lib/tofu.ts`). The unit tests drive real keypairs end
 * to end over the fake transport and pin the sealed-wire facts.
 *
 * LIFECYCLE: attach only to a live client (structured
 * `CoreError('client_destroyed')` otherwise; `module_already_attached` on
 * a double attach). The returned client wraps `destroy()`/`panic()` so the
 * knock seams detach first; the engine's own teardown clears the swarm and
 * every registry either way.
 */

import { canonicalFingerprint } from '../../crypto/dm'
import { appHost, settingsHost } from '../../core/host'
import {
  acceptKnock,
  getPendingKnocks,
  getSignalPresence,
  isGlobalDmEnabled,
  knockPeer,
  noteGlobalDmSettingChanged,
  onKnock,
  onKnockResolved,
  rejectKnock,
  sendSignalDm,
  sendSignalDmTyping,
  setGlobalDmEnabled,
  type KnockResolution,
  type SignalKnock,
} from '../../p2p/signalChannel'
import { openDmChannel, sendDm, sendDmTyping } from '../../p2p/roomManager'
import {
  getTofuFingerprint,
  isTofuVerified,
  setTofuVerified,
} from '../../tofu'
import { parseContactFingerprint } from '../../qrScan'
import type { DmChannel, DmPolicy } from '../../core/types'
import type { Envelope } from '../../p2p/protocol'
import type { GritosClient } from '../types'
import {
  assertClientLive,
  beginCapabilityAttach,
  createAttachmentRegistry,
  extendClientWith,
  type CapabilityClient,
} from '../capabilities'

/** The module's attachment registry (one attachment per client). */
const attachedClients = createAttachmentRegistry()

/**
 * Options of `withDirectMessages(client, opts)`. All optional; omitted
 * fields leave the host's current behavior untouched.
 */
export interface DirectMessagesOptions {
  /**
   * Initial DM acceptance gate (issue #405). When present, the value is
   * recorded at attach time through the `settings:dm_policy` command;
   * absent, the host's current value stands (the documented default is
   * `'everyone'` — any peer sharing a room can open a room-backed DM).
   * Change it any time with `dm.setPolicy()`.
   */
  readonly dmPolicy?: DmPolicy
}

/** Options of the DM send seams (the room and the signal backing share the shape). */
export interface DmSendOptions {
  /**
   * Self-destruct lifetime in whole seconds (30–3600), riding the sealed
   * envelope's authenticated header (issue #96). Out-of-bounds values are
   * refused by the seal-side guard exactly like the room path — the
   * message is not sent and only the local queued echo (if any) appears.
   */
  readonly ttl?: number
  /** Wire id of the DM message being replied to (issue #388). */
  readonly replyTo?: string
  /** Sender-side plain-text excerpt for the quote header (issue #388). */
  readonly replyExcerpt?: string
  /** Original author's nick for the quote header (issue #388). */
  readonly replyAuthor?: string
}

/**
 * The result of a room-backed DM send: the sealed envelope when it hit the
 * wire, or `null` when it did not — either refused (no identity, unknown
 * or incompatible peer, oversized text) or QUEUED for the peer's
 * availability flip (issue #301: the queued echo row is already visible in
 * `channel(key)` with `queued: true`, so the caller can tell the two cases
 * apart from the state). The envelope's id/nick/ts/reply fields are
 * authenticated on the wire (the v4 header seal).
 */
export type DmSendResult = Envelope | null

/** One signal-swarm presence row (`dm.global.presence()`). */
export interface GlobalDmPresence {
  /** The peer's canonical keys-derived fingerprint (the swarm's identity). */
  readonly fp: string
  readonly nick: string
}

/**
 * The optional global signal-swarm flow (spec §12.5). OFF by default:
 * `createGritosClient` never joins the knock swarm; joining is this
 * namespace's explicit `setEnabled(true)` — a documented privacy trade
 * (IP, fingerprint and nickname become visible to every opt-in peer).
 */
export interface GlobalDmFlow {
  /** Whether the swarm is currently joined. */
  enabled(): boolean
  /**
   * Joins (`true`) or leaves (`false`) the signal swarm. Leaving wipes
   * every piece of swarm state (channels flip unavailable, boards and
   * budgets die, a live signal-bound call ends) — the engine's teardown
   * pass, unchanged.
   */
  setEnabled(on: boolean): void
  /** The current opt-in peers (canonical fingerprint + nickname). */
  presence(): readonly GlobalDmPresence[]
  /**
   * Knocks a present peer for consent (the outbound flow). Throws the
   * engine's `KnockError` when the swarm is off, the peer is absent or the
   * knock is invalid — the typed refusal, verbatim.
   */
  knock(fp: string, note?: string): void
  /** The inbound knocks awaiting a consent decision (the card's rows). */
  pendingKnocks(): readonly SignalKnock[]
  /**
   * Accepts an inbound knock: the sender is told and the signal-backed
   * channel opens on BOTH sides (the consent record — issue #405's contact
   * branch (c) reads exactly this channel).
   */
  acceptKnock(fp: string): void
  /** Rejects an inbound knock (the sender's knock resolves as refused). */
  rejectKnock(fp: string): void
  /**
   * Sends a sealed DM over the signal swarm (`true` when the envelope hit
   * the wire; `false` when refused or queued — the queued echo row is
   * visible in `client.getDms()` under the peer's canonical fingerprint).
   * The sealing is the SAME untouched v4/ephemeral path the room backing
   * uses; only the transport differs.
   */
  send(fp: string, text: string, opts?: DmSendOptions): Promise<boolean>
  /** §7.1 typing signal over the signal swarm (best-effort, like the SPA). */
  sendTyping(fp: string, active: boolean): void
}

/**
 * The DM capability handle mounted at `client.dm` by
 * `withDirectMessages(client, opts)`.
 */
export interface DirectMessagesCapability {
  // -- room-backed conversations (RF-04) -----------------------------------
  /**
   * Opens (or reuses) the room-backed DM channel with a connected peer:
   * syncs the TOFU pin from the keys-derived fingerprint, focuses the
   * channel (the engine's `active_view` write — the client state's unread
   * rule applies) and refreshes availability. `false` when the peer shares
   * no active room.
   */
  open(peerId: string): boolean
  /**
   * Sends a sealed v4 DM to a room-shared peer (see `DmSendResult` for the
   * `null` semantics). The crypto path is the engine's, unmodified.
   */
  send(peerId: string, text: string, opts?: DmSendOptions): Promise<DmSendResult>
  /** §7.1 DM typing signal, directed, flagged `dm` (room backing). */
  sendTyping(peerId: string, active: boolean): void
  /** The live DM channels (room-backed + global — the `client.getDms()` read). */
  channels(): readonly DmChannel[]
  /** One channel by its key (transport peerId / canonical fingerprint), or `null`. */
  channel(channelKey: string): DmChannel | null
  /**
   * The KEYS-DERIVED identity fingerprint of a room-shared peer (the TOFU
   * anchor, canonical form), or `null` before the peer's `keys` announce
   * landed. Never the envelope's self-declared `nick`/`from` pair.
   */
  peerFingerprint(peerId: string): string | null

  // -- acceptance policy (issue #405) ---------------------------------------
  /** The current acceptance gate (`'everyone' | 'contacts'`). */
  policy(): DmPolicy
  /**
   * Sets the acceptance gate. `'contacts'` arms the engine's receiver-side
   * contact gate (open channel on any backing, out-of-band ✓ mark, or
   * knock-accepted conversation) and announces the `dmGate` caps bit to
   * room peers (the next presence announce); `'everyone'` restores the
   * open default.
   */
  setPolicy(policy: DmPolicy): void

  // -- TOFU pinning / verification --------------------------------------------
  /**
   * The TOFU state of one channel key (transport peerId for room-backed
   * channels, canonical fingerprint for global ones — the same keys the
   * pin store uses): whether a pin exists, WHICH fingerprint is pinned
   * (first-seen wins forever) and whether the out-of-band ✓ mark is set.
   */
  pinStatus(key: string): { pinned: boolean; fingerprint: string | null; verified: boolean }
  /**
   * Stores (or revokes) the out-of-band ✓ mark on the key's EXISTING pin —
   * the user confirmed the fingerprint with the peer through another
   * channel. No pin → a no-op (nothing to verify). The client state mirror
   * fires `dm:verified` on the base event stream.
   */
  setVerified(key: string, verified: boolean): void
  /**
   * The QR verification flow's core (the SPA's QrVerifyModal comparison,
   * minus the camera): parses the scanned payload text into a fingerprint,
   * canonical-compares it against the peer's LIVE keys-derived fingerprint
   * and — on an exact match — stores the ✓ mark on the channel key's pin.
   * Resolves `'verified'` / `'mismatch'` / `'unknown-peer'` (the peer's
   * fingerprint never landed) / `'invalid-payload'` (the scanned text is
   * not a contact fingerprint). No keyChange can be silenced by this: a
   * live fingerprint that differs from the pinned one keeps its
   * `dm:key_changed` warning regardless of any mark.
   */
  verifyContact(
    peerId: string,
    scannedPayload: string,
  ): Promise<'verified' | 'mismatch' | 'unknown-peer' | 'invalid-payload'>

  // -- the optional global signal-swarm flow (§12.5, OFF by default) --------
  /** The knock-swarm namespace (join is opt-in; see `GlobalDmFlow`). */
  readonly global: GlobalDmFlow
  /**
   * Subscribes inbound knocks (the consent card's feed). Returns the
   * unsubscribe function. Detached by `destroy()`/`panic()` — and by the
   * engine's own teardown either way.
   */
  onKnock(handler: (knock: SignalKnock) => void): () => void
  /**
   * Subscribes OUTGOING knock resolutions (`{ fp, accepted }`, fired once
   * per acked knock — a knock dropped without an ack never resolves).
   * Returns the unsubscribe function.
   */
  onKnockResolved(handler: (resolution: KnockResolution) => void): () => void
}

/**
 * Attaches the E2EE direct-messages capability to a live client (see the
 * module docblock for the full contract). Returns the client extended with
 * the `dm` namespace; the capability's subscriptions die with the client's
 * `destroy()`/`panic()`.
 *
 * Intended subpath mapping (#437): `@gritos/core/dm` → this module.
 */
export function withDirectMessages(
  client: GritosClient,
  options: DirectMessagesOptions = {},
): CapabilityClient<'dm', DirectMessagesCapability> {
  const releaseAttach = beginCapabilityAttach(client, 'dm', attachedClients)

  if (options.dmPolicy !== undefined) {
    settingsHost.setSettings({ dmPolicy: options.dmPolicy })
  }

  const knockUnsubscribers: (() => void)[] = []

  const global: GlobalDmFlow = {
    enabled: () => isGlobalDmEnabled(),
    setEnabled(on: boolean): void {
      assertClientLive(client)
      // The engine's settings-bound seam (the SPA's settings subscription
      // performed exactly these two steps): the settings write lands
      // through the `settings:global_dm` command, then the join/leave
      // reaction runs — ON joins the well-known swarm (+ announces on the
      // first peer join), OFF tears every piece of swarm state down.
      setGlobalDmEnabled(on)
      noteGlobalDmSettingChanged()
    },
    presence: () => getSignalPresence(),
    knock(fp: string, note?: string): void {
      assertClientLive(client)
      knockPeer(fp, note)
    },
    pendingKnocks: () => getPendingKnocks(),
    acceptKnock(fp: string): void {
      assertClientLive(client)
      acceptKnock(fp)
    },
    rejectKnock(fp: string): void {
      assertClientLive(client)
      rejectKnock(fp)
    },
    async send(fp: string, text: string, opts?: DmSendOptions): Promise<boolean> {
      assertClientLive(client)
      return sendSignalDm(fp, text, opts?.ttl, {
        ...(opts?.replyTo !== undefined ? { replyTo: opts.replyTo } : {}),
        ...(opts?.replyExcerpt !== undefined ? { replyExcerpt: opts.replyExcerpt } : {}),
        ...(opts?.replyAuthor !== undefined ? { replyAuthor: opts.replyAuthor } : {}),
      })
    },
    sendTyping(fp: string, active: boolean): void {
      assertClientLive(client)
      sendSignalDmTyping(fp, active)
    },
  }

  const capability: DirectMessagesCapability = {
    open(peerId: string): boolean {
      assertClientLive(client)
      return openDmChannel(peerId)
    },

    async send(peerId: string, text: string, opts?: DmSendOptions): Promise<DmSendResult> {
      assertClientLive(client)
      return sendDm(peerId, text, opts?.ttl, {
        ...(opts?.replyTo !== undefined ? { replyTo: opts.replyTo } : {}),
        ...(opts?.replyExcerpt !== undefined ? { replyExcerpt: opts.replyExcerpt } : {}),
        ...(opts?.replyAuthor !== undefined ? { replyAuthor: opts.replyAuthor } : {}),
      })
    },

    sendTyping(peerId: string, active: boolean): void {
      assertClientLive(client)
      sendDmTyping(peerId, active)
    },

    channels: () => client.getDms(),

    channel(channelKey: string): DmChannel | null {
      return client.getDms().find((channel) => channel.peerId === channelKey) ?? null
    },

    peerFingerprint(peerId: string): string | null {
      // The keys-derived fingerprint from the joined rooms' peer records
      // (the engine derives it from the announced raw key — never the
      // spoofable presence self-declaration). Canonical form, the same the
      // TOFU comparisons use.
      for (const room of client.getRooms()) {
        const peer = room.peers.find((entry) => entry.id === peerId)
        if (peer !== undefined && peer.fingerprint !== null) {
          try {
            return canonicalFingerprint(peer.fingerprint)
          } catch {
            return null
          }
        }
      }
      return null
    },

    policy: () => settingsHost.settings.dmPolicy,

    setPolicy(policy: DmPolicy): void {
      assertClientLive(client)
      settingsHost.setSettings({ dmPolicy: policy })
    },

    pinStatus(key: string): { pinned: boolean; fingerprint: string | null; verified: boolean } {
      const fingerprint = getTofuFingerprint(key)
      return {
        pinned: fingerprint !== null,
        fingerprint,
        verified: isTofuVerified(key),
      }
    },

    setVerified(key: string, verified: boolean): void {
      assertClientLive(client)
      // The store write plus the state mirror (the SPA's DmHeader pair) —
      // the `dm:verified` event fires on the base stream.
      setTofuVerified(key, verified)
      appHost.setDmVerified(key, verified)
    },

    async verifyContact(
      peerId: string,
      scannedPayload: string,
    ): Promise<'verified' | 'mismatch' | 'unknown-peer' | 'invalid-payload'> {
      assertClientLive(client)
      const parsed = parseContactFingerprint(scannedPayload)
      if (parsed === null) return 'invalid-payload'
      const live = capability.peerFingerprint(peerId)
      if (live === null) return 'unknown-peer'
      let scannedCanonical: string
      try {
        scannedCanonical = canonicalFingerprint(parsed)
      } catch {
        return 'invalid-payload'
      }
      if (scannedCanonical !== live) return 'mismatch'
      capability.setVerified(peerId, true)
      return 'verified'
    },

    global,

    onKnock(handler: (knock: SignalKnock) => void): () => void {
      assertClientLive(client)
      const unsub = onKnock(handler)
      knockUnsubscribers.push(unsub)
      return () => {
        const index = knockUnsubscribers.indexOf(unsub)
        if (index >= 0) knockUnsubscribers.splice(index, 1)
        unsub()
      }
    },

    onKnockResolved(handler: (resolution: KnockResolution) => void): () => void {
      assertClientLive(client)
      const unsub = onKnockResolved(handler)
      knockUnsubscribers.push(unsub)
      return () => {
        const index = knockUnsubscribers.indexOf(unsub)
        if (index >= 0) knockUnsubscribers.splice(index, 1)
        unsub()
      }
    },
  }

  return extendClientWith(client, 'dm', capability, () => {
    for (const unsub of knockUnsubscribers.splice(0)) unsub()
    releaseAttach()
  })
}
