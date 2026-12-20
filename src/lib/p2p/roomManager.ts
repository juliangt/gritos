import {
  clearUserIdentity,
  getRelaySockets,
  joinRoom as trysteroJoinRoom,
  type JoinRoomConfig,
  type MessageAction,
  type PeerInfo,
  type Room as TrysteroRoom,
  type RoomError,
  setRelayConnectivity,
} from '@trystero-p2p/nostr'
import { resolveTrysteroAppId } from './appId'
import { runtimeGritosConfig } from '../core/config'
import { clearEngineEphemeralStorage } from '../core/storage'
import { announceIdentityNicknameChange } from '../core/identityAnnounce'
import { deriveRoomId, deriveSealedRoomId, newMessageId } from '../crypto/hashes'
import type { DmTransport } from './dmTransport'
// Issue #437 — the feature engines (board/call/fileTransfer/dmTransport) load at
// the first swarm join, before any wire traffic (see ./featureEngines).
import {
  loadFeatureEngines,
  onFeatureEnginesLoaded,
  peekFeatureEngines,
  requireFeatureEngines,
} from './featureEngines'
import type { DmChannel, Message, Peer, RoomStatus, Settings } from '../core/types'
// Issue #431 — the engine ↔ host boundary: host state is read through the
// facades (live getters over the bound CoreStateAdapter) and every write is
// a typed CoreEvent through the sink — the store singletons, the i18n
// runtime and the localized feed builders are no longer imported here.
import { appHost, settingsHost } from '../core/host'
import {
  CoreError,
  coreState,
  emitCoreEvent,
  type CoreLocalizedText,
} from '../core/contract'
import { createEnvelope, buildPresenceCaps, PROTOCOL_VERSION } from './protocol'
import {
  BoundedSeenIds,
  DM_PROTOCOL_VERSION,
  MAX_ENVELOPE_AGE_MS,
  MAX_APP_DATA_PAYLOAD_BYTES,
  MAX_HISTORY_REQUEST,
  MAX_PLAINTEXT_LENGTH,
  MAX_REACT_BATCH,
  REACT_EMOJIS,
  buildAppDataFrame,
  chunkHistBatches,
  derivePeerCompat,
  filterDmForSelf,
  isOversized,
  isWithinFutureSkew,
  markSeen,
  parseAppDataFrame,
  parseEnvelope,
  parseHistBatch,
  parseHistReq,
  parsePresenceCaps,
  parsePresenceMode,
  parseReact,
  parseTopic,
  reactSeenKey,
  shouldProcess,
  validateAppDataTopic,
  validateReceipt,
  MAX_RECEIPT_BATCH,
  type AppDataPayload,
  type Envelope,
  type HistPayload,
  type HistReqPayload,
  type PeerCaps,
  type PingPayload,
  type PongPayload,
  type PresencePayload,
  type ReactEmoji,
  type ReactPayload,
  type ReceiptPayload,
  type RoomModeMarker,
  type TopicPayload,
  type TypingPayload,
} from './protocol'
import {
  computeFingerprint,
  createSessionIdentity,
  loadIdentity,
  persistIdentity,
  regenerateIdentity,
  restoreSessionIdentity,
  type PersistedIdentity,
  type SessionIdentity,
} from '../crypto/identity'
import type { BoardChangeListener, BoardState, DrawOp, Stroke } from './board'
import type {
  CallAcceptPayload,
  CallCancelPayload,
  CallDeclinePayload,
  CallDeclineReason,
  CallHangupPayload,
  CallInvitePayload,
  CallLadderState,
  CallMedia,
  CallPhase,
  CallQualityPayload,
  CallQualityPref,
  CallSession,
  CallStatsSample,
  CallTier,
  SampleVerdict,
} from './call'
import {
  ensureEphemeralSession,
  setEphemeralSession,
  type EphemeralSession,
} from '../crypto/sessionEphemeral'
import { isValidNickname, sanitizeRemoteNick } from '../nickname'
import {
  canonicalFingerprint,
  clearDmKeyCache,
  decryptDm,
  dmHeaderAad,
  encryptDm,
  getCachedDmKeyV3,
  sealDmEnvelope,
} from '../crypto/dm'
import { mentionsNickname } from '../markdown/parse'
import {
  decryptRoomMessage,
  deriveRoomKey,
  deriveSealedRoomKey,
  encryptRoomMessage,
} from '../crypto/roomKey'
// Issue #436 — the binary AES-GCM seal the app-data frames use in keyed
// rooms: the same non-extractable room key, the same IV‖ct wire shape as
// the §12.4 file chunks (raw bytes, no base64).
import { ChunkCipherError, openChunk, sealChunk } from '../crypto/chunkCipher'
import {
  classifyLink,
  type LinkPath,
  type StatsLike,
  type StatsReportLike,
} from './transportStats'
import {
  onOffline,
  onOnline,
  onVisibilityVisible,
  recoveryExclusionsHold,
  type NetWatchDecision,
  type NetWatchFacts,
  type NetWatchRoomFacts,
  type NetWatchTransition,
} from './netWatch'
import { dropRecentRoom, pushRecentRoom, removeRecentRoom, saveRecentRooms } from '../recentRooms'
import { getTofuFingerprint, isTofuVerified, pinMatchesFingerprint, pinTofuFingerprint } from '../tofu'
import type {
  FileAbortPayload,
  FileAckPayload,
  FileEndPayload,
  FileMeta,
  FileTransferHost,
  SendFileOutcome,
  TransferKeyContext,
} from './fileTransfer'
import {
  aggregateStats,
  emptyStatsCounters,
  parseWireBytes,
  reduceStats,
  type RoomStatsFold,
  type StatsCounters,
  type StatsEvent,
  type StatsHudSnapshot,
  type WireBytesSample,
} from './statsHud'

/**
 * The single Trystero surface of the app (plan.md §3 architecture rules:
 * only this module may import trystero). Multi-room core — spec §6.3/§6.5:
 * a Map<roomId, RoomConnection>; each connection encapsulates its Trystero
 * room, its 22 registered actions (§7.1) and its status heuristic, and feeds
 * the Zustand store (§8.1).
 *
 * M3 adds the E2EE DM path (RF-04, §9.2): received raw public keys are kept
 * per peer (with their crypto-trusted fingerprints), `sendDm` derives the
 * shared key (ECDH → HKDF, cached in memory per session), encrypts with
 * AES-GCM and broadcasts a `dm` Envelope addressed with `to`; the receive
 * path filters non-recipients (§7.3), decrypts with the sender's key and
 * feeds the `dms` store channels, including unread, receipts, typing and
 * the `available` flag recomputed on every peer/room change. Incoming DMs
 * are surfaced to the notifications layer through the `onDmReceived` seam.
 *
 * M4 adds password rooms (RF-05, §9.3): joining with a password derives the
 * roomId (§9.4, the room becomes undiscoverable without it) and starts the
 * PBKDF2 room key, held in session memory only. Outgoing `chat` envelopes
 * are sealed `{enc: true, iv, body: base64(IV ‖ ct)}` (order-preserving
 * chain); incoming ones are opened with the room key, or stored as the
 * "🔒 mensaje cifrado" placeholder when they cannot be opened — never as
 * raw ciphertext. Typing, receipts and presence stay plaintext. Leaving
 * discards the key; a reload re-derives it from the re-entered password.
 *
 * Issue #22 enforces TOFU on the `keys` path: the first fingerprint seen
 * per peer is pinned under `gritos:tofu` (lib/tofu); a later, different
 * one keeps the pin as the displayed identity and flags the DM channel
 * (`keyChanged`) instead of silently rotating the shown fingerprint. The
 * live key still feeds the DM crypto so conversations keep working.
 *
 * Issue #93 (spec §12.1) — DM forward secrecy on the wire: every connection
 * also registers the directed `ephkeys` action announcing the
 * session-ephemeral ECDH P-256 public key (lib/crypto/sessionEphemeral,
 * memory-only). Received ephemeral keys land in per-connection maps for the
 * v2 DM derivation; their fingerprints are never TOFU-pinned and never
 * displayed — the long-lived identity key stays the TOFU anchor. The DM
 * send/receive flow runs v2: envelopes carry `v: DM_PROTOCOL_VERSION` and
 * Since issue #138 (spec §9.2) the derivation runs v3: keys derive over
 * the ephemeral pairs PLUS the two identity×ephemeral ECDH terms (the
 * announced identity raw key in), with both fingerprint pairs in the HKDF
 * salt — deriving requires the identity private key of one end, so a
 * copied identity public key cannot impersonate. A connected peer that
 * never announces `ephkeys` (a pre-#93 build) gets an explicit legacy
 * state — `sendDm` refuses (the derivation has no ephemeral announce to
 * ECDH over) and the channel flags it — instead of the silent message loss
 * of §12.1's mixed-room degradation.
 *
 * Issue #298 (spec §7.1/§12.1) — the presence announce carries the coarse
 * `caps: {pv, dmPv}` capability field (`buildPresenceCaps`, strictly parsed
 * drop-whole on receive), and the binary legacy flag generalizes into the
 * three-state per-peer `PeerChannelCompat` (`derivePeerCompat`) recomputed
 * for both DM paths: a peer whose announced DM format version differs from
 * ours is `formatIncompatible`, one with no signal at all stays `legacy`.
 *
 * Issue #95 — local moderation: the mute list (`gritos:settings`
 * .mutedFingerprints, keyed by identity fingerprint) gates the receive
 * paths. A muted author's room chat drops before the store append, the
 * mention seam and the receipt queue; directed dms are ignored before any
 * decrypt work (no channel opens); typing flags and join/leave system
 * lines never surface. Receipts and ping/pong still process — they keep
 * the transport honest (✓✓ and latency dots). Content gates resolve the
 * peerId → fingerprint on the keys-derived map and an envelope arriving
 * before that fingerprint is known fails open (see `isMuted`); the
 * join/leave line gate additionally consults the announced `presence` fp
 * (see `mutedFingerprint`).
 *
 * Issue #149 — the list can only ever be keyed by keys-derived (or
 * TOFU-pinned) fingerprints: `Peer.fingerprint` never holds the declared
 * `presence` fp (a peer that withholds `keys` simply shows no fingerprint,
 * and the UI offers no mute or copy affordance for it), so the fail-open
 * pass above can never bypass an existing entry and a spoofed declaration
 * can never add one — the line-gate fallback on the announced fp can only
 * suppress the spoofer's OWN join line.
 *
 * Issue #98 — emoji reactions: one more action, `react` (spec §7.1), same
 * cosmetic control-plane class as receipts and typing (spec §9.5). Phase 1
 * wires the protocol only: broadcast by default (every peer maintains
 * counts), directed via the optional `to` field for DM reactions (they ride
 * the room swarm targeted at the peer so they never leak to the room).
 * Receive path: mute gate → `parseReact` (whitelist/caps) → foreign-`to`
 * drop → per-peer rate cap (REACT_RATE_CAP/min) → payload dedup through the
 * connection's BoundedSeenIds → delivery through the `onReact` seam. Phase 2
 * subscribes to that seam to maintain state (dropping unknown message ids
 * there, silently); nothing persists and nothing notifies, ever.
 *
 * Issue #102 — opt-in history gossip, phase 1 (protocol): two more actions,
 * `hist-req {n}` (a peer asks for the last n ≤ 50 messages) and
 * `hist {batch}` (replayed chat envelopes, ≤ 20 per batch, sender-chunked
 * by encoded size under the 64 KB payload cap via `chunkHistBatches`).
 * Receive path of both: mute gate (a muted sharer drops before any parse,
 * the same pre-process gate as every action) → pure validation
 * (`parseHistReq`/`parseHistBatch`) → per-peer rolling rate caps (1
 * hist-req/min, 6 hist batches/min) → for `hist` per envelope: the
 * future-skew bound (the ONE freshness check the replay path keeps — the
 * MAX_ENVELOPE_AGE_MS age window is BYPASSED, the whole point of gossip)
 * and the connection's BoundedSeenIds dedup (replay flood prevention that
 * also makes a later LIVE resend of the same id dedup). Survivors are
 * delivered through the `onHistRequest`/`onRecovered` seams ONLY — no store
 * append at the transport level, no unread, no mention, no receipt, no
 * typing (✓✓ means live delivery). Phase 2 wired the CONSENT side at module
 * level (`respondToHistoryRequest`): a delivered hist-req is honored ONLY
 * while `gritos:settings`.shareHistory is on (default silence), with at
 * most the last `n` chat rows of the in-memory feed — never system lines,
 * encrypted placeholders or already-expired rows. Phase 3 wires the
 * recovered-state append at module level (`appendRecoveredToStore`: the
 * 50-per-join recipient cap, the muted-AUTHOR gate, receiver-clock TTL and
 * the `recovered: true` rows under the "messages recovered from peers" separator)
 * plus the request side the UI card drives (`requestHistory`, the
 * per-room HISTORY_ASK_RATE_CAP budget with the §10.3 park-while-searching
 * flush).
 *
 * Issue #103 (spec §12.4) — P2P file transfer, phase 3 (engine): five more
 * actions, registered in §12.4's reading order after `hist` and before
 * `ping`/`pong` (`file-meta` → binary `file-chunk` → `file-ack` →
 * `file-end` → `file-abort`). This module stays the thin shim: it drops
 * muted senders BEFORE any parse (all five actions are content, issue #95),
 * hands each handler a `FileTransferHost` (room id, live room key, mute
 * gate, `resolveTransferKey`, directed sends) and delegates the whole
 * machine — validation, credit window, framing, caps, state, blob
 * assembly — to `lib/p2p/fileTransfer.ts`. Lifecycle hooks: peer leaves
 * and connection teardowns fail that room's transfers (no resume, §12.4),
 * a fresh mute aborts the muted peer's active transfers (with
 * `file-abort`), identity regeneration invalidates every transfer (the
 * §12.2 seam, wired at module load like the react/history subscriptions),
 * and the panic path calls the engine's abortAll directly (lib/panic.ts).
 *
 * Issue #300 (spec §12.7) — the shared drawing board, room-engine phase:
 * five more actions (`draw` → `draw-req` → `draw-log` → `draw-undo` →
 * `draw-clear`, registered after `file-abort` and before `ping`/`pong`),
 * all cosmetic-class (§9.5): mute gate BEFORE any parsing in every shim,
 * strict validation through lib/p2p/board.ts's pure parsers (drop-whole,
 * silent), per-peer rolling rate caps, author-scoped mutation keyed on the
 * sender's transport peer id. The boards live ENGINE-side (each
 * connection's `board` field — the `transferRecords` precedent), read by
 * the UI through the `getBoardSnapshot`/`onBoardChange` seams and mutated
 * only through `sendDrawOp`/`sendDrawUndo`/`sendDrawClear`; the catch-up
 * copies the hist-req/hist mold (`requestBoardSync` asks once per room per
 * minute, parked while searching; peers holding strokes answer with
 * `takeLogBatches` `draw-log` batches). Memory-only: the board dies with
 * the connection (teardown/panic) and in the identity-regeneration sweep —
 * nothing persists and nothing touches the message pipeline (R2/R5).
 *
 * Issue #294 — receive-path hardening for keyed rooms (password rooms today,
 * sealed rooms once they exist): a room holding a room key only accepts
 * SEALED chat — an `enc:false` chat envelope arriving on a keyed connection
 * is discarded under §7.3 silence (no append, no receipt, no mention seam),
 * so a link-only stranger can never inject readable rows into a swarm it
 * joined without the key. And because a failed seal is the one feed write a
 * key-less stranger can still force (each garbage `enc` envelope would
 * otherwise append an encrypted placeholder), placeholder appends are
 * bounded per peer with the rolling PLACEHOLDER_RATE_CAP budget — excess is
 * dropped, though the receipt still answers the transport (receipts answer
 * delivery, never readability). Honest peers are untouched: they always
 * seal, and a genuinely failed single message stays well inside the cap.
 *
 * Testability: the Trystero `joinRoom` function sits behind an injectable
 * factory (`setJoinRoomFactory`) so tests drive the manager with a fake.
 *
 * Issue #153 — nickname display authority: the nickname a peer ANNOUNCES in
 * `presence` (bound to its DTLS-authenticated transport identity) is the
 * trusted display source. Feed rows and DM channel labels resolve it first
 * (the UI renders `peers[authorId].nickname` while the author is present;
 * the spoofable per-envelope `nick` is display-only and surfaces for
 * departed authors and recovered rows); the DM label is created AND
 * refreshed from the announced source, and the DM/mention notifications name
 * the sender by it. The envelope `nick` stays on the wire (it seeds a new
 * channel whose sender has no presence entry, labels rows of departed
 * authors and recovered rows) — but never refreshes a label, and the §9.5
 * duplicate-nickname disambiguation (RF-06) runs on the announced source.
 */

/**
 * Issue #288 / #431 — Trystero's default Nostr relay pool. The catalog is
 * DEFINED in lib/relays.ts (the pure relay module) so the relay picker and
 * the settings UI never pull this engine into their module graph; this
 * re-export keeps the engine's existing consumers working. The transport
 * itself needs no literal: an empty `trackers` list already means "the
 * library's own defaults" (buildSwarmConfig only overrides with a
 * non-empty list).
 */
export { DEFAULT_RELAY_URLS } from '../relays'

/** RF-02 — normalized names: 1–32 chars of [a-z0-9_-]. */
export const ROOM_NAME_PATTERN = /^[a-z0-9_-]{1,32}$/

/**
 * §10.3 heuristic — no CONNECTION to any tracker within 15 s → 'error'
 * (issue #125: a peerless room with an open relay socket stays 'searching'
 * and the check re-arms; peer activity still disarms instantly).
 */
export const ERROR_HEURISTIC_MS = 15_000

/** RF-03 — a typing signal expires after 4 s. */
export const TYPING_TTL_MS = 4_000

/** §7.1 — receiver receipts are batched with this debounce before sending. */
export const RECEIPT_DEBOUNCE_MS = 300

/**
 * Issue #36 — a peer may trigger at most this many join/leave system feed
 * lines per rolling SYSTEM_LINE_RATE_WINDOW_MS. Presence and peer churn are
 * forgeable in the trustless mesh (spec §9.5), so without a cap repeated
 * rejoins (or forged announcements) could spam the feed and evict real
 * history through the 500-message FIFO. Only lines beyond the cap are
 * dropped: the first announcements of a peer always go through.
 */
export const SYSTEM_LINE_RATE_CAP = 3

/** Rolling window over which SYSTEM_LINE_RATE_CAP applies. */
export const SYSTEM_LINE_RATE_WINDOW_MS = 60_000

/**
 * Issue #98 — reactions are cosmetic control-plane traffic (spec §9.5), so a
 * peer may deliver at most this many `react` payloads per peer per rolling
 * REACT_RATE_WINDOW_MS; excess is dropped before any state can churn (the
 * same posture as SYSTEM_LINE_RATE_CAP for join/leave lines: the mesh is
 * trustless, so receive-path caps are the only flood defense).
 */
export const REACT_RATE_CAP = 30

/** Rolling window over which REACT_RATE_CAP applies. */
export const REACT_RATE_WINDOW_MS = 60_000

/**
 * Issue #102 — history-gossip receive-path rate caps (per peer, rolling
 * windows, the same trustless-mesh posture as REACT_RATE_CAP). A peer may
 * ask at most HISTORY_REQ_RATE_CAP times per rolling
 * HISTORY_REQ_RATE_WINDOW_MS via `hist-req` (one explicit ask per minute;
 * the phase-3 request UX rate-limits its own side too), and may deliver at
 * most HISTORY_RATE_CAP `hist` batches per rolling HISTORY_RATE_WINDOW_MS —
 * with the MAX_HISTORY_BATCH count cap that bounds gossip ingestion at
 * 6 × 20 = 120 messages/min/peer.
 */
export const HISTORY_REQ_RATE_CAP = 1
export const HISTORY_REQ_RATE_WINDOW_MS = 60_000
export const HISTORY_RATE_CAP = 6
export const HISTORY_RATE_WINDOW_MS = 60_000

/**
 * Issue #102 phase 3 — the REQUEST side's own politeness cap (per room
 * connection, rolling window): this tab may dispatch at most one `hist-req`
 * per room per minute through `requestHistory`, whether it sent live or
 * parked it while the room was still hunting for peers (§10.3). It bounds
 * the card flow ("repeated asks rate-limited") on top of the receivers'
 * per-peer HISTORY_REQ_RATE_CAP — a rejoin gets a fresh connection and thus
 * a fresh local budget, but every receiving peer still caps the wire rate.
 */
export const HISTORY_ASK_RATE_CAP = 1
export const HISTORY_ASK_RATE_WINDOW_MS = 60_000

/**
 * Issue #294 — a peer may force at most this many encrypted-placeholder
 * feed rows per peer per rolling PLACEHOLDER_RATE_WINDOW_MS (the
 * `consumeRollingBudget` discipline of every receive-path cap above). The
 * failed-seal append is the one feed write a key-less stranger can still
 * force on a keyed connection (a sealed room is joinable without the key),
 * and unbounded it would flood every member's feed with placeholder rows
 * (500-message FIFO displacement) and unread badges. 20/min/peer is loose
 * enough that honest traffic never notices — a wrong-password session
 * renders one placeholder per received message, and one-off seal failures
 * are single events — and tight enough to bound the flood. The cap gates
 * ONLY the placeholder append: successfully opened rows are never capped,
 * and the receipt still answers the transport for dropped placeholders
 * (receipts answer delivery, not readability).
 */
export const PLACEHOLDER_RATE_CAP = 20

/** Rolling window over which PLACEHOLDER_RATE_CAP applies. */
export const PLACEHOLDER_RATE_WINDOW_MS = 60_000

/**
 * Issue #436 — the app-data channel's per-peer receive cap: a peer may
 * deliver at most this many `app-data` messages per rolling
 * APP_DATA_RATE_WINDOW_MS; excess is dropped before any listener dispatch
 * (the `consumeRollingBudget` discipline of every receive-path cap above —
 * the mesh is trustless, so receive-path caps are the only flood defense).
 * App data is application-chosen traffic (game ticks, cursor presence), so
 * the default sits ABOVE the human-paced caps (react 30/min) but far below
 * flood rates: 120/min ≈ 2 sustained messages/s/peer. Configurable by the
 * SDK host through `configureAppDataRateLimit` (clamped to
 * APP_DATA_RATE_CAP_MAX) — the receivers' cap is the durable defense, the
 * same sender-side budget shares the window.
 */
export const APP_DATA_RATE_CAP = 120

/** Rolling window over which APP_DATA_RATE_CAP applies. */
export const APP_DATA_RATE_WINDOW_MS = 60_000

/** Issue #436 — the clamp ceiling of `configureAppDataRateLimit` (per minute). */
export const APP_DATA_RATE_CAP_MAX = 600

/**
 * Issue #102 phase 3 — the RECIPIENT-side recovery cap: at most this many
 * recovered messages are appended per join session per room (a counter on
 * the connection, freed with it). Excess envelopes of later batches are
 * dropped silently — gossip must not be able to stuff a feed beyond what a
 * live session could have held, and the sharer's own slice is already
 * bounded by the same 50-message figure (MAX_HISTORY_REQUEST).
 */
export const MAX_RECOVERED_PER_JOIN = MAX_HISTORY_REQUEST

/**
 * Issue #20 — the §10.3 local chat queue (envelopes typed while the room has
 * no DataChannel) holds at most this many envelopes; the oldest is dropped.
 */
export const PENDING_CHATS_CAP = 100

/**
 * Issue #301 (task 3, R3) — the bounded resend engine's per-message cap: at
 * most this many WIRE attempts per envelope (the initial send included).
 * Beyond it the entry drops from `unacked` silently — the row keeps its
 * honest ✓ ('sent'); nothing renders exhaustion (no new UI states).
 */
export const MAX_RESEND_ATTEMPTS = 3

/**
 * Issue #301 (task 3, R3) — the author-side safety margin shaved off the
 * freshness wall: an envelope is only worth resending while a receiver
 * would still accept it (`isWithinFreshnessWindow` drops arrivals older
 * than MAX_ENVELOPE_AGE_MS, issue #19), so every resend must land at least
 * this long BEFORE that wall — a shot fired inside the margin provably
 * arrives dead. TTL'd envelopes apply the same margin to their own shorter
 * life; queued (never-sent) DMs apply it to the wait itself.
 */
export const RESEND_FRESHNESS_MARGIN_MS = 15_000

/**
 * Issue #301 (task 3, R3) — the per-trigger burst cap, mirroring the #102
 * `hist` batch scale (≈ 20 envelopes / 48 KiB): ONE trigger event sends at
 * most this many envelopes, so a rejoin stampede (or an `online` recovery)
 * cannot flood the mesh with every unacked message at once. Envelopes beyond
 * the cap stay unacked for the next trigger.
 */
export const MAX_RESEND_BURST = 20

/** Uncompressed ECDH P-256 public key: 0x04 ‖ X ‖ Y = 65 bytes (§9.1). */
export const RAW_PUBLIC_KEY_LENGTH = 65

/** Trystero joinRoom signature — the injection seam used by the tests. */
export type TrysteroJoinRoom = typeof trysteroJoinRoom

/**
 * Issue #125 — the live relay (tracker) sockets Trystero holds, keyed by
 * relay URL. Structural on purpose: the heuristic only reads `readyState`
 * and the DOM `WebSocket` type does not exist in the node test environment
 * (mirrors how `TrysteroJoinRoom` keeps the module's single Trystero
 * surface injectable).
 */
export type RelaySockets = Record<string, { readonly readyState: number }>

/** Returns Trystero's current url → relay socket record (`getRelaySockets`). */
export type RelaySocketsProvider = () => RelaySockets

/**
 * RF-02 — exceeding settings.maxActiveRooms rejects with this typed error.
 * Issue #119 — the message is the single-sourced `errors.roomLimitReached`
 * template, resolved through `t` at throw time (these messages surface
 * verbatim in the join popover, the recovery form and /room lines).
 */
/**
 * Issue #431 — the engine's typed join errors speak in STRUCTURED CODES,
 * never localized copy: `code` (+ `params`) is the stable API and `message`
 * is a neutral locale-free fallback (the code itself). The host renders the
 * copy — the SPA maps the codes onto the `errors.*` i18n keys in
 * `src/bootstrap` (`coreErrorMessage`), and the surfaced strings are the
 * exact templates these classes used to resolve through `t` at throw time.
 */
export class RoomLimitError extends CoreError {
  readonly maxRooms: number

  constructor(maxRooms: number) {
    super('room_limit_reached', { count: maxRooms })
    this.name = 'RoomLimitError'
    this.maxRooms = maxRooms
  }
}

/**
 * Issue #291 (R4) — joining (or reconnecting every room) while direct mode
 * is on rejects with this typed error before any state/presence change: a
 * parked relay pool can never settle the signaling lease, so the join would
 * otherwise hang at `searching` until the §10.3 heuristic mis-flags it as an
 * outage. Same single-sourcing as RoomLimitError — via the structured code
 * (`direct_mode_join_blocked`), not a pre-translated message.
 */
export class DirectModeError extends CoreError {
  constructor() {
    super('direct_mode_join_blocked')
    this.name = 'DirectModeError'
  }
}

/** RF-02 — invalid room names reject before any network call. */
export class RoomNameError extends CoreError {
  constructor(rawName: string) {
    super('room_name_invalid', { name: rawName })
    this.name = 'RoomNameError'
  }
}

/** RF-01 — invalid nicknames reject before any state/presence change. */
export class NicknameError extends CoreError {
  constructor(rawNickname: string) {
    super('invalid_nickname', { nickname: rawNickname })
    this.name = 'NicknameError'
  }
}

/** RF-02 normalization: trim + lowercase + whitespace runs → '-'. */
export function normalizeRoomName(name: string): string | null {
  const normalized = name.trim().toLowerCase().replace(/\s+/g, '-')
  return ROOM_NAME_PATTERN.test(normalized) ? normalized : null
}

/** Public, immutable view of a live connection (what the UI may hold). */
export interface RoomConnection {
  readonly roomId: string
  readonly name: string
  /**
   * The §9.3/§9.4 password fact: true only for password rooms. Issue #294 —
   * a sealed room keeps it FALSE (it has no password; discovery is public by
   * design and the mode marker lives in the store's `Room.sealed`), so the
   * password-room chrome (lock badge, recovery form) never engages for it.
   */
  readonly hasPassword: boolean
  /**
   * Issue #142 — the local Trystero peerId, resolved through `getSelf` when
   * the connection joined. Issue #154 correction: 0.27's endpoint identity —
   * the signing key whose public half derives the peerId — is created ONCE
   * per page load (per strategy instance) and shared by every room and the
   * signal swarm, so every connection here holds the SAME value (not one per
   * `joinRoom` call); it changes only when the page reloads.
   */
  readonly selfPeerId: string
  status: RoomStatus
}

/**
 * Issue #300 (spec §12.7) — the five board wire payloads (§7.1). The board
 * module's `DrawOp` union is the REDUCER's vocabulary; on the wire the
 * `kind` discriminant IS the action name, so these aliases strip it back off
 * (the engine attaches/strips it on both paths). Type aliases, not
 * interfaces, per the protocol.ts convention (Trystero's `DataPayload`
 * JSON-value constraint).
 *
 * Issue #300 (task 3) — the optional `dm: true` marker (the `typing` action's
 * `{on, dm: true}` mold) routes board traffic between the TWO board spaces a
 * room swarm carries: absent → the ROOM board (the task 2 broadcast paths),
 * present → the SENDER's room-swarm DM board (the directed `target` sends of
 * the DM paths). Trystero delivers directed and broadcast messages
 * identically to `onMessage`, so the marker is what makes the routing
 * possible at all; it is strictly additive (old builds never read it — their
 * handlers see the bare room shapes) and `isDrawControlPayload`'s
 * unknown-fields-ignored convention keeps `{dm: true}` a valid control
 * payload. A DM op is ALWAYS sent directed at the peer, so the marker plus
 * the target together mean the room board and the other peers never see a
 * DM stroke.
 */
type DrawDmMarker = { readonly dm?: true }
type DrawStrokePayload = { readonly stroke: Stroke } & DrawDmMarker
type DrawLogPayload = { readonly batch: Stroke[] } & DrawDmMarker
type DrawUndoPayload = { readonly ids: string[] } & DrawDmMarker
/** `draw-req` / `draw-clear` carry `{}` (rooms) or `{dm: true}` (DMs). */
type DrawEmptyPayload = DrawDmMarker

/** The wire's DM-marker read (runtime narrowing of the optional flag). */
function isDmBoardPayload(data: unknown): boolean {
  return (data as { dm?: unknown } | null)?.dm === true
}

interface RoomActions {
  presence: MessageAction<PresencePayload>
  /** Trystero delivers binary as ArrayBuffer; we always send Uint8Array. */
  keys: MessageAction<Uint8Array | ArrayBuffer>
  /**
   * Issue #93 (spec §12.1) — session-ephemeral ECDH public key announce,
   * directed like `keys`. Same binary discipline; never TOFU-pinned.
   */
  ephkeys: MessageAction<Uint8Array | ArrayBuffer>
  chat: MessageAction<Envelope>
  dm: MessageAction<Envelope>
  typing: MessageAction<TypingPayload>
  /** Issue #389 — the session-only room topic broadcast; `null` clears. */
  topic: MessageAction<TopicPayload>
  receipt: MessageAction<ReceiptPayload>
  /** Issue #98 — emoji reactions; broadcast, or directed via payload.to. */
  react: MessageAction<ReactPayload>
  /** Issue #102 — history gossip: the request {n ≤ 50} and the batches. */
  'hist-req': MessageAction<HistReqPayload>
  hist: MessageAction<HistPayload>
  /**
   * Issue #103 (spec §12.4) — the five file-transfer actions, in §12.4's
   * registration/reading order (offer, data, credit, close, cancel).
   * `file-chunk` is the binary one (framed `8 B fileId ‖ uint32 BE seq ‖
   * payload`); the rest are tiny JSON payloads.
   */
  'file-meta': MessageAction<FileMeta>
  /** Trystero delivers binary as ArrayBuffer; we always send Uint8Array. */
  'file-chunk': MessageAction<Uint8Array | ArrayBuffer>
  'file-ack': MessageAction<FileAckPayload>
  'file-end': MessageAction<FileEndPayload>
  'file-abort': MessageAction<FileAbortPayload>
  /**
   * Issue #300 (spec §12.7) — the five shared-board actions. The wire payloads
   * carry the board module's `kind` discriminant as the ACTION NAME itself
   * (the §7.1 `{stroke}` / `{}` / `{batch}` / `{ids}` shapes below); the pure
   * parsers in `lib/p2p/board.ts` are the single validation gate.
   */
  /** The live stroke upsert `{stroke}` — broadcast, replace-by-id at receivers. */
  draw: MessageAction<DrawStrokePayload>
  /** The catch-up ask `{}` — broadcast, 1/min per peer both sides (the `hist-req` mold). */
  'draw-req': MessageAction<DrawEmptyPayload>
  /** The catch-up answer `{batch}` — broadcast, chunked by `takeLogBatches`. */
  'draw-log': MessageAction<DrawLogPayload>
  /** The author-scoped undo `{ids}` — receivers drop only the SENDER's strokes. */
  'draw-undo': MessageAction<DrawUndoPayload>
  /** The author-scoped clear `{}` — receivers drop only the SENDER's strokes. */
  'draw-clear': MessageAction<DrawEmptyPayload>
  /**
   * Issue #320 (spec §12.8) — the six peer-call actions, in §12.8's reading
   * order (invite, accept, decline, cancel, hangup, quality). All DIRECTED
   * at the call's counterpart (`target`); the wire payloads are the pure
   * module's shapes (`lib/p2p/call.ts`) and its parsers are the single
   * validation gate.
   */
  /** The ask `{callId, media}` — the callee's consent card, media never rides it. */
  'call-invite': MessageAction<CallInvitePayload>
  /** The consent `{callId, media}` — echoes what was ACTUALLY granted. */
  'call-accept': MessageAction<CallAcceptPayload>
  /** The refusal `{callId, reason}` — declined | busy | unsupported. */
  'call-decline': MessageAction<CallDeclinePayload>
  /** The caller's abort-before-accept `{callId}`. */
  'call-cancel': MessageAction<CallCancelPayload>
  /** The terminator, either direction `{callId}` — the idempotent end. */
  'call-hangup': MessageAction<CallHangupPayload>
  /** The receiver's quality nudge `{callId, tier}` — a sending-tier ceiling. */
  'call-q': MessageAction<CallQualityPayload>
  ping: MessageAction<PingPayload>
  pong: MessageAction<PongPayload>
  /**
   * Issue #436 — the ephemeral app-data channel: ONE fixed wire action
   * whose payload is a self-describing binary frame (`buildAppDataFrame` /
   * `parseAppDataFrame` — version, payload-kind flag, topic, payload).
   * Topics live INSIDE the frame, so no per-topic action registration ever
   * happens (no action-name sprawl, `topic` validation is the only gate)
   * and a topic can never collide with a protocol action at the transport
   * level (`RESERVED_PROTOCOL_ACTIONS` pins the name-level lock too).
   * Mixed-build tolerance is the spike-proven named-action rule (the
   * comment at the `react` registration): an old build never registers
   * `app-data`, parks the reassembled payload without firing a handler and
   * keeps its own actions routing untouched.
   */
  'app-data': MessageAction<Uint8Array | ArrayBuffer>
}

interface RoomInternals extends RoomConnection {
  readonly password?: string
  /**
   * Issue #294 — the sealed-room twin of `password`: the passphrase typed at
   * a sealed join, held in session memory only for `reconnectAll`'s
   * re-derivation (the exact `password` custody pattern). Never persisted,
   * never logged, never linked; it dies with the connection record itself
   * (leaveRoom deletes the record; teardownConnection additionally nulls the
   * derived `roomKey` promise below).
   */
  readonly sealedPassphrase?: string
  /**
   * Issue #386 (task 3, GAP A) — the derivation BRANCH this connection
   * joined with ('sealed' | 'password' | 'public'), fixed in doJoinRoom at
   * the same place the roomId is derived: 'sealed' for a sealed join,
   * 'password' when a positional password was present, 'public' otherwise.
   * The local half of the per-swarm presence marker (`rm`): every presence
   * send of this connection states it, and every received marker is judged
   * against it. Memory-only, like `password`/`sealedPassphrase`; a rejoin
   * re-derives it with the branch's own inputs.
   */
  readonly modeBranch: RoomModeMarker
  /**
   * Issue #386 (task 3, GAP A) — peers whose `presence` announce stated a
   * VALID marker that differs from this connection's `modeBranch`: a
   * different derivation branch dialing into one swarm (the convergence
   * GAP A exists to catch). Nothing they send is processed for the
   * connection's lifetime — the strictest mute: no announce-grace, no
   * un-ignore (the decision came from a VALIDATED announce, §7.3). The
   * transport mesh cannot kick a peer, so the ignore is app-layer only; a
   * reconnect/rejoin of the swarm creates a fresh connection (and a fresh
   * set), which is the honest lifetime.
   */
  readonly ignoredPeers: Set<string>
  /**
   * M4 (§9.3) — derived AES-GCM room key for password rooms, held as a
   * session-memory promise only: never persisted, never in the store.
   * null for public rooms. Issue #294 — the sealed room's
   * `deriveSealedRoomKey` promise occupies the SAME slot, so every consumer
   * (chat seal/open, recovered history, resolveTransferKey, gossip re-seal,
   * receive-path hardening) works for the sealed mode unchanged.
   */
  roomKey: Promise<CryptoKey> | null
  /**
   * M4 — serializes the async per-message sealing so encrypted envelopes
   * reach the wire (or the pending queue) in send order.
   */
  sendChain: Promise<void>
  readonly trystero: TrysteroRoom
  readonly actions: RoomActions
  /**
   * Per-room dedup window — spec §7.3. Issue #20: bounded with FIFO
   * eviction at SEEN_IDS_CAP entries, so a flood of unique envelope ids
   * cannot grow it without bound.
   */
  readonly seenIds: BoundedSeenIds
  /** Raw ECDH public keys per peer, in memory only (§7.1). */
  readonly peerKeys: Map<string, Uint8Array>
  /** Fingerprints derived from the received keys — the crypto-trusted ones. */
  readonly peerKeyFps: Map<string, string>
  /**
   * Issue #93 (spec §12.1) — session-ephemeral ECDH public keys per peer
   * (the `ephkeys` announce), in memory only. The DM v3 derivation ECDHs
   * over these alongside the identity keys (issue #138).
   */
  readonly peerEphKeys: Map<string, Uint8Array>
  /**
   * Issue #93 — fingerprints derived from the received ephemeral keys.
   * NEVER pinned (`gritos:tofu` keeps pinning the identity key, the TOFU
   * anchor) and never displayed: the ephemeral key changes every session.
   */
  readonly peerEphFps: Map<string, string>
  /**
   * Issue #298 (spec §7.1/§12.1) — the `PeerCaps` each peer ANNOUNCED via the
   * `presence` `caps` field (LATEST announce wins: an announce without the
   * field clears the entry — a pre-#298 build never sends one). Feeds the
   * per-peer `PeerChannelCompat` recompute (spec §12.1); a UX hint only — it
   * gates no envelope (§7.3). Dies with the peer (leave) and the connection.
   */
  readonly peerCaps: Map<string, PeerCaps>
  /** Peers whose presence was already announced in the feed (join lines). */
  readonly announcedPeers: Set<string>
  /**
   * Issue #153 — the nickname each peer ANNOUNCED via `presence` (last one
   * wins), the display authority for feed rows, DM channel labels and
   * notifications: it is bound to the peer's DTLS-authenticated transport
   * identity, unlike the per-envelope `nick` the sender picks per message.
   * Distinct from `announcedPeers` (the join-line latch, which rate caps and
   * mutes can suppress): every valid presence announce lands here. Kept
   * across peer leaves — a departed author's last announced nick stays the
   * honest display fallback — and freed with the connection.
   */
  readonly announcedNicks: Map<string, string>
  /**
   * Issue #36 — timestamps of the join/leave system lines already emitted
   * per peer (each queue holds at most SYSTEM_LINE_RATE_CAP entries),
   * gating feed-line floods over the rolling window. Kept across peer
   * leaves — clearing it there would let rejoin churn reset the cap — and
   * freed with the connection itself (memory-only, like every queue here).
   */
  readonly systemLineTimes: Map<string, number[]>
  /**
   * Issue #98 — timestamps of the react payloads already accepted per peer
   * (each queue holds at most REACT_RATE_CAP entries) gating the cosmetic-
   * class flood over the rolling window. Kept across peer leaves — like
   * systemLineTimes, clearing on leave would let rejoin churn reset the cap
   * — and freed with the connection itself (memory-only).
   */
  readonly reactTimes: Map<string, number[]>
  /**
   * Issue #102 — timestamps of the `hist-req` / `hist` payloads already
   * accepted per peer (each queue holds at most HISTORY_*_RATE_CAP entries),
   * the same rolling-window discipline as reactTimes: kept across peer
   * leaves — clearing on leave would let rejoin churn reset the cap — and
   * freed with the connection (memory-only).
   */
  readonly histReqTimes: Map<string, number[]>
  readonly histTimes: Map<string, number[]>
  /**
   * Issue #102 phase 3 — timestamps of this tab's own `hist-req` sends via
   * `requestHistory` (keyed by the own peerId, reusing the rolling-budget
   * helper), the HISTORY_ASK_RATE_CAP politeness cap of the card flow. Kept
   * on the connection like every budget here: a rejoin starts a fresh one
   * (the receivers' caps are the durable defense).
   */
  readonly historyAskTimes: Map<string, number[]>
  /**
   * Issue #294 — timestamps of the encrypted-placeholder appends already
   * accepted per peer (each queue holds at most PLACEHOLDER_RATE_CAP
   * entries), bounding the placeholder flood a key-less stranger can force
   * on a keyed connection. The same rolling-window discipline as
   * reactTimes: kept across peer leaves — clearing on leave would let
   * rejoin churn reset the cap — and freed with the connection
   * (memory-only).
   */
  readonly placeholderTimes: Map<string, number[]>
  /**
   * Issue #300 (spec §12.7) — the rolling receive-path budgets of the five
   * board actions, one map per action keyed by sender peerId (the
   * `reactTimes`/`histTimes` discipline verbatim: kept across peer leaves —
   * clearing on leave would let rejoin churn reset the cap — and freed with
   * the connection). Plus `boardAskTimes`: this tab's own `requestBoardSync`
   * politeness budget, keyed by the own peerId like `historyAskTimes`.
   */
  readonly drawTimes: Map<string, number[]>
  readonly drawReqTimes: Map<string, number[]>
  readonly drawLogTimes: Map<string, number[]>
  readonly drawUndoTimes: Map<string, number[]>
  readonly drawClearTimes: Map<string, number[]>
  readonly boardAskTimes: Map<string, number[]>
  /**
   * Issue #320 (spec §12.8) — the rolling receive-path budgets of the two
   * capped call actions: `call-invite` at `CALL_INVITE_RATE_CAP` (4/min/peer)
   * and `call-q` at `CALL_Q_RATE_CAP` (30/min/peer), the `reactTimes`
   * discipline verbatim (kept across peer leaves — clearing on leave would
   * let rejoin churn reset the cap — and freed with the connection).
   */
  readonly callInviteTimes: Map<string, number[]>
  readonly callQTimes: Map<string, number[]>
  /**
   * Issue #436 — the app-data channel's rolling budget map, the
   * `reactTimes` discipline verbatim (each queue holds at most
   * APP_DATA_RATE_CAP entries per peer). Keyed by sender peerId on the
   * receive path and by the OWN peerId on the send path (a remote peer id
   * never equals the local one, so the two budgets share the map without
   * interfering); kept across peer leaves and freed with the connection.
   */
  readonly appDataTimes: Map<string, number[]>
  /**
   * Issue #300 — the conversation's SHARED BOARD, memory-only engine state
   * (the `transferRecords` precedent: never in `AppState`, R1/R2). Populated
   * lazily on the first EFFECTIVE op (null until then — `getBoardSnapshot`
   * returns null, catch-up answers nothing, and a no-op like a forged undo
   * never materializes an empty board). Dies with the connection:
   * `teardownConnection` drops the record (leave, panic, reset) and identity
   * regeneration nulls it in the RF-07 sweep. Nothing persists.
   */
  board: BoardState | null
  /**
   * Issue #300 — a catch-up ask (`requestBoardSync`) tapped while the room
   * had no DataChannel yet (§10.3): parked like `pendingHistReq` and flushed
   * on the first peer join. The ask budget is consumed at accept time, so
   * one open is one ask however the handshake plays out; dies with the
   * connection.
   */
  pendingDrawReq: boolean
  /**
   * Issue #102 phase 3 — a history request tapped while the room had no
   * DataChannel yet (§10.3): parked fire-and-forget like sendChat's
   * pendingChats and flushed on the first peer join. At most one (the last
   * tap wins — the ask budget already bounds repeats); dies with the
   * connection.
   */
  pendingHistReq: HistReqPayload | null
  /**
   * Issue #102 phase 3 — recovered rows accepted so far in THIS join
   * session, the MAX_RECOVERED_PER_JOIN recipient cap. Freed with the
   * connection: a leave/rejoin starts a fresh budget.
   */
  recoveredAccepted: number
  /**
   * Issue #102 phase 3 — serializes the async recovered-append tails
   * (password-room decryption) so batches append in wire order even when
   * their decrypt promises settle out of order (the sendChain discipline,
   * receive direction).
   */
  recoveredChain: Promise<void>
  /**
   * Chat envelopes awaiting the first DataChannel (§10.3 local queue).
   * Issue #20 — capped at PENDING_CHATS_CAP, oldest dropped on overflow:
   * a room that never reaches `connected` cannot grow it without bound
   * (only the user's typing rate bounded it before).
   */
  pendingChats: Envelope[]
  /**
   * Receipt ids per author peerId, flushed debounced in ≤50 batches.
   * Issue #20 audit: bounded without a cap — every entry lives at most one
   * RECEIPT_DEBOUNCE_MS window (flushReceipts deletes each key after the
   * debounced send, even for a peer that already left: safeSend swallows
   * the dead-channel error), keys only exist for known author peers, and
   * teardownConnection clears the whole map.
   */
  readonly pendingReceipts: Map<string, string[]>
  /**
   * Issue #301 (task 3, R7) — THIS room's own broadcast chat envelopes still
   * awaiting a receipt (the DataChannel ACK), keyed by envelope id. The
   * bounded resend engine re-broadcasts them VERBATIM on the triggers (R3:
   * peer join, the netRecovering latch clearing); a receipt covering the id
   * removes the entry (the same receive path that flips ✓✓). Memory-only:
   * teardown, the panic pass and identity regeneration clear it in the same
   * sweeps that kill every other engine map, and the freshness window
   * (issue #19) bounds each entry's life author-side.
   */
  readonly unackedChats: Map<string, UnackedEntry>
  receiptTimer: ReturnType<typeof setTimeout> | null
  errorTimer: ReturnType<typeof setTimeout> | null
  typingTimer: ReturnType<typeof setInterval> | null
  /**
   * Issue #142 — 0.27 listener subscriptions return unsubscribe handles
   * instead of the old null-assignable properties; teardownConnection
   * invokes these to detach the peer join/leave wiring.
   */
  unsubscribePeerJoin: () => void
  unsubscribePeerLeave: () => void
  /**
   * Issue #295 (task 2) — the room's `onError` subscription handle, the same
   * 0.27 subscribe-style discipline: teardownConnection invokes it to detach
   * the typed-error wiring (a torn-down room must deliver no diagnostics).
   */
  unsubscribeError: () => void
  /**
   * Issue #320 (task 2) — the room's inbound-stream subscription handle
   * (call media arrives through the same peer connections); detached in
   * `teardownConnection` like every 0.27 subscription.
   */
  unsubscribePeerStream: () => void
  /**
   * Issue #320 (task 3) — this connection's `CallTransportHost` adapter (the
   * engine's generalized transport binding): built once below and never
   * reassigned afterwards (the placeholder-then-assign pattern of the
   * unsubscribe handles above), what the engine stores in `callConnections`.
   */
  callHost: CallTransportHost
}

// ---------------------------------------------------------------------------
// Module state + seams
// ---------------------------------------------------------------------------

const connections = new Map<string, RoomInternals>()

/**
 * Issue #19 — session-wide DM dedup set, shared by every room connection
 * and surviving connection churn (leave/rejoin, reconnectAll): a replayed
 * DM envelope that is still within the freshness window must be dropped
 * even when it arrives through a different room or a fresh DataChannel
 * whose per-connection dedup set is empty. Issue #20 — bounded with FIFO
 * eviction at SEEN_IDS_CAP entries: a flood shrinks the dedup window but
 * never exhausts memory. Like every dedup window it is memory-only and
 * resets on reload (the freshness window bounds what a reset can resurface).
 */
const seenDmIds = new BoundedSeenIds()

/**
 * Issue #96 — ids of TTL messages this session has already expired (fed by
 * the sweep). Bounded with the same FIFO-eviction cap as the dedup windows:
 * an id only leaves after SEEN_IDS_CAP other messages were appended AND
 * expired after it — strictly harder than evicting it from any dedup window
 * — so while it sits here a replay of its envelope (dedup entry long
 * evicted, e.g. after a reconnect churn) is dropped before any append:
 * expired messages never resurrect. Memory-only, like every queue here.
 */
const expiredMessageIds = new BoundedSeenIds()

/**
 * Issue #301 (task 3) — ids of envelopes the bounded resend engine must
 * NEVER re-broadcast: the /me `isAction` convention (issue #99) is a LOCAL
 * rendering marker — a resent envelope would arrive as plain text, so the
 * second copy renders WRONG (the documented no-protocol-change asymmetry).
 * The id lands here at sendChat time and every tracking entry point
 * (immediate dispatch and pendingChats flush alike) checks it. Bounded with
 * the same FIFO-eviction cap as the dedup windows; memory-only.
 */
const noResendEnvelopeIds = new BoundedSeenIds()

let joinRoomImpl: TrysteroJoinRoom = trysteroJoinRoom

/**
 * Dependency-injection seam: replaces the Trystero joinRoom function so
 * tests (and only tests) drive the manager with a fake. null restores the
 * real implementation.
 */
export function setJoinRoomFactory(factory: TrysteroJoinRoom | null): void {
  joinRoomImpl = factory ?? trysteroJoinRoom
}

/**
 * Issue #125 — the live relay sockets behind the §10.3 heuristic. Like the
 * joinRoom factory above, it sits behind an injectable provider so tests
 * (and only tests) decide which tracker sockets are open. null restores the
 * real implementation.
 */
let relaySocketsImpl: RelaySocketsProvider = getRelaySockets as RelaySocketsProvider

export function setRelaySocketsProvider(provider: RelaySocketsProvider | null): void {
  relaySocketsImpl = provider ?? (getRelaySockets as RelaySocketsProvider)
}

/**
 * §10.3 reachability check (issue #125): true iff at least one relay socket
 * is OPEN (readyState === 1). An empty or missing record counts as NOT
 * reachable — the conservative default that preserves today's behavior when
 * no socket was ever opened.
 */
export function trackersReachable(): boolean {
  const sockets = relaySocketsImpl() ?? {}
  return Object.values(sockets).some((socket) => socket.readyState === 1)
}

/**
 * Issue #295 (task 5) — one pooled relay socket's live status as PLAIN data:
 * `open` is the readyState-derived boolean the Network tab's live-status
 * rows render (`settings.relayRowOpen`/`relayRowClosed`). Raw WebSocket
 * objects never leave this module (R1: the UI reads this seam, not the
 * library — and the DOM `WebSocket` type does not even exist in the node
 * test environment, the reason `RelaySockets` is structural).
 */
export interface RelaySocketState {
  /** True iff the socket's readyState is OPEN (1). */
  readonly open: boolean
}

/**
 * Issue #295 (task 5) — the pooled relay sockets as url → { open }, the
 * read-only diagnostic behind the Network tab's live-status section (R7):
 * it opens NOTHING and probes nothing — it reads the sockets the app
 * already holds through the same injectable provider `trackersReachable`
 * uses. A parked (direct mode), connecting or closed socket reports
 * `open: false` — "offline" is the honest rendering of every non-OPEN
 * readyState, so #291's parked pool needs no special casing here. The
 * record only lists sockets the library currently pools: an evicted or
 * retired relay has no row, and before the first join the record is empty
 * (the UI notes the library defaults then). Guarded like every seam: a
 * provider throw degrades to the empty record, never an error surface.
 */
export function getRelaySocketStates(): Record<string, RelaySocketState> {
  let sockets: RelaySockets
  try {
    sockets = relaySocketsImpl() ?? {}
  } catch {
    return {}
  }
  const states: Record<string, RelaySocketState> = {}
  for (const [url, socket] of Object.entries(sockets)) {
    states[url] = { open: socket.readyState === 1 }
  }
  return states
}

/**
 * Issue #291 (R1) — direct mode: the user's explicit "no relays" state.
 * `setDirectMode(true)` parks every pooled relay socket through the
 * library's `setRelayConnectivity('offline')` — the sockets close and never
 * re-open while parked, so discovery and announcements stop in every room
 * while the established WebRTC channels keep flowing (relays are signaling
 * only). `setDirectMode(false)` hands control back to `'auto'`, the
 * library's browser-driven default; the wake itself (resubscription,
 * announce replay) is the library's job. Session-only module state like
 * every flag here: a reload returns to relay mode (R3), and
 * `resetManagerForTests` restores it (R9 — the panic wipe needs no special
 * case). This module stays the single Trystero surface: no component or
 * store imports the library for this — `useAppStore.setDirectMode` is the
 * UI entry and reaches this seam through the neutral inversion module
 * (src/lib/core/directMode, registered by the host bootstrap at bind —
 * issue #431), so this seam owns every toggle transition (the per-room
 * store-record passes below and the re-arm pass).
 */
let directMode = false

export function setDirectMode(on: boolean): void {
  setRelayConnectivity(on ? 'offline' : 'auto')
  const wasDirect = directMode
  directMode = on
  if (!wasDirect && on) {
    // Issue #291 — toggle-on snapshot: a room that is already hunting with
    // zero peers can never find one while parked, so its `directPeerLost`
    // state is true the moment the mode goes on — no 15 s wait for the
    // heuristic to re-confirm what the toggle already decided. Rooms with
    // peers (connected or mid-handshake) keep working (R2) and are not
    // latched; if their last peer later leaves while parked, the leave path
    // latches them instead.
    for (const room of Object.values(appHost.rooms)) {
      if (room.status === 'searching' && room.peers.length === 0) {
        appHost.setRoomDirectPeerLost(room.id, true)
      }
    }
  } else if (wasDirect && !on) {
    // Re-enable hygiene — the latches die with the parked state (the fresh
    // arms below must judge the woken world by the normal §10.3 semantics:
    // direct mode is already off here), and with the sockets waking
    // asynchronously, every live `searching` room gets its heuristic
    // re-armed so each is re-checked within one window of the wake (a room
    // whose window was armed before the park would otherwise expire on
    // stale timing). Status recovery needs no manual rejoin.
    for (const roomId of Object.keys(appHost.rooms)) {
      appHost.setRoomDirectPeerLost(roomId, false)
    }
    for (const connection of connections.values()) {
      if (connection.status === 'searching') armErrorHeuristic(connection)
    }
  }
}

export function isDirectMode(): boolean {
  return directMode
}

// ---------------------------------------------------------------------------
// Net watcher (issue #301, task 2) — the session-wide recovery engine (R1)
// ---------------------------------------------------------------------------

/**
 * The navigator seam of the micro-outage watchdog (issue #301, R1): the ONE
 * place in the app that listens to the browser's network transitions. The
 * pure policy (netWatch.ts) decides; this engine wires `online` / `offline`
 * / `visibilitychange` listeners, gathers the per-room/per-swarm facts at
 * each transition, executes the decisions against the store and the
 * connection internals, and owns the heuristic interplay (disarm while
 * latched, re-arm fresh on `online`) and the `error` → `searching`
 * re-judgment. No component ever touches `navigator` for this (R1), and no
 * new timer exists anywhere in the recovery (R3): the existing 15 s §10.3
 * heuristic is reused, disarmed and re-armed — never duplicated.
 *
 * The seam is injectable exactly like the joinRoom factory and the relay-
 * sockets provider above: tests install a fake navigator that records the
 * handlers and fires the transitions; `null` restores the real browser
 * surface (`window` for `online`/`offline`, `document` for
 * `visibilitychange`). In non-browser environments (the node test runner)
 * the real seam attaches nothing and reports the document visible — the
 * transitions then only arrive through the injected seam.
 */
export interface NetWatchNavigator {
  addListener(type: 'online' | 'offline' | 'visibilitychange', handler: () => void): void
  removeListener(type: 'online' | 'offline' | 'visibilitychange', handler: () => void): void
  /** The document's visibility at fact-gathering time (R9). */
  isDocumentVisible(): boolean
}

let netWatchNavigatorImpl: NetWatchNavigator | null = null

/** The attached handlers of the CURRENT seam — redetached on a seam swap. */
const netWatchHandlers: Partial<Record<'online' | 'offline' | 'visibilitychange', () => void>> = {}

function realNetWatchNavigator(): NetWatchNavigator {
  return {
    addListener(type, handler) {
      if (type === 'visibilitychange') {
        if (typeof document !== 'undefined') document.addEventListener(type, handler)
        return
      }
      if (typeof window !== 'undefined') window.addEventListener(type, handler)
    },
    removeListener(type, handler) {
      if (type === 'visibilitychange') {
        if (typeof document !== 'undefined') document.removeEventListener(type, handler)
        return
      }
      if (typeof window !== 'undefined') window.removeEventListener(type, handler)
    },
    // No document (node tests) → the honest reading of a session that can
    // never fire `visibilitychange` itself: visible (the transition can only
    // arrive injected).
    isDocumentVisible: () => typeof document === 'undefined' || document.visibilityState === 'visible',
  }
}

function resolveNetWatchNavigator(): NetWatchNavigator {
  return netWatchNavigatorImpl ?? realNetWatchNavigator()
}

/**
 * Issue #431 — the watcher's window listeners now have an EXPLICIT
 * lifecycle instead of attaching at module load: the host starts the
 * watcher (`startNetWatch`, from the bootstrap bind) and can stop it
 * (`stopNetWatch`, from `destroy`) with the handlers fully detached —
 * no listener survives a stop. `setNetWatchNavigator` keeps its role as
 * the test injection seam: it detaches whatever the current seam holds,
 * swaps the implementation and re-attaches when the watcher is running
 * (a swap never leaves a handler on the old seam).
 */
let netWatchRunning = false

/** Builds the one handler per transition type the watcher funnels. */
function makeNetWatchHandler(
  type: 'online' | 'offline' | 'visibilitychange',
  seam: NetWatchNavigator,
): () => void {
  return (): void => {
    if (type === 'visibilitychange') {
      // A hidden→hidden or visible→hidden flip is not a recovery moment:
      // only the VISIBLE transition feeds the policy (R9; the policy
      // refuses hidden-document facts as contradictory input anyway).
      if (!seam.isDocumentVisible()) return
      handleNetWatchTransition('visibility-visible')
      return
    }
    handleNetWatchTransition(type)
  }
}

/** Detaches the CURRENT handlers from the CURRENT seam (stop/swap helper). */
function detachNetWatchHandlers(): void {
  const seam = resolveNetWatchNavigator()
  for (const type of ['online', 'offline', 'visibilitychange'] as const) {
    const handler = netWatchHandlers[type]
    if (handler !== undefined) seam.removeListener(type, handler)
  }
}

/** Attaches fresh handlers to the CURRENT seam (start/swap helper). */
function attachNetWatchHandlers(): void {
  const seam = resolveNetWatchNavigator()
  for (const type of ['online', 'offline', 'visibilitychange'] as const) {
    const handler = makeNetWatchHandler(type, seam)
    netWatchHandlers[type] = handler
    seam.addListener(type, handler)
  }
}

/**
 * Starts the watcher: attaches the `online` / `offline` /
 * `visibilitychange` listeners to the resolved navigator seam. Idempotent —
 * a second start while running is a no-op (no duplicate handlers). The host
 * bootstrap calls this once at bind; `destroy` reverses it.
 */
export function startNetWatch(): void {
  if (netWatchRunning) return
  netWatchRunning = true
  attachNetWatchHandlers()
}

/**
 * Stops the watcher: detaches every listener this engine attached. After a
 * stop the watcher receives no transitions until the next `startNetWatch`.
 */
export function stopNetWatch(): void {
  if (!netWatchRunning) return
  netWatchRunning = false
  detachNetWatchHandlers()
}

/**
 * Dependency-injection seam: swaps the navigator the watcher listens to so
 * tests (and only tests) drive the transitions with a fake. `null` restores
 * the real browser surface. While the watcher is running, the listeners are
 * re-attached to the resolved seam (a swap never leaves a handler on the
 * old one); while stopped, only the seam is recorded — the next
 * `startNetWatch` attaches there.
 */
export function setNetWatchNavigator(navigator: NetWatchNavigator | null): void {
  const wasRunning = netWatchRunning
  if (wasRunning) detachNetWatchHandlers()
  netWatchNavigatorImpl = navigator
  if (wasRunning) attachNetWatchHandlers()
}

/**
 * The signal swarm's (issue #105) side of the watcher, registered by the
 * signalChannel manager at module load — the same direction every other
 * roomManager seam flows (signalChannel imports roomManager, never the
 * reverse, plan §3). R1 keeps the swarm latch in the swarm's own engine:
 * the swarm has NO §10.3 status and NO heuristic (verified in task 1), so
 * its only recoverable state is the latch — engine state, never a store/UI
 * surface. `null` unregisters (tests restore the pristine engine).
 */
export interface SwarmNetWatchSurface {
  /** The swarm is joined (the session's signal swarm is live). */
  readonly isActive: () => boolean
  /** The swarm's latch, as its engine holds it right now. */
  readonly readNetRecovering: () => boolean
  /** Executes the swarm decision's latch post-state (guarded inside). */
  readonly writeNetRecovering: (recovering: boolean) => void
  /**
   * Issue #301 (task 3) — trigger (b)'s swarm half: the latch just cleared,
   * so the swarm's unacked DMs get ONE more directed shot, bounded by the
   * swarm scope's own burst cap (MAX_RESEND_BURST). Optional so task 2's
   * test doubles (which predate the resend engine) stay valid.
   */
  readonly resendOnRecovery?: () => void
}

let swarmNetWatchSurface: SwarmNetWatchSurface | null = null

export function registerSwarmNetWatchSurface(surface: SwarmNetWatchSurface | null): void {
  swarmNetWatchSurface = surface
}

/**
 * Gathers the transition facts from the connection internals, the store and
 * the registered swarm surface — plain data only (the policy sees no
 * `Room` object, no connection, no socket). Every entry of the connections
 * map is a live connection, so each gathered room is `active`; rooms the
 * store no longer holds are skipped (their latch died with the record).
 */
function gatherNetWatchFacts(documentVisible: boolean): NetWatchFacts {
  const store = appHost
  const rooms: Record<string, NetWatchRoomFacts> = {}
  for (const [roomId, connection] of connections) {
    const room = store.rooms[roomId]
    if (room === undefined) continue
    rooms[roomId] = {
      status: connection.status,
      active: true,
      netRecovering: room.netRecovering === true,
      iceBlocked: room.iceBlocked === true,
      peerlessHint: room.peerlessHint === true,
    }
  }
  const swarm = swarmNetWatchSurface
  return {
    directModeParked: directMode,
    // The guarded-seam predicate: a provider throw degrades to UNHEALTHY
    // inside the policy (never an error surface) — trackersReachable is the
    // same read the §10.3 heuristic itself uses.
    areRelaysHealthy: trackersReachable,
    documentVisible,
    rooms,
    swarm: {
      active: swarm !== null && swarm.isActive(),
      netRecovering: swarm !== null ? swarm.readNetRecovering() : false,
    },
  }
}

/**
 * Executes one transition's decision (the engine half of the watchdog): the
 * latch post-states are written through the store's guarded actions, the
 * heuristic is disarmed/re-armed through the EXISTING timer (R3 — no new
 * timers), and `rejudgeTo` flips a stale `error` back to the existing
 * `searching` row (the frozen union is never extended — R2). A decision
 * that violated the banner exclusions is refused whole (fail closed): the
 * policy guarantees it never happens, so a violation means a caller bug —
 * nothing may steer state off it.
 */
function applyNetWatchDecision(facts: NetWatchFacts, decision: NetWatchDecision): void {
  if (!recoveryExclusionsHold(facts, decision)) return
  const state = appHost
  let latchCleared = false
  for (const [roomId, roomDecision] of Object.entries(decision.rooms)) {
    // A room torn down (or left) while the decision was being formed has no
    // connection and no store record left: nothing to execute — the record
    // death already took the latch with it.
    const connection = connections.get(roomId)
    if (connection === undefined) continue
    const room = state.rooms[roomId]
    if (room === undefined) continue
    if ((room.netRecovering === true) !== roomDecision.netRecovering) {
      state.setRoomNetRecovering(roomId, roomDecision.netRecovering)
    }
    if ((room.peerlessHint === true) !== roomDecision.peerlessHint) {
      state.setRoomPeerlessHint(roomId, roomDecision.peerlessHint)
    }
    if (roomDecision.disarmHeuristic) disarmErrorHeuristic(connection)
    if (roomDecision.rearmHeuristic) armErrorHeuristic(connection)
    if (roomDecision.rejudgeTo !== null) setConnectionStatus(connection, roomDecision.rejudgeTo)
    // Issue #301 (task 3) — trigger (b)'s room evidence: a LATCHED room
    // whose decision clears the latch (the `online` re-judge, or a
    // visibility re-judge riding over a survived switch) is the one-shot
    // resend moment for everything unacked (fired once below, after the
    // whole decision executed).
    if (facts.rooms[roomId]?.netRecovering === true && roomDecision.netRecovering === false) {
      latchCleared = true
    }
  }
  // The swarm decision: its engine owns the write (the registered surface's
  // guarded latch setter); no surface registered → nothing to keep honest.
  const swarm = swarmNetWatchSurface
  if (swarm !== null) swarm.writeNetRecovering(decision.swarm.netRecovering)
  // Issue #301 (task 3) — trigger (b)'s swarm evidence, same rule as the
  // rooms': the latch was held and this decision released it.
  if (facts.swarm.netRecovering === true && decision.swarm.netRecovering === false) {
    latchCleared = true
  }
  // Trigger (b) fires ONCE per transition, after the decision executed: one
  // more directed/broadcast shot for everything unacked (R3), burst-capped.
  if (latchCleared) resendAllUnacked()
}

/**
 * The transition entry point — the watcher's listeners all funnel here.
 * Gathers the facts once, asks the pure policy for the one decision, and
 * executes it. One decision per transition, event-driven only (R3).
 */
function handleNetWatchTransition(transition: NetWatchTransition): void {
  // Issue #321 (task 2) — the HUD's honest online/offline read-out tracks
  // the same transitions (#301's states). One assignment on an existing
  // event pass, ungated: the fact stays current even while the HUD is off,
  // so enabling it never shows a stale reading (state freezes only for the
  // gated counters, never for this live platform fact).
  if (transition === 'offline') statsNetOnline = false
  else if (transition === 'online') statsNetOnline = true
  // Issue #320 (task 5) — the call engine's branch of the same hook: the
  // live call's honest degradation (offline) and its one-tick re-judge
  // (online). Engine-side wiring only — the pure policy above is untouched.
  handleCallNetWatchTransition(transition)
  // Issue #432 — the runtime config's `autoReconnect` switch: false disables
  // the micro-outage RECOVERY decisions (no latch, no clear, no re-judge —
  // the host took over recovery on its own), while the diagnostics above
  // keep observing the transitions. Re-configuring the switch and restarting
  // the watcher restores the automatic behavior.
  if (!runtimeGritosConfig().autoReconnect) return
  const documentVisible = resolveNetWatchNavigator().isDocumentVisible()
  const facts = gatherNetWatchFacts(documentVisible)
  const decision =
    transition === 'offline' ? onOffline(facts) : transition === 'online' ? onOnline(facts) : onVisibilityVisible(facts)
  applyNetWatchDecision(facts, decision)
}

/**
 * Issue #431 — the module-load attach is GONE: the watchers' listeners now
 * belong to the explicit lifecycle (`startNetWatch` / `stopNetWatch`), and
 * the host bootstrap starts them at bind. `setNetWatchNavigator` remains
 * the test injection seam; `resetManagerForTests` restores the real one.
 */

/**
 * Trystero room handle of an auxiliary swarm — re-exported so the signal
 * manager (issue #105) never imports trystero itself (plan §3: this module
 * is the app's single Trystero surface).
 */
export type AuxiliarySwarmRoom = TrysteroRoom

/**
 * §9.4 Trystero config shared by every swarm join: appId always (issue #90,
 * resolved per join so a missing value surfaces as a join error, never a
 * broken import); custom trackers/ICE replace the defaults only when
 * configured (RF-07).
 *
 * Issue #432 — every value now resolves through the RUNTIME configuration
 * registry first (`src/lib/core/config`): the appId is the configured
 * `GritosConfig.appId` (the SPA bootstrap injects the build-environment
 * variable there — the engine itself never reads the build environment),
 * and an explicitly configured relay/ICE list OVERRIDES the host settings
 * adapter's, which keeps the SPA's settings-driven path (the bootstrap
 * configures no relays/ICE) while giving SDK hosts their injection point.
 * Unconfigured fields keep the exact pre-#432 fallback chain: host settings
 * → (relays) the transport's bundled default relays (`DEFAULT_RELAY_URLS`,
 * the library's own default when no relayConfig is passed).
 */
function buildSwarmConfig(settings: Settings): JoinRoomConfig {
  const runtime = runtimeGritosConfig()
  const config: JoinRoomConfig = { appId: resolveTrysteroAppId(runtime.appId) }
  // Issue #154 — `identity: 'none'`: the transport user identity is EPHEMERAL
  // and nothing persists it. Nothing in `src/` consumes Trystero's `userId`,
  // so the persisted mode `'local'` (issue #142) bought nothing in exchange
  // for the linkability it added: a device signing key in IndexedDB
  // (`trystero_identity_v1`, keyed by the appId) and a `userId` every peer —
  // and any relay observer of the signed handshake — could attribute across
  // reloads and tabs. `'none'` changes NOTHING the app relies on within a
  // session: both the endpoint identity (whose key derives the `peerId`) and
  // the ephemeral user identity are cached per (page load, appId) in the
  // strategy module, so every join — every room AND the auxiliary signal
  // swarm — still shares ONE peerId per page load (see getSelfPeerId), and
  // moderation stays keyed on the app-identity fingerprint (§9.2), not on
  // the transport identity. What would bring `'local'` back: a feature that
  // consumes the stable transport `userId` (spec §12.6 records the decision).
  config.identity = 'none'
  const relays = runtime.relays ?? settings.trackers
  if (relays.length > 0) {
    config.relayConfig = { urls: [...relays] }
  }
  const iceServers = runtime.iceServers ?? settings.iceServers
  if (iceServers.length > 0) {
    config.rtcConfig = { iceServers: iceServers.map((server) => ({ ...server })) }
  }
  return config
}

/**
 * Issue #295 (R9) — `settings.iceServers` is read once per join through
 * `buildSwarmConfig` above, so a change invalidates every verdict the old
 * servers produced: the `iceBlocked` latch of every live room clears the
 * moment the rows change, and the user's next attempt (reconnectAll from
 * the Network tab, or any manual rejoin) re-judges with the new ICE
 * configuration. The handshake-failure tally is NOT reset — it counts what
 * already happened, like every per-feed counter.
 *
 * Issue #431 — the SETTINGS SUBSCRIPTION moved to the host (src/bootstrap
 * subscribes to its own store): the engine exposes this idempotent seam and
 * the host calls it when its `iceServers` rows change. The engine cannot
 * observe the host's settings store itself — it only sees what the
 * `CoreStateAdapter` hands it.
 */
export function noteIceServersChanged(): void {
  for (const roomId of Object.keys(coreState().getRooms())) {
    emitCoreEvent({ type: 'room:ice_blocked', roomId, blocked: false })
  }
}

/**
 * Issue #154 — clears the persistent transport identity of the configured
 * appId: Trystero 0.27 (and the `identity: 'local'` pin of earlier gritos
 * builds) may keep a device signing keypair in the IndexedDB database
 * `trystero_identity_v1` (store `identities`, key = appId) and derive a
 * stable `userId` from it. This deletes that record — the same call the
 * panic wipe (RF-08) makes and the Privacy-tab reset control drives — so a
 * later persisted-mode build derives a fresh transport identity instead of
 * the old one. Never rejects and never hangs forever by contract: callers
 * that need a completion guarantee race it against their own deadline.
 */
export async function clearTransportIdentity(): Promise<void> {
  try {
    await clearUserIdentity(resolveTrysteroAppId(runtimeGritosConfig().appId))
  } catch {
    // Best effort by contract (the panic path must never block on it): no
    // IndexedDB, a missing appId or a refused delete all leave nothing to
    // wipe or degrade to a no-op.
  }
}

/**
 * Issue #105 (spec §12.5) — joins an AUXILIARY swarm (the well-known signal
 * channel) through the SAME injectable factory and the SAME config (appId,
 * trackers, ICE) the rooms use, so tests drive both swarms with one fake
 * and the signal swarm inherits the app's network settings. The signal
 * manager owns everything else about that swarm (actions, presence,
 * teardown) — this is only the join seam.
 */
export function joinAuxiliarySwarm(roomId: string): AuxiliarySwarmRoom {
  const settings = settingsHost.settings
  return joinRoomImpl(buildSwarmConfig(settings), roomId)
}

/**
 * Issue #142 — the local Trystero peerId (0.27 removed the tab-wide
 * `selfId`). Issue #154 correction: the endpoint identity is ONE per page
 * load — every `joinRoom` call (each room and the auxiliary signal swarm)
 * resolves the SAME shared value — so "self" no longer differs per swarm;
 * this stays a compatibility seam for the UI and tests: it returns the
 * ACTIVE room view's connection peerId when the store shows a room, the
 * swarm that carries the open DM when it shows one, otherwise the most
 * recently joined connection's — and '' when nothing is joined (never
 * throws). Room-scoped reads use `getRoomSelfPeerId`.
 */
export function getSelfPeerId(): string {
  const activeView = appHost.activeView
  if (activeView === null) return mostRecentSelfPeerId()
  if (activeView.kind === 'room') {
    return connections.get(activeView.id)?.selfPeerId ?? mostRecentSelfPeerId()
  }
  // DM view: the room-backed swarm that carries this DM is the first shared
  // room holding the peer's key — the exact one `sendDm`/`toggleReaction(to)`
  // send on. Signal-backed channels (fingerprint keys) resolve to null here
  // and fall through to the most recent join.
  return findSharedConnection(activeView.peerId)?.selfPeerId ?? mostRecentSelfPeerId()
}

/** The local peerId on `roomId`'s swarm, or '' when that room is not joined. */
export function getRoomSelfPeerId(roomId: string): string {
  return connections.get(roomId)?.selfPeerId ?? ''
}

/** The selfPeerId of the most recently joined connection, '' when none. */
function mostRecentSelfPeerId(): string {
  const last = [...connections.values()].at(-1)
  return last?.selfPeerId ?? ''
}

let sessionIdentity: SessionIdentity | null = null
let identityPromise: Promise<SessionIdentity> | null = null

/**
 * Lazily creates or restores the session identity. Idempotent — StrictMode
 * double-mounts and concurrent callers share the same identity. M3 (§8.2 +
 * §9.1): when a persisted identity exists (store or `gritos:identity`), its
 * JWK keypair is re-imported so the announced fingerprint always matches
 * the ECDH material; pre-M3 profile-only records are migrated with a fresh
 * keypair (nickname preserved). Only visitors with no identity at all get
 * an anonymous ephemeral one.
 */
export function ensureSessionIdentity(nickname?: string): Promise<SessionIdentity> {
  if (sessionIdentity !== null) return Promise.resolve(sessionIdentity)
  if (identityPromise === null) {
    identityPromise = (async () => {
      const stored = appHost.identity
      const persisted = stored !== null ? persistedFromStoreProfile(stored) : loadIdentity()
      if (persisted !== null) {
        const { session } = await restoreSessionIdentity(persisted)
        sessionIdentity = session
        appHost.setIdentity(session.identity)
        return sessionIdentity
      }
      // Issue #432 — the explicit argument wins (the pre-#432 paths), then
      // the runtime config's nickname (a fresh identity only — a restored
      // persisted identity keeps its stored nickname), then the ephemeral
      // generator. A config resolver resolving to an invalid nickname
      // throws the structured `invalid_nickname` from here (identity
      // creation rejects, so a join rejects with it).
      const nick =
        nickname !== undefined && nickname.trim() !== ''
          ? nickname.trim()
          : (resolveConfigNickname() ?? generateEphemeralNick())
      const created = await createSessionIdentity(nick)
      sessionIdentity = created
      appHost.setIdentity(created.identity)
      return sessionIdentity
    })()
  }
  return identityPromise
}

/**
 * Merges the store's display profile with the key material persisted under
 * `gritos:identity` (public JWK + wrapped envelope, issue #24): the store
 * is authoritative for the profile, storage for the keys. A missing record
 * yields a profile-only identity, which the restore path migrates exactly
 * as before.
 */
function persistedFromStoreProfile(stored: {
  nickname: string
  fingerprint: string
  createdAt: number
}): PersistedIdentity {
  const persisted = loadIdentity()
  return {
    nickname: stored.nickname,
    fingerprint: stored.fingerprint,
    createdAt: stored.createdAt,
    pubJwk: persisted?.pubJwk,
    priv: persisted?.priv,
    legacyPrivJwk: persisted?.legacyPrivJwk,
  }
}

/**
 * Installs a session identity created elsewhere (the onboarding screen
 * creates one to persist its fingerprint). First writer wins: later calls
 * no-op, keeping a single keypair per session.
 */
export function adoptSessionIdentity(session: SessionIdentity): void {
  if (sessionIdentity !== null) return
  sessionIdentity = session
  identityPromise = Promise.resolve(session)
  appHost.setIdentity(session.identity)
}

/** Current session identity, or null before ensureSessionIdentity resolves. */
export function getSessionIdentity(): SessionIdentity | null {
  return sessionIdentity
}

// ---------------------------------------------------------------------------
// Identity-regeneration listeners (issue #97: the manual-DM path subscribes)
// ---------------------------------------------------------------------------

export type IdentityRegeneratedListener = () => void

const identityRegeneratedListeners = new Set<IdentityRegeneratedListener>()

/**
 * Subscribes to RF-07 identity regenerations; returns the unsubscribe
 * function. NOT cleared by `resetManagerForTests`: unlike the per-mount
 * listeners below, the manualDmManager self-subscribes at module load —
 * this seam is its wiring, not disposable listener state.
 */
export function onSessionIdentityRegenerated(listener: IdentityRegeneratedListener): () => void {
  identityRegeneratedListeners.add(listener)
  return () => {
    identityRegeneratedListeners.delete(listener)
  }
}

/** Fires the regeneration seam for every listener (gating lives with them). */
function fireIdentityRegenerated(): void {
  for (const listener of identityRegeneratedListeners) {
    listener()
  }
}

/**
 * Issue #105 (spec §12.5) — post-regeneration material rebroadcast seam.
 * Fires AFTER `regenerateSessionIdentity` has produced the new identity AND
 * the fresh session-ephemeral keypair (the regeneration seam above fires
 * BEFORE both — the manual path uses that to invalidate, but a re-announce
 * needs the FINAL material, not material that `setEphemeralSession(null)`
 * would strand). The signal manager subscribes at module load to re-announce
 * whoami + keys + ephkeys over its swarm, exactly like the room loop below.
 * Wiring, not disposable state: never cleared by resetManagerForTests.
 */
export type IdentityRebroadcastListener = (
  session: SessionIdentity,
  ephemeral: EphemeralSession,
) => void

const identityRebroadcastListeners = new Set<IdentityRebroadcastListener>()

export function onIdentityMaterialRebroadcast(listener: IdentityRebroadcastListener): () => void {
  identityRebroadcastListeners.add(listener)
  return () => {
    identityRebroadcastListeners.delete(listener)
  }
}

/**
 * RF-07 (M5) — regenerates the cryptographic identity: a new ECDH keypair
 * is created and persisted under `gritos:identity` (same nickname), the DM
 * key cache is dropped (old keys no longer match), the store is updated and
 * presence + keys are re-announced to every peer of every active room.
 * Issue #93 (spec §12.1) — the session-ephemeral keypair is reset and a
 * fresh one is generated and re-announced (`ephkeys`) to the same peers.
 * Issue #97 (spec §12.2) — the manual-DM path listens on this seam: its
 * pending flows and live channels are invalidated (their keys announced the
 * OLD identity) by the subscription installed in manualDmManager.
 * Returns the new session, or null when there was no session identity yet.
 */
export async function regenerateSessionIdentity(): Promise<SessionIdentity | null> {
  const current = sessionIdentity
  if (current === null) return null
  const nickname = current.identity.nickname
  const session = await regenerateIdentity(nickname)
  sessionIdentity = session
  identityPromise = Promise.resolve(session)
  clearDmKeyCache()
  // The old key material is dead from here: the manual engines hold the
  // OLD identity + ephemeral keys, so the seam fires before anything can
  // announce or use them again.
  fireIdentityRegenerated()
  appHost.setIdentity(session.identity)
  broadcastPresence()
  // Issue #93 (spec §12.1) — hygiene: a new identity gets fresh session
  // material too. The old ephemeral key never outlives the identity that
  // announced it (the v2 DM key cache is already dropped via
  // clearDmKeyCache above). One awaited ensureEphemeralSession BEFORE the
  // loop: every peer receives the SAME fresh key, and concurrent
  // generations cannot race (unlike per-peer lazy calls).
  setEphemeralSession(null)
  const ephemeral = await ensureEphemeralSession()
  // The `keys` action carries the new public key to every peer we know of;
  // `ephkeys` re-announces the fresh session-ephemeral key to the same set.
  for (const connection of connections.values()) {
    for (const peerId of connection.peerKeys.keys()) {
      safeSend(connection.actions.keys, session.rawPublicKey, { target: peerId })
      safeSend(connection.actions.ephkeys, ephemeral.rawPublicKey, { target: peerId })
    }
  }
  // Issue #105 — auxiliary swarms (the signal channel) re-announce the same
  // FINAL material to their own peers through this seam.
  for (const listener of identityRebroadcastListeners) {
    listener(session, ephemeral)
  }
  // Issue #301 (R7) — the recovering latches die with the regeneration
  // sweep like every memory-only latch: per room, and the swarm's own
  // engine clears its latch in the rebroadcast pass above. A latched outage
  // had disarmed the room's heuristic, so every live `searching` room gets
  // a fresh normal-semantics window (the setDirectMode(false) pass's exact
  // re-arm discipline) — the post-regeneration world is re-judged within
  // one window.
  for (const roomId of Object.keys(appHost.rooms)) {
    appHost.setRoomNetRecovering(roomId, false)
  }
  for (const connection of connections.values()) {
    if (connection.status === 'searching') armErrorHeuristic(connection)
  }
  // Issue #301 (task 3, R7) — the unacked maps die with the regeneration
  // sweep like every memory-only engine map: the old identity's envelopes
  // are meaningless under the new keys, and a room chat re-broadcast under
  // a regenerated identity would only re-anchor stale rows.
  unackedDms.clear()
  for (const connection of connections.values()) {
    connection.unackedChats.clear()
  }
  // Issue #300 (spec §12.7, R2) — the boards die in the same regeneration
  // sweep (the abortAllFileTransfers stroke): every stroke arrived under the
  // OLD identity's transport peers, so the board's authorship —the R4 undo
  // key— is meaningless after regeneration. Memory-only: nothing persists,
  // the next live op rebuilds from scratch. Task 3: the room-swarm DM
  // boards die in the same stroke (the signal swarm and the manual manager
  // clear their own boards in their halves of this pass).
  for (const connection of connections.values()) {
    connection.board = null
    const listeners = boardChangeListeners.get(connection.roomId)
    if (listeners !== undefined) {
      for (const listener of [...listeners]) listener(null)
    }
  }
  dmBoards.clear()
  for (const listeners of dmBoardChangeListeners.values()) {
    for (const listener of [...listeners]) listener(null)
  }
  // Issue #321 (task 2, R2) — every stats fold dies in the regeneration
  // sweep with the boards and the unacked maps whose traffic they counted
  // (the conversation state they observed was announced under the OLD
  // identity). The gate is untouched: regeneration is not a settings event.
  // The session start re-stamps — the uptime reads from the new identity's
  // session, like every other memory-only surface of this sweep.
  resetStatsEngineState(false)
  return session
}

function generateEphemeralNick(): string {
  const random = crypto.getRandomValues(new Uint32Array(1))[0]
  return `par-${(random % 0xffff).toString(16).padStart(4, '0')}`
}

/**
 * Issue #432 — resolves the runtime config's nickname for a FRESH identity
 * creation: the validated resolver's output, or null when none is
 * configured or it resolved to blank (the documented "not supplied" signal
 * — the caller falls through to the ephemeral generator). An invalid
 * resolution throws the structured `invalid_nickname` from the resolver.
 */
function resolveConfigNickname(): string | null {
  const resolver = runtimeGritosConfig().nickname
  if (resolver === null) return null
  const nick = resolver()
  return nick === '' ? null : nick
}

/**
 * Re-persists the §8.2 identity record with a new nickname, keeping the
 * keypair material untouched (M5: nickname changes survive reloads). A v1
 * (wrapped) envelope is stored verbatim (no re-wrapping, sync write); a
 * pre-#24 plaintext record is wrapped in the same stroke, and since
 * issue #155 a v0 passthrough envelope (a transient vault failure's
 * plaintext) is re-wrapped too when the vault is usable — the verbatim
 * re-persist can never keep a degraded record v0. The write is
 * fire-and-forget: nothing reads the record back in this call path.
 */
function repersistNickname(nickname: string): void {
  const persisted = loadIdentity()
  if (persisted !== null) {
    void persistIdentity({
      nickname,
      fingerprint: persisted.fingerprint,
      createdAt: persisted.createdAt,
      pubJwk: persisted.pubJwk,
      priv: persisted.priv,
      privJwk: persisted.legacyPrivJwk,
    })
  }
}

/**
 * RF-01 — nickname changes are announced to every peer of every room.
 * Issue #28 — the manager validates with the same local RF-01 rules the UI
 * applies (isValidNickname), so every path — including the debug panel —
 * produces spec-valid presence. Invalid input throws NicknameError (the
 * joinRoom/RoomNameError style) before any state or presence change.
 *
 * Issue #432 — the announcement is IMMEDIATE (presence re-announce on
 * nickname change, spec §12.5): `broadcastPresence` below covers the room
 * swarms, and `announceIdentityNicknameChange` forwards to the signal
 * swarm's registered announcer (`noteIdentityNicknameChanged`) through the
 * neutral seam — previously that half rode a host-side store subscription,
 * which an SDK host driving the engine directly would not have. The SPA's
 * bootstrap subscription was removed in favor of this engine-side firing
 * (one announce per change, no duplicates).
 */
export function setNickname(nickname: string): void {
  const nick = nickname.trim()
  if (!isValidNickname(nick)) {
    throw new NicknameError(nickname)
  }
  if (sessionIdentity === null) {
    void ensureSessionIdentity(nick)
    return
  }
  if (sessionIdentity.identity.nickname === nick) return
  sessionIdentity = {
    ...sessionIdentity,
    identity: { ...sessionIdentity.identity, nickname: nick },
  }
  appHost.setIdentity(sessionIdentity.identity)
  repersistNickname(nick)
  broadcastPresence()
  announceIdentityNicknameChange()
}

/**
 * §7.1 — announces {nick, fp} to every peer of every active room. Issue #298
 * (spec §7.1) — the announce carries the coarse `caps` capability field (the
 * exact PROTOCOL_VERSION/DM_PROTOCOL_VERSION pair this build runs); strictly
 * ADDITIVE: pre-#298 receivers ignore the unknown field, so their behavior is
 * byte-identical. Issue #386 (task 3) — the payload is built PER CONNECTION,
 * each carrying that swarm's `rm` mode marker: the marker states the
 * derivation branch of the swarm it is sent ON (a marker of one swarm would
 * be a lie on another), so cloning per connection is the honest wire truth.
 * `caps` rides on every payload unchanged.
 *
 * Issue #405 (task 3) — the caps carry the additive `dmGate` bit while the
 * contacts-only gate is armed (`dmPolicy === 'contacts'`): "my cold room DMs
 * drop unless you are my contact". The room swarm is where the gate bites
 * (the task-2 receive gate is room-backed by construction), so the bit
 * announces HERE and not on the signal swarm's whoami. The 'everyone'
 * default omits the key entirely — the wire-cheapest honest form; the policy
 * is snapshotted once per broadcast so every connection states the same
 * claim.
 */
export function broadcastPresence(): void {
  const identity = sessionIdentity
  if (identity === null) return
  const dmGate = settingsHost.settings.dmPolicy === 'contacts'
  for (const connection of connections.values()) {
    const payload: PresencePayload = {
      nick: identity.identity.nickname,
      fp: identity.identity.fingerprint,
      caps: buildPresenceCaps(dmGate),
      rm: connection.modeBranch,
    }
    safeSend(connection.actions.presence, payload)
  }
}

// ---------------------------------------------------------------------------
// Pong routing (useLatency subscribes; the engine computes RTT)
// ---------------------------------------------------------------------------

export type PongListener = (roomId: string, peerId: string, t: number) => void

const pongListeners = new Set<PongListener>()

/** Subscribes to pong events; returns the unsubscribe function. */
export function onPong(listener: PongListener): () => void {
  pongListeners.add(listener)
  return () => {
    pongListeners.delete(listener)
  }
}

// ---------------------------------------------------------------------------
// React routing (issue #98, phase 1 seam — phase 2 state subscribes here)
// ---------------------------------------------------------------------------

/**
 * Validated, rate-capped and dedup'd inbound reaction. `roomId` is the swarm
 * it rode in on; `payload.to === undefined` is a room-wide broadcast, a set
 * `to` a DM reaction addressed to THIS peer. Phase 2 owns the state policy
 * (including dropping ids of unknown/evicted messages — silently, cosmetic
 * class); phase 1 only gates and delivers.
 */
export type ReactListener = (roomId: string, peerId: string, payload: ReactPayload) => void

const reactListeners = new Set<ReactListener>()

/** Subscribes to validated inbound reactions; returns the unsubscribe function. */
export function onReact(listener: ReactListener): () => void {
  reactListeners.add(listener)
  return () => {
    reactListeners.delete(listener)
  }
}

/**
 * Issue #98 phase 2 — the store-side policy for one validated inbound
 * reaction: broadcast payloads mutate ONLY the room slice, directed ones
 * ONLY the DM slice. The channel key is the SENDER's peerId (dms[peerId],
 * the same key appendDmMessage/markDmMessagesDelivered use) — `payload.to`
 * is this peer (the phase-1 gate guaranteed it) and carries no routing
 * beyond "this is a DM reaction". Unknown or FIFO/TTL-evicted message ids
 * drop silently inside the store action (cosmetic class).
 */
function applyInboundReactionToStore(roomId: string, peerId: string, payload: ReactPayload): void {
  const store = appHost
  if (payload.to !== undefined) {
    store.applyDmMessageReactions(peerId, payload.ids, payload.emo, peerId, payload.on)
  } else {
    store.applyMessageReactions(roomId, payload.ids, payload.emo, peerId, payload.on)
  }
}

/**
 * Issue #98 phase 2 — the seam→store wiring, subscribed at module load like
 * manualDmManager's identity-regeneration listener: reactions must mutate
 * state whether or not a React tree is mounted. resetManagerForTests clears
 * reactListeners (tests register disposable listeners there) and re-installs
 * THIS subscription — it is wiring, not disposable listener state.
 */
onReact(applyInboundReactionToStore)

// ---------------------------------------------------------------------------
// History gossip (issue #102, phase 1 seams — phases 2/3 subscribe here)
// ---------------------------------------------------------------------------

/**
 * Validated, rate-capped inbound `hist-req`: `peerId` asks for the last `n`
 * chat messages of `roomId` (n integer, 1..50). Phase 1 only gates and
 * delivers; the CONSENT policy — whether to answer at all (default
 * silence), and what slice of the in-memory feed to share — is phase 2,
 * which subscribes here and calls `sendHistory`.
 */
export type HistRequestListener = (roomId: string, peerId: string, n: number) => void

const histRequestListeners = new Set<HistRequestListener>()

/** Subscribes to validated history requests; returns the unsubscribe function. */
export function onHistRequest(listener: HistRequestListener): () => void {
  histRequestListeners.add(listener)
  return () => {
    histRequestListeners.delete(listener)
  }
}

/**
 * Validated replayed chat envelopes for `roomId` — shape-checked by
 * parseEnvelope (the ±90 s future-skew bound kept), the freshness AGE window
 * bypassed, dedup'd against the delivering connection's BoundedSeenIds.
 * Zero transport side effects by contract: the replay path never appends to
 * the store here, never badges, never notifies, never receipts (✓✓ means
 * LIVE delivery), never touches typing. Phases 2/3 own the state wiring —
 * the append under the "recovered" separator, the 50-per-join recipient
 * cap, and dropping envelopes authored by locally-muted third parties at
 * append time (the transport only ever gates the SHARER).
 */
export type RecoveredListener = (roomId: string, envelopes: Envelope[]) => void

const recoveredListeners = new Set<RecoveredListener>()

/** Subscribes to recovered-history deliveries; returns the unsubscribe function. */
export function onRecovered(listener: RecoveredListener): () => void {
  recoveredListeners.add(listener)
  return () => {
    recoveredListeners.delete(listener)
  }
}

/**
 * Issue #102 phase 2 — the shareable slice of one room's in-memory feed,
 * rebuilt as chat envelopes for `sendHistory`. The store keeps Message rows
 * (plaintext, arrival order, oldest → newest), so this maps the LAST
 * `limit` shareable rows back to their wire form:
 *
 * - chat rows only: `kind: 'system'` lines are local feed furniture (join/
 *   leave, moderation lines, cap separators) and are never gossiped — DMs,
 *   by construction, never enter a room feed (they live in the `dms` slice),
 *   and `sendHistory` re-enforces chat-only anyway.
 * - never the encrypted placeholder rows (`encrypted: true`): the store
 *   holds neither their plaintext nor the original ciphertext (issue #21),
 *   so there is nothing honest to forward.
 * - never already-expired rows: the sweep runs on a 1 s tick, so a row
 *   whose `expiresAt` is due can still sit in the feed between ticks.
 *
 * Own messages rebuild with the real local peerId (`authorId === 'self'`
 * is the store's echo convention); received ones with their transport
 * peerId. `ts` is the author timestamp (the ±90 s future-skew bound is the
 * only freshness check the replay path keeps, and live-received rows were
 * already skew-checked on arrival); the body is the stored plaintext —
 * `sendHistory` re-validates and re-seals it for password rooms. TTL rows
 * share as session-lived: the author's original `ttl` seconds are not
 * recoverable from the store (only the absolute receiver-clock `expiresAt`
 * is kept), so nothing is fabricated.
 */
function shareableFeedEnvelopes(roomId: string, limit: number): Envelope[] {
  const feed = appHost.rooms[roomId]?.messages ?? []
  // Issue #142 — own rows rebuild with this page load's shared peerId (the
  // endpoint identity is one per page load, per strategy instance); '' when
  // the room already left.
  const selfPeerId = connections.get(roomId)?.selfPeerId ?? ''
  const now = Date.now()
  const shareable = feed.filter(
    (message) =>
      message.kind !== 'system' &&
      !message.encrypted &&
      (message.expiresAt === undefined || message.expiresAt > now),
  )
  return shareable.slice(-Math.min(limit, MAX_HISTORY_REQUEST)).map((message) => ({
    v: PROTOCOL_VERSION,
    id: message.id,
    ts: message.ts,
    from: message.authorId === 'self' ? selfPeerId : message.authorId,
    nick: message.authorNick,
    kind: 'chat' as const,
    enc: false,
    iv: null,
    body: message.text,
    // Issue #388 (task 4) — the reply fields ride the replay too: the stored
    // rows carry them (the receive mirror above and the own echo), so a
    // joiner recovering the row recovers its quote header. Pass-through of
    // already-stored values; parseEnvelope re-validates on the far side.
    ...(message.replyTo !== undefined ? { replyTo: message.replyTo } : {}),
    ...(message.replyExcerpt !== undefined ? { replyExcerpt: message.replyExcerpt } : {}),
    ...(message.replyAuthor !== undefined ? { replyAuthor: message.replyAuthor } : {}),
  }))
}

/**
 * Issue #102 phase 2 — the consent policy for one validated `hist-req`,
 * subscribed at module level like the onReact wiring (no UI needed for the
 * loop to work; tests re-install it in resetManagerForTests). The consent
 * flag gates FIRST, so the default — and any mid-session toggle-off — is
 * enforced silence: no `hist` leaves this module for any trigger while
 * `shareHistory` is off. With consent, the requester's `n` bounds the slice
 * (protocol-capped at MAX_HISTORY_REQUEST) and `sendHistory` answers it:
 * fire-and-forget, broadcast room-wide (the phase-1 sender contract; a
 * share that races a disconnect is simply lost and the peer may ask again).
 * The recovered-envelope append wiring is phase 3's (`appendRecoveredToStore`).
 *
 * Issue #347 (task 2) — consent silence is no longer a DEAD END: while the
 * standing flag is off, a validated ask records the room's pending
 * `historyShareAsk` (replace-in-place) so the room feed can offer the
 * per-ask consent card. The record is PURELY a UI surface — this path never
 * answers anything by itself (never auto-shares), and the card's buttons
 * come back through `answerHistoryRequest`/the settings store. With the
 * standing consent ON the phase-2 contract is unchanged — immediate silent
 * answer — and any stale record is cleared with the answer, so a prompt can
 * never outlive the consent it was waiting for.
 */
function respondToHistoryRequest(roomId: string, peerId: string, n: number): void {
  if (!settingsHost.settings.shareHistory) {
    appHost.offerHistoryShare(roomId, peerId, n)
    return
  }
  appHost.clearHistoryShareAsk(roomId)
  void sendHistory(roomId, shareableFeedEnvelopes(roomId, n))
}

/**
 * Issue #347 (task 2) — the consent card's answer path for ONE request: the
 * exact phase-2 share (`sendHistory` over `shareableFeedEnvelopes`) for the
 * recorded `n`, without consulting or touching the `shareHistory` setting —
 * answering once is not consenting always. The card clears the pending
 * record itself (this seam deliberately stays store-blind to which ask is
 * being answered). Fire-and-forget like every share: a disconnect races the
 * answer and the peer may ask again.
 */
export function answerHistoryRequest(roomId: string, n: number): void {
  void sendHistory(roomId, shareableFeedEnvelopes(roomId, n))
}

/**
 * Issue #102 phase 2 — the seam→consent wiring, installed at module load
 * exactly like onReact's: resetManagerForTests clears histRequestListeners
 * (tests register disposable listeners there) and re-installs THIS
 * subscription — it is wiring, not disposable listener state.
 */
onHistRequest(respondToHistoryRequest)

// ---------------------------------------------------------------------------
// History gossip phase 3 (issue #102) — the request UX's transport seam and
// the recovered-state append wiring
// ---------------------------------------------------------------------------

/**
 * Issue #102 phase 3 — the asking side of gossip, the `[Pedir]` button's
 * transport: broadcasts a `hist-req {n ≤ 50}` on `roomId`'s swarm (room
 * scope, no target — every consenting peer may answer). Fire-and-forget
 * with the HISTORY_ASK_RATE_CAP per-room politeness budget (1/min): the
 * card dismisses on tap, so this budget is what rate-limits repeat joins.
 *
 * While the room has no DataChannel yet (`searching`/`error`, §10.3) the
 * payload is PARKED (pendingHistReq) and flushed on the first peer join —
 * the sendChat local-queue discipline: a joiner reading the card right
 * after joining must not lose the ask to a race with the handshake. The
 * budget is consumed when the ask is ACCEPTED (sent or parked), not at
 * flush time, so one tap is one ask however the handshake plays out; the
 * parked payload dies with the connection (leave before any peer joins =
 * the ask is simply lost, the user may ask again next join).
 *
 * Returns whether the ask was accepted (dispatched or parked) — false for
 * an unknown room, an out-of-bounds `n` (parseHistReq is the single gate,
 * and a rejected ask consumes no budget) or an exhausted budget. The ask
 * itself stays fire-and-forget on the wire (no ack), but issue #347 (task
 * 3) makes this boolean the UI's only feedback trigger: the ask card arms
 * its transient "Asking the room for recent messages…" line exactly when
 * this returns true, so a rejected ask — unknown room, out-of-bounds `n`
 * or exhausted budget — leaves the card's slot with no line to show.
 * Never throws.
 */
export function requestHistory(roomId: string, n: number = MAX_HISTORY_REQUEST): boolean {
  const connection = connections.get(roomId)
  if (connection === undefined) return false
  const payload = parseHistReq({ n })
  if (payload === null) return false
  if (
    !consumeRollingBudget(
      connection.historyAskTimes,
      connection.selfPeerId,
      HISTORY_ASK_RATE_CAP,
      HISTORY_ASK_RATE_WINDOW_MS,
    )
  ) {
    return false
  }
  if (connection.status === 'connected') {
    safeSend(connection.actions['hist-req'], payload)
  } else {
    connection.pendingHistReq = payload
  }
  return true
}

/**
 * Issue #102 phase 3 — one recovered envelope becomes a Message row through
 * the SAME shape the live path appends (author peerId, author nick, author
 * ts preserved for display), flagged `recovered: true`. Issue #153 — the
 * `from`/`nick` pair is whatever the SHARER declared (the row cannot be
 * re-attributed here), so the row keeps the envelope `nick` as its
 * display-only authorNick and the UI renders every recovered row under a
 * visible provenance badge: a replayed row must never pass as an ordinary
 * row of the peer it names. `encrypted` mirrors
 * the live convention: the stored row is plaintext when it could be opened,
 * the `feed.encryptedPlaceholder` text with `encrypted: true` when it could
 * not (the placeholder is never re-gossiped — shareableFeedEnvelopes drops
 * encrypted rows). `expiresAt` is computed by the caller on the RECEIVER
 * clock (issue #96 parity): recovery must not resurrect a zombie TTL
 * message with the author's clock.
 */
function buildRecoveredRow(
  roomId: string,
  envelope: Envelope,
  text: string,
  encrypted: boolean,
  expiresAt: number | undefined,
  sealed: boolean,
): Message {
  return {
    id: envelope.id,
    roomId,
    authorId: envelope.from,
    authorNick: envelope.nick,
    text,
    ts: envelope.ts,
    encrypted,
    status: 'delivered',
    kind: 'user',
    recovered: true,
    // Issue #405 (task 4) — a recovered row badges exactly like its live
    // sibling: successfully opened from ciphertext in a keyed room (the
    // caller's modeBranch decision). Placeholders never carry the flag.
    ...(sealed ? { sealed: true } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    // Issue #388 (task 4) — the same receive mirror as the live chat path:
    // a recovered reply keeps its quote header (absent → absent).
    ...(envelope.replyTo !== undefined ? { replyTo: envelope.replyTo } : {}),
    ...(envelope.replyExcerpt !== undefined ? { replyExcerpt: envelope.replyExcerpt } : {}),
    ...(envelope.replyAuthor !== undefined ? { replyAuthor: envelope.replyAuthor } : {}),
  }
}

/**
 * Issue #303 — distinguishes expected decrypt rejections (wrong key or
 * tampered ciphertext → `OperationError`, malformed payload length/IV →
 * `RangeError`, malformed base64 → `InvalidCharacterError`) from unexpected
 * platform or WebCrypto bugs (e.g. `TypeError`, `NotSupportedError`,
 * `InvalidAccessError`). Expected failures already surface via the encrypted
 * placeholder (and sealed-room wrong-passphrase hint) without spamming
 * `console.error` on hostile input; unexpected failures must surface so bugs
 * cannot hide silently.
 */
function isExpectedDecryptFailure(error: unknown): boolean {
  if (error instanceof RangeError) return true
  // Issue #436 — the app-data frames' binary seal reports its two refusal
  // classes (malformed input, failed GCM authentication) through this typed
  // error: both are the everyday wrong-key/tampered/garbage case of a
  // trustless mesh, never a bug worth logging.
  if (error instanceof ChunkCipherError) return true
  if (typeof error === 'object' && error !== null && 'name' in error) {
    const name = (error as { name: unknown }).name
    return (
      name === 'OperationError' ||
      name === 'InvalidCharacterError' ||
      name === 'RangeError'
    )
  }
  return false
}

/**
 * Issue #102 phase 3 — the append-time policy for one recovered batch, run
 * INSIDE the connection's recoveredChain (strict batch order even when
 * password-room decryptions settle out of order). Per envelope, in wire
 * order:
 *
 * 1. the MAX_RECOVERED_PER_JOIN recipient cap — once the join session has
 *    accepted its 50, the rest of every later batch is dropped silently
 *    (ids were already marked seen by the transport, so re-sends of the
 *    excess dedup too: the documented cost of the cap);
 * 2. no resurrection (issue #96): an id this session already expired is
 *    dropped, so gossip cannot bring a swept TTL message back;
 * 3. the muted-AUTHOR gate (issue #95 append-time parity): the fingerprint
 *    is resolved through the delivering connection's peerKeyFps keyed by
 *    the envelope's `from` — the AUTHOR's peerId carried by the replayed
 *    envelope, not the sharer's — and an author whose keys never landed
 *    here fails OPEN like the live path (a sharer can only gossip rows its
 *    own connection saw live, where the same fail-open already applied);
 * 4. TTL on the receiver clock: expiresAt = Date.now() + ttl·1000 at
 *    append, never derived from the author ts (the ±90 s skew bound is the
 *    only freshness the replay path keeps);
 * 5. password rooms: enc envelopes are opened with the room key (plaintext
 *    row) or stored as the encrypted placeholder on failure — raw
 *    ciphertext NEVER lands in the feed as text; an enc envelope reaching a
 *    keyless (public) room is undecryptable and is dropped (§7.3).
 *
 * Zero arrival side effects: the store's appendRecoveredMessage never
 * badges, the mention seam never fires and no receipt is ever queued (✓✓
 * means LIVE delivery — transport-level guarantees from phase 1).
 */
async function acceptRecoveredEnvelopes(
  connection: RoomInternals,
  envelopes: readonly Envelope[],
): Promise<void> {
  for (const envelope of envelopes) {
    if (connection.recoveredAccepted >= MAX_RECOVERED_PER_JOIN) return
    if (expiredMessageIds.has(envelope.id)) continue
    if (isMuted(connection, envelope.from)) continue
    const expiresAt = expiresAtFor(envelope.ttl, Date.now())
    if (envelope.enc) {
      const roomKey = connection.roomKey
      if (roomKey === null) continue // keyless room: undecryptable (§7.3)
      let key: CryptoKey | null = null
      try {
        key = await roomKey
      } catch (error) {
        console.error('[gritos] recovered history decrypt failed: room key unavailable:', error)
      }
      let text: string | null = null
      if (key !== null) {
        try {
          text = await decryptRoomMessage(key, {
            iv: envelope.iv ?? '',
            payload: envelope.body,
          })
        } catch (error) {
          if (!isExpectedDecryptFailure(error)) {
            console.error('[gritos] unexpected recovered history decrypt failure:', error)
          }
        }
      }
      if (text !== null) {
        // Issue #21 parity — the seal may open into an over-limit plaintext
        // only by tampering: discard like the live path.
        if (text.length > MAX_PLAINTEXT_LENGTH) continue
        appendRecoveredRow(connection, envelope, text, false, expiresAt)
      } else {
        appendRecoveredRow(
          connection,
          envelope,
          { code: 'encrypted_placeholder' },
          true,
          expiresAt,
        )
      }
    } else {
      appendRecoveredRow(connection, envelope, envelope.body, false, expiresAt)
    }
  }
}

/**
 * Appends one accepted recovered row and counts it against the join cap.
 * Issue #431 — `text` may be a structured `CoreLocalizedText` (the RF-05
 * placeholder): the row's `text` field then carries the code as the
 * locale-free fallback and the event tells the host to overwrite it with
 * its own rendering (`localizedText`), exactly like the live chat path.
 */
function appendRecoveredRow(
  connection: RoomInternals,
  envelope: Envelope,
  text: string | CoreLocalizedText,
  encrypted: boolean,
  expiresAt: number | undefined,
): void {
  connection.recoveredAccepted += 1
  const localized = typeof text === 'string' ? undefined : text
  appHost.appendRecoveredMessage(
      connection.roomId,
      buildRecoveredRow(
        connection.roomId,
        envelope,
        typeof text === 'string' ? text : text.code,
        encrypted,
        expiresAt,
        // Issue #405 (task 4) — the same append-time mode decision as the
        // live chat path: opened-from-ciphertext rows in keyed rooms seal,
        // public rooms and placeholders never do.
        encrypted === false && connection.modeBranch !== 'public',
      ),
      localized,
    )
}

/**
 * Issue #102 phase 3 — the seam→store wiring for recovered history,
 * installed at module load like the onReact/onHistRequest wiring (no UI
 * needed for the loop to work; tests re-install it in
 * resetManagerForTests). Phase 1 delivered only shape-valid, skew-checked,
 * dedup'd envelopes per batch; everything after this point is the
 * recipient-side policy above.
 */
function appendRecoveredToStore(roomId: string, envelopes: Envelope[]): void {
  const connection = connections.get(roomId)
  if (connection === undefined) return
  connection.recoveredChain = connection.recoveredChain
    .then(() => acceptRecoveredEnvelopes(connection, envelopes))
    .catch((error: unknown) => {
      // Issue #303 — surface unexpected chain failures while keeping the
      // chain resolved so subsequent recovered batches can still run.
      console.error('[gritos] recovered history chain failed:', error)
    })
}

onRecovered(appendRecoveredToStore)

// ---------------------------------------------------------------------------
// File transfer (issue #103, spec §12.4) — the engine's wiring lives here
// ---------------------------------------------------------------------------

/**
 * Issue #103 (spec §12.4) — identity regeneration invalidates every file
 * transfer, the same stroke as the manual-DM engines (§12.2): keys and
 * ephemeral material were announced under the OLD identity, so active
 * transfers fail (file-abort while the channels are still up) and every
 * blob URL — done cards included — is revoked (§12.4's revocation list).
 * Installed at module load exactly like the onReact/onHistRequest wiring:
 * the identity-regenerated seam is never cleared by resetManagerForTests,
 * so this subscription is wiring, not disposable listener state.
 */
onSessionIdentityRegenerated(function invalidateFileTransfersOnIdentityRegeneration() {
  // Issue #437 — null-safe: no engines loaded means no transfer ever started.
  peekFeatureEngines()?.files.abortAllOnIdentityRegeneration()
})

// ---------------------------------------------------------------------------
// Join / leave / reconnect
// ---------------------------------------------------------------------------

/**
 * Issue #294 (task 4) — the sealed-join options object: `joinRoom(name, {
 * mode: 'sealed', passphrase })`. The passphrase never leaves this object —
 * it is held on the connection in session memory only (the `password`
 * custody rules, verbatim) and is never persisted, logged or linked.
 */
export interface SealedJoinOptions {
  mode: 'sealed'
  passphrase: string
}

/** In-flight joins keyed by name+NUL+mode+NUL+secret — concurrent calls share one. */
const pendingJoins = new Map<string, Promise<RoomConnection>>()

/** RF-02 — records a joined room as recent (names only) when rememberRooms. */
function recordRecentRoom(name: string): void {
  if (!settingsHost.settings.rememberRooms) return
  const next = pushRecentRoom(appHost.recentRooms, name)
  appHost.setRecentRooms(next)
  saveRecentRooms(next)
}

/**
 * Issue #31 — password-room names are session-only: they never enter the
 * recents list, and a password join actively purges the name from the store
 * state and `gritos:rooms` (covering entries recorded earlier as public
 * rooms or by older builds). The room itself keeps showing as active in the
 * sidebar for as long as it stays joined. Issue #294 — sealed joins inherit
 * the rule whole: their re-entry needs the passphrase, so a recents entry
 * you cannot re-enter fully is a dead entry.
 */
function forgetRecentRoom(name: string): void {
  appHost.setRecentRooms(dropRecentRoom(appHost.recentRooms, name))
  removeRecentRoom(name)
}

/**
 * Normalizes the join secret into its mode at the joinRoom entry: the
 * legacy positional password (source-compatible signature, untouched
 * callers) vs the issue #294 sealed options object. Anything else
 * (`undefined`, or a non-'sealed' object at runtime) is a public join.
 */
function parseJoinSecret(
  secret: string | SealedJoinOptions | undefined,
): { password?: string; sealed: SealedJoinOptions | null } {
  if (secret === undefined || typeof secret === 'string') {
    return { password: secret, sealed: null }
  }
  if (secret.mode === 'sealed') {
    // The passphrase is typed as required; a defensive `?? ''` keeps the
    // runtime honest (the empty passphrase is accepted and derived like the
    // password path accepts the empty password — a weak but real secret).
    return { password: undefined, sealed: { mode: 'sealed', passphrase: secret.passphrase ?? '' } }
  }
  return { password: undefined, sealed: null }
}

/**
 * Joins (or reuses an in-flight join of) the named room. The second argument
 * discriminates the MODE:
 * - `undefined` or a positional password string — the legacy
 *   public/password signature, byte-for-byte source-compatible: every
 *   existing caller keeps passing what it always did (§9.4 derives the id
 *   from name+password when the string is present, the public branch when
 *   absent);
 * - a `SealedJoinOptions` object — the issue #294 sealed join (public
 *   discovery id, PBKDF2-sealed content).
 * Errors surfaced as rejection reasons are RoomLimitError / RoomNameError /
 * DirectModeError.
 */
export function joinRoom(
  name: string,
  secret?: string | SealedJoinOptions,
): Promise<RoomConnection> {
  // Issue #291 (R4) — fail fast while direct mode is on, at the very entry:
  // nothing below (dedup bookkeeping, swarm join, store writes) may run for
  // a join that can never settle its signaling.
  if (isDirectMode()) {
    return Promise.reject(new DirectModeError())
  }
  const normalized = normalizeRoomName(name)
  if (normalized === null) {
    return Promise.reject(new RoomNameError(name))
  }
  const { password, sealed } = parseJoinSecret(secret)
  // Issue #294 — the dedupe key includes the MODE: a public and a sealed
  // join of the same name are different joins into different swarms (the
  // p/s tag keeps the public and sealed namespaces of pendingJoins disjoint
  // even for equal secrets).
  const key =
    sealed === null
      ? `${normalized}\u0000p\u0000${password ?? ''}`
      : `${normalized}\u0000s\u0000${sealed.passphrase}`
  const pending = pendingJoins.get(key)
  if (pending !== undefined) return pending
  const join = doJoinRoom(normalized, password, sealed).finally(() => {
    pendingJoins.delete(key)
  })
  pendingJoins.set(key, join)
  return join
}

async function doJoinRoom(
  normalized: string,
  password: string | undefined,
  sealed: SealedJoinOptions | null,
): Promise<RoomConnection> {
  // Issue #437 — the feature engines load here, BEFORE the Trystero room is
  // created, so every receive handler stays synchronous: by the time any
  // peer payload can arrive the engines are resident. The base bundle never
  // carries them; an SDK host that never joins never loads them.
  await loadFeatureEngines()
  const settings = settingsHost.settings
  // Issue #432 — an explicitly configured `GritosConfig.maxActiveRooms`
  // overrides the host settings adapter's value (the SPA bootstrap
  // configures no room cap, so the settings-driven RF-02 path is untouched).
  const maxActiveRooms = runtimeGritosConfig().maxActiveRooms ?? settings.maxActiveRooms
  if (connections.size >= maxActiveRooms) {
    throw new RoomLimitError(maxActiveRooms)
  }

  // Issue #294 — the sealed mode derives its own swarm address
  // (`deriveSealedRoomId`, the fast `gritos/room-seal/v1/` hash) and its own
  // content key (`deriveSealedRoomKey`, ONE PBKDF2 pass — never per
  // message), both domain-separated from the public and password branches.
  // The modes' roomIds can never collide, so every branch below sees a
  // `existing` connection that matches THIS join's mode.
  const roomId =
    sealed !== null ? await deriveSealedRoomId(normalized) : await deriveRoomId(normalized, password)
  const existing = connections.get(roomId)
  if (existing !== undefined) {
    // Issue #31 — public joins record the recents entry; password and
    // sealed joins purge it (the roomIds of the modes never collide, so
    // `existing` here always matches the mode of THIS join).
    if (sealed === null && password === undefined) recordRecentRoom(normalized)
    else forgetRecentRoom(normalized)
    return publicViewOf(existing)
  }

  await ensureSessionIdentity()

  // Trystero config (§6.3) — shared with the auxiliary-swarm seam below.
  const config = buildSwarmConfig(settings)

  const trysteroRoom = joinRoomImpl(config, roomId)
  // Issue #142 — resolve the peerId before the connection is registered
  // anywhere: it derives from an async signing-key resolution and nothing
  // may gate or send on it before it lands. Issue #154 correction: the
  // endpoint identity is ONE per page load, so this join merely observes the
  // shared value (a first join derives it; later joins get the same one).
  // `getSelf` awaits only local work (endpoint identity + identity-mode
  // resolution + roomId derivation — crypto/IndexedDB, no network), so it
  // settles fast and works offline; a rejection propagates out of doJoinRoom
  // and surfaces as the join's error exactly like every other join failure.
  const selfInfo = await trysteroRoom.getSelf()
  // M4 (§9.3) — start the key derivation immediately; consumers await the
  // promise when sealing/unsealing. Issue #294 — the sealed room caches the
  // SAME roomKey slot (one PBKDF2 pass over the domain-separated salt), so
  // chat seal/open, recovered history, resolveTransferKey and the gossip
  // re-seal flow through the untouched §9.3 machinery. Memory-only: it dies
  // with the connection, and a reload re-derives from the re-entered
  // passphrase (RF-05).
  const roomKey =
    sealed !== null
      ? deriveSealedRoomKey(sealed.passphrase, normalized)
      : password !== undefined
        ? deriveRoomKey(password, normalized)
        : null
  // Issue #303 — surface key derivation failures immediately (never silently)
  // while keeping the rejected promise from triggering an unhandled rejection
  // before the first send/receive consumes it. Never log secrets or room names.
  roomKey?.catch((error: unknown) => {
    console.error('[gritos] room key derivation failed:', error)
  })
  // Issue #386 (task 3) — the derivation branch of THIS join, decided where
  // the roomId itself was derived above: the branch and the swarm id can
  // never disagree.
  const modeBranch: RoomModeMarker =
    sealed !== null ? 'sealed' : password !== undefined ? 'password' : 'public'
  const connection = createConnection({
    roomId,
    name: normalized,
    password,
    sealedPassphrase: sealed?.passphrase,
    // Issue #294 — `hasPassword` stays the §9.3/§9.4 password fact: false
    // for a sealed room, which has NO password (the mode marker is
    // `Room.sealed`, and the wrong-passphrase UX is placeholders + hint,
    // never the password recovery form).
    hasPassword: password !== undefined,
    modeBranch,
    selfPeerId: selfInfo.peerId,
    roomKey,
    status: 'searching',
    trystero: trysteroRoom,
  })
  connections.set(roomId, connection)

  appHost.upsertRoom({
    id: roomId,
    name: normalized,
    hasPassword: connection.hasPassword,
    // Issue #294 — the sealed marker: memory-only Room state like every
    // flag, set ONLY on sealed joins, absent for public/password rooms. It
    // dies with the room record (leave/rejoin starts fresh, like the other
    // per-feed flags).
    ...(sealed !== null ? { sealed: true } : {}),
    status: 'searching',
    peers: [],
    messages: [],
    typing: {},
    unread: 0,
    fifoTrimmed: false,
    expiredCount: 0,
    recoveredCount: 0,
    historyAskDismissed: false,
    // Issue #386 (task 3) — the convergence latch starts false on every
    // fresh record: a leave/rejoin resets it with the record itself, so a
    // later mismatch re-latches and the banner re-announces.
    modeMismatch: false,
  })

  // Issue #31 — a password room's name stays session-only: never recorded
  // as recent, and any previously recorded entry is purged. Issue #294 —
  // the sealed join inherits the rule (its re-entry needs the passphrase).
  if (sealed === null && password === undefined) recordRecentRoom(normalized)
  else forgetRecentRoom(normalized)
  return publicViewOf(connection)
}

/** RF-02 — closes the room's mesh, frees timers and drops its state. */
export async function leaveRoom(roomId: string): Promise<void> {
  const connection = connections.get(roomId)
  if (connection === undefined) return
  connections.delete(roomId)
  teardownConnection(connection)
  await connection.trystero.leave()
  appHost.removeRoom(roomId)
  // M3 — peers that only lived in this room lose their DM availability.
  refreshDmAvailability()
}

/** RF-07 — re-joins every active room applying the current network settings. */
export async function reconnectAll(): Promise<void> {
  // Issue #291 (R4) — this path LEAVES and re-joins every room; while direct
  // mode is on that would destroy exactly the established channels the mode
  // exists to preserve. One up-front check refuses the whole pass: no room
  // is left behind.
  if (isDirectMode()) {
    throw new DirectModeError()
  }
  const snapshot = [...connections.values()].map((connection) => ({
    roomId: connection.roomId,
    name: connection.name,
    password: connection.password,
    // Issue #294 — the held passphrase re-derives the sealed key on the
    // rejoin (the password custody pattern, verbatim).
    sealedPassphrase: connection.sealedPassphrase,
  }))
  for (const { roomId } of snapshot) {
    await leaveRoom(roomId)
  }
  for (const { name, password, sealedPassphrase } of snapshot) {
    await joinRoom(
      name,
      sealedPassphrase !== undefined ? { mode: 'sealed', passphrase: sealedPassphrase } : password,
    )
  }
}

/** Public view of one live connection — the tests' observability seam. */
export function getRoomConnection(roomId: string): RoomConnection | undefined {
  const connection = connections.get(roomId)
  return connection === undefined ? undefined : publicViewOf(connection)
}

export function getActiveRoomCount(): number {
  return connections.size
}

/** M3 seam — the raw ECDH public key announced by a peer, when received. */
export function getPeerRawKey(roomId: string, peerId: string): Uint8Array | null {
  return connections.get(roomId)?.peerKeys.get(peerId) ?? null
}

// ---------------------------------------------------------------------------
// Transport diagnostics (issue #295, task 1) — read-only sampling (rule R7)
// ---------------------------------------------------------------------------

/**
 * Issue #295 (task 1) — samples how every peer of a joined room is reached:
 * `{peerId: 'direct' | 'relay' | 'unknown'}`. This is the ONE new Trystero
 * touch of the diagnostics feature (rule R1): it reads `getPeers()` — the
 * library's typed surface — and calls `getStats()` on each peer's live
 * `PeerInfo.connection`. That `direct` field is NOT the transport signal
 * (it marks local peer entries vs mesh-routed ones; a TURN-reached peer is
 * still `direct: true` there), so the real classification is the standard
 * selected-candidate-pair read of the raw connection, delegated to the pure
 * `classifyLink` over the parsed report.
 *
 * Guarded by contract, never throwing (rule R7 — diagnostics cause no
 * traffic and no disruption):
 * - unknown/not-joined roomId → `{}` (the same convention as the other
 *   room-scoped seams here, e.g. `getRoomSelfPeerId` returning ''),
 * - a peer whose `connection` is null (mesh-routed peer) → `'unknown'`,
 * - a `getStats()` that throws or a connection without one (closed or
 *   non-WebRTC stand-ins) → `'unknown'` for that peer; getStats on a CLOSED
 *   connection does not throw per spec — its frozen report simply classifies
 *   as `'unknown'` (no live selected pair) through the same path.
 *
 * Async because the platform's `getStats()` is: the returned promise settles
 * once every live connection has been sampled. Read-only and momentary —
 * callers poll it (Task 5's cadence); nothing here opens sockets or probes.
 */
export async function getRoomTransport(roomId: string): Promise<Record<string, LinkPath>> {
  const connection = connections.get(roomId)
  if (connection === undefined) return {}
  let peers: Record<string, PeerInfo>
  try {
    peers = connection.trystero.getPeers()
  } catch {
    // getPeers is a synchronous read on the joined room handle; a throw
    // means the handle is unusable right now — an empty sample, not an error.
    return {}
  }
  const sampled = await Promise.all(
    Object.entries(peers).map(async ([peerId, peer]): Promise<[string, LinkPath]> => [
      peerId,
      await samplePeerLinkPath(peer.connection),
    ]),
  )
  const paths: Record<string, LinkPath> = {}
  for (const [peerId, path] of sampled) {
    paths[peerId] = path
  }
  return paths
}

/**
 * One peer's parsed `getStats()` report, or null when not determinable: a
 * null connection (mesh-routed peer), one without `getStats` (closed or
 * non-WebRTC stand-in), or a throwing call all yield null — the shared
 * guard of BOTH consumers, the #295 link classifier and the #321 wire-byte
 * sampler (the same parsed-report discipline, one RTC touch).
 */
async function samplePeerStatsReport(
  peerConnection: RTCPeerConnection | null,
): Promise<StatsReportLike | null> {
  if (peerConnection === null || typeof peerConnection.getStats !== 'function') {
    return null
  }
  try {
    return statsReportToRecord(await peerConnection.getStats())
  } catch {
    return null
  }
}

/** One peer's verdict: guard the RTC surface, parse, classify (see above). */
async function samplePeerLinkPath(peerConnection: RTCPeerConnection | null): Promise<LinkPath> {
  const report = await samplePeerStatsReport(peerConnection)
  return report === null ? 'unknown' : classifyLink(report)
}

/**
 * Flattens the live `RTCStatsReport` (an id → entry bag) into the plain
 * record the pure classifier consumes. Real entries carry dozens of
 * per-browser fields; the narrowing cast only fixes the VIEW — StatsLike
 * types every field `unknown` and the classifier narrows what it reads.
 */
function statsReportToRecord(report: RTCStatsReport): StatsReportLike {
  const parsed: StatsReportLike = {}
  report.forEach((entry, id) => {
    parsed[id] = entry as StatsLike
  })
  return parsed
}

// ---------------------------------------------------------------------------
// Stats HUD engine (issue #321, task 2) — the ONE seam (R1/R2/R4/R5/R6)
// ---------------------------------------------------------------------------

/**
 * The engine half of the floating stats HUD (spec §12.9): event-driven
 * message/control counters, per-peer wire-byte sampling and the file-transfer
 * record read-outs, all folded into per-conversation folds (the task-1
 * `RoomStatsFold` shape) and read through ONE seam — `getStatsSnapshot` /
 * `onStatsChange` / `sampleStatsWireBytes` — that task 4's `useStatsHud`
 * hook consumes on its throttled tick. The UI never touches RTC (R1) and
 * the HUD adds no wire surface (R5): counters observe payloads that already
 * cross through the existing action shims, sampling extends the #295
 * `getStats()` pass, and file counters read the existing §12.4 record
 * transitions through the module-load listener wiring.
 *
 * Counting discipline (open decision 2 — totals + DM split): every payload
 * crossing a room-swarm action (or the signal swarm's DM trio) increments
 * exactly once at DELIVERY/DISPATCH time — `chat` is a message, `dm` is a
 * message AND the DM split (the split is a subset), everything else
 * (presence, keys, typing, receipts, react, hist, file frames, board ops,
 * ping/pong) is the one aggregate control row. The bounded resend engine's
 * re-sends ARE wire sends (each goes through the shimmed action again), so
 * they count as out; queued sends count when their flush actually dispatches.
 * A malformed payload still crossed the wire — the counter increments before
 * any handler validation, observing without effect (R4: nothing the counters
 * do affects message flow).
 *
 * State (R2 — memory-only, the board-engine mold): one fold per conversation
 * — the roomId for joined rooms, the `signal` pseudo-room key for the signal
 * swarm's DM transport traffic (its totals and DM split feed the same
 * aggregates; task 4 filters snapshot rows by the store's rooms). A fold
 * dies with its conversation in the EXISTING sweep passes (room leave/
 * teardown drops the room fold; the panic wipe, identity regeneration and
 * the test reset clear the lot and re-stamp the session start). No storage
 * key, nothing survives a reload.
 *
 * The gate (R4/R6 — "HUD off = zero work beyond the check"): default OFF;
 * `setStatsHudEnabled` only flips the boolean. When disabled the shims do
 * nothing beyond that boolean check (no counter increments, no fold writes,
 * no notifications) and `sampleStatsWireBytes` is a no-op. A mid-session
 * disable resets nothing: the state freezes and resumes truthfully when
 * re-enabled (a frozen counter is a fact about the session so far, not a
 * lie). Task 3 wires the settings store to this setter.
 */

/**
 * The fold key of the signal swarm's DM-transport traffic (§12.5's `dm` /
 * `typing` / `receipt` actions, shimmed in signalChannel with the same
 * room-swarm discipline — DM parity). It is NOT a joinable room id (those
 * are derived §9.4 hashes), so it can never collide with one; the UI skips
 * snapshot rows the store holds no room for.
 */
export const STATS_SIGNAL_FOLD_KEY = 'signal'

/** The engine's enable gate (R4/R6). Default OFF — zero work when off. */
let statsHudEnabled = false

/** Engine-start stamp (the session uptime basis; reset by the full sweeps). */
let statsStartedAt = Date.now()

/**
 * The per-conversation folds. `counters` is replaced per event through the
 * pure task-1 reducer (never mutated in place); `peers` holds each peer's
 * latest determinable wire reading (the parseWireBytes reset baseline).
 */
interface StatsFold {
  counters: StatsCounters
  peers: Record<string, WireBytesSample>
}

const statsFolds = new Map<string, StatsFold>()

/** The UI's change listeners (task 4's hook; cheap Set, notified eagerly). */
const statsListeners = new Set<() => void>()

/**
 * The netWatch online/offline state (#301), seeded from the platform's own
 * reading and kept current by the watcher transitions below. `undefined`
 * when the platform offers no reading — the snapshot omits the fact (R3).
 */
let statsNetOnline: boolean | undefined =
  typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean' ? navigator.onLine : undefined

/** The action-name → StatsEvent classification (one table, both swarms). */
function statsEventForWireAction(action: string, direction: 'in' | 'out'): StatsEvent {
  if (action === 'chat') return { kind: direction === 'in' ? 'message-in' : 'message-out', dm: false }
  if (action === 'dm') return { kind: direction === 'in' ? 'message-in' : 'message-out', dm: true }
  return direction === 'in' ? { kind: 'control-in' } : { kind: 'control-out' }
}

/** Notifies the HUD listeners (empty set → free; a disabled HUD has none). */
function notifyStatsListeners(): void {
  for (const listener of statsListeners) listener()
}

/**
 * Folds one wire crossing into a conversation's counters. The R4/R6 gate is
 * the FIRST statement: HUD off → a boolean read, nothing else.
 */
export function noteStatsWireEvent(foldKey: string, event: StatsEvent): void {
  if (!statsHudEnabled) return
  let fold = statsFolds.get(foldKey)
  if (fold === undefined) {
    fold = { counters: emptyStatsCounters(), peers: {} }
    statsFolds.set(foldKey, fold)
  }
  fold.counters = reduceStats(fold.counters, event)
  notifyStatsListeners()
}

/**
 * One wire crossing on the signal swarm's DM transport (the §12.5 `dm` /
 * `typing` / `receipt` actions) — the DM-parity shim's emitter, folding into
 * the `signal` pseudo-room fold with the room-swarm classification.
 */
export function noteSignalStatsWireEvent(action: string, direction: 'in' | 'out'): void {
  noteStatsWireEvent(STATS_SIGNAL_FOLD_KEY, statsEventForWireAction(action, direction))
}

/** The signal swarm's fold dies with the swarm (leaveSignalSwarm's sweep). */
export function resetSignalStatsFold(): void {
  if (statsFolds.delete(STATS_SIGNAL_FOLD_KEY)) notifyStatsListeners()
}

/** The task-3 settings toggle lands here; flipping it resets nothing (R4). */
export function setStatsHudEnabled(enabled: boolean): void {
  statsHudEnabled = enabled === true
}

/**
 * The HUD's read-out: the task-1 aggregate over the live folds (counters,
 * per-room/per-peer rows, summed wire bytes, uptime) plus the session
 * read-outs the engine holds or reuses — the handshake-failure tallies from
 * their Live-status source (the store rooms' memory-only counters, #295
 * task 2), rooms joined, DMs open, and the netWatch online state (omitted
 * when the platform offers no reading). Plain data only — no connection, no
 * RTC surface escapes (R1).
 */
export function getStatsSnapshot(): StatsHudSnapshot {
  const folds: Record<string, RoomStatsFold> = {}
  for (const [key, fold] of statsFolds) {
    folds[key] = { counters: fold.counters, peers: { ...fold.peers } }
  }
  const snapshot = aggregateStats(statsStartedAt, Date.now(), folds)
  const store = appHost
  let handshakeFailures = 0
  for (const room of Object.values(store.rooms)) handshakeFailures += room.handshakeFailures ?? 0
  return {
    ...snapshot,
    handshakeFailures,
    roomsJoined: connections.size,
    dmsOpen: Object.keys(store.dms).length,
    ...(statsNetOnline !== undefined ? { online: statsNetOnline } : {}),
  }
}

/** Subscribes to stats change notifications; returns the unsubscribe. */
export function onStatsChange(listener: () => void): () => void {
  statsListeners.add(listener)
  return () => {
    statsListeners.delete(listener)
  }
}

/**
 * The wire-byte sampling pass (task 4 drives it on the #295 cadence — there
 * is NO stats timer here, R6): a `getStats()` pass over every joined room's
 * peers through the SAME parsed-report discipline as `samplePeerLinkPath`,
 * each report narrowed through the task-1 `parseWireBytes` against the
 * peer's previous reading (reconnect resets surface as `reset: true`).
 * Per room the peers map is REBUILT — only the peers present at sampling
 * time appear, so a departed peer's stale reading never lingers; a peer
 * with no determinable reading this pass is simply absent (omit, never
 * guess — R3). A room torn down mid-pass writes nothing (the fold is gone).
 * HUD off → a no-op beyond the gate check (R4/R6).
 */
export async function sampleStatsWireBytes(): Promise<void> {
  if (!statsHudEnabled) return
  for (const connection of connections.values()) {
    let peers: Record<string, PeerInfo>
    try {
      peers = connection.trystero.getPeers()
    } catch {
      // Same guard as getRoomTransport: an unusable handle is an empty
      // sample, not an error.
      continue
    }
    const fold = statsFolds.get(connection.roomId)
    const previous = fold?.peers ?? {}
    const sampled: Record<string, WireBytesSample> = {}
    for (const [peerId, peer] of Object.entries(peers)) {
      const report = await samplePeerStatsReport(peer.connection)
      if (report === null) continue
      const sample = parseWireBytes(report, previous[peerId] ?? null)
      if (sample === undefined) continue
      sampled[peerId] = sample
    }
    // A leave/teardown raced the awaits: the fold died with the connection
    // and nothing may resurrect it.
    if (connections.get(connection.roomId) !== connection) continue
    if (Object.keys(sampled).length > 0) {
      const target = statsFolds.get(connection.roomId) ?? {
        counters: emptyStatsCounters(),
        peers: {},
      }
      target.peers = sampled
      statsFolds.set(connection.roomId, target)
    } else if (fold !== undefined) {
      fold.peers = {}
    }
  }
  notifyStatsListeners()
}

/**
 * Wraps one room-swarm action with the stats shims (issue #321 task 2 — no
 * action changes, no new actions, R5): the OUTBOUND shim counts the
 * dispatched payload before delegating (every send funnel — safeSend,
 * sendTracked, the file host — crosses exactly this one wrapped `send`, so
 * retries count as the real wire sends they are), and the INBOUND shim
 * counts each payload the transport DELIVERS before delegating to the
 * registered handler (validation drops happen after — the payload crossed
 * the wire either way). The untouched `onReceive*` surfaces pass through.
 */
function shimRoomActionForStats<T>(roomId: string, name: string, action: MessageAction<T>): MessageAction<T> {
  const count = (direction: 'in' | 'out'): void => {
    noteStatsWireEvent(roomId, statsEventForWireAction(name, direction))
  }
  return {
    send: (data, options) => {
      count('out')
      return action.send(data, options)
    },
    onMessage: (handler, options) =>
      action.onMessage((data, context) => {
        count('in')
        return handler(data, context)
      }, options),
    onReceiveProgress: (handler, options) => action.onReceiveProgress(handler, options),
    onReceive: (handler, options) => action.onReceive(handler, options),
  }
}

/**
 * Room teardown (leave, reconnectAll's per-room pass, the panic loop, the
 * test reset): the conversation's fold dies with it — counters, per-peer
 * wire readings, all of it (R2; the board-state sweep precedent). Other
 * conversations' folds are untouched.
 */
function statsRoomTornDown(roomId: string): void {
  if (statsFolds.delete(roomId)) notifyStatsListeners()
}

/**
 * The full-sweep reset shared by the panic wipe, identity regeneration and
 * the test reset: every fold, the session start stamp and the net reading
 * return to pristine. `resetGate` (panic and tests only) also flips the
 * enable gate off and drops the disposable change listeners (the
 * pongListeners mold — task 4's hook resubscribes per mount); identity
 * regeneration never touches settings or the mounted UI's subscription.
 */
function resetStatsEngineState(resetGate: boolean): void {
  statsFolds.clear()
  statsStartedAt = Date.now()
  statsNetOnline =
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean' ? navigator.onLine : undefined
  if (resetGate) {
    statsHudEnabled = false
    statsListeners.clear()
  }
  notifyStatsListeners()
}

/**
 * Module-load wiring (the onReact/onHistRequest precedent — subscriptions
 * are wiring, never disposable state): the §12.4 file-transfer record
 * transitions fold into the stats counters through the engine's existing
 * listener seams. COMPLETED transfers count with their APPLICATION bytes
 * (the record's `meta.size`), direction read from the live record (the
 * documented listener contract — receiver mints a url, sender does not —
 * backs the direction up when the record is already gone). ENDED-without-
 * bytes transfers count only: a `rejected` state (the declined/refused
 * offer, both ends) lands in the FAILED row per the issue's counting
 * discipline, every other abort in the aborted row; gate-dropped offers
 * (invalid/rate-capped/capped/duplicate) land in the failed row too, and a
 * failure whose record vanished counts as the failure it was announced as.
 * `resetFileTransfersForTests` clears these listeners — resetManagerForTests
 * re-installs the wiring, like onReact.
 */
function installStatsFileTransferWiring(): void {
  // Issue #437 — the wiring touches the (now lazy) file-transfer engine, so
  // the install runs when the engines load: synchronously when resident,
  // queued otherwise. The call-count semantics are unchanged (each install
  // call still produces exactly one subscription batch); before the first
  // load no file event can exist, so the deferral is unobservable.
  onFeatureEnginesLoaded(({ files }) => {
    files.onFileDone((roomId, peerId, meta, url) => {
      const record = files.getFileTransferRecord(files.transferKeyOf(peerId, meta.id))
      const direction = record?.direction ?? (url !== null ? 'receive' : 'send')
      noteStatsWireEvent(
        roomId,
        direction === 'send' ? { kind: 'file-sent', bytes: meta.size } : { kind: 'file-received', bytes: meta.size },
      )
    })
    files.onFileAbort((roomId, peerId, id) => {
      const state = files.getFileTransferRecord(files.transferKeyOf(peerId, id))?.state
      noteStatsWireEvent(roomId, state === 'rejected' ? { kind: 'file-failed' } : { kind: 'file-aborted' })
    })
    files.onFileFailed((roomId) => {
      noteStatsWireEvent(roomId, { kind: 'file-failed' })
    })
    files.onFileOfferDropped((roomId) => {
      noteStatsWireEvent(roomId, { kind: 'file-failed' })
    })
  })
}

installStatsFileTransferWiring()

// ---------------------------------------------------------------------------
// Outgoing chat / typing (RF-03) — used by ChatInput and the debug panel
// ---------------------------------------------------------------------------

/**
 * Sends an action payload, swallowing rejections from channels that closed
 * mid-flight (peers leaving while a batch flush is scheduled).
 */
function safeSend<T>(
  action: { send: (data: T, options?: { target: string }) => Promise<void> },
  data: T,
  options?: { target: string },
): void {
  try {
    void Promise.resolve(action.send(data, options)).catch(() => {
      // Channel closed — nothing to report to the UI for best-effort sends.
    })
  } catch {
    // Fake transports in tests may throw synchronously; same policy.
  }
}

// ---------------------------------------------------------------------------
// Bounded resend engine (issue #301, task 3 — R3/R4/R5/R7)
// ---------------------------------------------------------------------------

/**
 * One own envelope awaiting its receipt ACK. `attempts` counts WIRE sends
 * (the initial one included — the initial dispatch goes through
 * `sendTracked`, which bumps it); `firstSentAt` orders the sweeps oldest
 * first and bounds a QUEUED DM's wait (it has no envelope ts yet). A queued
 * DM (the resolved decision (a)) parks its plaintext plus the pre-generated
 * id of the echo row — the envelope is sealed at flush time (the peer's key
 * material only exists once it is reachable) over THAT id, so the queued
 * row's receipt still matches the wire envelope.
 */
export interface UnackedEntry {
  /** The wire envelope; null while the entry is still a queued DM. */
  envelope: Envelope | null
  /**
   * Queued-DM plaintext (decision (a)); null once the envelope exists. The
   * reply fields ride along (issue #388, task 4): the eventual flush builds
   * the envelope FROM the pending, so a queued reply keeps its quote header
   * on the wire (the pendingChats parity — task 3 pinned the same for
   * parked room chats).
   */
  readonly pending:
    | {
        readonly text: string
        readonly id: string
        readonly ttl?: number
        readonly nick: string
        readonly replyTo?: string
        readonly replyExcerpt?: string
        readonly replyAuthor?: string
      }
    | null
  firstSentAt: number
  attempts: number
  /**
   * While a queued entry's out-of-band seal+send is in flight (trigger (c)
   * fires the flush from more than one recompute tail) — a second flush of
   * the SAME entry is refused so one queued DM produces exactly one wire
   * envelope. Cleared on every completion path (success or re-guard), so a
   * failed attempt (peer flapped away mid-crypto) retries on the next hook.
   */
  flushing?: boolean
}

/**
 * Issue #301 (task 3, R7) — the ROOM-SWARM DM conversations' unacked
 * envelopes, keyed by envelope id under the addressed transport peerId (the
 * store's `dms` key). Module-level because a DM conversation survives
 * shared-room churn (it rides whichever room holds the peer, through
 * `findSharedConnection`); every entry lives at most one freshness window
 * (checked lazily at every sweep) and at most MAX_RESEND_ATTEMPTS wire
 * tries. Cleared by the panic pass, identity regeneration, per-peer when no
 * shared connection remains (room teardown), and resetManagerForTests.
 */
const unackedDms = new Map<string, Map<string, UnackedEntry>>()

/**
 * Issue #301 (task 3) — the resend-aware wrapper NEXT TO safeSend: bumps the
 * entry's attempt counter, then dispatches through the swallowing safeSend
 * UNCHANGED. The wrapper's one decision is what a transport failure means:
 * nothing. safeSend keeps swallowing (a closed channel is invisible), the
 * attempt is already recorded, and the envelope simply STAYS unacked — the
 * receipt is the only ACK (R5) and the triggers (R3) give it its next shot.
 * No failure ever surfaces to the UI (no new UI states).
 */
function sendTracked<T>(
  action: { send: (data: T, options?: { target: string }) => Promise<void> },
  data: T,
  options: { target: string } | undefined,
  entry: UnackedEntry,
): void {
  entry.attempts += 1
  safeSend(action, data, options)
}

/**
 * The author-side resend deadline of one entry (R3): the freshness wall of
 * issue #19 measured on the ENVELOPE's own ts (a receiver drops older
 * arrivals), minus the safety margin; a TTL'd envelope never outlives its
 * own shorter life either. A queued DM (no envelope yet) is bounded by its
 * wait: past the freshness window from the queue instant, the peer never
 * came back in time — the entry drops and the row keeps its honest queued
 * marker (the pendingChats cap-drop precedent). Shared with the signal
 * swarm's engine (parity by construction).
 */
export function resendDeadlineTs(entry: UnackedEntry): number {
  const ts = entry.envelope !== null ? entry.envelope.ts : entry.firstSentAt
  let deadline = ts + MAX_ENVELOPE_AGE_MS - RESEND_FRESHNESS_MARGIN_MS
  const ttl = entry.envelope?.ttl
  if (ttl !== undefined) deadline = Math.min(deadline, ts + ttl * 1000 - RESEND_FRESHNESS_MARGIN_MS)
  return deadline
}

/**
 * Drops exhausted and freshness-expired entries silently (R3/R7). Shared
 * with the signal swarm's engine (parity by construction).
 */
export function sweepDeadUnacked(map: Map<string, UnackedEntry>, now: number): void {
  for (const [id, entry] of map) {
    if (entry.attempts >= MAX_RESEND_ATTEMPTS || now >= resendDeadlineTs(entry)) map.delete(id)
  }
}

/** Oldest-first sweep order — resends replay the conversation's history. */
export function byFirstSentAt(a: UnackedEntry, b: UnackedEntry): number {
  return a.firstSentAt - b.firstSentAt
}

/**
 * Tracks an own broadcast chat envelope right after its first wire send.
 * Returns null (and tracks nothing) for a no-resend id — the /me isAction
 * convention never resends (the issue's bounds): its wire form is plain
 * text, so a replay would render the prose twice, second copy unstyled.
 */
function trackUnackedChat(connection: RoomInternals, envelope: Envelope): UnackedEntry | null {
  if (noResendEnvelopeIds.has(envelope.id)) return null
  const entry: UnackedEntry = {
    envelope,
    pending: null,
    firstSentAt: Date.now(),
    attempts: 0, // sendTracked bumps to 1 on the initial dispatch
  }
  connection.unackedChats.set(envelope.id, entry)
  return entry
}

/**
 * Parks a queued DM (the resolved decision (a)): the echo row exists (the
 * caller appended it with the `queued` marker under `pending.id`), the
 * plaintext waits for the peer's availability (trigger (c)).
 */
function trackQueuedDm(peerId: string, pending: NonNullable<UnackedEntry['pending']>): UnackedEntry {
  let entries = unackedDms.get(peerId)
  if (entries === undefined) {
    entries = new Map()
    unackedDms.set(peerId, entries)
  }
  const entry: UnackedEntry = {
    envelope: null,
    pending,
    firstSentAt: Date.now(),
    attempts: 0,
  }
  entries.set(pending.id, entry)
  return entry
}

/**
 * Tracks an own directed DM envelope right after its first wire send (the
 * transport's safeSend swallowed the dispatch — the entry records the
 * attempt, exactly the sendTracked policy at the DmTransport boundary).
 */
function trackSentDm(peerId: string, envelope: Envelope): UnackedEntry {
  let entries = unackedDms.get(peerId)
  if (entries === undefined) {
    entries = new Map()
    unackedDms.set(peerId, entries)
  }
  const entry: UnackedEntry = {
    envelope,
    pending: null,
    firstSentAt: Date.now(),
    attempts: 1,
  }
  entries.set(envelope.id, entry)
  return entry
}

/**
 * Receipt-driven removal (R5): the same receive pass that flips ✓✓ drops
 * the covered ids from the engine's maps. One peer's receipt covers the
 * room chats it received (any peer's ACK suffices for a broadcast) and the
 * DMs ADDRESSED to it. Unknown ids are ignored; exhausted/expired entries
 * are not resurrected.
 */
function removeUnackedOnReceipt(
  chats: Map<string, UnackedEntry>,
  dmsPeerId: string,
  ids: readonly string[],
): void {
  for (const id of ids) chats.delete(id)
  const entries = unackedDms.get(dmsPeerId)
  if (entries !== undefined) {
    for (const id of ids) entries.delete(id)
  }
}

/**
 * Trigger (a)'s room half (R3/R4): a peer joined THIS room — the joiner
 * never saw what went out before it joined. The unacked chats re-broadcast
 * VERBATIM (same id and wire form — the receivers' dedup makes a duplicate
 * row impossible, R4), oldest first, within the burst budget. Only a
 * connected room burns attempts: into a channel-less room a send dies in
 * safeSend and would waste an attempt on nothing (the peer-join trigger
 * fires again the moment a DataChannel actually exists).
 */
function resendUnackedChats(connection: RoomInternals, budget: { left: number }): void {
  if (budget.left <= 0 || connection.status !== 'connected') return
  const now = Date.now()
  sweepDeadUnacked(connection.unackedChats, now)
  const entries = [...connection.unackedChats.values()]
    .filter((entry) => entry.envelope !== null)
    .sort(byFirstSentAt)
  for (const entry of entries) {
    if (budget.left <= 0) return
    sendTracked(connection.actions.chat, entry.envelope as Envelope, undefined, entry)
    budget.left -= 1
  }
}

/**
 * Trigger (c)'s sent-envelope half + the DM slice of trigger (a): the
 * unacked DMs ADDRESSED to `peerId` go out again as DIRECTED sends (same
 * id — R4), never re-broadcast to a room (R3). The peer's channel must be
 * available (an unavailable peer would burn attempts into dead channels —
 * its flip is what fires this); queued entries wait for their flush below.
 */
function resendUnackedDms(peerId: string, budget: { left: number }): void {
  const entries = unackedDms.get(peerId)
  if (budget.left <= 0 || entries === undefined || entries.size === 0) return
  const channel = appHost.dms[peerId]
  if (channel === undefined || channel.global === true || channel.available !== true) return
  const transport = roomDmTransport(peerId)
  if (transport === null) return
  const now = Date.now()
  sweepDeadUnacked(entries, now)
  const sent = [...entries.values()].filter((entry) => entry.envelope !== null).sort(byFirstSentAt)
  for (const entry of sent) {
    if (budget.left <= 0) return
    entry.attempts += 1 // the transport's safeSend keeps swallowing — record here
    transport.sendDmEnvelope(entry.envelope as Envelope)
    budget.left -= 1
  }
}

/**
 * Trigger (c)'s queued half (the resolved decision (a)): the peer became
 * available — seal each queued DM over its pre-generated echo id and send
 * it DIRECTED. The seal needs the peer's announced key material (it only
 * exists while the peer is reachable), so the guards re-run here; a peer
 * that flapped away mid-crypto leaves the entry queued for the next flip.
 * On success the row's queued marker clears to the ordinary 'sent' ✓ (the
 * markQueuedSent discipline, DM slice) and the envelope joins `unacked`
 * with its first attempt recorded.
 */
function flushQueuedDm(peerId: string, entry: UnackedEntry, shared: RoomInternals): void {
  const pending = entry.pending
  const identity = sessionIdentity
  const transport = roomDmTransport(peerId)
  if (pending === null || identity === null || transport === null) return
  if (entry.flushing === true) return // a seal+send is already in flight
  const { deriveDmSessionKey } = requireFeatureEngines().dm
  entry.flushing = true
  void (async () => {
    try {
      const key = await deriveDmSessionKey(
        identity.identity.fingerprint,
        identity.keypair.privateKey,
        transport,
      )
      // The entry may have been receipted, exhausted or swept while the key
      // derived — and the peer may have gone unavailable again (the envelope
      // would die in safeSend): re-check everything before sealing.
      const channel = appHost.dms[peerId]
      if (key === null || channel === undefined || channel.available !== true) return
      if (entry.pending !== pending || entry.envelope !== null) return
      // The envelope is built HERE (not by sealDmEnvelope) because the echo
      // row's id was pre-generated at queue time and the header rides the
      // GCM additional data (issue #152): the id must be fixed BEFORE
      // sealing so the receipt maps back onto the queued row. createEnvelope
      // stamps ts at build time — the flush instant, the envelope's wire
      // birth (fresh for the receiver's freshness gate, issue #19) — and the
      // seal below covers it: NOTHING may mutate the header afterwards.
      const envelope = createEnvelope({
        from: shared.selfPeerId,
        nick: pending.nick,
        kind: 'dm',
        to: transport.peerId,
        enc: true,
        iv: '',
        body: '',
        v: DM_PROTOCOL_VERSION,
        ...(pending.ttl !== undefined ? { ttl: pending.ttl } : {}),
        // Issue #388 (task 4) — the queued reply's fields ride the flush:
        // the envelope is built FROM the pending, so the quote header the
        // echo row carried is what goes out (parseEnvelope re-validates).
        ...(pending.replyTo !== undefined ? { replyTo: pending.replyTo } : {}),
        ...(pending.replyExcerpt !== undefined ? { replyExcerpt: pending.replyExcerpt } : {}),
        ...(pending.replyAuthor !== undefined ? { replyAuthor: pending.replyAuthor } : {}),
      })
      envelope.id = pending.id
      try {
        const sealed = await encryptDm(key, pending.text, dmHeaderAad(envelope))
        envelope.iv = sealed.iv
        envelope.body = sealed.payload
      } catch {
        return // sealing failure (§7.3 silence): stays queued for the next flip
      }
      if (entry.pending !== pending || entry.envelope !== null) return
      entry.envelope = envelope
      entry.attempts = 1
      transport.sendDmEnvelope(envelope)
      appHost.markDmQueuedSent(peerId, [envelope.id])
    } finally {
      entry.flushing = false
    }
  })()
}

/**
 * Trigger (c)'s queued half ALONE: seal+dispatch every pending entry of
 * `peerId` (the user's typing order), burst-capped. Idempotent by
 * construction — flushQueuedDm's in-flight guard and envelope re-check make
 * a repeated pass a no-op — which is what lets it ride BOTH async announce
 * tails (issue #379): the queued flush converges from whichever of the two
 * announce fingerprints lands last, and the firings that run before the
 * material is complete fall through its guards for free.
 */
function flushQueuedDms(peerId: string, shared: RoomInternals, budget: { left: number }): void {
  const entries = unackedDms.get(peerId)
  if (budget.left <= 0 || entries === undefined || entries.size === 0) return
  const channel = appHost.dms[peerId]
  if (channel === undefined || channel.global === true) return
  sweepDeadUnacked(entries, Date.now())
  const queued = [...entries.values()].filter((entry) => entry.pending !== null).sort(byFirstSentAt)
  for (const entry of queued) {
    if (budget.left <= 0) return
    flushQueuedDm(peerId, entry, shared)
    budget.left -= 1
  }
}

/**
 * Trigger (c), whole (R3): the DM channel became REACHABLE — either its
 * availability flipped true or its compat transitioned into `compatible`
 * while available (the two room-swarm hooks in refreshDmAvailability). The
 * addressed peer's queued DMs seal and go out first (the user's typing
 * order), then the sent-but-unacked ones get their directed shot. Every
 * guard re-runs here; a peer still missing material just no-ops and waits
 * for the next hook.
 */
function resendDmsOnAvailability(peerId: string): void {
  const shared = findSharedConnection(peerId)
  if (shared === null) return
  const budget = { left: MAX_RESEND_BURST }
  flushQueuedDms(peerId, shared, budget)
  resendUnackedDms(peerId, budget)
}

/**
 * Trigger (b), whole (R3): the netRecovering latch just cleared — one more
 * shot for EVERYTHING unacked, bounded by ONE burst budget (the switch
 * survived peers: connected rooms re-broadcast their chats; available DM
 * peers get their directed shots; the signal swarm takes its own capped
 * shot through the registered surface). A room mid-re-hunt (searching) is
 * deliberately skipped: its DataChannels do not exist yet, and its peer
 * joins will fire trigger (a) with real channels.
 */
function resendAllUnacked(): void {
  const budget = { left: MAX_RESEND_BURST }
  for (const connection of connections.values()) {
    resendUnackedChats(connection, budget)
  }
  for (const peerId of unackedDms.keys()) {
    if (budget.left <= 0) break
    resendUnackedDms(peerId, budget)
  }
  swarmNetWatchSurface?.resendOnRecovery?.()
}

/**
 * Trigger (a), whole: a peer joined `connection`'s room. The room chats
 * re-broadcast within the join's burst budget; the joiner's DMs are
 * DIRECTED at it — but only when this join does NOT flip its channel's
 * availability: an absent→present flip is trigger (c)'s exact moment
 * (fired through refreshDmAvailability right after), and one join gives
 * one resend, never two.
 */
function resendOnPeerJoin(connection: RoomInternals, peerId: string): void {
  const budget = { left: MAX_RESEND_BURST }
  resendUnackedChats(connection, budget)
  if (appHost.dms[peerId]?.available === true) {
    resendUnackedDms(peerId, budget)
  }
}

/**
 * Room-teardown pruning (R7): DM entries whose peer shares no active
 * connection anymore can never fire their triggers (the availability flip
 * needs a room, and the pendingChats-on-teardown precedent discards parked
 * messages whose transport died) — they drop with the connection. Entries
 * of peers still reachable through another room keep waiting, freshness-
 * bounded as always. Called from teardownConnection, which leaveRoom runs
 * AFTER the connections-map removal (the shared-connection scan already
 * sees the post-leave world).
 *
 * Issue #300 (task 3, R2) — the same pass kills the peer's room-swarm DM
 * board when the LAST shared room leaves: its Directed `target` transport
 * is gone (the conversation is unreachable, the pendingChats precedent),
 * memory-only by contract, and a re-connection rebuilds it through the
 * catch-up ask. The peer's change subscribers drop with the board (a dead
 * conversation has no board to notify about).
 */
function pruneUnreachableDmEntries(): void {
  for (const peerId of [...unackedDms.keys()]) {
    if (findSharedConnection(peerId) === null) unackedDms.delete(peerId)
  }
  for (const peerId of [...dmBoards.keys()]) {
    if (findSharedConnection(peerId) === null) {
      dmBoards.delete(peerId)
      dmBoardChangeListeners.delete(peerId)
    }
  }
}

/** R7 observability seam (the isSignalSwarmNetRecovering discipline): the
 * live unacked counts per scope — a read, never a write path. */
export function unackedCountsForTests(): { chats: number; dms: number } {
  let chats = 0
  for (const connection of connections.values()) chats += connection.unackedChats.size
  let dms = 0
  for (const entries of unackedDms.values()) dms += entries.size
  return { chats, dms }
}

/**
 * RF-03 — builds a chat Envelope, broadcasts it and echoes it into the
 * store as an own 'sent' message. While the room is not connected
 * (`searching`/`error`, §10.3) the envelope is queued locally and flushed
 * on the first peer join, so the user can keep typing.
 *
 * M4 (§6.4 step 4 / §9.3) — in password rooms the wire form seals the body:
 * `{enc: true, iv, body: base64(IV ‖ ct)}`. Sealing is async, so encrypted
 * sends run through a per-connection chain that preserves send order; the
 * local feed echo stays plaintext with `encrypted: false` (the author holds
 * the key). Returns the logical (plaintext) envelope.
 *
 * Issue #96 — `ttl` (whole seconds, 30–3600) rides the envelope unchanged;
 * undefined keeps the wire form byte-identical to pre-TTL builds (no ttl
 * key). Deliberately pass-through, like `v`: the receiving parser is the
 * single gate, so an out-of-bounds ttl would get the message dropped by
 * every peer — senders pass UI-produced values only.
 *
 * Issue #99 — `opts.isAction` marks the LOCAL echo of a /me message so
 * MessageItem renders it as the italic "*nick action*" line. It never
 * touches the envelope (the wire form is byte-identical with or without
 * it): peers rebuild received messages through parseEnvelope, which drops
 * unknown fields, so their copy renders as plain text — an accepted
 * asymmetry of the no-protocol-change rendering convention (see
 * Message.isAction).
 *
 * Issue #388 (task 1 seam) — `opts.replyTo`/`opts.replyExcerpt`/
 * `opts.replyAuthor` stamp the reply fields onto the outgoing envelope and
 * are mirrored into the local echo row, so a reply quotes the original on
 * every peer AND locally. Deliberately pass-through, like `ttl` and `v`:
 * the receiving parser is the single gate, and when the fields are absent
 * the wire form stays byte-identical to pre-reply builds (no keys).
 */
export function sendChat(
  roomId: string,
  text: string,
  ttl?: number,
  opts?: { isAction?: boolean; replyTo?: string; replyExcerpt?: string; replyAuthor?: string },
): Envelope | null {
  const connection = connections.get(roomId)
  const identity = sessionIdentity
  if (connection === undefined || identity === null) return null

  const envelope = createEnvelope({
    from: connection.selfPeerId,
    nick: identity.identity.nickname,
    kind: 'chat',
    body: text.slice(0, MAX_PLAINTEXT_LENGTH),
    ...(ttl !== undefined ? { ttl } : {}),
    ...(opts?.replyTo !== undefined ? { replyTo: opts.replyTo } : {}),
    ...(opts?.replyExcerpt !== undefined ? { replyExcerpt: opts.replyExcerpt } : {}),
    ...(opts?.replyAuthor !== undefined ? { replyAuthor: opts.replyAuthor } : {}),
  })

  // Issue #301 (task 3) — isAction envelopes never resend (the issue's
  // bounds): the id lands in the no-resend window so neither the immediate
  // dispatch nor a later pendingChats flush ever tracks them.
  if (opts?.isAction === true) noResendEnvelopeIds.add(envelope.id)

  const deliver = (wire: Envelope): void => {
    if (connection.status !== 'connected') {
      queuePendingChat(connection, wire)
    } else {
      // Audit D9 — the local echo below stamps `queued` from the status at
      // append time, but a password room's sealed deliver runs later (the
      // sendChain): a first peer join in that window sends DIRECTLY, so the
      // stale queued marker must clear with the real dispatch. Public rooms
      // deliver synchronously BEFORE the echo exists, so this is a no-op
      // there (the echo then stamps the same connected status). The flush
      // path clears the flag for queue-dispatched envelopes.
      appHost.markQueuedSent(roomId, [wire.id])
      // Issue #301 (task 3) — the first wire send IS attempt 1: the entry
      // joins `unackedChats` and a covering receipt removes it (R5); the
      // triggers give it its bounded extra shots (R3). safeSend's swallowing
      // policy is unchanged — sendTracked only records the attempt.
      const entry = trackUnackedChat(connection, wire)
      if (entry !== null) sendTracked(connection.actions.chat, wire, undefined, entry)
      else safeSend(connection.actions.chat, wire)
    }
  }

  const roomKey = connection.roomKey
  if (roomKey === null) {
    // Public room: the plaintext envelope is the wire form.
    deliver(envelope)
  } else {
    connection.sendChain = connection.sendChain
      .then(async () => {
        const key = await roomKey
        const sealed = await encryptRoomMessage(key, envelope.body)
        deliver({ ...envelope, enc: true, iv: sealed.iv, body: sealed.payload })
      })
      .catch((error: unknown) => {
        // Issue #303 — surface derivation or sealing failures instead of
        // dropping the message silently; the chain still resolves so later
        // sends are not poisoned. Never log secrets, room names, or plaintext.
        console.error('[gritos] keyed chat seal failed; message not sent:', error)
      })
  }

  // Own echo expires on the receiver clock too (issue #96): the author's
  // copy disappears together with every peer's.
  const expiresAt = expiresAtFor(ttl, Date.now())
  // Audit D9 — a message appended while the room has no DataChannel must not
  // render the ✓ receipt as if it had been sent: the envelope is (or is
  // about to be) parked in pendingChats, so the echo carries the `queued`
  // marker and the row renders the distinct pending state until the flush
  // dispatches it (markQueuedSent clears the flag; Message.queued). The
  // status check matches `deliver`'s queue decision — same connection, and
  // for public rooms the exact same tick; the sealed password-room window is
  // corrected in `deliver` itself. A message sent while connected never
  // carries the flag (DMs never queue at all — they append only after a
  // successful directed send).
  const queued = connection.status !== 'connected'
  appHost.appendMessage(roomId, {
    id: envelope.id,
    roomId,
    authorId: 'self',
    authorNick: envelope.nick,
    text: envelope.body,
    ts: envelope.ts,
    // Kept EXACTLY as it always was (issue #405): the echo's `encrypted` is
    // false in every room — the failed-decrypt placeholder semantics live on
    // the receive path alone. The honest "this row's content was sealed" fact
    // rides the additive `sealed` display flag below, stamped in the same
    // keyed contexts the receive path stamps it (fixing the issue-noted echo
    // inconsistency WITHOUT touching `encrypted`).
    encrypted: false,
    status: 'sent',
    // Issue #405 (task 4) — the echo parity: our own row in a keyed room
    // (password or sealed, the same join-time `modeBranch` the receive path
    // reads) was sealed for the wire, so it badges like a received row.
    // Public-room echoes stay unmarked.
    ...(connection.modeBranch !== 'public' ? { sealed: true } : {}),
    ...(queued ? { queued: true } : {}),
    ...(opts?.isAction === true ? { isAction: true } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    // Issue #388 — the echo mirrors the reply fields so the author's own
    // row renders the same quote header the peers see. Unlike isAction
    // (local-only by design), these ride the envelope too — see above.
    ...(opts?.replyTo !== undefined ? { replyTo: opts.replyTo } : {}),
    ...(opts?.replyExcerpt !== undefined ? { replyExcerpt: opts.replyExcerpt } : {}),
    ...(opts?.replyAuthor !== undefined ? { replyAuthor: opts.replyAuthor } : {}),
  })
  return envelope
}

/**
 * Dev-only diagnosability alias over the real send path: the `?debug` panel
 * (issue #32 — mounted only in dev builds by the SPA layer, so production
 * never reaches it) broadcasts through it.
 */
export function sendTestChat(roomId: string, text: string): Envelope | null {
  return sendChat(roomId, text)
}

/** §7.1 — typing indicator for the composing state of ChatInput. */
export function sendTyping(roomId: string, on: boolean): void {
  const connection = connections.get(roomId)
  if (connection === undefined) return
  safeSend(connection.actions.typing, { on } satisfies TypingPayload)
}

/**
 * Issue #389 (task 3) — the /topic command's outgoing half: broadcasts one
 * `topic` payload to the room's swarm (`null` clears), riding the same
 * fire-and-forget safeSend discipline as `sendTyping` — a topic, like a
 * typing flag, is a best-effort scalar (last write wins, no resend engine,
 * no receipt) and an unknown roomId is a silent no-op, never an error. The
 * LOCAL fold is NOT here: the executor's store write keeps the author's
 * header immediate and makes the local-set → broadcast ordering visible in
 * one place.
 */
export function sendRoomTopic(roomId: string, topic: string | null): void {
  const connection = connections.get(roomId)
  if (connection === undefined) return
  safeSend(connection.actions.topic, { topic } satisfies TopicPayload)
}

// ---------------------------------------------------------------------------
// Issue #436 — the ephemeral app-data channel (send path + listener seam).
// Best-effort by contract: NO local echo, NO pending queue (a room still
// hunting for peers simply delivers nothing — ephemeral data does not wait),
// NO resend engine, NO receipts, NO history gossip, NO store writes. The
// only state is the per-peer rolling budget and the listener registry below.
// ---------------------------------------------------------------------------

/**
 * The seam `onAppData` hands out: one accepted app-data message. The
 * `fingerprint` is the sender's crypto-trusted fingerprint (from its
 * `keys` announce — never a self-declared value) or null when the peer has
 * not announced keys yet; `payload` is a `Uint8Array` (binary send) or the
 * parsed JSON value (JSON send).
 */
export type AppDataListener = (
  roomId: string,
  senderId: string,
  fingerprint: string | null,
  topic: string,
  payload: AppDataPayload,
) => void

/** The module-level app-data listener registry (the `reactListeners` mold). */
const appDataListeners = new Set<AppDataListener>()

/**
 * Issue #436 — subscribes to every accepted app-data message across all
 * joined rooms (room- and topic-scoped filtering is the caller's; the SDK
 * capability module wraps this seam with both). Returns the unsubscribe
 * function. The registry clears on engine destroy/panic.
 */
export function onAppData(listener: AppDataListener): () => void {
  appDataListeners.add(listener)
  return () => {
    appDataListeners.delete(listener)
  }
}

/**
 * Issue #436 — the live per-peer app-data cap (per minute), process-wide
 * like every engine runtime setting: `configureAppDataRateLimit` writes it,
 * `resetManagerForTests`/destroy restores the APP_DATA_RATE_CAP default.
 */
let appDataRateCap = APP_DATA_RATE_CAP

/** The live cap (tests and the SDK capability module read before clamping). */
export function getAppDataRateCap(): number {
  return appDataRateCap
}

/**
 * Issue #436 — re-arms the per-peer rolling cap (per minute) for BOTH
 * directions: every receiver drops a peer's frames beyond the cap, and this
 * tab's own sends budget against the same window (politeness, the
 * HISTORY_ASK_RATE_CAP mold). Clamped to [1, APP_DATA_RATE_CAP_MAX] — a
 * host may loosen the default but never disable the defense.
 */
export function configureAppDataRateLimit(messagesPerMinute: number): void {
  if (typeof messagesPerMinute !== 'number' || !Number.isFinite(messagesPerMinute)) return
  appDataRateCap = Math.min(APP_DATA_RATE_CAP_MAX, Math.max(1, Math.round(messagesPerMinute)))
}

/** Why `sendAppData` refused (or that it accepted) one send. */
export type AppDataSendResult =
  | 'sent'
  | 'unknown-room'
  | 'invalid-topic'
  | 'invalid-payload'
  | 'oversized'
  | 'rate-limited'

/**
 * Issue #436 — sends one ephemeral app-data message on the room's swarm:
 * broadcast when `target` is absent, directed at that peer otherwise (the
 * transport-level targeting of every directed action — other peers never
 * receive the bytes, so there is no foreign-directed filter to run on the
 * receive side).
 *
 * Gate order tightens cost (the `handleReactPayload` mold): unknown room →
 * invalid topic (the pure `validateAppDataTopic` — charset, length cap,
 * reserved-action collision) → payload encoding/size (MAX_APP_DATA_PAYLOAD_BYTES,
 * rejected whole, never truncated) → the sender-side rolling budget (the
 * receivers' cap is the durable defense; this one keeps a buggy integrator
 * from flooding its own mesh). What survives is framed (`buildAppDataFrame`)
 * and dispatched best-effort: in a keyed room (password/sealed) the frame is
 * sealed with the room key through the connection's sendChain — the SAME
 * non-extractable AES-GCM key chat uses, never plaintext on the wire; in a
 * public room the frame rides the DTLS-secured transport UNENCRYPTED at the
 * application layer (honest §9.4 semantics — the swarm id is public by
 * design there). The send never touches the store: no echo row, no unread,
 * no receipt tracking, no resend engine.
 */
export function sendAppData(
  roomId: string,
  topic: string,
  payload: unknown,
  target?: string,
): AppDataSendResult {
  const connection = connections.get(roomId)
  if (connection === undefined) return 'unknown-room'
  if (validateAppDataTopic(topic) === null) return 'invalid-topic'
  // Size and encodability, judged BEFORE the budget so a rejected send
  // never consumes a slot: binary payloads measure directly; JSON payloads
  // measure their encoded form (the same bytes buildAppDataFrame will
  // produce). Anything non-encodable is 'invalid-payload' (§7.3 silence on
  // the wire; the caller surfaces what it wants to).
  let encodedSize: number | null
  if (payload instanceof Uint8Array) {
    encodedSize = payload.byteLength
  } else {
    try {
      const json = JSON.stringify(payload)
      encodedSize = json === undefined ? null : new TextEncoder().encode(json).byteLength
    } catch {
      encodedSize = null
    }
  }
  if (encodedSize === null) return 'invalid-payload'
  if (encodedSize > MAX_APP_DATA_PAYLOAD_BYTES) return 'oversized'
  if (
    !consumeRollingBudget(
      connection.appDataTimes,
      connection.selfPeerId,
      appDataRateCap,
      APP_DATA_RATE_WINDOW_MS,
    )
  ) {
    return 'rate-limited'
  }
  const frame = buildAppDataFrame(topic, payload)
  if (frame === null) return 'invalid-payload' // unreachable given the gates above (defense against drift)

  const dispatch = (bytes: Uint8Array): void => {
    safeSend(connection.actions['app-data'], bytes, target !== undefined ? { target } : undefined)
  }
  const roomKey = connection.roomKey
  if (roomKey === null) {
    // Public room: the plaintext frame IS the wire form (DTLS-only).
    dispatch(frame)
  } else {
    // Keyed room (password/sealed): seal through the sendChain so frames
    // reach the wire in send order even when sealing is async — the
    // sendChat discipline. A seal failure drops THIS message (logged
    // without secrets) and leaves the chain usable for the next one.
    connection.sendChain = connection.sendChain
      .then(async () => {
        dispatch(await sealChunk(await roomKey, frame))
      })
      .catch((error: unknown) => {
        console.error('[gritos] app-data seal failed; payload not sent:', error)
      })
  }
  return 'sent'
}

/**
 * Issue #436 — receive path of one `app-data` message. Gate order tightens
 * cost: transport shape and size (binary only, `isOversized` discard), then
 * the room-key seal — a keyed room (password/sealed) ONLY accepts sealed
 * frames: the bytes are opened with the room key (the chat seal-binding
 * rule) and anything that fails authentication (plaintext frames, tampered
 * or wrong-key bytes) is dropped under §7.3 — then the pure frame parse
 * (`parseAppDataFrame`: version, topic validation, JSON integrity), then
 * the per-peer rolling rate cap, and only then the listener dispatch.
 *
 * Deliberately ABSENT here, by the channel's contract: dedup (best-effort
 * app data has no envelope id and identical consecutive payloads are
 * legitimate — the reliable ordered data channels deliver each frame once
 * per neighbor, and the rate cap bounds deliberate replays), receipts, feed
 * appends, unread counters, typing, notifications, gossip. The fingerprint
 * handed to listeners is the peer's crypto-trusted `keys`-derived value
 * (never self-declared), so consumers can key their own trust decisions;
 * muting has ALREADY dropped the frame (the pre-parse gate at the
 * registration site).
 */
function handleAppData(connection: RoomInternals, data: unknown, peerId: string): void {
  const bytes =
    data instanceof Uint8Array ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : null
  if (bytes === null) return
  if (isOversized(bytes.byteLength)) return
  const roomKey = connection.roomKey
  if (roomKey !== null) {
    void deliverSealedAppData(connection, bytes, peerId, roomKey)
    return
  }
  deliverAppData(connection, bytes, peerId)
}

/** Keyed-room async tail: open the seal, then run the shared delivery gate. */
async function deliverSealedAppData(
  connection: RoomInternals,
  sealed: Uint8Array,
  peerId: string,
  roomKey: Promise<CryptoKey>,
): Promise<void> {
  let frame: Uint8Array
  try {
    frame = await openChunk(await roomKey, sealed)
  } catch (error: unknown) {
    // The seal must bind (the chat rule): plaintext frames on a keyed
    // connection, tampered bytes and wrong-key bytes all die here.
    if (!isExpectedDecryptFailure(error)) {
      console.error('[gritos] unexpected app-data open failure:', error)
    }
    return
  }
  deliverAppData(connection, frame, peerId)
}

/** The shared delivery gate: parse frame → per-peer cap → dispatch. */
function deliverAppData(connection: RoomInternals, bytes: Uint8Array, peerId: string): void {
  const parsed = parseAppDataFrame(bytes)
  if (parsed === null) return
  if (
    !consumeRollingBudget(
      connection.appDataTimes,
      peerId,
      appDataRateCap,
      APP_DATA_RATE_WINDOW_MS,
    )
  ) {
    return
  }
  const fingerprint = connection.peerKeyFps.get(peerId) ?? null
  for (const listener of [...appDataListeners]) {
    listener(connection.roomId, peerId, fingerprint, parsed.topic, parsed.payload)
  }
}

// ---------------------------------------------------------------------------
// DM path (RF-04, §9.2)
// ---------------------------------------------------------------------------

export type DmReceivedListener = (peerId: string, nick: string, text: string) => void

const dmListeners = new Set<DmReceivedListener>()

/** Subscribes to decrypted incoming DMs (notifications, M3/M5). */
export function onDmReceived(listener: DmReceivedListener): () => void {
  dmListeners.add(listener)
  return () => {
    dmListeners.delete(listener)
  }
}

function emitDmReceived(peerId: string, nick: string, text: string): void {
  for (const listener of dmListeners) {
    listener(peerId, nick, text)
  }
}

/**
 * RF-04 — recomputes `DmChannel.available` for every channel: a peer is
 * available while it shares at least one active room. Runs after every
 * peer join/leave and room removal; true→false keeps the history in memory.
 * Issue #93 (spec §12.1), generalized by issue #298 — it also recomputes the
 * per-peer `PeerChannelCompat` via `derivePeerCompat`: a CONNECTED peer with
 * no capability signal at all (no `caps` announce, no `ephkeys`) runs a
 * pre-#93 build that can neither open our dms nor send one (`legacy`), and a
 * peer whose announced DM format version differs from ours would lose every
 * DM at the §7.3 `v` gate (`formatIncompatible`) — the channel records the
 * state so the UI can show an explicit hint instead of losing messages
 * silently. A DISCONNECTED peer derives nothing (the announce and the
 * ephemeral key die with it): its state clears to `compatible` — the
 * RF-04 disconnected state owns the warning until it rejoins. Issue #405
 * (task 3) — the same pass mirrors the announce's `dmGate` bit into the
 * channel (`setDmGate`), cleared on disconnect with the same discipline.
 */
function refreshDmAvailability(): void {
  const state = appHost
  const connected = new Set<string>()
  for (const room of Object.values(state.rooms)) {
    for (const peer of room.peers) connected.add(peer.id)
  }
  for (const [peerId, channel] of Object.entries(state.dms)) {
    // Issue #105 (spec §12.5) — signal-backed channels are keyed by identity
    // fingerprint and backed by ANOTHER swarm: their available/compat state
    // is owned by the signal manager, this room-swarm recomputation must
    // never touch them.
    if (channel.global === true) continue
    const available = connected.has(peerId)
    const compat = available
      ? derivePeerCompat(
          peerCapsOf(peerId),
          peerEphemeralKeyOf(peerId) !== null,
          DM_PROTOCOL_VERSION,
        )
      : 'compatible'
    // Issue #405 (task 3) — the dmGate announce mirror rides the SAME
    // recompute: true only while the peer's latest room presence announce
    // carried the contacts-only bit, cleared on disconnect (the announce
    // dies with the peer, exactly like the compat signal above — a stale
    // claim must not outlive its announce). The composer's cold-target
    // block reads this mirror; the guard keeps the store untouched on
    // no-transition recomputes.
    const dmGate = available && peerCapsOf(peerId)?.dmGate === true
    // Guarded writes, as before: only real transitions touch the store.
    const flipped = available !== channel.available
    if (flipped) state.setDmAvailable(peerId, available)
    const compatEntered = compat === 'compatible' && channel.compat !== 'compatible'
    if (compat !== channel.compat) state.setDmCompat(peerId, compat)
    if ((channel.dmGate ?? false) !== dmGate) state.setDmGate(peerId, dmGate)
    // Issue #301 (task 3) — trigger (c), ONE pass per re-reachability: the
    // false→true availability flip (a peer came back) or the compat
    // transition INTO `compatible` (a rejoining peer's announce material —
    // presence caps + `ephkeys` — just landed; the flip fires at join time,
    // before any announce, so the SENDABLE moment is this one). Gated on
    // full DM sendability so a not-yet-announcing joiner burns no attempts:
    // the ephkeys tail recomputes availability and fires the pass at the
    // moment the key derivation can actually succeed. The pass re-checks
    // every guard; the addressed peer's queued DMs seal and go out (the
    // resolved decision (a)), its sent-but-unacked DMs get their directed
    // shot — one burst-capped pass per event.
    if (available && compat === 'compatible' && (flipped || compatEntered)) {
      resendDmsOnAvailability(peerId)
    }
  }
}

// ---------------------------------------------------------------------------
// Mention seam (RF-09, M5) — used by useNotifications
// ---------------------------------------------------------------------------

export type MentionReceivedListener = (
  roomId: string,
  roomName: string,
  nick: string,
  text: string,
) => void

const mentionListeners = new Set<MentionReceivedListener>()

/** Subscribes to room messages that mention the own nickname (RF-09). */
export function onMentionReceived(listener: MentionReceivedListener): () => void {
  mentionListeners.add(listener)
  return () => {
    mentionListeners.delete(listener)
  }
}

/** Fires the mention seam for every listener (gating lives in the hook). */
function emitMentionReceived(roomId: string, roomName: string, nick: string, text: string): void {
  for (const listener of mentionListeners) {
    listener(roomId, roomName, nick, text)
  }
}

/** Nickname of a connected peer from any shared room's entry, when present. */
function peerNicknameOf(peerId: string): { nickname: string; fingerprint: string | null } | null {
  for (const room of Object.values(appHost.rooms)) {
    const peer = room.peers.find((entry) => entry.id === peerId)
    if (peer !== undefined) return { nickname: peer.nickname, fingerprint: peer.fingerprint }
  }
  return null
}

/**
 * Issue #153 — the nickname `peerId` last ANNOUNCED via `presence` in any
 * active room (sanitized at the boundary), or null when it has never
 * announced one. This — not the per-envelope `nick` the sender picks per
 * message — is the display authority for DM channel labels and the DM/mention
 * notifications: it is bound to the peer's DTLS-authenticated transport
 * identity. Kept across peer leaves, so a departed author's last announced
 * nick remains the honest display fallback before the envelope nick is
 * consulted.
 */
function announcedNicknameOf(peerId: string): string | null {
  for (const connection of connections.values()) {
    const nick = connection.announcedNicks.get(peerId)
    if (nick !== undefined) return nick
  }
  return null
}

/**
 * RF-04 — opens (or reuses) the DM channel with a connected peer and
 * focuses it. Returns false when the peer shares no active room: there is
 * no global channel (spec §11).
 */
export function openDmChannel(peerId: string): boolean {
  const peer = peerNicknameOf(peerId)
  if (peer === null || peer.nickname.trim() === '') return false
  syncDmTofuState(peerId, peer.nickname, livePeerFingerprint(peerId) ?? peer.fingerprint)
  appHost.setActiveView({ kind: 'dm', peerId })
  refreshDmAvailability()
  return true
}

/**
 * Issue #142 — the first connection whose key space holds `peerId` (the room
 * swarm a room-backed DM rides). Shared by `roomDmTransport` and the DM send
 * paths that need the transport's own selfPeerId.
 */
function findSharedConnection(peerId: string): RoomInternals | null {
  return [...connections.values()].find((entry) => entry.peerKeys.has(peerId)) ?? null
}

/**
 * Issue #105 (spec §12.5) — the ROOM backing of the DmTransport interface:
 * wraps the existing shared-connection internals (identity/ephemeral key
 * maps, directed `dm`/`typing`/`receipt` sends) so a room-backed channel and
 * a signal-backed one expose identical behavior to the store and the UI.
 * Returns null when no active room holds `peerId`'s identity key. The
 * closures read the live connection maps, so key material landing after the
 * transport was built is seen by the next call; `available()` re-checks the
 * connection is still in the manager's map (a left room's stale transport
 * reads unavailable).
 */
export function roomDmTransport(peerId: string): DmTransport | null {
  const shared = findSharedConnection(peerId)
  if (shared === null) return null
  return {
    kind: 'room',
    channelKey: peerId,
    peerId,
    available: () =>
      connections.get(shared.roomId) === shared &&
      appHost.dms[peerId]?.available === true,
    peerIdentityFingerprint: () => {
      // CANONICAL form: the DmTransport contract (issue #105) normalizes the
      // keys-derived identity fp — the signal backing's key space is
      // canonical, and every consumer (v3 derivation, TOFU pin comparison)
      // canonicalizes internally anyway.
      const fingerprint = shared.peerKeyFps.get(peerId)
      return fingerprint === undefined ? null : canonicalFingerprint(fingerprint)
    },
    peerIdentityKey: () => {
      const rawKey = shared.peerKeys.get(peerId)
      const fingerprint = shared.peerKeyFps.get(peerId)
      return rawKey !== undefined && fingerprint !== undefined
        ? { rawKey, fingerprint: canonicalFingerprint(fingerprint) }
        : null
    },
    peerEphemeralKey: () => {
      const rawKey = shared.peerEphKeys.get(peerId)
      const fingerprint = shared.peerEphFps.get(peerId)
      return rawKey !== undefined && fingerprint !== undefined
        ? { rawKey, fingerprint: canonicalFingerprint(fingerprint) }
        : null
    },
    sendDmEnvelope: (envelope) => safeSend(shared.actions.dm, envelope, { target: peerId }),
    sendTyping: (on) =>
      safeSend(shared.actions.typing, { on, dm: true } satisfies TypingPayload, {
        target: peerId,
      }),
    sendReceipts: (ids) =>
      safeSend(shared.actions.receipt, { ids } satisfies ReceiptPayload, { target: peerId }),
  }
}

/**
 * RF-04/§9.2 with issue #138 (spec §9.2) — encrypts `text` for `peerId` and
 * sends the `dm` Envelope directed at the peer only (issue #18): the
 * ciphertext never reaches other room members, so they cannot profile who
 * DMs whom. `filterDmForSelf` stays on the receive path as defense in depth
 * (older peers may still broadcast, §7.1/§7.3). Identity-bound E2EE: the
 * key derives from THIS session's ephemeral keypair AND its long-lived
 * identity key over the peer's announced `keys`/`ephkeys` keys
 * (`getCachedDmKeyV3`), with both fingerprint pairs — identity and
 * ephemeral — bound into the HKDF salt; deriving requires the identity
 * private key of one end, so an announced-but-copied identity public key
 * cannot impersonate (issue #138). Envelopes carry
 * `v: DM_PROTOCOL_VERSION`. Issue #96 — an optional `ttl` (whole seconds)
 * rides the envelope unchanged; undefined keeps the wire form byte-identical
 * to pre-TTL builds. Issue #105 — the guards, key resolution and delivery
 * run through the peer's `DmTransport` (room-backed here), so room and
 * signal DMs keep identical behavior by construction. Returns the envelope,
 * or null when there is no identity, the peer is unavailable (no shared
 * room), its key is unknown, it never announced an ephemeral key (a legacy
 * build: DM unavailable — the channel's `compat` state makes this visible
 * instead of losing messages silently), or the text exceeds the
 * 4000-char protocol limit (§7.3).
 *
 * Issue #301 (task 3, the resolved open decision (a)) — a DM to an
 * UNAVAILABLE peer is no longer lost: the local echo is appended
 * immediately carrying the existing `queued` marker (parity with rooms'
 * parked chats), and the plaintext waits in the bounded resend engine's
 * `unacked` for the peer's availability flip (trigger (c)), freshness-
 * bounded. The envelope only exists once the peer is reachable (the seal
 * needs its announced key material), so the echo row's id is pre-generated
 * and the eventual wire envelope is sealed over THAT id — the receipt still
 * maps onto the queued row. Returns null in the queued case too (no wire
 * envelope exists yet); the row itself is the honest surface. Legacy/
 * format-incompatible peers keep the plain refusal: their channel is
 * blocked by build, not by reachability, and no flip will ever carry the
 * message.
 *
 * Issue #388 (task 4) — the optional `opts.replyTo`/`opts.replyExcerpt`/
 * `opts.replyAuthor` stamp the v4 envelope header (sealDmEnvelope's field
 * pass-through, the ttl mold) and mirror into BOTH echo rows — the queued
 * one and the sent one — so the author's copy renders the quote the
 * recipient renders; the queued pending carries the fields so the flip-time
 * flush stamps them too. Absent fields keep the wire form byte-identical.
 */
export async function sendDm(
  peerId: string,
  text: string,
  ttl?: number,
  opts?: { replyTo?: string; replyExcerpt?: string; replyAuthor?: string },
): Promise<Envelope | null> {
  const identity = sessionIdentity
  const state = appHost
  const channel = state.dms[peerId]
  if (identity === null) return null
  if (channel === undefined || channel.global === true) return null
  if (text.length > MAX_PLAINTEXT_LENGTH) return null
  const { deriveDmSessionKey } = requireFeatureEngines().dm

  // Issue #142 — the room-backed transport's swarm: the sender identity the
  // wire envelope carries is the page-load-wide peerId (the endpoint
  // identity is one per page load and every swarm shares it).
  const shared = findSharedConnection(peerId)
  const transport = roomDmTransport(peerId)
  if (shared === null || transport === null || !transport.available()) {
    // Issue #301 (task 3, decision (a)) — queue it: echo now (queued
    // marker), wire send on the availability flip.
    if (channel.compat !== 'compatible') return null
    const id = newMessageId()
    appHost.appendDmMessage(peerId, {
      id,
      roomId: `dm:${peerId}`,
      authorId: 'self',
      authorNick: identity.identity.nickname,
      text,
      ts: Date.now(),
      encrypted: false,
      status: 'sent',
      queued: true,
      kind: 'user',
      // Issue #405 (task 4) — DM echoes badge like their received siblings:
      // the queued echo's content rides the same seal once the flush runs.
      sealed: true,
      ...(ttl !== undefined ? { expiresAt: expiresAtFor(ttl, Date.now()) } : {}),
      // Issue #388 (task 4) — the queued echo mirrors the reply fields (the
      // task 3 queued-park parity), and the pending below carries them so
      // the flip-time flush stamps the eventual wire envelope too.
      ...(opts?.replyTo !== undefined ? { replyTo: opts.replyTo } : {}),
      ...(opts?.replyExcerpt !== undefined ? { replyExcerpt: opts.replyExcerpt } : {}),
      ...(opts?.replyAuthor !== undefined ? { replyAuthor: opts.replyAuthor } : {}),
    })
    trackQueuedDm(peerId, {
      text,
      id,
      nick: identity.identity.nickname,
      ...(ttl !== undefined ? { ttl } : {}),
      ...(opts?.replyTo !== undefined ? { replyTo: opts.replyTo } : {}),
      ...(opts?.replyExcerpt !== undefined ? { replyExcerpt: opts.replyExcerpt } : {}),
      ...(opts?.replyAuthor !== undefined ? { replyAuthor: opts.replyAuthor } : {}),
    })
    return null
  }

  try {
    const key = await deriveDmSessionKey(
      identity.identity.fingerprint,
      identity.keypair.privateKey,
      transport,
    )
    if (key === null) return null
    // Issue #152 — the v4 seal authenticates the ENTIRE envelope header
    // (AES-GCM additional data): an edited id/ts/ttl/to/nick fails the GCM
    // tag on the receiving end instead of steering delivery.
    const envelope = await sealDmEnvelope(
      key,
      {
        from: shared.selfPeerId,
        nick: identity.identity.nickname,
        to: transport.peerId,
        ...(ttl !== undefined ? { ttl } : {}),
        ...(opts?.replyTo !== undefined ? { replyTo: opts.replyTo } : {}),
        ...(opts?.replyExcerpt !== undefined ? { replyExcerpt: opts.replyExcerpt } : {}),
        ...(opts?.replyAuthor !== undefined ? { replyAuthor: opts.replyAuthor } : {}),
      },
      text,
    )
    // Directed send (issue #18): only the recipient gets the ciphertext.
    // Issue #301 (task 3) — the dispatch is the envelope's first wire
    // attempt: the engine tracks it (attempt 1) and the peer's covering
    // receipt removes it (R5). The transport's safeSend keeps swallowing.
    transport.sendDmEnvelope(envelope)
    trackSentDm(peerId, envelope)
    const nick = channel.peerNick !== '' ? channel.peerNick : peerId
    syncDmTofuState(peerId, nick, transport.peerIdentityFingerprint())
    // Own echo expires on the receiver clock too (issue #96).
    const expiresAt = expiresAtFor(ttl, Date.now())
    appHost.appendDmMessage(peerId, {
      id: envelope.id,
      roomId: `dm:${peerId}`,
      authorId: 'self',
      authorNick: envelope.nick,
      text,
      ts: envelope.ts,
      encrypted: false,
      status: 'sent',
      kind: 'user',
      // Issue #405 (task 4) — the sent echo stamps the sealed marker like the
      // receive mirror (the same all-DMs rule).
      sealed: true,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      // Issue #388 (task 4) — the sent echo mirrors the reply fields (the
      // sendChat echo mold): the author's row renders the same quote the
      // recipient's receive mirror lands.
      ...(opts?.replyTo !== undefined ? { replyTo: opts.replyTo } : {}),
      ...(opts?.replyExcerpt !== undefined ? { replyExcerpt: opts.replyExcerpt } : {}),
      ...(opts?.replyAuthor !== undefined ? { replyAuthor: opts.replyAuthor } : {}),
    })
    return envelope
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// File-transfer key resolution (issue #103 phase 2, spec §12.4)
// ---------------------------------------------------------------------------

/**
 * Which conversation a file transfer rides — the two contexts the engine
 * (Phase 3, `lib/p2p/fileTransfer.ts`) can offer a transfer in. `room`
 * covers public rooms (no key) and password rooms (§9.3 key); `dm` is
 * always sealed (§9.2 v3 key). Issue #431 — the type is DEFINED in
 * fileTransfer.ts (breaking the fileTransfer ↔ roomManager import cycle);
 * re-exported here for the engine's existing consumers.
 */
export type { TransferKeyContext } from './fileTransfer'
/**
 * Issue #103 phase 2 (spec §12.4) — resolves the AES-GCM key that seals and
 * opens the chunks of a P2P file transfer, mirroring EXACTLY how sendChat
 * and sendDm resolve theirs: same caches, same guards, same failure modes.
 * The engine feeds the result to `sealChunk`/`openChunk`
 * (lib/crypto/chunkCipher.ts) and never touches key state itself.
 *
 * - `room`: the connection's cached `deriveRoomKey` promise — the very
 *   promise sendChat awaits (§9.3). A public (or unknown) room has no key
 *   and resolves `null` → the engine sends `enc: false` (DTLS-only, with
 *   the §12.4 pre-send warning). A password room whose derivation REJECTS
 *   propagates the rejection — never `null` — so a broken key state can
 *   never downgrade a transfer to cleartext (fail closed).
 * - `dm`: the cached v3 key (`getCachedDmKeyV3`) behind sendDm's exact
 *   guard sequence — session identity, available channel, a shared room
 *   holding the peer's identity key and fingerprint, and an announced
 *   session-ephemeral key (its absence is a legacy build: `null`).
 *   Crypto failures on the way (ECDH/HKDF) resolve `null` like sendDm's
 *   catch. DMs are ALWAYS sealed (§12.4), so the engine must treat `null`
 *   here as a refused transfer — never as a cleartext fallback.
 */
export async function resolveTransferKey(ctx: TransferKeyContext): Promise<CryptoKey | null> {
  if (ctx.kind === 'room') {
    const roomKey = connections.get(ctx.roomId)?.roomKey
    if (roomKey === undefined || roomKey === null) {
      return null // public or unknown room: no key → §12.4 enc=false (DTLS-only)
    }
    // Rejections propagate: a failed derivation must fail the transfer,
    // never fall back to cleartext (fail closed, unlike the send path's
    // silent catch — there the message simply is not delivered).
    return roomKey
  }
  // DM branch — the sendDm guard sequence through the room transport (issue
  // #105: one shared DmTransport path for the guard order and key
  // resolution). No session-ephemeral announce (a legacy build) or
  // missing identity key resolves null — a DM channel's `compat` state
  // makes that visible.
  const identity = sessionIdentity
  if (identity === null) return null
  const channel = appHost.dms[ctx.peerId]
  if (channel === undefined || channel.global === true) return null
  const transport = roomDmTransport(ctx.peerId)
  if (transport === null || !transport.available()) return null
  const { deriveDmSessionKey } = requireFeatureEngines().dm
  return deriveDmSessionKey(identity.identity.fingerprint, identity.keypair.privateKey, transport)
}

/**
 * Issue #103 phase 4 — the DM file-send seam for the UI. A DM transfer is
 * ALWAYS sealed (§12.4, fail closed) and rides the shared room's swarm, but
 * which room that is lives in the manager's connection map — the UI never
 * sees connection internals — so this mirror of sendDm's own room lookup
 * resolves it before delegating to the engine. The refusal vocabulary is
 * the engine's (`SendFileRefusal`); no shared room answers
 * `peer-not-in-room` before anything is validated or sent.
 */
export function sendDmFileTransfer(
  peerId: string,
  file: File,
  onProgress?: (transferred: number, total: number) => void,
): Promise<SendFileOutcome> {
  const shared = [...connections.values()].find((entry) => entry.peerKeys.has(peerId))
  if (shared === undefined) {
    return Promise.resolve({ ok: false, reason: 'peer-not-in-room' })
  }
  const { sendFileTransfer } = requireFeatureEngines().files
  return sendFileTransfer(shared.roomId, peerId, file, 'dm', onProgress)
}

/** §7.1 — DM typing signal, directed at the peer and flagged `dm`. */
export function sendDmTyping(peerId: string, on: boolean): void {
  // Issue #105 — through the room transport: signal-backed channels route
  // through signalChannel's own typing path, never this one.
  roomDmTransport(peerId)?.sendTyping(on)
}

/**
 * Issue #20 — queues a chat envelope for the §10.3 flush, dropping the
 * oldest beyond PENDING_CHATS_CAP. The flush semantics are preserved:
 * whatever remains is delivered oldest-first, in send order.
 */
function queuePendingChat(connection: RoomInternals, envelope: Envelope): void {
  connection.pendingChats.push(envelope)
  if (connection.pendingChats.length > PENDING_CHATS_CAP) {
    connection.pendingChats.shift()
  }
}

/**
 * Flushes chat envelopes queued while the room had no DataChannel yet.
 * Audit D9 — every flushed envelope's local echo stops rendering the queued
 * marker: the messages have now been sent to a peer (the ordinary pending ✓
 * takes over until the receipt lands). Only what the flush actually
 * dispatches flips — the cap-dropped oldest (issue #20) stay honestly
 * queued, since no peer ever received them.
 *
 * Issue #301 (task 3) — the flush dispatch is each envelope's FIRST wire
 * send, so it is where the resend engine starts tracking them (attempt 1
 * via sendTracked); a parked envelope was never on the wire before the
 * flush, so it was never unacked.
 */
function flushPendingChats(connection: RoomInternals): void {
  const pending = connection.pendingChats
  connection.pendingChats = []
  for (const envelope of pending) {
    const entry = trackUnackedChat(connection, envelope)
    if (entry !== null) sendTracked(connection.actions.chat, envelope, undefined, entry)
    else safeSend(connection.actions.chat, envelope)
  }
  if (pending.length > 0) {
    appHost.markQueuedSent(connection.roomId, pending.map((envelope) => envelope.id))
  }
}

/**
 * §7.1 — queues a receipt id for `authorPeerId`. The flush is debounced
 * (RECEIPT_DEBOUNCE_MS) and split into payloads of at most 50 ids.
 */
function queueReceipt(connection: RoomInternals, authorPeerId: string, messageId: string): void {
  const ids = connection.pendingReceipts.get(authorPeerId)
  if (ids === undefined) {
    connection.pendingReceipts.set(authorPeerId, [messageId])
  } else {
    ids.push(messageId)
  }
  if (connection.receiptTimer === null) {
    connection.receiptTimer = setTimeout(() => {
      connection.receiptTimer = null
      flushReceipts(connection)
    }, RECEIPT_DEBOUNCE_MS)
  }
}

/** Sends every pending receipt, chunked to MAX_RECEIPT_BATCH ids each. */
function flushReceipts(connection: RoomInternals): void {
  for (const [authorPeerId, ids] of [...connection.pendingReceipts]) {
    connection.pendingReceipts.delete(authorPeerId)
    while (ids.length > 0) {
      const batch = ids.splice(0, MAX_RECEIPT_BATCH)
      safeSend(connection.actions.receipt, { ids: batch } satisfies ReceiptPayload, {
        target: authorPeerId,
      })
    }
  }
}

/** Sends a directed latency probe (§7.1 ping). Used by the useLatency loop. */
export function sendPing(roomId: string, peerId: string, t: number): boolean {
  const connection = connections.get(roomId)
  if (connection === undefined) return false
  safeSend(connection.actions.ping, { t }, { target: peerId })
  return true
}

/**
 * Issue #98 — sends emoji reactions over `roomId`'s swarm. With `to` set the
 * batches are DIRECTED at that peer (DM reactions: they ride the room swarm
 * but must not leak to the room — same transport discipline as `dm`/
 * `receipt`); without it the reaction is a room-wide broadcast (every peer
 * maintains counts). Ids are chunked into MAX_REACT_BATCH payloads like
 * receipts (§7.1), each validated by the same canonical `parseReact` gate
 * the receive path uses — an invalid reaction (non-whitelisted emo, empty
 * id, missing `on`) never reaches the wire. Cosmetic class: fire-and-forget
 * while connected, no §10.3 pending queue (losing reactions offline costs
 * nothing; queueing them would only delay staleness), false returned when
 * the room is unknown, disconnected, or the payload is invalid.
 */
export function sendReact(
  roomId: string,
  ids: string[],
  emo: string,
  on: boolean,
  to?: string,
): boolean {
  const connection = connections.get(roomId)
  if (connection === undefined || connection.status !== 'connected') return false
  if (ids.length === 0) return false
  // Validate EVERY batch before sending ANY: a garbage id in a later chunk
  // must not let an earlier chunk reach the wire.
  const payloads: ReactPayload[] = []
  for (let i = 0; i < ids.length; i += MAX_REACT_BATCH) {
    const payload = parseReact({
      ids: ids.slice(i, i + MAX_REACT_BATCH),
      emo,
      on,
      ...(to !== undefined ? { to } : {}),
    })
    if (payload === null) return false
    payloads.push(payload)
  }
  for (const payload of payloads) {
    safeSend(
      connection.actions.react,
      payload satisfies ReactPayload,
      payload.to !== undefined ? { target: payload.to } : undefined,
    )
  }
  return true
}

/**
 * Issue #102 — shares history as `hist` batches on `roomId`'s swarm: the
 * SENDER side of gossip, callable now but wired only in phase 2 (the
 * consent layer subscribes to onHistRequest and calls this; nothing calls
 * it yet, and the default is silence). The input is a generic envelope
 * list (phase 2 feeds it from the in-memory store) and is SANITIZED before
 * anything reaches the wire: at most the first MAX_HISTORY_REQUEST (50)
 * envelopes are considered, only `kind: 'chat'` survives — DMs are NEVER
 * gossiped (room scope only; receipts/typing have no envelopes) — and each
 * survivor is re-validated with parseEnvelope, dropping malformed entries.
 * The wire forms are then chunked by MEASURED encoded size
 * (chunkHistBatches: ≤ 20 envelopes AND ≤ 48 KiB of JSON per batch — the
 * count cap alone cannot guarantee the 64 KB transport fit, and sealing
 * grows a body by ~34%, so chunking must see the POST-seal forms).
 *
 * Password rooms keep confidentiality: enc:false bodies are re-sealed with
 * the room key (fresh IVs; the store holds plaintext, so there is no
 * original ciphertext to forward), while enc:true envelopes are treated as
 * already-wire-form and pass through untouched. Any sealing failure aborts
 * the whole share with nothing sent — the sendReact no-partial-send
 * discipline. Batches are broadcast room-wide (no target): the content is
 * room-scope chat every peer could already see live, receivers dedup it
 * silently, and Trystero keeps per-action wire order, so batches arrive in
 * order. Fire-and-forget like sendReact — no §10.3 pending queue (a share
 * that races a disconnect is simply lost; the asking peer can ask again) —
 * and 0 is returned for an unknown or not-connected room (or when nothing
 * survives sanitization), otherwise the number of batches dispatched.
 */
export async function sendHistory(roomId: string, envelopes: Envelope[]): Promise<number> {
  const connection = connections.get(roomId)
  if (connection === undefined || connection.status !== 'connected') return 0

  // Sanitize: cap, chat-only, re-validate. Order preserved (phase 3 renders
  // recovered oldest → newest by author ts regardless).
  const clean: Envelope[] = []
  for (const envelope of envelopes.slice(0, MAX_HISTORY_REQUEST)) {
    if (envelope.kind !== 'chat') continue
    const validated = parseEnvelope(envelope)
    if (validated === null) continue
    clean.push(validated)
  }
  if (clean.length === 0) return 0

  // Wire forms: seal plaintext bodies when this room has a key; enc
  // envelopes are already wire-form and pass through.
  let wireForms = clean
  const roomKey = connection.roomKey
  if (roomKey !== null) {
    try {
      const key = await roomKey
      wireForms = []
      for (const envelope of clean) {
        if (envelope.enc) {
          wireForms.push(envelope)
          continue
        }
        const sealed = await encryptRoomMessage(key, envelope.body)
        wireForms.push({ ...envelope, enc: true, iv: sealed.iv, body: sealed.payload })
      }
    } catch (error) {
      // Issue #303 — surface derivation or re-seal failures instead of
      // dropping the history share silently. Never log secrets or plaintext.
      console.error('[gritos] keyed history re-seal failed:', error)
      return 0
    }
  }

  const batches = chunkHistBatches(wireForms)
  for (const batch of batches) {
    safeSend(connection.actions.hist, { batch } satisfies HistPayload)
  }
  return batches.length
}

/**
 * Issue #98 phase 2 — the UI toggle: applies the local peerId to the message
 * OPTIMISTICALLY (the store action is the same gate remote payloads use, so
 * caps and idempotence hold) and sends the matching `react` payload. The
 * direction comes from current state: selfId already on the list → unreact.
 * Composition with the wire is duplicate-free by construction — Trystero
 * never loops own broadcasts back, and the store add is idempotent should an
 * echo ever surface. `to` selects the DM slice (keyed by the peer) and rides
 * the first shared room's swarm directed at the peer (the sendDmTyping
 * discipline); without it the toggle is a room broadcast. Returns whether
 * the send was dispatched; the local toggle stands even when it was not —
 * cosmetic state, losing the propagation costs nothing (the same posture as
 * sendReact skipping the §10.3 queue). False (no state change) for a
 * non-whitelisted emoji or an unknown message id.
 */
export function toggleReaction(
  roomId: string,
  messageId: string,
  emo: string,
  to?: string,
): boolean {
  if (!(REACT_EMOJIS as readonly string[]).includes(emo)) return false
  const store = appHost
  const message =
    to !== undefined
      ? store.dms[to]?.messages.find((entry) => entry.id === messageId)
      : store.rooms[roomId]?.messages.find((entry) => entry.id === messageId)
  if (message === undefined) return false
  // Issue #142 — the "did I react" identity is the peerId of the swarm that
  // carries this reaction: the DM target's shared room, or `roomId`'s own
  // connection. Issue #154 correction: every swarm reports the SAME peerId
  // (one endpoint identity per page load); the two paths exist because the
  // swarm must be JOINED for its value to be readable.
  const shared = to !== undefined ? findSharedConnection(to) : null
  const selfPeerId = (shared ?? connections.get(roomId))?.selfPeerId ?? ''
  const on = !(message.reactions?.[emo as ReactEmoji] ?? []).includes(selfPeerId)
  if (to !== undefined) {
    store.applyDmMessageReactions(to, [messageId], emo, selfPeerId, on)
    if (shared === null) return false
    return sendReact(shared.roomId, [messageId], emo, on, to)
  }
  store.applyMessageReactions(roomId, [messageId], emo, selfPeerId, on)
  return sendReact(roomId, [messageId], emo, on)
}

/** RF-03 — drops typing entries older than TYPING_TTL_MS. */
export function pruneExpiredTyping(roomId: string, now: number): void {
  const room = appHost.rooms[roomId]
  if (room === undefined) return
  for (const [peerId, ts] of Object.entries(room.typing)) {
    if (now - ts >= TYPING_TTL_MS) {
      appHost.setTyping(roomId, peerId, null)
    }
  }
}

/**
 * Issue #96 — receiver-clock expiry instant for an envelope's optional ttl:
 * `receivedAt` is THIS peer's Date.now() AT THE STORE APPEND — never the
 * author `ts`, which is only skew-tolerated ±90 s (MAX_CLOCK_SKEW_MS) and
 * must not be trusted for expiry. ttl-less messages stay session-lived
 * (undefined = never swept).
 */
function expiresAtFor(ttl: number | undefined, receivedAt: number): number | undefined {
  return ttl === undefined ? undefined : receivedAt + ttl * 1000
}

/**
 * Issue #96 — one expiry sweep over every room and DM feed (the 1 s tick of
 * useExpirySweep). The store action does the guarded removal and returns the
 * removed ids; they land in `expiredMessageIds` so the receive paths can
 * drop a replayed envelope instead of resurrecting the expired message.
 */
export function pruneExpiredMessages(now: number): string[] {
  const removed = appHost.sweepExpiredMessages(now)
  for (const id of removed) expiredMessageIds.add(id)
  return removed
}

// ---------------------------------------------------------------------------
// Local mute enforcement (issue #95) — receive-path gate
// ---------------------------------------------------------------------------

/**
 * Issue #95 — whether a fingerprint (either notation) is on the local mute
 * list. Deliberately cheap: one canonicalization plus one `includes()` over
 * the canonical list per envelope, no index or cache.
 */
function mutedFingerprint(fingerprint: string): boolean {
  return settingsHost.settings.mutedFingerprints.includes(canonicalFingerprint(fingerprint))
}

/**
 * Issue #95 — whether `peerId`'s identity fingerprint is muted. The
 * fingerprint comes from the connection's keys-derived map (the same
 * crypto-trusted value the peer list shows), never from the spoofable
 * `presence` self-announcement.
 *
 * Fail-open by decision (issue #95), restated for issue #149: content from
 * a peer whose `keys` announce has not landed yet is NEVER muted — for a
 * peer that announces keys moments later the window is tiny (presence and
 * keys travel the same join burst, 6.3), and for a peer that never
 * announces them it is unbounded (a content-drop grace window was
 * explicitly rejected in issue #149). What makes the fail-open posture
 * sound is that no mute entry can be created on such a peer's behalf
 * either: `Peer.fingerprint` only ever carries keys-derived (or TOFU-pinned)
 * values, so the UI offers no mute affordance for a keyless peer and a
 * fail-open pass can never bypass an existing list entry.
 *
 * (The join/leave line gate below is the one exception: there the announced
 * `fp` is consulted too, since on a fresh join it is all the identity
 * material received so far — and a spoofed value can only suppress the
 * spoofer's own line, issue #149.)
 */
function isMuted(connection: RoomInternals, peerId: string): boolean {
  const fingerprint = connection.peerKeyFps.get(peerId)
  return fingerprint !== undefined && mutedFingerprint(fingerprint)
}

/**
 * Issue #95 — local-only feedback line for a UI mute/unmute, appended to the
 * ACTIVE room feed (same RF-06 local-line path as join/leave). Skipped
 * silently when the active view is not a room (a DM view or no view at all:
 * there is no room feed to show it in). Deliberately NOT subject to
 * SYSTEM_LINE_RATE_CAP — the cap throttles peer-controlled join/leave
 * floods; this line only ever follows a local user action.
 */
function appendMuteLineToActiveRoom(line: CoreLocalizedText): void {
  const { activeView, rooms } = appHost
  if (activeView?.kind !== 'room') return
  if (rooms[activeView.id] === undefined) return
  appendSystemMessage(activeView.id, line)
}

/**
 * Issue #95 — mutes a fingerprint from the UI (PeerList menu, MessageItem
 * author affordance): stores it via the settings helper and, when this is a
 * fresh mute (an idempotent re-mute only refreshes the last-seen nickname),
 * appends '@nick was muted' to the active room. False when the
 * fingerprint is malformed or the mute list is full.
 */
export function muteFromUi(fingerprint: string, nickname: string): boolean {
  const store = settingsHost
  const fresh = !store.settings.mutedFingerprints.includes(canonicalFingerprint(fingerprint))
  if (!store.muteFingerprint(fingerprint, nickname)) return false
  if (fresh) appendMuteLineToActiveRoom({ code: 'mute', params: { nickname } })
  // Issue #103 (spec §12.4) — muting a peer aborts its active transfers on
  // the spot (local discard + file-abort to the other side): a muted
  // peer's content stops accumulating immediately.
  for (const connection of connections.values()) {
    for (const [peerId, peerFp] of connection.peerKeyFps) {
      if (mutedFingerprint(peerFp)) {
        peekFeatureEngines()?.files.abortActiveTransfersWithPeer(connection.roomId, peerId)
      }
    }
  }
  return true
}

/**
 * Issue #95 — lifts a mute from the UI (PeerList menu, Privacy-tab mute
 * list): removes it via the settings helper and, when a last-seen nickname
 * is still known (it rides memory-only and dies with the session), appends
 * '@nick is no longer muted' to the active room. False when the
 * fingerprint is malformed or was not muted.
 */
export function unmuteFromUi(fingerprint: string): boolean {
  const nickname = settingsHost.getMutedNickname(fingerprint)
  if (!settingsHost.unmuteFingerprint(fingerprint)) return false
  if (nickname !== null) appendMuteLineToActiveRoom({ code: 'unmute', params: { nickname } })
  return true
}

// ---------------------------------------------------------------------------
// TOFU pinning (issue #22) — fingerprint pin + DM channel reconciliation
// ---------------------------------------------------------------------------

/** Live keys-derived fingerprint of a peer in any active room, when known. */
function livePeerFingerprint(peerId: string): string | null {
  for (const connection of connections.values()) {
    const fingerprint = connection.peerKeyFps.get(peerId)
    if (fingerprint !== undefined) return fingerprint
  }
  return null
}

/**
 * Issue #93 (spec §12.1) — the session-ephemeral public key announced by
 * `peerId` via `ephkeys` (first connection holding it) together with its
 * derived fingerprint, or null when the key (or its still-async
 * fingerprint) has not landed yet. The v2 send path ECDHs over it and the
 * DM availability guard treats null as a LEGACY peer (v1 build, DM
 * unavailable). The fingerprint here is crypto-trust only — never pinned
 * under `gritos:tofu` (the identity key stays the TOFU anchor) and never
 * displayed (§12.1).
 */
export function peerEphemeralKeyOf(
  peerId: string,
): { rawKey: Uint8Array; fingerprint: string } | null {
  for (const connection of connections.values()) {
    const rawKey = connection.peerEphKeys.get(peerId)
    const fingerprint = connection.peerEphFps.get(peerId)
    if (rawKey !== undefined && fingerprint !== undefined) {
      return { rawKey, fingerprint }
    }
  }
  return null
}

/**
 * Issue #298 (spec §7.1/§12.1) — the `PeerCaps` `peerId` last ANNOUNCED via
 * the `presence` `caps` field in any active room (first connection holding
 * it), or undefined when it has never announced one — the pre-#298 case the
 * compat recompute judges by the reactive `ephkeys` signal alone. The
 * transport peerId is one per page load across every swarm (issue #154), so
 * the same cross-connection scan discipline as `peerEphemeralKeyOf` applies.
 */
function peerCapsOf(peerId: string): PeerCaps | undefined {
  for (const connection of connections.values()) {
    const caps = connection.peerCaps.get(peerId)
    if (caps !== undefined) return caps
  }
  return undefined
}

/**
 * Reconciles the DM channel of `peerId` with its TOFU pin: the pinned
 * first-seen fingerprint (`gritos:tofu`) is authoritative for display, and
 * a live fingerprint that differs flags the channel `keyChanged` (advisory)
 * instead of silently rotating the shown identity. Creates the channel when
 * missing — the open/send/receive path. `peerNick` rides the same
 * reconciliation (issue #153): callers pass the ANNOUNCED nickname — the
 * display authority, bound to the transport identity — or '' to keep the
 * stored label; the spoofable per-envelope `nick` is never a refresh source.
 * A pin persisted by the previous 64-bit format (issue #23) is the same key:
 * the live 128-bit fingerprint is displayed and nothing is flagged.
 */
function syncDmTofuState(peerId: string, peerNick: string, liveFingerprint: string | null): void {
  const state = appHost
  const pinned = getTofuFingerprint(peerId)
  const pinStaleForLive =
    pinned !== null && liveFingerprint !== null && !pinMatchesFingerprint(pinned, liveFingerprint)
  state.ensureDmChannel(peerId, peerNick, pinStaleForLive ? pinned : (liveFingerprint ?? pinned))
  state.setDmKeyChanged(peerId, pinStaleForLive)
  // Audit G2 (issue #267) — the verification mark rides the same
  // reconciliation: the channel mirrors what `gritos:tofu` holds (the
  // key-changed warning above keeps outranking it).
  state.setDmVerified(peerId, isTofuVerified(peerId))
}

/**
 * Same reconciliation for an EXISTING channel only — the `keys` receive
 * path must not open channels (they are created on demand: open/send/
 * receive, RF-04).
 */
function syncExistingDmTofuState(peerId: string, liveFingerprint: string): void {
  if (appHost.dms[peerId] === undefined) return
  syncDmTofuState(peerId, '', liveFingerprint)
}

// ---------------------------------------------------------------------------
// Connection internals
// ---------------------------------------------------------------------------

function publicViewOf(connection: RoomInternals): RoomConnection {
  return {
    roomId: connection.roomId,
    name: connection.name,
    hasPassword: connection.hasPassword,
    selfPeerId: connection.selfPeerId,
    status: connection.status,
  }
}

function createConnection(init: {
  roomId: string
  name: string
  password?: string
  /** Issue #294 — the sealed-room twin of `password` (session memory only). */
  sealedPassphrase?: string
  hasPassword: boolean
  /**
   * Issue #386 (task 3) — the derivation branch of THIS join (§9.3/§9.4),
   * decided in doJoinRoom where the roomId is derived.
   */
  modeBranch: RoomModeMarker
  /**
   * Issue #142 — the local peerId resolved in doJoinRoom. Issue #154
   * correction: one endpoint identity per page load — this is the shared
   * page-load value, not a per-connection identity.
   */
  selfPeerId: string
  roomKey: Promise<CryptoKey> | null
  status: RoomStatus
  trystero: TrysteroRoom
}): RoomInternals {
  // Issue #437 — the file-transfer engine is lazy; createConnection runs
  // strictly after doJoinRoom's loadFeatureEngines() await, so the require
  // below is guaranteed resident (the handlers close over the destructured
  // functions with unchanged signatures).
  const { registerFileHost, handleFileMeta, handleFileChunk, handleFileAck, handleFileEnd, handleFileAbort } = requireFeatureEngines().files
  const trysteroRoom = init.trystero
  // Issue #321 (task 2) — every action passes through the stats shim (the
  // wrapped send/onMessage count the payloads crossing the wire; see the
  // engine section). Purely observational: the action names, payloads and
  // handlers are byte-identical with and without the HUD.
  const shim = <T>(name: string, action: MessageAction<T>): MessageAction<T> =>
    shimRoomActionForStats(init.roomId, name, action)
  const actions: RoomActions = {
    presence: shim('presence', trysteroRoom.makeAction<PresencePayload>('presence')),
    keys: shim('keys', trysteroRoom.makeAction<Uint8Array | ArrayBuffer>('keys')),
    ephkeys: shim('ephkeys', trysteroRoom.makeAction<Uint8Array | ArrayBuffer>('ephkeys')),
    chat: shim('chat', trysteroRoom.makeAction<Envelope>('chat')),
    dm: shim('dm', trysteroRoom.makeAction<Envelope>('dm')),
    typing: shim('typing', trysteroRoom.makeAction<TypingPayload>('typing')),
    // Issue #389 — the session-only room topic registers as its own NAMED
    // action (right after its cosmetic sibling `typing`), riding the same
    // mixed-build tolerance analyzed in the spike comment above: actions
    // route BY NAME, so registering one more action shifts nothing for an
    // old peer — a pre-#389 build never registers the name, parks the
    // reassembled payload without firing a handler (silent degradation) and
    // keeps its own actions routing untouched. NO version bump: the Envelope
    // contract is untouched (unknown extra fields ignored; only `v` is
    // discriminating), and the action name itself is the additive signal.
    topic: shim('topic', trysteroRoom.makeAction<TopicPayload>('topic')),
    receipt: shim('receipt', trysteroRoom.makeAction<ReceiptPayload>('receipt')),
    // Issue #98 phase 1 — SPIKE RESULT (mixed-build tolerance), by source
    // analysis of the installed @trystero-p2p/core 0.25.4
    // (node_modules/@trystero-p2p/core/dist/action-wire.mjs). Registering one
    // more action is safe for old peers that never register it:
    //
    // 1. Actions route BY NAME, not by negotiated index. Every wire chunk
    //    embeds the action type string itself, zero-padded to 32 bytes at
    //    offset 0 (action-wire.mjs:66-73 build `typeBytesPadded`; :104
    //    `chunk.set(typeBytesPadded)` per chunk). There is no handshake that
    //    maps names to per-connection ids, so a NEW action name cannot shift
    //    the encoding an OLD peer parses for its EXISTING actions — each
    //    message self-describes its action.
    // 2. On receive, handleData decodes the name and looks it up in the
    //    LOCAL registry (`const action = actions[type]`,
    //    action-wire.mjs:142-145). For an unregistered name the chunks are
    //    still reassembled but then parked in `pendingActionPayloads[type]`
    //    (:169-177) — no handler fires, nothing throws; the payload would
    //    only be delivered if that action were registered later (:78-85).
    //    An old build therefore ignores `react` traffic silently, and its
    //    existing actions keep routing untouched. (Trystero's own internal
    //    actions are `@_`-prefixed — room.mjs:8, :80-93 — so `react` cannot
    //    collide with them either.)
    // 3. The 16-bit `nonce` in the header is a per-(peer, type) chunk-
    //    reassembly counter (action-wire.mjs:105, :111, :147, :156-157),
    //    never an action id.
    //
    // Conclusion: the issue's feared fallback (riding reactions through the
    // receipt channel) is NOT needed; the `react` action ships as designed.
    // Residual note: an old peer buffers unclaimed payloads in
    // `pendingActionPayloads` without bound (Trystero's own design); the
    // sender-side REACT_RATE_CAP and the cosmetic payload size keep honest
    // builds' contribution negligible.
    react: shim('react', trysteroRoom.makeAction<ReactPayload>('react')),
    // Issue #102 phase 1 — history gossip rides the same mixed-build
    // tolerance analyzed for `react` above (actions route by name; old
    // builds park unclaimed payloads without firing a handler), so
    // `hist-req`/`hist` register as their own actions.
    'hist-req': shim('hist-req', trysteroRoom.makeAction<HistReqPayload>('hist-req')),
    hist: shim('hist', trysteroRoom.makeAction<HistPayload>('hist')),
    // Issue #103 (spec §12.4) — the five file-transfer actions, registered
    // together after `hist` and before `ping`/`pong` in §12.4's reading
    // order: offer, data, credit, close, cancel (the order is NOT
    // load-bearing — actions route by name). Same mixed-build tolerance as
    // `react`/`hist`: an old build parks these payloads without firing a
    // handler (silent §12.4 degradation with mixed builds).
    'file-meta': shim('file-meta', trysteroRoom.makeAction<FileMeta>('file-meta')),
    'file-chunk': shim('file-chunk', trysteroRoom.makeAction<Uint8Array | ArrayBuffer>('file-chunk')),
    'file-ack': shim('file-ack', trysteroRoom.makeAction<FileAckPayload>('file-ack')),
    'file-end': shim('file-end', trysteroRoom.makeAction<FileEndPayload>('file-end')),
    'file-abort': shim('file-abort', trysteroRoom.makeAction<FileAbortPayload>('file-abort')),
    // Issue #300 (spec §12.7) — the five shared-board actions, registered
    // together after the file block and before `ping`/`pong` (the reading
    // order: live upsert, catch-up ask, catch-up answer, undo, clear — the
    // order is NOT load-bearing: actions route by name). Same mixed-build
    // tolerance as `react`/`hist`/`file-*`: an old build parks these
    // payloads without firing a handler (silent §12.3 degradation — R6,
    // the old build may draw alone locally).
    draw: shim('draw', trysteroRoom.makeAction<DrawStrokePayload>('draw')),
    'draw-req': shim('draw-req', trysteroRoom.makeAction<DrawEmptyPayload>('draw-req')),
    'draw-log': shim('draw-log', trysteroRoom.makeAction<DrawLogPayload>('draw-log')),
    'draw-undo': shim('draw-undo', trysteroRoom.makeAction<DrawUndoPayload>('draw-undo')),
    'draw-clear': shim('draw-clear', trysteroRoom.makeAction<DrawEmptyPayload>('draw-clear')),
    // Issue #320 (spec §12.8) — the six peer-call actions, registered together
    // after the board block and before `ping`/`pong` (the reading order:
    // invite, accept, decline, cancel, hangup, quality — the order is NOT
    // load-bearing: actions route by name). Same mixed-build tolerance as
    // `react`/`hist`/`file-*`/`draw-*`: an old build parks these payloads
    // without firing a handler (silent §12.8 degradation with mixed builds).
    // And the media half is SAFE with mixed builds, not just silent, through
    // the engine's capability gate (R6): no `addStream` ever leaves this
    // build before a `call-accept` from the peer, so a peer that never
    // registered the call actions never receives a stream — its invites
    // simply never arrive, and the caller's own 30 s ring timeout ends the
    // attempt honestly (the `call-cancel` it parks is harmless).
    'call-invite': shim('call-invite', trysteroRoom.makeAction<CallInvitePayload>('call-invite')),
    'call-accept': shim('call-accept', trysteroRoom.makeAction<CallAcceptPayload>('call-accept')),
    'call-decline': shim('call-decline', trysteroRoom.makeAction<CallDeclinePayload>('call-decline')),
    'call-cancel': shim('call-cancel', trysteroRoom.makeAction<CallCancelPayload>('call-cancel')),
    'call-hangup': shim('call-hangup', trysteroRoom.makeAction<CallHangupPayload>('call-hangup')),
    'call-q': shim('call-q', trysteroRoom.makeAction<CallQualityPayload>('call-q')),
    ping: shim('ping', trysteroRoom.makeAction<PingPayload>('ping')),
    pong: shim('pong', trysteroRoom.makeAction<PongPayload>('pong')),
    // Issue #436 — the ephemeral app-data channel registers as ONE fixed
    // binary action (see RoomActions.'app-data'): topics ride INSIDE the
    // frame, so no per-topic action registration ever happens and the
    // mixed-build tolerance of every named action above applies verbatim
    // (an old build parks the reassembled payload without firing a
    // handler). Registered after `ping`/`pong` in the §7.1 reading order —
    // the order is NOT load-bearing (actions route by name).
    'app-data': shim('app-data', trysteroRoom.makeAction<Uint8Array | ArrayBuffer>('app-data')),
  }

  // Issue #320 (task 3) — this connection's call-transport adapter: the
  // minimal host surface the engine stores in `callConnections` (the
  // generalized task-2 RoomInternals binding). Every member keeps the exact
  // task-2 semantics: directed sends through the never-throw safeSend, the
  // stream attach/detach pair's best-effort policy, and the peer-connection
  // read guarded and LIVE — a torn-down connection (left room, panic pass)
  // reports no peers and no RTC handle, so the engine's stats tick yields no
  // evidence and `isPeerPresent` reads false (the acceptCall liveness gate).
  // The members close over `connection` below (invoked only after both
  // bindings exist).
  const callHost: CallTransportHost = {
    id: `room:${init.roomId}`,
    isPeerPresent: (peerId) => {
      if (connections.get(connection.roomId) !== connection) return false
      try {
        return connection.trystero.getPeers()[peerId] !== undefined
      } catch {
        return false
      }
    },
    peerConnection: (peerId) => {
      if (connections.get(connection.roomId) !== connection) return null
      try {
        return connection.trystero.getPeers()[peerId]?.connection ?? null
      } catch {
        return null
      }
    },
    sendCallAction: (action, payload, target) => {
      safeSend(
        connection.actions[action] as {
          send: (data: unknown, options?: { target: string }) => Promise<void>
        },
        payload,
        { target },
      )
    },
    addStream: (stream, target, metadata) => {
      try {
        void Promise.resolve(
          connection.trystero.addStream(stream, { target, metadata }),
        ).catch(() => {
          // Channel closed mid-handshake — best-effort, like every directed send.
        })
      } catch {
        // Fake transports in tests may throw synchronously; same policy.
      }
    },
    removeStream: (stream, target) => {
      try {
        connection.trystero.removeStream(stream, { target })
      } catch {
        // Best-effort: the transport may be gone already.
      }
    },
  }

  const connection: RoomInternals = {
    roomId: init.roomId,
    name: init.name,
    password: init.password,
    sealedPassphrase: init.sealedPassphrase,
    hasPassword: init.hasPassword,
    modeBranch: init.modeBranch,
    ignoredPeers: new Set<string>(),
    selfPeerId: init.selfPeerId,
    roomKey: init.roomKey,
    sendChain: Promise.resolve(),
    status: init.status,
    trystero: trysteroRoom,
    actions,
    seenIds: new BoundedSeenIds(),
    peerKeys: new Map<string, Uint8Array>(),
    peerKeyFps: new Map<string, string>(),
    peerEphKeys: new Map<string, Uint8Array>(),
    peerEphFps: new Map<string, string>(),
    peerCaps: new Map<string, PeerCaps>(),
    announcedPeers: new Set<string>(),
    announcedNicks: new Map<string, string>(),
    systemLineTimes: new Map<string, number[]>(),
    reactTimes: new Map<string, number[]>(),
    histReqTimes: new Map<string, number[]>(),
    histTimes: new Map<string, number[]>(),
    historyAskTimes: new Map<string, number[]>(),
    placeholderTimes: new Map<string, number[]>(),
    drawTimes: new Map<string, number[]>(),
    drawReqTimes: new Map<string, number[]>(),
    drawLogTimes: new Map<string, number[]>(),
    drawUndoTimes: new Map<string, number[]>(),
    drawClearTimes: new Map<string, number[]>(),
    boardAskTimes: new Map<string, number[]>(),
    callInviteTimes: new Map<string, number[]>(),
    callQTimes: new Map<string, number[]>(),
    appDataTimes: new Map<string, number[]>(),
    board: null,
    pendingDrawReq: false,
    pendingHistReq: null,
    recoveredAccepted: 0,
    recoveredChain: Promise.resolve(),
    pendingChats: [],
    pendingReceipts: new Map<string, string[]>(),
    unackedChats: new Map<string, UnackedEntry>(),
    receiptTimer: null,
    errorTimer: null,
    typingTimer: null,
    unsubscribePeerJoin: () => {},
    unsubscribePeerLeave: () => {},
    unsubscribeError: () => {},
    unsubscribePeerStream: () => {},
    callHost,
  }

  // Issue #103 (spec §12.4) — the per-connection context every file
  // handler receives (and the send path looks up by room id). The roomKey
  // is read through a live getter: teardownConnection nulls it on leave,
  // and a torn-down room must never re-seal with a dead key.
  const fileHost: FileTransferHost = {
    roomId: connection.roomId,
    get roomKey() {
      return connection.roomKey
    },
    isConnected: () => connection.status === 'connected',
    hasPeer: (peerId) => connection.peerKeys.has(peerId),
    isPeerMuted: (peerId) => isMuted(connection, peerId),
    resolveKey: (ctx) => resolveTransferKey(ctx),
    send: (action, data, target) =>
      safeSend(
        connection.actions[action] as {
          send: (data: unknown, options?: { target: string }) => Promise<void>
        },
        data,
        { target },
      ),
  }
  registerFileHost(fileHost)

  actions.presence.onMessage((payload, { peerId }) => {
    // Issue #386 (task 3) — an ignored peer stays ignored: nothing they send
    // is processed, presence included (a re-announce with a matching marker
    // never lifts the ignore — the decision came from a validated announce).
    if (isIgnored(connection, peerId)) return
    if (typeof payload?.nick !== 'string' || typeof payload?.fp !== 'string') {
      return
    }
    // Issue #386 (task 3, GAP A) — the room-mode marker gate, FIRST (the
    // `caps` gate below is the other drop-whole gate; both run before any
    // state). Tri-state per parsePresenceMode: absent = a pre-marker build,
    // today's behavior verbatim (mixed-build rule); null = present but
    // invalid — a protocol violation, not a mode signal — so the ENTIRE
    // presence is dropped (no nick update, no join line, no state) and the
    // peer is NOT ignored, exactly like the `caps === null` branch; a valid
    // marker is compared against THIS connection's derivation branch, and a
    // MISMATCH is the convergence signal: the peer is ignored for the
    // connection's lifetime (§7.3 silence for this announce, the store
    // cleaned up like a leave) and the one-shot convergence hint latches.
    const marker = parsePresenceMode(payload)
    if (marker === null) return
    if (marker !== undefined && marker !== connection.modeBranch) {
      ignoreRoomPeer(connection, peerId)
      return
    }
    // Issue #298 (spec §7.1/§7.3) — the optional `caps` announce rides the
    // SAME drop-whole discipline as every payload field: a caps that fails
    // the strict parse voids the ENTIRE presence (a capability announcement
    // is never partially honored) — no nick update, no join line, no state.
    // Valid or absent, the per-peer capability state tracks the LATEST
    // announce (a build either always announces or never does), and the
    // channel compat recompute runs right after — the announce may be the
    // first signal that a DM channel's peer is format-incompatible.
    const caps = parsePresenceCaps(payload)
    if (caps === null) return
    if (caps === undefined) connection.peerCaps.delete(peerId)
    else connection.peerCaps.set(peerId, caps)
    refreshDmAvailability()
    // Issue #28 — the remote nick is sanitized at the boundary (control/
    // invisible characters stripped, length capped). When nothing legible
    // remains the peerId-prefix default set on peer join is kept, instead
    // of overwriting it with an unusable nickname.
    const nick = sanitizeRemoteNick(payload.nick)
    // Issue #149 — the self-declared `presence` fp NEVER lands in
    // Peer.fingerprint: that field only ever carries crypto-trusted values
    // (the keys-derived fingerprint from the `keys` handler below, or its
    // TOFU pin). A peer that withholds `keys` simply shows no fingerprint —
    // the UI renders no mute or copy affordance for it (both read
    // Peer.fingerprint), so nothing can key the mute list on the declared
    // value, and a diverging declaration is never even logged (§7.3
    // silence).
    if (nick !== null) {
      // Issue #153 — the announced nick is recorded per connection (the
      // display authority: feed rows, DM labels and notifications resolve it
      // first) and an EXISTING DM channel's label follows it live (a rename
      // re-announces presence). Presence never OPENS a channel (RF-04:
      // creation stays on the open/send/receive paths, where the same
      // announced source is preferred over the envelope `nick`), and the
      // null fingerprint touches neither the TOFU pin nor the `keyChanged`
      // flag — those belong to the keys receive path (presence can arrive
      // before the peer's keys do; the store freezes the nick on a flagged
      // channel all the same).
      connection.announcedNicks.set(peerId, nick)
      appHost.updatePeer(connection.roomId, peerId, { nickname: nick })
      if (appHost.dms[peerId] !== undefined) {
        appHost.ensureDmChannel(peerId, nick, null)
      }
    }
    // RF-06 — the first presence announcement of a peer becomes a discrete
    // system feed line; later ones are nickname changes and stay silent.
    // Issue #36 — beyond the per-peer rate cap the line is suppressed and
    // the peer stays unannounced, so the join line is emitted (at most
    // SYSTEM_LINE_RATE_CAP times) once the rolling window allows it again.
    // Issue #95 — a muted peer announces no line and stays unannounced
    // (no budget burned either): once unmuted, its next presence
    // announcement surfaces the deferred join line. Issue #149 — the line
    // gate still falls back to the announced `fp` (on a fresh join it is
    // the only fingerprint material received so far; the keys announce
    // lands moments later, after the async hash), but the declared value
    // feeds no store state: it can only suppress the SPOOFER'S OWN line,
    // never mute or drop the third party it names.
    const lineFingerprint = connection.peerKeyFps.get(peerId) ?? payload.fp
    if (
      nick !== null &&
      !connection.announcedPeers.has(peerId) &&
      !mutedFingerprint(lineFingerprint)
    ) {
      if (consumeSystemLineBudget(connection, peerId)) {
        connection.announcedPeers.add(peerId)
        appendSystemMessage(connection.roomId, { code: 'join', params: { nickname: nick } })
      }
    }
  })

  actions.keys.onMessage((data, { peerId }) => {
    // Issue #386 (task 3) — an ignored peer stores no key material (§7.3).
    if (isIgnored(connection, peerId)) return
    // Trystero delivers binary payloads as ArrayBuffers (or TypedArrays).
    const bytes =
      data instanceof Uint8Array ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : null
    if (bytes === null) return
    if (isOversized(bytes.byteLength) || bytes.byteLength !== RAW_PUBLIC_KEY_LENGTH) {
      return
    }
    connection.peerKeys.set(peerId, bytes)
    void computeFingerprint(bytes).then((fingerprint) => {
      // The peer may have left while the hash was being computed.
      if (connection.peerKeys.has(peerId)) {
        connection.peerKeyFps.set(peerId, fingerprint)
        // Issue #22 (TOFU): the first fingerprint seen per peer is pinned
        // under `gritos:tofu` (first write wins) and stays the displayed
        // identity even when a later key differs — the channel is flagged
        // `keyChanged` instead. Without storage the pin is a no-op and
        // everything keeps working per session.
        pinTofuFingerprint(peerId, fingerprint)
        // Issue #23 — a pin persisted by the previous 64-bit format is the
        // same key: the live 128-bit fingerprint wins on display too.
        const pinned = getTofuFingerprint(peerId)
        appHost.updatePeer(connection.roomId, peerId, {
          fingerprint:
            pinned !== null && !pinMatchesFingerprint(pinned, fingerprint) ? pinned : fingerprint,
        })
        // Refresh the DM header fingerprint of an existing channel (RF-04);
        // channels are only created on demand (open/send/receive).
        syncExistingDmTofuState(peerId, fingerprint)
        // Issue #379 — the identity fingerprint is the OTHER half of the
        // queued-DM seal's key material (the transport's peerIdentityKey
        // reads it), and this tail is the last piece to land when the two
        // announce hashes complete out of order: the ephemeral tail owns
        // trigger (c)'s compat hook, so a flip whose pass ran while THIS
        // hash was still in flight silently parked every queued entry with
        // no future hook — the DM waited for a flip that never re-fired.
        // Retrying the queued half HERE converges the flip from whichever
        // tail lands last; it is idempotent (flushQueuedDm's guards), and
        // the sent-but-unacked half keeps its one-shot-per-flip discipline
        // (no attempts burn on this retry).
        flushQueuedDms(peerId, connection, { left: MAX_RESEND_BURST })
      }
    })
  })

  actions.ephkeys.onMessage((data, { peerId }) => {
    // Issue #386 (task 3) — ignored peer: no ephemeral material either.
    if (isIgnored(connection, peerId)) return
    // Issue #93 (spec §12.1) — the session-ephemeral announce follows the
    // exact binary discipline of `keys`: Trystero delivers binary payloads
    // as ArrayBuffers (or TypedArrays), the transport cap applies, and only
    // an exact uncompressed P-256 public key (65 bytes) is accepted.
    const bytes =
      data instanceof Uint8Array ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : null
    if (bytes === null) return
    if (isOversized(bytes.byteLength) || bytes.byteLength !== RAW_PUBLIC_KEY_LENGTH) {
      return
    }
    connection.peerEphKeys.set(peerId, bytes)
    void computeFingerprint(bytes).then((fingerprint) => {
      // The peer may have left while the hash was being computed.
      if (connection.peerEphKeys.has(peerId)) {
        connection.peerEphFps.set(peerId, fingerprint)
        // Issue #93 (spec §12.1) — from this moment the peer is dm-capable:
        // a legacy flag on its DM channel (if any) flips false, exactly in
        // the async-tail style of the `keys` handler above.
        refreshDmAvailability()
      }
    })
    // Spec §12.1 — deliberately NO pinTofuFingerprint and no store write:
    // the ephemeral fingerprint is never pinned (it changes on every
    // session; the long-lived identity key stays the TOFU anchor under
    // `gritos:tofu`) and is never displayed. The key only feeds the v2 DM
    // derivation.
  })

  actions.chat.onMessage((data, context) => {
    // Issue #386 (task 3) — ignored peer: content drops before any parsing.
    if (isIgnored(connection, context.peerId)) return
    handleChatEnvelope(connection, data, context.peerId)
  })

  actions.dm.onMessage((data, context) => {
    // Issue #386 (task 3) — ignored peer: content drops before any parsing.
    if (isIgnored(connection, context.peerId)) return
    handleDmEnvelope(connection, data, context.peerId)
  })

  actions.typing.onMessage((payload, { peerId }) => {
    // Issue #386 (task 3) — ignored peer: metadata never lands either.
    if (isIgnored(connection, peerId)) return
    if (typeof payload?.on !== 'boolean') return
    // Issue #95 — a muted peer's typing flags (room and dm) never land.
    if (isMuted(connection, peerId)) return
    if (payload.dm === true) {
      // M3 — directed DM typing (RF-04): lands on the channel, not the room.
      appHost.setDmTyping(peerId, payload.on ? Date.now() : null)
      if (payload.on) ensureTypingSweeper(connection)
      return
    }
    if (payload.on) {
      appHost.setTyping(connection.roomId, peerId, Date.now())
      ensureTypingSweeper(connection)
    } else {
      appHost.setTyping(connection.roomId, peerId, null)
    }
  })

  // Issue #389 — the topic receive path folds straight into the store (the
  // minimal `setRoomTopic` action added in this task so the wire path is
  // testable end-to-end; task 2 builds the header render on top).
  actions.topic.onMessage((payload, { peerId }) => {
    // Issue #386 (task 3) — an ignored peer sets no topic either.
    if (isIgnored(connection, peerId)) return
    handleTopicPayload(connection, payload, peerId)
  })

  actions.receipt.onMessage((payload, { peerId }) => {
    // Issue #386 (task 3) — ignored peer: no receipt effects.
    if (isIgnored(connection, peerId)) return
    if (!validateReceipt(payload)) return
    appHost.markMessagesDelivered(connection.roomId, payload.ids)
    // M3 — DM messages of the same author flip to ✓✓ too (RF-04).
    appHost.markDmMessagesDelivered(peerId, payload.ids)
    // Issue #301 (task 3, R5) — the receipt IS the ACK: the same pass drops
    // the covered ids from the engine's maps (this room's broadcast chats,
    // and the DMs ADDRESSED to the receipting peer). No new wire action.
    removeUnackedOnReceipt(connection.unackedChats, peerId, payload.ids)
  })
  // Issue #98 — reactions never touch the store in phase 1: the validated
  // payload goes through the onReact seam only (phase 2 subscribes to it).
  actions.react.onMessage((payload, { peerId }) => {
    // Issue #386 (task 3) — ignored peer: cosmetic traffic drops too.
    if (isIgnored(connection, peerId)) return
    handleReactPayload(connection, payload, peerId)
  })
  // Issue #102 — history gossip never touches the store in phase 1 either:
  // validated traffic goes through the onHistRequest/onRecovered seams only
  // (phase 2 consent + state subscribe there).
  actions['hist-req'].onMessage((payload, { peerId }) => {
    // Issue #386 (task 3) — ignored peer: no gossip ask is answered.
    if (isIgnored(connection, peerId)) return
    handleHistRequest(connection, payload, peerId)
  })
  actions.hist.onMessage((payload, { peerId }) => {
    // Issue #386 (task 3) — ignored peer: no gossip batch is ingested.
    if (isIgnored(connection, peerId)) return
    handleHistBatch(connection, payload, peerId)
  })
  // Issue #103 (spec §12.4) — the five file actions share ONE pre-parse
  // gate: a muted sender's file traffic is content and drops before any
  // parsing, effect or state (the same door as chat/dm/typing, issue #95).
  // Everything after the gate (validation, caps, credit window, framing,
  // the state machine) lives in the engine.
  actions['file-meta'].onMessage((payload, { peerId }) => {
    // Issue #386 (task 3) — ignored peer, same door as the mute gate below.
    if (isIgnored(connection, peerId)) return
    if (isMuted(connection, peerId)) return
    handleFileMeta(fileHost, payload, peerId)
  })
  actions['file-chunk'].onMessage((data, { peerId }) => {
    if (isIgnored(connection, peerId)) return
    if (isMuted(connection, peerId)) return
    handleFileChunk(fileHost, data, peerId)
  })
  actions['file-ack'].onMessage((payload, { peerId }) => {
    if (isIgnored(connection, peerId)) return
    if (isMuted(connection, peerId)) return
    handleFileAck(fileHost, payload, peerId)
  })
  actions['file-end'].onMessage((payload, { peerId }) => {
    if (isIgnored(connection, peerId)) return
    if (isMuted(connection, peerId)) return
    handleFileEnd(fileHost, payload, peerId)
  })
  actions['file-abort'].onMessage((payload, { peerId }) => {
    if (isIgnored(connection, peerId)) return
    if (isMuted(connection, peerId)) return
    handleFileAbort(fileHost, payload, peerId)
  })
  // Issue #300 (spec §12.7) — the five board actions share ONE pre-parse
  // gate: a muted sender's board traffic is content and drops before any
  // parsing, cap or reducer fold (the same door as chat/dm/file, issue
  // #95). Everything after the gate (strict validation, rolling caps, the
  // stroke-log reducer, the catch-up answering) lives in the board engine
  // handlers above, driven by lib/p2p/board.ts's pure half.
  actions.draw.onMessage((payload, { peerId }) => {
    // Issue #386 (task 3) — ignored peer, same door as the mute gate below.
    if (isIgnored(connection, peerId)) return
    if (isMuted(connection, peerId)) return
    handleDrawStroke(connection, payload, peerId)
  })
  actions['draw-req'].onMessage((payload, { peerId }) => {
    if (isIgnored(connection, peerId)) return
    if (isMuted(connection, peerId)) return
    handleDrawRequest(connection, payload, peerId)
  })
  actions['draw-log'].onMessage((payload, { peerId }) => {
    if (isIgnored(connection, peerId)) return
    if (isMuted(connection, peerId)) return
    handleDrawLog(connection, payload, peerId)
  })
  actions['draw-undo'].onMessage((payload, { peerId }) => {
    if (isIgnored(connection, peerId)) return
    if (isMuted(connection, peerId)) return
    handleDrawUndoOp(connection, payload, peerId)
  })
  actions['draw-clear'].onMessage((payload, { peerId }) => {
    if (isIgnored(connection, peerId)) return
    if (isMuted(connection, peerId)) return
    handleDrawClearOp(connection, payload, peerId)
  })
  // Issue #320 (spec §12.8) — the six call actions share ONE pre-parse gate:
  // a muted sender's call traffic is content and drops before any parsing,
  // cap or state fold (the same door as chat/dm/file/board, issue #95 — the
  // gate lives inside each handler, the handleReactPayload mold). Everything
  // after the gate (the strict payload validators, the rolling caps, the
  // session state machine, the media lifecycle and the quality ladder) lives
  // in the call engine handlers below, driven by lib/p2p/call.ts's pure half.
  actions['call-invite'].onMessage((payload, { peerId }) => {
    // Issue #386 (task 3) — ignored peer: the whole call family drops (an
    // invite from them can never ring, an accept/hangup never lands).
    if (isIgnored(connection, peerId)) return
    handleCallInvite(connection, payload, peerId)
  })
  actions['call-accept'].onMessage((payload, { peerId }) => {
    if (isIgnored(connection, peerId)) return
    handleCallAccept(connection, payload, peerId)
  })
  actions['call-decline'].onMessage((payload, { peerId }) => {
    if (isIgnored(connection, peerId)) return
    handleCallDecline(connection, payload, peerId)
  })
  actions['call-cancel'].onMessage((payload, { peerId }) => {
    if (isIgnored(connection, peerId)) return
    handleCallCancel(connection, payload, peerId)
  })
  actions['call-hangup'].onMessage((payload, { peerId }) => {
    if (isIgnored(connection, peerId)) return
    handleCallHangup(connection, payload, peerId)
  })
  actions['call-q'].onMessage((payload, { peerId }) => {
    if (isIgnored(connection, peerId)) return
    handleCallQuality(connection, payload, peerId)
  })
  actions.ping.onMessage((payload, { peerId }) => {
    // Issue #386 (task 3) — ignored peer: no pong answer, no RTT signal.
    if (isIgnored(connection, peerId)) return
    if (typeof payload?.t !== 'number' || !Number.isFinite(payload.t)) return
    safeSend(connection.actions.pong, { t: payload.t } satisfies PongPayload, { target: peerId })
  })

  actions.pong.onMessage((payload, { peerId }) => {
    // Issue #386 (task 3) — ignored peer: their pongs feed no RTT sample.
    if (isIgnored(connection, peerId)) return
    if (typeof payload?.t !== 'number' || !Number.isFinite(payload.t)) return
    for (const listener of pongListeners) {
      listener(connection.roomId, peerId, payload.t)
    }
  })

  // Issue #436 — the app-data receive path, behind the SAME pre-parse gate
  // every content-bearing action shares: an ignored peer's frames drop
  // first (§7.3), then a muted sender's (issue #95 parity — app data is
  // content, the same door as chat/dm/file/board). Everything after the
  // gate (transport size, room-key seal, frame validation, the per-peer
  // rolling cap) lives in handleAppData; ZERO store effects by design —
  // the channel dispatches to the onAppData seam only, never to feeds,
  // receipts, unread counters, typing, notifications or gossip.
  actions['app-data'].onMessage((data, { peerId }) => {
    if (isIgnored(connection, peerId)) return
    if (isMuted(connection, peerId)) return
    handleAppData(connection, data, peerId)
  })

  // Issue #142 — 0.27 listeners are subscribe-style: onPeerJoin(handler)
  // returns the unsubscribe handle teardownConnection invokes (the old
  // null-assignable `onPeerJoin`/`onPeerLeave` properties are gone).
  connection.unsubscribePeerJoin = trysteroRoom.onPeerJoin((context) =>
    handlePeerJoin(connection, context.peerId),
  )
  connection.unsubscribePeerLeave = trysteroRoom.onPeerLeave((context) =>
    handlePeerLeave(connection, context.peerId),
  )
  // Issue #295 (task 2, R1) — the room's typed error surface: the ONE place
  // the app learns about failing peer connections. `peer-connect-failed`
  // (SDP exchanged but the connection never reached `connected` — the
  // CGNAT/firewall case) latches the store room's `iceBlocked` verdict
  // immediately, carrying the library-computed `turnConfigured` flag (R8:
  // plumbed, not inferred). `handshake-failed` (identity-handshake trouble —
  // a different cause) only bumps the room's memory-only counter and must
  // NOT latch the verdict. Remaining codes are out of this task's scope and
  // drop.
  connection.unsubscribeError = trysteroRoom.onError((error) =>
    handleRoomError(connection, error),
  )
  // Issue #320 (task 2) — inbound call media arrives through the same peer
  // connections chat already holds; the ONE subscription per room feeds the
  // engine, which validates the stream's call metadata against THIS peer's
  // live session (R7: a stream that does not match a live call is never
  // rendered). Detached in teardownConnection like every 0.27 subscription.
  connection.unsubscribePeerStream = trysteroRoom.onPeerStream((stream, context) =>
    handleCallPeerStream(connection, stream, context),
  )

  armErrorHeuristic(connection)
  return connection
}

/**
 * Issue #295 (task 2) — the room's `onError` deliveries, typed per the
 * installed library's surface (@trystero-p2p/core 0.27, types.d.mts):
 * `peer-connect-failed` carries `peerId` plus `turnConfigured` — true iff
 * any turn:/turns: URL sits among the room's turnConfig/rtcConfig.iceServers,
 * computed by the LIBRARY on the room config (R8: plumbed, not inferred);
 * `handshake-failed` carries `peerId`. The library never delivers room
 * errors after leave (they are gated on the room lifecycle) and the store
 * setters no-op on unknown rooms, so a leave/error race is inert.
 *
 * Evidence note (issue fact 4): the store's `room.peers` gains entries ONLY
 * on peer JOIN (`handlePeerJoin` → `addPeer`) — peers discovered but never
 * joined are invisible to the store, so window-counting them would need new
 * module state for no diagnostic gain. The library's `onError` is the
 * verified primary trigger (it fires exactly when SDP was exchanged but ICE
 * never completed); the latch relies on it alone, per the issue's decision.
 */
function handleRoomError(connection: RoomInternals, error: RoomError): void {
  if (error.code === 'peer-connect-failed') {
    appHost.setRoomIceBlocked(connection.roomId, true, error.turnConfigured)
    return
  }
  if (error.code === 'handshake-failed') {
    // A different cause from ICE blocking: counted for the Network tab's
    // muted diagnostics (task 5), never latched.
    appHost.bumpRoomHandshakeFailures(connection.roomId)
  }
}

function handlePeerJoin(connection: RoomInternals, peerId: string): void {
  // First peer activity disproves the tracker-dead heuristic (§10.3).
  disarmErrorHeuristic(connection)
  setConnectionStatus(connection, 'connected')
  // Issue #125 — peers arrived, so the "may be empty" hint is obsolete.
  appHost.setRoomPeerlessHint(connection.roomId, false)
  // Issue #291 (R5) — a live peer disproves the parked "peer lost" state too.
  appHost.setRoomDirectPeerLost(connection.roomId, false)
  // Issue #295 — a live peer disproves the blocked verdict too: the next
  // attempt re-judges (R9), and a later failing attempt re-latches through
  // the onError subscription above.
  appHost.setRoomIceBlocked(connection.roomId, false)
  // Issue #301 — a live peer disproves the recovering latch too (the #295
  // both-directions discipline: every latch a live peer makes obsolete is
  // cleared here). The heuristic stays disarmed until the next transition
  // re-arms it — a peer joined over a dead relay pool is direct evidence
  // the network came back, so no error window is owed.
  appHost.setRoomNetRecovering(connection.roomId, false)
  // Issue #102 phase 3 — a history ask tapped while the room was still
  // hunting goes out now that a DataChannel exists (budget already paid at
  // accept time; the payload dies with the connection if no peer ever
  // joined).
  const parkedAsk = connection.pendingHistReq
  if (parkedAsk !== null) {
    connection.pendingHistReq = null
    safeSend(connection.actions['hist-req'], parkedAsk)
  }
  // Issue #300 — a board catch-up ask tapped while the room was still
  // hunting goes out now too (budget already paid at accept time; the
  // parked ask dies with the connection if no peer ever joined).
  if (connection.pendingDrawReq) {
    connection.pendingDrawReq = false
    safeSend(connection.actions['draw-req'], {} satisfies DrawEmptyPayload)
  }
  // Issue #301 (task 3) — trigger (a): the joiner never saw what went out
  // before it joined. The room's unacked chats re-broadcast VERBATIM (same
  // id — R4 dedup makes a duplicate row impossible); the joiner's DMs ride
  // the same budget as DIRECTED sends, and only when this join does not
  // flip the channel's availability — an absent→present flip fires trigger
  // (c) through refreshDmAvailability just below, one join, one resend.
  // Runs BEFORE the pendingChats flush so the just-flushed envelopes are
  // not immediately re-sent as "unacked" (their attempt 1 IS the flush).
  resendOnPeerJoin(connection, peerId)
  // §10.3 — messages typed while searching go out now that a DataChannel
  // exists.
  flushPendingChats(connection)

  const identity = sessionIdentity
  if (identity !== null) {
    // Issue #298 — the directed presence burst carries the `caps` announce
    // like every other presence send (additive; pre-#298 joiners ignore it).
    // Issue #386 (task 3) — it carries the swarm's `rm` mode marker too,
    // the same per-swarm truth broadcastPresence states.
    // Issue #405 (task 3) — the caps carry the `dmGate` bit under the
    // contacts-only policy, exactly like broadcastPresence (the room swarm
    // is where the gate bites); 'everyone' omits the key.
    safeSend(
      connection.actions.presence,
      {
        nick: identity.identity.nickname,
        fp: identity.identity.fingerprint,
        caps: buildPresenceCaps(
          settingsHost.settings.dmPolicy === 'contacts',
        ),
        rm: connection.modeBranch,
      },
      { target: peerId },
    )
    safeSend(connection.actions.keys, identity.rawPublicKey, { target: peerId })
    // Issue #93 (spec §12.1) — the session-ephemeral key announce follows
    // `keys`, directed at the joiner. The keypair is generated lazily on
    // first use; when the peer leaves before generation resolves, the
    // directed send dies in safeSend like every best-effort tail.
    void ensureEphemeralSession().then((session) => {
      safeSend(connection.actions.ephkeys, session.rawPublicKey, { target: peerId })
    })
  }

  const peer: Peer = {
    id: peerId,
    nickname: peerId.slice(0, 8),
    fingerprint: null,
    latencyMs: null,
    degraded: false,
  }
  appHost.addPeer(connection.roomId, peer)
  // M3 — the peer is (back) in a shared room: DM channels may go available.
  refreshDmAvailability()
}

/**
 * Issue #386 (task 3) — true when `peerId` was ignored by the room-mode
 * convergence gate (a VALID presence announce stating a different derivation
 * branch than this connection's). Unlike mute there is no fail-open announce
 * grace and no un-ignore: the decision was made from validated input, so
 * every handler treats the peer as absent for the connection's lifetime.
 */
function isIgnored(connection: RoomInternals, peerId: string): boolean {
  return connection.ignoredPeers.has(peerId)
}

/**
 * Issue #386 (task 3, GAP A) — the convergence reaction: latches `peerId`
 * into the connection's ignore set and runs the store cleanup mirroring
 * `handlePeerLeave`'s writes (peer entry, room typing, DM typing, DM
 * availability) PLUS the same per-peer memory cleanup, so no stale key
 * material keeps a DM channel honest-looking for a peer this build refuses
 * to talk to. Deliberately TRANSPORT-FREE: a mesh peer cannot be kicked, so
 * the ignore is app-layer only — we stop processing, the sockets stay.
 * Finishes by latching the memory-only `modeMismatch` convergence hint
 * (idempotent; a one-way latch per room record — only a fresh join recreates
 * the record without it). §7.3 silence for the triggering announce itself:
 * no join line, no nick, no state from it.
 */
function ignoreRoomPeer(connection: RoomInternals, peerId: string): void {
  connection.ignoredPeers.add(peerId)
  connection.peerKeys.delete(peerId)
  connection.peerKeyFps.delete(peerId)
  connection.peerEphKeys.delete(peerId)
  connection.peerEphFps.delete(peerId)
  connection.peerCaps.delete(peerId)
  connection.announcedPeers.delete(peerId)
  appHost.removePeer(connection.roomId, peerId)
  appHost.setTyping(connection.roomId, peerId, null)
  appHost.setDmTyping(peerId, null)
  refreshDmAvailability()
  appHost.setRoomModeMismatch(connection.roomId, true)
}

function handlePeerLeave(connection: RoomInternals, peerId: string): void {
  const { onPeerGone } = requireFeatureEngines().files
  // RF-06 — the leave becomes a discrete system line with the last known
  // nickname, before the peer entry is dropped. Issue #36 — leave lines
  // share the per-peer budget with join lines, so rejoin churn cannot use
  // them to flood the feed either. Issue #95 — a muted peer stays silent
  // (checked before the fingerprint maps are dropped below).
  const room = appHost.rooms[connection.roomId]
  const nickname = room?.peers.find((peer) => peer.id === peerId)?.nickname
  if (nickname !== undefined && nickname.trim() !== '' && !isMuted(connection, peerId)) {
    if (consumeSystemLineBudget(connection, peerId)) {
      appendSystemMessage(connection.roomId, { code: 'leave', params: { nickname } })
    }
  }
  connection.peerKeys.delete(peerId)
  connection.peerKeyFps.delete(peerId)
  // Issue #93 — the ephemeral material dies with the peer too.
  connection.peerEphKeys.delete(peerId)
  connection.peerEphFps.delete(peerId)
  // Issue #298 — the announced caps die with the peer too (the recompute
  // below clears the channel's compat state with `available` gone).
  connection.peerCaps.delete(peerId)
  // Issue #103 (spec §12.4) — a reconnect mid-transfer FAILS the transfer,
  // no resume: offsets and accumulators are per-connection memory.
  onPeerGone(connection.roomId, peerId)
  // Issue #320 (task 2) — a peer leaving mid-call fails the call honestly:
  // full local teardown with zero live tracks left and NO packets to the
  // departed peer (the connection-level sweeps cover the room deaths; this
  // is the per-peer one).
  if (callConnections.get(peerId) === connection.callHost) {
    endCallLocally(peerId, 'call-failed')
  }
  connection.announcedPeers.delete(peerId)
  appHost.removePeer(connection.roomId, peerId)
  appHost.setTyping(connection.roomId, peerId, null)
  appHost.setDmTyping(peerId, null)
  // M3 — losing the last shared room flips the DM channel to disconnected;
  // its history stays in memory until reload (RF-04).
  refreshDmAvailability()

  if (
    appHost.rooms[connection.roomId] !== undefined &&
    (appHost.rooms[connection.roomId]?.peers.length ?? 1) === 0
  ) {
    // No DataChannel left: back to hunting (§10.3 searching). Issue #125 —
    // drop the stale hint with the status reset: the room may find peers
    // again, and a still-peerless one re-latches the hint at the next
    // reachable expiry of the freshly armed heuristic.
    setConnectionStatus(connection, 'searching')
    appHost.setRoomPeerlessHint(connection.roomId, false)
    // Issue #291 (R5) — the last peer leaving while parked is the direct-mode
    // indicator's exact case: latch immediately instead of making the user
    // wait one window (the armed heuristic below would only re-confirm the
    // same latch at its parked expiry).
    if (isDirectMode()) {
      appHost.setRoomDirectPeerLost(connection.roomId, true)
    }
    armErrorHeuristic(connection)
  }
}

function handleChatEnvelope(
  connection: RoomInternals,
  data: unknown,
  transportPeerId: string,
): void {
  // Issue #95 — a muted author drops before any parsing, dedup, store
  // append, mention emission or receipt queuing (§7.3 silence).
  if (isMuted(connection, transportPeerId)) return
  const envelope = parseEnvelope(data)
  if (envelope === null || envelope.kind !== 'chat') return
  // Dedup BEFORE the async decrypt tail: full-mesh duplicates of an
  // encrypted envelope must be dropped exactly once (§7.3).
  if (!shouldProcess(envelope, connection.seenIds)) return
  // Issue #96 — no resurrection: once this session has expired the message,
  // a replay of its envelope (its dedup entry may long be evicted) is
  // dropped before any append, receipt or mention side effect.
  if (expiredMessageIds.has(envelope.id)) return
  if (envelope.enc) {
    const roomKey = connection.roomKey
    if (roomKey === null) return // public room has no key: discard (§7.3)
    void decryptChatEnvelope(connection, envelope, transportPeerId, roomKey)
    return
  }

  // Issue #294 — the seal must bind: a keyed room (password or sealed) only
  // accepts sealed chat. Plaintext chat arriving on a keyed connection is
  // discarded under §7.3 silence — no append, no receipt, no mention seam —
  // mirroring the keyless-enc discard above. Zero change for honest peers
  // (they always seal); for a sealed room it is the rule that keeps a
  // link-only stranger from injecting readable rows into every member's feed.
  if (connection.roomKey !== null) return // keyed room: unsealed chat violates the seal (§7.3)

  appendRoomChat(connection, envelope, transportPeerId, envelope.body, false)

  // §6.4 step 2 — receipt directed to the author (debounced, ≤50 ids).
  queueReceipt(connection, transportPeerId, envelope.id)
}

/** Shared store append for the plaintext and placeholder chat paths. */
/**
 * Appends one live room-chat row. Issue #431 — `text` may be a structured
 * `CoreLocalizedText` (the RF-05 encrypted placeholder): the row's `text`
 * field carries the code as the locale-free fallback and the event tells
 * the host to overwrite it with its own rendering (`localizedText`) — the
 * engine never resolves UI copy itself.
 */
function appendRoomChat(
  connection: RoomInternals,
  envelope: Envelope,
  authorId: string,
  text: string | CoreLocalizedText,
  encrypted: boolean,
): void {
  // Issue #96 — expiry on the RECEIVER clock: Date.now() at the append,
  // never the author `ts` (skew-tolerated only).
  const expiresAt = expiresAtFor(envelope.ttl, Date.now())
  const localized = typeof text === 'string' ? undefined : text
  appHost.appendMessage(
    connection.roomId,
    {
      id: envelope.id,
      roomId: connection.roomId,
      authorId,
      authorNick: envelope.nick,
      text: typeof text === 'string' ? text : text.code,
      ts: envelope.ts,
      encrypted,
      status: 'delivered',
      kind: 'user',
      // Issue #405 (task 4) — the local-only sealed marker, decided HERE at
      // append time by the room mode this connection joined with: `modeBranch`
      // is the join-time twin of the store record's `sealed`/`hasPassword`
      // markers (both derive from the same inputs inside doJoinRoom, so they
      // cannot disagree), and it is already reachable on the connection this
      // function receives — no threading needed. Every successfully-opened row
      // in a keyed room (password or sealed) was ciphertext on the wire and
      // rides `sealed: true`; public rooms stay unmarked (absence is the honest
      // "not end-to-end encrypted" signal, AC4). The failed-decrypt placeholder
      // (encrypted: true) never carries the flag — its rendering is frozen.
      ...(encrypted === false && connection.modeBranch !== 'public' ? { sealed: true } : {}),
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      // Issue #388 (task 4) — the receive mirror: the parsed envelope's reply
      // fields land on the receiver's row exactly as the sender's echo mirrors
      // them (absent → absent, pass-through like ttl). The quote is decoration:
      // a failed-seal placeholder append keeps whatever rode the header, and
      // MessageItem's rendering gate keeps placeholders from showing it.
      ...(envelope.replyTo !== undefined ? { replyTo: envelope.replyTo } : {}),
      ...(envelope.replyExcerpt !== undefined ? { replyExcerpt: envelope.replyExcerpt } : {}),
      ...(envelope.replyAuthor !== undefined ? { replyAuthor: envelope.replyAuthor } : {}),
    },
    localized,
  )
  // RF-09 — a received message mentioning the own nickname surfaces through
  // the mention seam (the notifications hook applies the hidden/settings/
  // permission gate). Encrypted placeholders can never match a nickname.
  // Issue #153 — the notification names the author by its ANNOUNCED nickname
  // (the presence value bound to its transport identity); the envelope `nick`
  // is the display-only fallback for an author that never announced or
  // already left.
  const ownNick = sessionIdentity?.identity.nickname
  if (typeof text === 'string' && ownNick !== undefined && !encrypted && mentionsNickname(text, ownNick)) {
    emitMentionReceived(
      connection.roomId,
      connection.name,
      announcedNicknameOf(authorId) ?? envelope.nick,
      text,
    )
  }
}

/**
 * M4 — async tail of the encrypted chat receive path (§6.4 step 4). With
 * the room key the payload opens into plaintext stored with
 * `encrypted: false`. When the key is missing or the seal fails to open
 * (theoretical: derivation collision or tampering), the message is stored
 * as the RF-05 placeholder "🔒 mensaje cifrado" with `encrypted: true` —
 * the raw ciphertext NEVER lands in the feed as text. The delivery receipt
 * is emitted either way: receipting is about transport, not readability.
 *
 * Issue #294 (hazard 5b) — the failed-seal append is the one feed write a
 * key-less stranger can force on a keyed connection, so it is bounded by
 * the per-peer PLACEHOLDER_RATE_CAP rolling budget: a flood of garbage
 * `enc` envelopes cannot stuff every member's feed with placeholder rows
 * (500-message FIFO displacement) or ring unread badges beyond the cap.
 * Only the APPEND is gated — never a successfully opened row — and the
 * receipt still answers the transport for placeholders the budget dropped.
 */
async function decryptChatEnvelope(
  connection: RoomInternals,
  envelope: Envelope,
  senderId: string,
  roomKey: Promise<CryptoKey>,
): Promise<void> {
  let key: CryptoKey | null = null
  try {
    key = await roomKey
  } catch (error) {
    console.error('[gritos] keyed chat decrypt failed: room key unavailable:', error)
  }
  let text: string | null = null
  if (key !== null) {
    try {
      text = await decryptRoomMessage(key, { iv: envelope.iv ?? '', payload: envelope.body })
    } catch (error) {
      if (!isExpectedDecryptFailure(error)) {
        console.error('[gritos] unexpected keyed chat decrypt failure:', error)
      }
    }
  }
  if (text !== null) {
    // Issue #21 — the ciphertext cap still admits ~12 KB of ciphertext, and
    // the send-side 4000-char cap only binds honest clients: a key-holding
    // peer can seal an over-limit plaintext that opens validly. It is
    // discarded here like any other invalid payload (§7.3 silence); the
    // receipt below still answers the transport, not readability.
    if (text.length <= MAX_PLAINTEXT_LENGTH) {
      appendRoomChat(connection, envelope, senderId, text, false)
    }
  } else if (consumePlaceholderBudget(connection, senderId)) {
    // Issue #294 — the placeholder append consumes one slot of the sender's
    // rolling budget; over-budget failures drop the row but keep the receipt
    // (transport honesty). Honest single-message failures never hit the cap.
    appendRoomChat(connection, envelope, senderId, { code: 'encrypted_placeholder' }, true)
  }
  queueReceipt(connection, senderId, envelope.id)
}

/**
 * Issue #294 — consumes one slot of `senderId`'s placeholder budget over the
 * rolling window: true when a placeholder row may be appended.
 */
function consumePlaceholderBudget(connection: RoomInternals, senderId: string): boolean {
  return consumeRollingBudget(
    connection.placeholderTimes,
    senderId,
    PLACEHOLDER_RATE_CAP,
    PLACEHOLDER_RATE_WINDOW_MS,
  )
}

/**
 * Rolling per-peer budget shared by every rate-capped receive path (join/
 * leave lines, reactions, history gossip): true when one more payload from
 * `peerId` fits under `cap` within the last `windowMs`. The per-peer queue
 * never grows beyond `cap` entries; queues are kept across peer leaves
 * (clearing them there would let rejoin churn reset the cap) and freed
 * with the connection. Issue #105 — exported: the signal manager's knock
 * cap (spec §12.5, KNOCK_RATE_CAP 5/min/peer) rides the same helper so the
 * rolling-window semantics stay identical across swarms.
 */
export function consumeRollingBudget(
  times: Map<string, number[]>,
  peerId: string,
  cap: number,
  windowMs: number,
): boolean {
  const now = Date.now()
  const windowStart = now - windowMs
  const recent = (times.get(peerId) ?? []).filter((ts) => ts > windowStart)
  if (recent.length >= cap) {
    times.set(peerId, recent)
    return false
  }
  recent.push(now)
  times.set(peerId, recent)
  return true
}

/**
 * Issue #36 — consumes one slot of `peerId`'s join/leave system-line budget
 * over the rolling window: true when a line may be emitted.
 */
function consumeSystemLineBudget(connection: RoomInternals, peerId: string): boolean {
  return consumeRollingBudget(
    connection.systemLineTimes,
    peerId,
    SYSTEM_LINE_RATE_CAP,
    SYSTEM_LINE_RATE_WINDOW_MS,
  )
}

/**
 * Issue #98 — receive path of one `react` payload. Gate order tightens cost:
 * local mute (issue #95 parity — a muted peer's reactions never surface, the
 * same policy as typing flags), then the pure `parseReact` validation
 * (whitelist/caps; violations dropped whole, silently — cosmetic class, no
 * system lines), then the foreign-directed drop (`to` addressed to another
 * peer: DM reactions ride the swarm TARGETED at the recipient, so this only
 * bites peers that still broadcast directed traffic — defense in depth like
 * `filterDmForSelf`, and never relayed, §7.3), then the per-peer rate cap
 * (before dedup, so even replay storms cannot churn the dedup window), and
 * finally payload dedup through the connection's BoundedSeenIds (full-mesh
 * duplicates + replay flooding). What survives is delivered to the onReact
 * seam; phase 2 owns everything after (including silently dropping ids of
 * unknown or FIFO-evicted messages).
 */
function handleReactPayload(connection: RoomInternals, data: unknown, peerId: string): void {
  if (isMuted(connection, peerId)) return
  const payload = parseReact(data)
  if (payload === null) return
  if (payload.to !== undefined && payload.to !== connection.selfPeerId) return
  if (!consumeReactBudget(connection, peerId)) return
  if (!markSeen(connection.seenIds, reactSeenKey(payload))) return
  for (const listener of reactListeners) {
    listener(connection.roomId, peerId, payload)
  }
}

/**
 * Issue #98 — consumes one slot of `peerId`'s react budget over the rolling
 * window: true when a payload may be processed.
 */
function consumeReactBudget(connection: RoomInternals, peerId: string): boolean {
  return consumeRollingBudget(connection.reactTimes, peerId, REACT_RATE_CAP, REACT_RATE_WINDOW_MS)
}

/**
 * Issue #389 — receive path of one `topic` payload, following the TYPING
 * precedent (not the react one). Receive discipline, documented: local mute
 * gate first (issue #95 parity — a muted peer's topic never lands, the same
 * policy as typing flags and reactions), then the pure `parseTopic`
 * validation (violations dropped whole, silently — cosmetic class, no
 * system lines). NO rate cap and NO replay dedup, deliberately: reactions
 * carry REACT_RATE_CAP plus content-keyed dedup because they ACCUMULATE
 * per-message state (counts, toggles) that replays can corrupt; a topic
 * overwrites ONE scalar per room through the guarded, idempotent
 * `setRoomTopic` write — a replayed or repeated identical payload is a
 * state-reference-preserving no-op, and last-write-wins is already the
 * documented semantic. The residual flood cost is one store set per
 * DISTINCT value — the same class of exposure the uncapped typing action
 * already accepts, and typing fires on every keystroke while a topic is a
 * rare manual command.
 */
function handleTopicPayload(connection: RoomInternals, data: unknown, peerId: string): void {
  if (isMuted(connection, peerId)) return
  const payload = parseTopic(data)
  if (payload === null) return
  appHost.setRoomTopic(connection.roomId, payload.topic)
}

/**
 * Issue #102 — receive path of one `hist-req` payload. Gate order tightens
 * cost, the react pattern: local mute (a muted peer's requests never even
 * reach the rate cap — pre-process parity with every other action), then
 * the pure `parseHistReq` bounds (integer 1..50; violations dropped
 * silently), then the per-peer rate cap (1/min). What survives is delivered
 * to the onHistRequest seam ONLY: phase 1 never answers a request — whether
 * to share, and what, is the phase-2 consent layer's decision (default
 * silence), so no `hist` may leave this path.
 */
function handleHistRequest(connection: RoomInternals, data: unknown, peerId: string): void {
  if (isMuted(connection, peerId)) return
  const payload = parseHistReq(data)
  if (payload === null) return
  if (
    !consumeRollingBudget(
      connection.histReqTimes,
      peerId,
      HISTORY_REQ_RATE_CAP,
      HISTORY_REQ_RATE_WINDOW_MS,
    )
  ) {
    return
  }
  for (const listener of histRequestListeners) {
    listener(connection.roomId, peerId, payload.n)
  }
}

/**
 * Issue #102 — receive path of one `hist` batch (the REPLAY path). Gate
 * order tightens cost: local mute (a muted SHARER's gossip drops before any
 * parse — the same pre-decrypt/pre-process gate as every other action;
 * envelopes authored by locally-muted THIRD parties are phases 2/3's
 * append-time concern, not the transport's), then the pure
 * `parseHistBatch` validation (batch cap + full per-envelope shape checks
 * incl. the version gates, chat-only; any violation drops the WHOLE batch),
 * then the per-peer rate cap (6 batches/min → ≤ 120 msgs/min/peer, before
 * dedup so replay storms cannot churn the dedup window), then per envelope:
 * the future-skew bound — the ONE freshness check the replay path keeps
 * (isWithinFutureSkew); the MAX_ENVELOPE_AGE_MS age window is BYPASSED, the
 * whole point of gossip — and the connection's BoundedSeenIds dedup:
 * batched ids are marked seen on receipt, so a replay flood collapses AND a
 * later LIVE resend of the same id dedups through shouldProcess. A rejected
 * envelope consumes no dedup id and triggers zero side effects. Survivors
 * go to the onRecovered seam only — no store append, no unread, no mention,
 * no receipt, no typing (✓✓ means LIVE delivery); a fully-deduped batch
 * calls no listener at all.
 */
function handleHistBatch(connection: RoomInternals, data: unknown, peerId: string): void {
  if (isMuted(connection, peerId)) return
  const batch = parseHistBatch(data)
  if (batch === null) return
  if (
    !consumeRollingBudget(connection.histTimes, peerId, HISTORY_RATE_CAP, HISTORY_RATE_WINDOW_MS)
  ) {
    return
  }
  const recovered: Envelope[] = []
  for (const envelope of batch) {
    if (!isWithinFutureSkew(envelope.ts)) continue
    if (!markSeen(connection.seenIds, envelope.id)) continue
    recovered.push(envelope)
  }
  if (recovered.length === 0) return
  for (const listener of recoveredListeners) {
    listener(connection.roomId, recovered)
  }
}

// ---------------------------------------------------------------------------
// Shared drawing board (issue #300, spec §12.7) — the engine wiring
// ---------------------------------------------------------------------------

/**
 * Issue #300 — the board engine's room-side half. The pure half (the stroke
 * data model, the strict validators, the stroke-log reducer, the batch
 * packer) lives in `lib/p2p/board.ts`; this section registers the five §7.1
 * actions' receive paths and exposes the seams the board UI (task 4) reads.
 * The file-transfer mold applies whole: the boards are ENGINE state (each
 * connection's `board` field, the `transferRecords` precedent) — never in
 * `AppState` (R1/R2: no feed row, no unread, no receipt, no notification,
 * no persistence; the board never touches the message pipeline, R5).
 *
 * Receive path of every action (the cosmetic-class gate order, §9.5): the
 * shim's local-mute gate (issue #95 — a muted sender's board traffic is
 * content and drops BEFORE any parsing, the same door as chat/dm/file),
 * then the pure board-module validator (`parseStroke`/`parseDrawBatch`/
 * `parseDrawUndo`/`isDrawControlPayload` — any violation drops the WHOLE
 * payload silently, §7.3), then the per-peer rolling rate cap (before the
 * reducer, so even a replay storm cannot churn the board), and only then
 * the reducer fold (`applyDrawOp` — dedup, upsert-by-id, FIFO eviction and
 * the author-scoped undo/clear all live there, keyed on the SENDER's
 * transport peer id, R4). Zero arrival side effects beyond the board
 * itself: no receipt answers a draw (there is no ACK concept — the upsert
 * stream is its own delivery), nothing notifies, nothing persists.
 *
 * Catch-up (the `hist-req`/`hist` mold, issue #102): a peer's FIRST board
 * open broadcasts one `draw-req {}` per room per minute (parked while the
 * room is still hunting, flushed on the first peer join); every peer
 * HOLDING strokes answers with `draw-log` batches cut by `takeLogBatches`
 * (≤ 24 strokes and ≤ 48 KiB measured per batch, ≤ 6 batches, the NEWEST
 * slice, oldest→newest so eraser ordering replays coherently). Answer
 * strokes carry no author on the wire, so they re-key to the ANSWERER at
 * arrival — the documented §9.5 residual — and the board's bounded
 * seen-set dedups late answers, replays and live resends.
 */

/** One board-state change notification for `roomId` — the new state object.
 * (Defined in `lib/p2p/board.ts` — the pure module every engine subscribes
 * through — and re-exported here for the room seam's public API.) */
export type { BoardChangeListener }

/**
 * Per-room board-change subscriptions (the fileTransfer listener-set mold,
 * keyed by room since the UI subscribes per conversation). Memory-only UI
 * wiring: entries die at unsubscribe, on room teardown (the dead
 * conversation's entry is dropped) and in resetManagerForTests.
 */
const boardChangeListeners = new Map<string, Set<BoardChangeListener>>()

/**
 * Issue #300 — subscribes to one conversation's board changes; returns the
 * unsubscribe function. Fires on every EFFECTIVE op (remote or local — the
 * local sends fold through the same reducer, so the UI renders its own
 * strokes from the same state), never on a no-op (an exact replay, a forged
 * undo, a clear with none of the sender's strokes): the callback receives
 * the new `BoardState` and can compare references to skip re-renders.
 */
export function onBoardChange(roomId: string, listener: BoardChangeListener): () => void {
  let listeners = boardChangeListeners.get(roomId)
  if (listeners === undefined) {
    listeners = new Set<BoardChangeListener>()
    boardChangeListeners.set(roomId, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) boardChangeListeners.delete(roomId)
  }
}

function notifyBoardChange(roomId: string, state: BoardState): void {
  const listeners = boardChangeListeners.get(roomId)
  if (listeners === undefined) return
  for (const listener of listeners) {
    listener(state)
  }
}

/**
 * Issue #300 — the conversation's board as PLAIN state for the UI (R1: the
 * canvas reads this snapshot, never the transport). Null when no effective
 * op has ever landed (the lazy board does not exist yet); otherwise the
 * current `BoardState` — arrival-ordered strokes, per-author seq marks, the
 * dedup window. Read-only by convention: mutate nothing, re-render through
 * `onBoardChange`.
 */
export function getBoardSnapshot(roomId: string): BoardState | null {
  return connections.get(roomId)?.board ?? null
}

/**
 * Folds one validated op into the connection's board under `authorPeerId`
 * (the sender's transport peer id — the R4 author key) and notifies the
 * subscribers on an effective op. The board materializes lazily: a no-op
 * (a replay, a forged undo) on a virgin board stores nothing.
 */
function applyBoardOp(connection: RoomInternals, op: DrawOp, authorPeerId: string): void {
  const { emptyBoard, applyDrawOp } = requireFeatureEngines().board
  const before = connection.board ?? emptyBoard()
  const next = applyDrawOp(before, op, authorPeerId)
  if (next === before) return
  connection.board = next
  notifyBoardChange(connection.roomId, next)
}

/**
 * Issue #300 — receive path of one `draw {stroke}` upsert. Gate order: the
 * shim's mute gate, then `parseStroke` (the single validation gate — every
 * cap and the 4 KiB encoded-size bound; violations drop whole) over the
 * payload's UNWRAPPED `stroke` field, then the per-peer DRAW_RATE_CAP budget
 * (600/min — the live-upsert headroom; the cap sits BEFORE the reducer so a
 * flood cannot churn the dedup window), then the fold. Silent throughout.
 */
function handleDrawStroke(connection: RoomInternals, data: unknown, peerId: string): void {
  const { parseStroke, DRAW_RATE_CAP, DRAW_RATE_WINDOW_MS } = requireFeatureEngines().board
  // Issue #300 (task 3) — the DM marker routes to the sender's room-swarm DM
  // board (below the shared mute gate, which the shim already applied: the
  // room mute covers DM board traffic too — it is the same swarm, same peer).
  if (isDmBoardPayload(data)) {
    handleDmDrawStroke(connection, data, peerId)
    return
  }
  const stroke = parseStroke((data as { stroke?: unknown } | null)?.stroke)
  if (stroke === null) return
  if (!consumeRollingBudget(connection.drawTimes, peerId, DRAW_RATE_CAP, DRAW_RATE_WINDOW_MS)) {
    return
  }
  applyBoardOp(connection, { kind: 'draw', stroke }, peerId)
}

/**
 * Issue #300 — receive path of one `draw-req {}` catch-up ask. Gate order:
 * the shim's mute gate, then `isDrawControlPayload` (a `{}` payload; junk
 * drops), then the per-peer 1/min cap (the `hist-req` mold — one ask per
 * rolling minute per peer). What survives is answered DIRECTLY — the board
 * has no consent layer (nothing sensitive to share; the mute gate is the
 * whole policy): a peer holding strokes replies with at most
 * DRAW_LOG_MAX_BATCHES `draw-log` batches, BROADCAST (the `hist` shape —
 * every peer receives them and the seen-set dedups the replays; a peer who
 * never opened the board still converges). A peer holding no strokes
 * answers nothing.
 */
function handleDrawRequest(connection: RoomInternals, data: unknown, peerId: string): void {
  const { isDrawControlPayload, DRAW_REQ_RATE_CAP, DRAW_REQ_RATE_WINDOW_MS, takeLogBatches } = requireFeatureEngines().board
  if (isDmBoardPayload(data)) {
    handleDmDrawRequest(connection, data, peerId)
    return
  }
  if (!isDrawControlPayload(data)) return
  if (!consumeRollingBudget(connection.drawReqTimes, peerId, DRAW_REQ_RATE_CAP, DRAW_REQ_RATE_WINDOW_MS)) {
    return
  }
  const board = connection.board
  if (board === null || board.strokes.length === 0) return
  for (const batch of takeLogBatches(board)) {
    safeSend(connection.actions['draw-log'], { batch } satisfies DrawLogPayload)
  }
}

/**
 * Issue #300 — receive path of one `draw-log {batch}` answer. Gate order:
 * the shim's mute gate, then `parseDrawBatch` (the full per-stroke contract
 * on every member — ONE violation drops the WHOLE batch: a half-valid
 * batch cannot apply a fraction of what the sender claimed), then the
 * per-peer DRAW_LOG_RATE_CAP budget (6 batches/min — the `hist` figure),
 * then the fold, where each stroke dedups through the board's seen-set and
 * re-keys to the ANSWERER (the §9.5 residual documented in §12.7).
 */
function handleDrawLog(connection: RoomInternals, data: unknown, peerId: string): void {
  const { parseDrawBatch, DRAW_LOG_RATE_CAP, DRAW_LOG_RATE_WINDOW_MS } = requireFeatureEngines().board
  if (isDmBoardPayload(data)) {
    handleDmDrawLog(connection, data, peerId)
    return
  }
  const batch = parseDrawBatch(data)
  if (batch === null) return
  if (!consumeRollingBudget(connection.drawLogTimes, peerId, DRAW_LOG_RATE_CAP, DRAW_LOG_RATE_WINDOW_MS)) {
    return
  }
  applyBoardOp(connection, { kind: 'draw-log', batch }, peerId)
}

/**
 * Issue #300 — receive path of one `draw-undo {ids}`. Gate order: the
 * shim's mute gate, then `parseDrawUndo` (1..20 well-formed ids, dedup'd),
 * then the per-peer 30/min cap (the react figure), then the fold — which
 * drops ONLY the sender's own matching strokes (R4: a forged undo of
 * another peer's stroke is a no-op).
 */
function handleDrawUndoOp(connection: RoomInternals, data: unknown, peerId: string): void {
  const { parseDrawUndo, DRAW_UNDO_RATE_CAP, DRAW_UNDO_RATE_WINDOW_MS } = requireFeatureEngines().board
  if (isDmBoardPayload(data)) {
    handleDmDrawUndoOp(connection, data, peerId)
    return
  }
  const ids = parseDrawUndo(data)
  if (ids === null) return
  if (
    !consumeRollingBudget(
      connection.drawUndoTimes,
      peerId,
      DRAW_UNDO_RATE_CAP,
      DRAW_UNDO_RATE_WINDOW_MS,
    )
  ) {
    return
  }
  applyBoardOp(connection, { kind: 'draw-undo', ids }, peerId)
}

/**
 * Issue #300 — receive path of one `draw-clear {}`. Gate order: the shim's
 * mute gate, then `isDrawControlPayload`, then the per-peer 30/min cap,
 * then the fold — which clears ONLY the sender's own strokes (R4: nobody's
 * clear ever touches other people's work).
 */
function handleDrawClearOp(connection: RoomInternals, data: unknown, peerId: string): void {
  const { isDrawControlPayload, DRAW_CLEAR_RATE_CAP, DRAW_CLEAR_RATE_WINDOW_MS } = requireFeatureEngines().board
  if (isDmBoardPayload(data)) {
    handleDmDrawClearOp(connection, data, peerId)
    return
  }
  if (!isDrawControlPayload(data)) return
  if (
    !consumeRollingBudget(
      connection.drawClearTimes,
      peerId,
      DRAW_CLEAR_RATE_CAP,
      DRAW_CLEAR_RATE_WINDOW_MS,
    )
  ) {
    return
  }
  applyBoardOp(connection, { kind: 'draw-clear' }, peerId)
}

/**
 * Issue #300 — the UI's send seam for a LOCAL board op (R1: the canvas
 * never touches the transport). The op folds into the local board under
 * THIS page's transport peer id (the same reducer, same dedup/evict/author
 * rules) and is broadcast on the matching §7.1 action. `draw-req`/`draw-log`
 * are protocol-internal (never a local op) and refuse; the stroke/ids are
 * re-validated through the SAME pure parsers as the receive path — one
 * validation gate both directions — so an invalid local op is dropped
 * silently (false). Applies locally even while the room is still hunting
 * for peers (memory-only board, best-effort wire); false for an unknown
 * room or an invalid op. Never throws.
 */
export function sendDrawOp(roomId: string, op: DrawOp): boolean {
  const connection = connections.get(roomId)
  if (connection === undefined) return false
  const { parseStroke } = requireFeatureEngines().board
  switch (op.kind) {
    case 'draw': {
      const stroke = parseStroke(op.stroke)
      if (stroke === null) return false
      applyBoardOp(connection, { kind: 'draw', stroke }, connection.selfPeerId)
      safeSend(connection.actions.draw, { stroke } satisfies DrawStrokePayload)
      return true
    }
    case 'draw-undo':
      return sendDrawUndo(roomId, op.ids)
    case 'draw-clear':
      return sendDrawClear(roomId)
    case 'draw-req':
    case 'draw-log':
      return false
  }
}

/**
 * Issue #300 — the UI's undo seam (R1/R4): removes the LOCAL user's own
 * strokes by id (the reducer re-keys them to this page's transport peer id)
 * and broadcasts `draw-undo {ids}` — every peer applies the same
 * author-scoped rule, so only this user's strokes vanish anywhere. The ids
 * pass `parseDrawUndo` (1..20 well-formed ids, the same gate as the wire);
 * false for an unknown room or invalid ids, true when applied. The local
 * fold fires `onBoardChange` like any effective op.
 */
export function sendDrawUndo(roomId: string, ids: string[]): boolean {
  const connection = connections.get(roomId)
  if (connection === undefined) return false
  const { parseDrawUndo } = requireFeatureEngines().board
  const validated = parseDrawUndo({ ids })
  if (validated === null) return false
  applyBoardOp(connection, { kind: 'draw-undo', ids: validated }, connection.selfPeerId)
  safeSend(connection.actions['draw-undo'], { ids: validated } satisfies DrawUndoPayload)
  return true
}

/**
 * Issue #300 — the UI's clear seam (R1/R4): removes ALL the LOCAL user's
 * own strokes from the board and broadcasts `draw-clear {}` — author-scoped
 * everywhere, so other members' work is untouched on every peer. True when
 * applied (even when the board held none of this user's strokes — the wire
 * still tells the others), false for an unknown room.
 */
export function sendDrawClear(roomId: string): boolean {
  const connection = connections.get(roomId)
  if (connection === undefined) return false
  applyBoardOp(connection, { kind: 'draw-clear' }, connection.selfPeerId)
  safeSend(connection.actions['draw-clear'], {} satisfies DrawEmptyPayload)
  return true
}

/**
 * Issue #300 — the catch-up ask the board UI fires on a conversation's
 * FIRST board open per session: broadcasts one `draw-req {}` so every peer
 * holding strokes answers with `draw-log` batches (the `hist-req` mold).
 * The HISTORY_ASK_RATE_CAP discipline verbatim: a per-room politeness
 * budget of one ask per rolling minute (the asker's and the receivers' caps
 * are the same DRAW_REQ_RATE_CAP figure), consumed when the ask is ACCEPTED
 * (sent or parked) — a tap while the room is still hunting for peers parks
 * the ask and leaves with the first peer join; a rejected ask (unknown
 * room, exhausted budget) consumes nothing. The board being empty is NOT a
 * refusal: asking is how it stops being empty. Returns whether the ask was
 * accepted. Never throws.
 */
export function requestBoardSync(roomId: string): boolean {
  const connection = connections.get(roomId)
  if (connection === undefined) return false
  const { DRAW_REQ_RATE_CAP, DRAW_REQ_RATE_WINDOW_MS } = requireFeatureEngines().board
  if (
    !consumeRollingBudget(
      connection.boardAskTimes,
      connection.selfPeerId,
      DRAW_REQ_RATE_CAP,
      DRAW_REQ_RATE_WINDOW_MS,
    )
  ) {
    return false
  }
  if (connection.status === 'connected') {
    safeSend(connection.actions['draw-req'], {} satisfies DrawEmptyPayload)
  } else {
    connection.pendingDrawReq = true
  }
  return true
}

// ---------------------------------------------------------------------------
// Shared drawing board — the ROOM-SWARM DM half (issue #300, task 3)
// ---------------------------------------------------------------------------

/**
 * Issue #300 (task 3, spec §12.7) — the board engine's room-swarm DM half. A
 * room-backed DM rides the SAME swarm as its shared room (the `dm`/`receipt`
 * directed `target` pattern), so its board ops ride the SAME five §7.1
 * actions, DIRECTED at the peer and marked `dm: true` (the `typing` action's
 * `{on, dm: true}` mold — the marker is the only way a receiver can tell a
 * DM op from a room op, because Trystero delivers directed and broadcast
 * messages identically). A DM op NEVER reaches the room board or any other
 * peer: the target send delivers it to the recipient alone, and the marker
 * routes the fold to the sender's DM board.
 *
 * The boards live MODULE-side, keyed by the DM peer id (the store's `dms`
 * key — the `unackedDms` mold): a DM conversation survives shared-room
 * churn (it rides whichever room holds the peer through
 * `findSharedConnection`), so its board must too. Every board is the same
 * pure reducer's state (`lib/p2p/board.ts` — no duplicated logic), lazily
 * materialized on the first effective op. The board key scheme the UI
 * (task 4) composes: `room:<roomId>` (the room engine above), `dm:<peerId>`
 * (HERE), `dm:<fp>` with `global: true` (the signal swarm's engine in
 * signalChannel.ts) and `manual:<fp>` (manualDmManager.ts).
 *
 * Gates (the cosmetic-class order, §9.5): the shim's mute gate already
 * applied before the marker routing (the room mute covers DM board traffic
 * — same swarm, same peer), then the SAME pure validators, then the SAME
 * per-peer rolling budgets as the room ops (the connection's `drawTimes` et
 * al. — one peer, one budget per action, room and DM traffic combined), and
 * only then the fold under the SENDER's transport peer id (R4). Catch-up:
 * a directed `draw-req {dm: true}` is answered from the holder's board FOR
 * THE ASKER with directed `{batch, dm: true}` sends (never broadcast — a
 * DM answer must not paint anyone else's boards).
 */

/** Per-peer DM boards, keyed by the DM conversation's peer id (lazily set). */
const dmBoards = new Map<string, BoardState | null>()

/** Per-peer DM board-change subscriptions (the room map's mold, keyed by peer). */
const dmBoardChangeListeners = new Map<string, Set<BoardChangeListener>>()

/** This tab's own DM catch-up ask budget, per peer (1/min, the room mold). */
const dmBoardAskTimes = new Map<string, number[]>()

/** Subscribes to one DM conversation's board changes (the room seam's mold). */
export function onDmBoardChange(peerId: string, listener: BoardChangeListener): () => void {
  let listeners = dmBoardChangeListeners.get(peerId)
  if (listeners === undefined) {
    listeners = new Set<BoardChangeListener>()
    dmBoardChangeListeners.set(peerId, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) dmBoardChangeListeners.delete(peerId)
  }
}

function notifyDmBoardChange(peerId: string, state: BoardState): void {
  const listeners = dmBoardChangeListeners.get(peerId)
  if (listeners === undefined) return
  for (const listener of listeners) {
    listener(state)
  }
}

/**
 * The DM conversation's board as plain state for the UI — null before the
 * first effective op, exactly like the room seam. Read-only by convention.
 */
export function getDmBoardSnapshot(peerId: string): BoardState | null {
  return dmBoards.get(peerId) ?? null
}

/**
 * Folds one validated op into the peer's DM board under `authorPeerId` and
 * notifies the subscribers on an effective op (the room `applyBoardOp` mold,
 * module-keyed).
 */
function applyDmBoardOp(peerId: string, op: DrawOp, authorPeerId: string): void {
  const { emptyBoard, applyDrawOp } = requireFeatureEngines().board
  const before = dmBoards.get(peerId) ?? emptyBoard()
  const next = applyDrawOp(before, op, authorPeerId)
  if (next === before) return
  dmBoards.set(peerId, next)
  notifyDmBoardChange(peerId, next)
}

/**
 * Receive path of one directed `draw {stroke, dm: true}` — the room
 * handler's gates over the SENDER's DM board. The sender's transport peer id
 * is both the cap key (the connection's shared `drawTimes` budget — one
 * peer, one budget) and the R4 author key.
 */
function handleDmDrawStroke(connection: RoomInternals, data: unknown, peerId: string): void {
  const { parseStroke, DRAW_RATE_CAP, DRAW_RATE_WINDOW_MS } = requireFeatureEngines().board
  const stroke = parseStroke((data as { stroke?: unknown } | null)?.stroke)
  if (stroke === null) return
  if (!consumeRollingBudget(connection.drawTimes, peerId, DRAW_RATE_CAP, DRAW_RATE_WINDOW_MS)) {
    return
  }
  applyDmBoardOp(peerId, { kind: 'draw', stroke }, peerId)
}

/**
 * Receive path of one directed `draw-req {dm: true}`: answered from THIS
 * side's DM board FOR THE ASKER (keyed by the asker's peer id), DIRECTED
 * back at the asker — never broadcast (a DM answer must not paint the other
 * peers' DM boards for us). The `isDrawControlPayload` gate accepts
 * `{dm: true}` by the unknown-fields-ignored convention; the receiver cap
 * rides the connection's shared `drawReqTimes` budget.
 */
function handleDmDrawRequest(connection: RoomInternals, data: unknown, peerId: string): void {
  const { isDrawControlPayload, DRAW_REQ_RATE_CAP, DRAW_REQ_RATE_WINDOW_MS, takeLogBatches } = requireFeatureEngines().board
  if (!isDrawControlPayload(data)) return
  if (!consumeRollingBudget(connection.drawReqTimes, peerId, DRAW_REQ_RATE_CAP, DRAW_REQ_RATE_WINDOW_MS)) {
    return
  }
  const board = dmBoards.get(peerId)
  if (board === null || board === undefined || board.strokes.length === 0) return
  for (const batch of takeLogBatches(board)) {
    safeSend(connection.actions['draw-log'], { batch, dm: true } satisfies DrawLogPayload, {
      target: peerId,
    })
  }
}

/** Receive path of one directed `draw-log {batch, dm: true}` catch-up answer. */
function handleDmDrawLog(connection: RoomInternals, data: unknown, peerId: string): void {
  const { parseDrawBatch, DRAW_LOG_RATE_CAP, DRAW_LOG_RATE_WINDOW_MS } = requireFeatureEngines().board
  const batch = parseDrawBatch(data)
  if (batch === null) return
  if (!consumeRollingBudget(connection.drawLogTimes, peerId, DRAW_LOG_RATE_CAP, DRAW_LOG_RATE_WINDOW_MS)) {
    return
  }
  applyDmBoardOp(peerId, { kind: 'draw-log', batch }, peerId)
}

/** Receive path of one directed `draw-undo {ids, dm: true}` (author-scoped, R4). */
function handleDmDrawUndoOp(connection: RoomInternals, data: unknown, peerId: string): void {
  const { parseDrawUndo, DRAW_UNDO_RATE_CAP, DRAW_UNDO_RATE_WINDOW_MS } = requireFeatureEngines().board
  const ids = parseDrawUndo(data)
  if (ids === null) return
  if (
    !consumeRollingBudget(
      connection.drawUndoTimes,
      peerId,
      DRAW_UNDO_RATE_CAP,
      DRAW_UNDO_RATE_WINDOW_MS,
    )
  ) {
    return
  }
  applyDmBoardOp(peerId, { kind: 'draw-undo', ids }, peerId)
}

/** Receive path of one directed `draw-clear {dm: true}` (author-scoped, R4). */
function handleDmDrawClearOp(connection: RoomInternals, data: unknown, peerId: string): void {
  const { isDrawControlPayload, DRAW_CLEAR_RATE_CAP, DRAW_CLEAR_RATE_WINDOW_MS } = requireFeatureEngines().board
  if (!isDrawControlPayload(data)) return
  if (
    !consumeRollingBudget(
      connection.drawClearTimes,
      peerId,
      DRAW_CLEAR_RATE_CAP,
      DRAW_CLEAR_RATE_WINDOW_MS,
    )
  ) {
    return
  }
  applyDmBoardOp(peerId, { kind: 'draw-clear' }, peerId)
}

/**
 * The DM conversation guard of every DM board send seam: the channel must
 * exist and be ROOM-backed (a `global: true` channel rides the signal
 * swarm's engine — its seams live in signalChannel.ts). Returns the shared
 * connection carrying the peer, or null when the guard fails.
 */
function dmBoardConnection(peerId: string): RoomInternals | null {
  const channel = appHost.dms[peerId]
  if (channel === undefined || channel.global === true) return null
  return findSharedConnection(peerId)
}

/**
 * Issue #300 (task 3) — the DM board's send seam for a LOCAL op (R1: the
 * canvas never touches the transport). Mirrors the room `sendDrawOp`: the
 * validated op folds into the peer's DM board under THIS page's transport
 * peer id and goes out DIRECTED at the peer (`target` + the `dm: true`
 * marker) — the room board and the other peers never see it. The local fold
 * applies even while the peer is unreachable (draw alone locally, R6 — the
 * strokes reach the peer at its next catch-up ask, answered from this
 * board); the wire send is best-effort and skips silently then.
 * `draw-req`/`draw-log` are protocol-internal and refuse. False for a
 * non-room-backed channel, an unknown endpoint identity or an invalid op.
 * Never throws.
 */
export function sendDmDrawOp(peerId: string, op: DrawOp): boolean {
  const connection = dmBoardConnection(peerId)
  const author = connection?.selfPeerId ?? getSelfPeerId()
  if (author === '') return false
  const { parseStroke } = requireFeatureEngines().board
  switch (op.kind) {
    case 'draw': {
      const stroke = parseStroke(op.stroke)
      if (stroke === null) return false
      applyDmBoardOp(peerId, { kind: 'draw', stroke }, author)
      if (connection !== null) {
        safeSend(connection.actions.draw, { stroke, dm: true } satisfies DrawStrokePayload, {
          target: peerId,
        })
      }
      return true
    }
    case 'draw-undo':
      return sendDmDrawUndo(peerId, op.ids)
    case 'draw-clear':
      return sendDmDrawClear(peerId)
    case 'draw-req':
    case 'draw-log':
      return false
  }
}

/**
 * Issue #300 (task 3) — the DM board's undo seam (R1/R4): drops the LOCAL
 * user's own strokes from the peer's DM board and sends `draw-undo` DIRECTED
 * at the peer (marker + target) — only the recipient applies it, keyed on
 * this page's transport peer id, so only this user's strokes vanish there.
 */
export function sendDmDrawUndo(peerId: string, ids: string[]): boolean {
  const connection = dmBoardConnection(peerId)
  const author = connection?.selfPeerId ?? getSelfPeerId()
  if (author === '') return false
  const { parseDrawUndo } = requireFeatureEngines().board
  const validated = parseDrawUndo({ ids })
  if (validated === null) return false
  applyDmBoardOp(peerId, { kind: 'draw-undo', ids: validated }, author)
  if (connection !== null) {
    safeSend(connection.actions['draw-undo'], { ids: validated, dm: true } satisfies DrawUndoPayload, {
      target: peerId,
    })
  }
  return true
}

/**
 * Issue #300 (task 3) — the DM board's clear seam (R1/R4): wipes the LOCAL
 * user's own strokes from the peer's DM board and sends `draw-clear` DIRECTED
 * at the peer — author-scoped everywhere, the recipient's own view of this
 * user's work goes, nobody else's.
 */
export function sendDmDrawClear(peerId: string): boolean {
  const connection = dmBoardConnection(peerId)
  const author = connection?.selfPeerId ?? getSelfPeerId()
  if (author === '') return false
  applyDmBoardOp(peerId, { kind: 'draw-clear' }, author)
  if (connection !== null) {
    safeSend(connection.actions['draw-clear'], { dm: true } satisfies DrawEmptyPayload, {
      target: peerId,
    })
  }
  return true
}

/**
 * Issue #300 (task 3) — the DM board's catch-up ask (the room
 * `requestBoardSync` mold): one `draw-req {dm: true}` DIRECTED at the peer
 * so it answers from its board FOR US with directed `draw-log` batches. The
 * same politeness budget (one ask per DM per rolling minute, the
 * DRAW_REQ_RATE_CAP figure both sides agree on), consumed when the ask is
 * ACCEPTED; refused without consuming for a non-room-backed channel or a
 * peer sharing no live room (a DM board has no hunting state to park an ask
 * in — the conversation itself is simply unavailable). Returns whether the
 * ask was accepted. Never throws.
 */
export function requestDmBoardSync(peerId: string): boolean {
  const connection = dmBoardConnection(peerId)
  if (connection === null) return false
  const { DRAW_REQ_RATE_CAP, DRAW_REQ_RATE_WINDOW_MS } = requireFeatureEngines().board
  if (
    !consumeRollingBudget(dmBoardAskTimes, peerId, DRAW_REQ_RATE_CAP, DRAW_REQ_RATE_WINDOW_MS)
  ) {
    return false
  }
  safeSend(connection.actions['draw-req'], { dm: true } satisfies DrawEmptyPayload, {
    target: peerId,
  })
  return true
}

/**
 * Local-only feed line (RF-06): never sent over the wire, no dedup needed.
 * Issue #431 — the line travels as a STRUCTURED code (`CoreLocalizedText`)
 * plus the prebuilt system row: the HOST renders the copy (its sink fills
 * the row's `text` from the code before applying it), so the engine never
 * resolves locale strings.
 */
function appendSystemMessage(roomId: string, line: CoreLocalizedText): void {
  emitCoreEvent({
    type: 'system:line',
    roomId,
    line,
    message: {
      id: crypto.randomUUID(),
      roomId,
      authorId: 'system',
      authorNick: '',
      text: line.code,
      ts: Date.now(),
      encrypted: false,
      status: 'delivered',
      kind: 'system',
    },
  })
}

/**
 * The `manual:` store-key prefix manualDmManager keys its `manualDms` slice
 * (and its TOFU pins) with. The room path never imports that module (it
 * imports THIS one), so the literal is restated here.
 */
const MANUAL_DM_KEY_PREFIX = 'manual:'

/**
 * Issue #405 (task 2) — the SESSION contact set the `contacts` DM policy
 * gates with: a transport peerId counts as a contact when ANY of
 *
 *   a. an already-open DM channel with them exists in the store (any
 *      backing): the room-backed slice keyed by the transport peerId
 *      (`dms[peerId]` — replies inside conversations I opened always flow,
 *      whether the channel exists because they wrote first under 'everyone'
 *      or because I opened it myself), the signal-swarm slice keyed by
 *      their keys-derived canonical fingerprint (`dms[<fp>]`, the `global`
 *      channels), or the manual slice (`manualDms['manual:<fp>']` —
 *      inherently consented, the SDP blobs were exchanged out-of-band);
 *   b. their keys-derived fingerprint carries the out-of-band TOFU ✓
 *      verification mark (audit G2) under ANY key the app pins that
 *      identity under: the room transport peerId (the room `keys` handler's
 *      pin), the canonical fingerprint (the signal swarm's pin) or the
 *      `manual:` key (the manual flow's pin). `gritos:tofu` is the only
 *      persisted slice consulted, so a verified peer keeps passing across
 *      reloads;
 *   c. they were knock-accepted this session (#105 consent). The accept
 *      flow records consent by opening the signal-backed channel —
 *      `openSignalChannel` → `ensureGlobalDmChannel` → `dms[<fp>]` on both
 *      sides — so there is no separate accepted-knock set to read: branch
 *      (c) IS the signal branch of (a).
 *
 * Identity discipline (the whole gate hangs on this): the sender is
 * matched by its TRANSPORT peerId — the DTLS-authenticated endpoint id
 * this receive path keys everything on — plus the KEYS-DERIVED identity
 * fingerprint from the connection's `peerKeyFps` (the same crypto-trusted
 * value the mute gate and the peer list render; still in DISPLAY form, so
 * the fp-keyed slices compare against its canonical form). The envelope's
 * `from`/`nick` are never consulted: a sealed DM claiming another peer's
 * name must not buy the contact status of the peer it names.
 *
 * Session scope (D2 ephemerality, the documented limitation): the channels
 * and the knock consent are memory-only and die on reload; only (b)'s
 * verified marks persist. After a reload the gate blocks first messages
 * again until a channel is re-established (or a knock re-accepted) — no
 * new persistence is added here.
 */
function isSessionContact(connection: RoomInternals, peerId: string): boolean {
  const state = appHost
  // (a) the room-backed channel, keyed by the transport peerId (channels
  // open by peerId on this path).
  if (state.dms[peerId] !== undefined) return true
  const fingerprint = connection.peerKeyFps.get(peerId)
  // Without the announced identity key there is no fingerprint to match the
  // fp-keyed slices with (and nothing decryptable either — the receive path
  // discards the envelope right after the gates anyway).
  if (fingerprint === undefined) return false
  const canonical = canonicalFingerprint(fingerprint)
  // (a) signal-swarm channels / (c) knock-accepted channels, keyed by the
  // canonical fingerprint; (a) manual channels under the `manual:` key.
  if (state.dms[canonical] !== undefined) return true
  if (state.manualDms[`${MANUAL_DM_KEY_PREFIX}${canonical}`] !== undefined) return true
  // (b) the TOFU verified mark under any of the app's pin keys for this
  // identity (the pin must exist for the mark to; `isTofuVerified` reads
  // exactly one flat record).
  return (
    isTofuVerified(peerId) ||
    isTofuVerified(canonical) ||
    isTofuVerified(`${MANUAL_DM_KEY_PREFIX}${canonical}`)
  )
}

/**
 * Issue #405 (task 3) — the SENDER-side sibling of `isSessionContact`, the
 * composer's cold-target read: does THIS session show evidence that the
 * contacts-only peer `peerId` accepts me? Pure over the passed store slices
 * so a component can call it during render from its own reactive
 * subscriptions (no getState() staleness, no re-render missed). Shared
 * vocabulary with the receiver gate (the same slices, the same canonical
 * fingerprint, the same `manual:` key), with two DELIBERATE narrowings that
 * fall out of the sender's asymmetry — the question is not "is this peer MY
 * contact" but "would THEIR gate pass ME", and only locally-visible facts
 * that imply a channel exists on THEIR side count:
 *
 * - The fp-keyed slices stay the same two-way evidence: a signal-swarm
 *   channel under the canonical fingerprint (`dms[<fp>]`) materializes on
 *   BOTH sides (the knock-accept flow — the task-2 branch (c) — and the
 *   signal receive path, whose sends materialize the sender's side), and a
 *   manual channel (`manualDms['manual:<fp>']`) is mutual out-of-band SDP by
 *   construction.
 * - The room-backed branch (`dms[<transport peerId>]`) needs MORE than
 *   existence: opening the DM view MATERIALIZES the channel locally
 *   (`openDmChannel` → `syncDmTofuState` → `ensureDmChannel`, RF-04's
 *   open/send/receive creation rule) without touching the target's store —
 *   counting it would let the very act of typing into a cold view defeat the
 *   block. The honest local evidence is a message the PEER authored landing
 *   in the channel: their send path materialized their side before their
 *   envelope ever reached me, so their gate passes my replies.
 * - The TOFU branch drops out entirely: a verified mark is a ONE-SIDED act
 *   (my ✓ on their fingerprint says nothing about their gate; their ✓ on
 *   mine is invisible to me), so it can neither justify nor refute the
 *   block. The honest ways out are the ones the composer's notice names:
 *   their knock consent, an out-of-band verified exchange (which creates a
 *   manual channel), or a room conversation they reply in.
 *
 * The residue is the conservative direction the block wants: every "yes"
 * implies their-side consent, so the block never fires on a send that would
 * have been accepted; the unavoidable false blocks (they silently opened my
 * DM view, or verified me out-of-band, and never wrote) fail toward NOT
 * sending — the exact spare-both-sides outcome the issue asks for.
 */
export function isDmGateSessionContact(
  peerId: string,
  canonicalFp: string | null,
  dms: Record<string, DmChannel>,
  manualDms: Record<string, DmChannel>,
): boolean {
  // The fp-keyed channels: existence alone is two-sided evidence (see above).
  if (canonicalFp !== null) {
    if (dms[canonicalFp] !== undefined) return true
    if (manualDms[`${MANUAL_DM_KEY_PREFIX}${canonicalFp}`] !== undefined) return true
  }
  // The room-backed channel: peer-authored message evidence, never the mere
  // existence my own open action may have created.
  const channel = dms[peerId]
  return (
    channel !== undefined &&
    channel.messages.some((message) => message.kind === 'user' && message.authorId !== 'self')
  )
}

function handleDmEnvelope(connection: RoomInternals, data: unknown, transportPeerId: string): void {
  // Issue #95 — a muted sender is ignored before ANY work: no parse, no
  // dedup slot, no channel reconciliation, no decrypt (§7.3 silence).
  if (isMuted(connection, transportPeerId)) return
  // Issue #405 (task 2) — the contacts-only acceptance gate, the mute
  // gate's sibling at the same seam: with the 'contacts' policy a COLD
  // room-backed DM from a non-contact is dropped whole and silently — no
  // parse, no dedup slot, strictly before any channel materialization (a
  // dropped stranger must never create a `dms` entry; §7.3 silence,
  // mirroring the mute gate — the sender's honest signal is #298's "not
  // confirmed" marker). ROOM-BACKED ONLY by construction: this function is
  // reached from the room swarm's `dm` action alone — the signal-swarm and
  // manual receive paths never enter here and stay untouched (consented by
  // construction: knock consent and out-of-band SDP). The 'everyone'
  // default takes the first branch and is a byte-identical no-op.
  if (
    settingsHost.settings.dmPolicy === 'contacts' &&
    !isSessionContact(connection, transportPeerId)
  ) {
    return
  }
  const envelope = parseEnvelope(data)
  // Issue #138 (spec §9.2) — the parser only lets v3 dms through: a v1/v2
  // dm (old build) dies here, the accepted mixed-version degradation.
  if (envelope === null || envelope.kind !== 'dm') return
  if (filterDmForSelf(envelope, connection.selfPeerId) === null) return
  // Issue #19 — dedup against the session-wide set, not the connection's:
  // replays through other rooms or fresh connections must still be dropped.
  if (!shouldProcess(envelope, seenDmIds)) return
  // Issue #96 — same no-resurrection guard as the room chat path: an
  // already-expired DM envelope never re-enters its channel.
  if (expiredMessageIds.has(envelope.id)) return
  if (!envelope.enc || envelope.iv === null) return

  const identity = sessionIdentity
  const peerRawKey = connection.peerKeys.get(transportPeerId)
  // §9.2 — the sender's identity raw public key must be known (TOFU/salt
  // anchor); otherwise the payload is undecryptable and is discarded
  // silently (§7.3).
  if (identity === null || peerRawKey === undefined) return

  // Issue #93/#138 (spec §9.2) — the v3 derivation ECDHs over the sender's
  // session-ephemeral key AND its identity key, so BOTH announced keys and
  // their fingerprints must have landed. A v3 envelope from a peer that
  // never announced `ephkeys` (old build, forge or replay) is
  // undecryptable: silent discard (§7.3).
  const senderEphRaw = connection.peerEphKeys.get(transportPeerId)
  const senderEphFp = connection.peerEphFps.get(transportPeerId)
  if (senderEphRaw === undefined || senderEphFp === undefined) return

  const senderIdFp = connection.peerKeyFps.get(transportPeerId) ?? null
  void decryptDmEnvelope(
    connection,
    envelope,
    transportPeerId,
    peerRawKey,
    senderIdFp,
    senderEphRaw,
    senderEphFp,
  )
}

/**
 * Async tail of the DM receive path (issue #138, spec §9.2): derive the v3
 * key — the ephemeral-ephemeral ECDH plus the two identity×ephemeral ECDH
 * terms over the sender's announced raw keys → decrypt → store. The
 * identity fingerprints anchor the salt and the TOFU sync; the identity
 * PRIVATE key of this session is a derivation input (issue #138's
 * impersonation fix), so a copied identity public key derives nothing.
 */
async function decryptDmEnvelope(
  connection: RoomInternals,
  envelope: Envelope,
  senderId: string,
  peerRawKey: Uint8Array,
  senderIdFp: string | null,
  senderEphRaw: Uint8Array,
  senderEphFp: string,
): Promise<void> {
  const identity = sessionIdentity
  if (identity === null) return
  const theirIdFp = senderIdFp ?? (await computeFingerprint(peerRawKey))
  const ownSession = await ensureEphemeralSession()
  try {
    const key = await getCachedDmKeyV3(
      identity.keypair.privateKey,
      ownSession.keypair.privateKey,
      peerRawKey,
      senderEphRaw,
      identity.identity.fingerprint,
      theirIdFp,
      ownSession.fingerprint,
      senderEphFp,
    )
    // Issue #152 — the header rides the GCM additional data: recomputed
    // from the received envelope, a tampered id/ts/ttl/to/nick fails the
    // tag and the message dies in the catch below (§7.3 silence).
    const text = await decryptDm(
      key,
      { iv: envelope.iv ?? '', payload: envelope.body },
      dmHeaderAad(envelope),
    )
    // Issue #21 — the send-side cap only binds honest clients: a key-holding
    // peer can seal an over-limit plaintext that opens validly. Discarded
    // with zero side effects (no channel, no receipt, no notification), the
    // same §7.3 silence as the catch below.
    if (text.length > MAX_PLAINTEXT_LENGTH) return
    // Issue #153 — the channel label comes from the sender's ANNOUNCED
    // nickname (the presence value bound to its transport identity), never
    // from the envelope `nick`: a correctly sealed DM claiming another peer's
    // name cannot rename the channel. The envelope nick only seeds a NEW
    // channel whose sender has never announced a presence nick at all —
    // display-only first-seen fallback — and never refreshes an existing
    // label (the '' convention keeps it).
    const announcedNick = announcedNicknameOf(senderId)
    const channelNick =
      announcedNick !== null
        ? announcedNick
        : appHost.dms[senderId] === undefined
          ? envelope.nick
          : ''
    syncDmTofuState(senderId, channelNick, theirIdFp)
    // Issue #96 — expiry on the RECEIVER clock: Date.now() at the append.
    const expiresAt = expiresAtFor(envelope.ttl, Date.now())
    appHost.appendDmMessage(senderId, {
      id: envelope.id,
      roomId: `dm:${senderId}`,
      authorId: senderId,
      authorNick: envelope.nick,
      text,
      ts: envelope.ts,
      encrypted: false,
      status: 'delivered',
      kind: 'user',
      // Issue #405 (task 4) — every DM row's content was opened from the
      // v3-sealed ciphertext (a plaintext DM cannot exist on the wire), so
      // the receive mirror always stamps the local-only sealed marker.
      sealed: true,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      // Issue #388 (task 4) — the DM receive mirror, the appendRoomChat
      // spread verbatim: the parsed envelope's reply fields land on the
      // recipient's row (absent → absent).
      ...(envelope.replyTo !== undefined ? { replyTo: envelope.replyTo } : {}),
      ...(envelope.replyExcerpt !== undefined ? { replyExcerpt: envelope.replyExcerpt } : {}),
      ...(envelope.replyAuthor !== undefined ? { replyAuthor: envelope.replyAuthor } : {}),
    })
    refreshDmAvailability()
    // §6.4/§7.1 — the DM answers with the same debounced directed receipt
    // as a room chat message.
    queueReceipt(connection, senderId, envelope.id)
    // Issue #153 — the notification names the sender by its ANNOUNCED
    // nickname too (the envelope nick is the display-only fallback for an
    // author that never announced or already left).
    emitDmReceived(senderId, announcedNick ?? envelope.nick, text)
  } catch {
    // Wrong key, tampered tag or malformed payload (§7.3): silent discard.
  }
}

function setConnectionStatus(connection: RoomInternals, status: RoomStatus): void {
  connection.status = status
  appHost.setRoomStatus(connection.roomId, status)
}

/**
 * §10.3 heuristic — 15 s with no connection to any tracker while searching
 * → 'error' (issue #125). Peer activity disarms it instantly (handlePeerJoin);
 * an empty room over an OPEN relay socket is signaling, not breakage, so the
 * timer re-arms and a later outage is still caught by a future check. That
 * reachable branch also latches the store's `peerlessHint` (issue #125) while
 * the room has zero peers, so the UI can say "the room may be empty" without
 * claiming a network failure; the hint is cleared wherever the state is
 * disproven (peer join, real error, last peer leaving).
 *
 * Issue #291 (R5) — parked branch: while direct mode holds the relays
 * offline, an unreachable window is a state the user chose, not an outage,
 * so the expiry latches the room's `directPeerLost` flag instead of writing
 * 'error' (`RoomStatus` semantics stay honest: 'error' means network
 * trouble). The latch needs no re-arm while parked — parked sockets never
 * re-open, so nothing can change until the mode is re-enabled, whose pass
 * (setDirectMode(false)) arms fresh, normal-semantics windows.
 *
 * Issue #301 — recovering branch (checked first): while the room latches
 * `netRecovering` (a local outage the browser announced with `offline`),
 * the expiry writes NOTHING — the watcher disarmed the window when it
 * latched and re-arms fresh on `online`; any window armed in between (peer
 * churn mid-outage) expires silently here.
 */
function armErrorHeuristic(connection: RoomInternals): void {
  disarmErrorHeuristic(connection)
  connection.errorTimer = setTimeout(() => {
    connection.errorTimer = null
    if (connection.status === 'searching') {
      // Issue #301 — the recovering latch outranks every diagnosis branch:
      // while the room rides out a latched outage, "relays unreachable" is
      // the wrong diagnosis (the library is in its own reconnect backoff),
      // so the expiry stays silent — no 'error', no re-arm (the `online`
      // transition re-arms fresh). This in-heuristic guard is what keeps a
      // MID-OUTAGE peer churn (a last-peer leave re-arms here) from writing
      // the stale error the watcher just disarmed the window for.
      if (appHost.rooms[connection.roomId]?.netRecovering === true) return
      // Issue #291 (R5) — the parked expiry never renders as an outage.
      // Both conditions are required: a mode transition race with a still
      // open socket falls through to the untouched reachable branch below.
      if (isDirectMode() && !trackersReachable()) {
        appHost.setRoomDirectPeerLost(connection.roomId, true)
        return
      }
      if (trackersReachable()) {
        const room = appHost.rooms[connection.roomId]
        // Issue #295 (R3/R4) — failure evidence for this room (the
        // `iceBlocked` latched by the onError subscription when a
        // `peer-connect-failed` arrived, turnConfigured already recorded)
        // wins over the peerless hint: peers ARE being found, their
        // connections keep failing, and the relays are healthy — the blocked
        // verdict stands, the hint never latches and 'error' is never
        // written for this case. The window re-arms so a tracker that dies
        // LATER still trips the heuristic into the real error.
        if (room?.iceBlocked === true) {
          armErrorHeuristic(connection)
          return
        }
        // Issue #125 — signaling is up, the room is just peerless: keep
        // hunting instead of firing the error, and re-check after another
        // window so a tracker that dies LATER still trips the heuristic.
        // The hint latches ONLY on a truly empty room: a `searching` room
        // that still lists peers is mid-handshake (found, no DataChannel
        // yet), not empty.
        if (room?.peers.length === 0) {
          appHost.setRoomPeerlessHint(connection.roomId, true)
        }
        armErrorHeuristic(connection)
        return
      }
      // Issue #125 — a real (dead-tracker) expiry owns the error state: the
      // hint must not outlive it, or the UI would under-report the outage.
      appHost.setRoomPeerlessHint(connection.roomId, false)
      // Issue #431 — the verdict travels as a STRUCTURED error code alongside
      // the status flip (the SPA renders the same banner from the status;
      // SDK hosts get the machine-readable diagnosis).
      emitCoreEvent({ type: 'error', code: 'relay_unreachable', roomId: connection.roomId })
      setConnectionStatus(connection, 'error')
    }
  }, ERROR_HEURISTIC_MS)
}

function disarmErrorHeuristic(connection: RoomInternals): void {
  if (connection.errorTimer !== null) {
    clearTimeout(connection.errorTimer)
    connection.errorTimer = null
  }
}

function ensureTypingSweeper(connection: RoomInternals): void {
  if (connection.typingTimer !== null) return
  connection.typingTimer = setInterval(() => {
    pruneExpiredTyping(connection.roomId, Date.now())
    pruneExpiredDmTyping(Date.now())
    const room = appHost.rooms[connection.roomId]
    const dmTypingActive = Object.values(appHost.dms).some(
      (channel) => Object.keys(channel.typing).length > 0,
    )
    if (
      (room === undefined || Object.keys(room.typing).length === 0) &&
      !dmTypingActive &&
      connection.typingTimer !== null
    ) {
      clearInterval(connection.typingTimer)
      connection.typingTimer = null
    }
  }, 1_000)
}

/** RF-04 — DM typing entries expire after TYPING_TTL_MS like room ones. */
export function pruneExpiredDmTyping(now: number): void {
  for (const [peerId, channel] of Object.entries(appHost.dms)) {
    if (channel.typing[peerId] === undefined) continue
    if (now - (channel.typing[peerId] as number) >= TYPING_TTL_MS) {
      appHost.setDmTyping(peerId, null)
    }
  }
}

// ---------------------------------------------------------------------------
// Peer voice & video calls (issue #320, spec §12.8) — the room-swarm engine
// ---------------------------------------------------------------------------

/**
 * The engine half of peer calls: the six §12.8 `call-*` receive paths, the
 * media lifecycle (targeted `addStream` on the peer connections chat already
 * holds — DTLS-SRTP, no TURN assumption) and the adaptive quality ladder,
 * all driven by lib/p2p/call.ts's PURE half (dependency direction: the engine
 * imports the module; the module imports nothing). The reducer owns no clock:
 * this engine folds every event through `reduceCallSession` with its own
 * `Date.now()` stamps, keeps the timers and applies the receive caps through
 * the shared `consumeRollingBudget`.
 *
 * State (R2 — memory-only, the `transferRecords`/board mold): per-peer
 * module maps keyed by the TRANSPORT peerId (the `target` address of the
 * call), read through one plain-data seam (`getCallSnapshot`/`onCallChange` —
 * the session rows are plain snapshots; NO MediaStream tracks and no RTC
 * surface escape beyond the stream refs the UI renders via `srcObject`, the
 * §12.9 R1 parity). A call binds to the room connection it rides
 * (`callConnections`), so every sweep can reach exactly the calls it kills.
 *
 * v1 enforces ONE live call locally: `placeCall` refuses with `'in-call'`
 * while any live session exists (any peer), and an inbound invite during one
 * answers `call-decline 'busy'` without prompting (the cross-peer sweep runs
 * BEFORE task 1's same-peer `decideInboundInvite`).
 *
 * Media discipline: capture happens AT THE GESTURE (R8 — the caller's button,
 * the callee's Accept tap) through the injectable factory seam below (the
 * only real `getUserMedia` of the app lives here, R1). Media negotiation only
 * ever starts AFTER an accept (R6): no `addStream` leaves this build before
 * the peer's `call-accept`, so an old build never receives a stream. The
 * remote stream validates its callId against the live session (R7: a stream
 * that matches no live call is never rendered).
 *
 * Quality: each side adapts its OWN sending from its own ladder, sampling
 * through the shared `samplePeerStatsReport` guard (ONE parse path, the
 * #295/#321 discipline) on a ~2 s interval that dies with the session; the
 * peer's `call-q` nudge rides on top as a sending-tier CEILING (latest wins,
 * a higher one lifts). Audio parameters are never touched (R9 — audio never
 * drops; native Opus adapts on its own).
 *
 * A call dies in ALL THREE sweep passes with zero live tracks left:
 * `teardownConnection` (every call whose sending path was that connection),
 * `abortAllRooms` (RF-08 panic) and identity regeneration (RF-07, subscribed
 * at module load below like the file-transfer wiring) — plus per-peer on
 * `onPeerLeave` ('failed', no packets to a departed peer).
 *
 * Issue #320 (task 3) — signal-swarm parity: the engine core is
 * TRANSPORT-AGNOSTIC. Task 2's `RoomInternals` binding generalized into the
 * minimal `CallTransportHost` below (a stable id, presence/peer-connection
 * reads, directed call sends and the stream attach/detach pair); the room
 * connection adapts via a small adapter built in `createConnection`, and an
 * auxiliary swarm (the signal channel, `lib/p2p/signalChannel.ts`) builds its
 * own adapter and registers it through `registerCallTransportHost` at swarm
 * join / `unregisterCallTransportHost` at swarm leave (which ends the calls
 * riding it). Transport resolution runs room-shared-connection FIRST, then
 * any registered auxiliary host whose peer is present — ONE seam API
 * (`placeCall`/`acceptCall`/...), ONE engine state, ONE live call locally
 * ACROSS both swarms, the same caps, validators and mute-gate discipline
 * (each swarm applies its own mute gate before the shared fold; the folds
 * below are the single copy of the state-machine/ladder/media logic).
 */

/** The stats-loop cadence of an active call (pinned in tests). */
export const CALL_STATS_INTERVAL_MS = 2_000

/**
 * The wire names of the six directed call actions (issue #320, spec §12.8) —
 * the exact names both swarms register (the signal swarm rides the SAME
 * names and payloads, task 3). The engine sends through a host with these.
 */
export type CallActionName =
  | 'call-invite'
  | 'call-accept'
  | 'call-decline'
  | 'call-cancel'
  | 'call-hangup'
  | 'call-q'

/**
 * Issue #320 (task 3) — the minimal transport binding the call engine stores
 * per session: the room swarm's `RoomInternals` adapts to it (adapter built
 * in `createConnection`), and an auxiliary swarm (the signal channel) builds
 * and REGISTERS its own. The engine touches only this surface — never a
 * trystero room nor a swarm directly — so the sessions, cooldowns, ladders,
 * media handles, timers and stats loops stay shared across transports (one
 * engine, one live call locally). Dependency direction: this module never
 * imports signalChannel; the swarm calls the registration and fold seams.
 */
export interface CallTransportHost {
  /** Stable id for stats folds / debugging ('room:<roomId>' / 'signal'). */
  readonly id: string
  /** Whether the transport can currently carry traffic for `peerId`. */
  isPeerPresent(peerId: string): boolean
  /** The bound peer connection for stats sampling, null when unusable. */
  peerConnection(peerId: string): RTCPeerConnection | null
  /** One directed call-action send (never-throw, the safeSend policy). */
  sendCallAction(action: CallActionName, payload: object, target: string): void
  /** Targeted local-stream attach with the call metadata (best-effort). */
  addStream(stream: MediaStream, target: string, metadata: { callId: string; kind: string }): void
  /** Targeted local-stream detach (best-effort; the transport may be gone). */
  removeStream(stream: MediaStream, target: string): void
}

/**
 * The auxiliary-host registry (issue #320, task 3): the signal swarm's
 * adapter lands here at swarm join. The room swarm is NOT registered — its
 * hosts resolve through `findSharedConnection` first, exactly the task-2
 * resolution order. Memory-only engine state, cleared by the test reset.
 */
const callTransportHosts = new Map<string, CallTransportHost>()

/**
 * Registers an auxiliary transport host (the signal swarm calls this at
 * swarm join). Re-registering the same id replaces the entry (a swarm
 * leave/join cycle). The room swarm never registers — it resolves first.
 */
export function registerCallTransportHost(host: CallTransportHost): void {
  callTransportHosts.set(host.id, host)
}

/**
 * Unregisters an auxiliary transport host AND ends every call bound to it
 * ('call-failed', the `endCallsBoundToConnection` discipline — zero live
 * tracks left): the signal swarm's leave (toggle-off, the RF-08 panic pass,
 * the test reset) must not strand a call whose sending path just died.
 */
export function unregisterCallTransportHost(id: string): void {
  callTransportHosts.delete(id)
  for (const [peerId, host] of [...callConnections]) {
    if (host.id !== id) continue
    endCallLocally(peerId, 'call-failed')
  }
}

/** One call's local/remote media handles, engine-held per live session. */
interface CallMediaHandles {
  local: MediaStream
  remote: MediaStream | null
  /** The video sender of the bound peer connection, resolved once media establishes. */
  videoSender: RTCRtpSender | null
  /**
   * Issue #395 (task 1) — the live local screen-share stream, attached as its
   * OWN second-tagged stream (metadata `kind: 'screen'`, same callId); null
   * when not sharing (one screen share per call, v1). The camera stream and
   * the screen stream never mix: the tier ladder's media application touches
   * only `local`, so the screen track is unreachable from every tier step.
   */
  localScreen: MediaStream | null
  /**
   * Issue #395 (task 1) — detaches the screen video track's `ended` listener
   * (the browser's own "Stop sharing" convergence); null when no listener is
   * installed. Cleared at every stop and every teardown sweep.
   */
  localScreenEndListener: (() => void) | null
  /**
   * Issue #395 (task 2) — the peer's live screen-share stream, folded from an
   * inbound stream tagged metadata `kind: 'screen'` on the live callId; null
   * while the peer is not sharing. The fold never lets it near the camera
   * leg (`remote`, the video sender, the established transition), and a
   * replaced ref's tracks are never stopped locally — the peer's own
   * removeStream/hangup owns the remote lifecycle; the teardown sweep drops
   * the reference with the handles.
   */
  remoteScreen: MediaStream | null
}

/** The pure per-call sessions (call.ts), by transport peerId. Ended rows stay. */
const callSessions = new Map<string, CallSession>()
/** The `noteDecline` re-invite latches, by peer (expiry instant). */
const callCooldowns = new Map<string, number>()
/** The quality ladders, by peer (from the accept fold to the teardown). */
const callLadders = new Map<string, CallLadderState>()
/** The delta basis of each peer's next `parseCallStatsReport` sample. */
const callPrevSamples = new Map<string, CallStatsSample>()
/** The latest received `call-q` nudge per peer — a sending-tier CEILING. */
const callNudgeCeilings = new Map<string, CallTier>()
/** The live media handles, by peer (deleted at every teardown). */
const callMedia = new Map<string, CallMediaHandles>()
/** The UI's change listeners (task 5's hook; cheap Set, notified eagerly). */
const callListeners = new Set<() => void>()
/** The ring timers (outgoing timeout, incoming expiry) per peer. */
const callTimers = new Map<string, number>()
/** The ~2 s stats-loop interval ids per active peer. */
const callStatsLoops = new Map<string, number>()
/**
 * The transport host each call's sending path rides, by peer (issue #320
 * task 3: the room adapter or a registered auxiliary host — the generalized
 * task-2 `RoomInternals` binding).
 */
const callConnections = new Map<string, CallTransportHost>()
/** The tier actually applied to the media per peer (the snapshot's `tier`). */
const callAppliedTiers = new Map<string, CallTier>()
/** Each peer's latest sample verdict (the snapshot's `verdict`). */
const callLastVerdicts = new Map<string, SampleVerdict>()
/**
 * The honest call hints per peer (task 4/5 render them): `'timeout'` — the
 * caller's unanswered ring — and `'offline'` (issue #320 task 5) — the LIVE
 * call's visible degradation while the local network is down. Memory-only;
 * a hint dies with the peer's next invite, the sweep passes or the reset.
 */
const callHints = new Map<string, 'timeout' | 'offline'>()
/**
 * The manual quality preference — wired to the Settings store's
 * `callQuality` field at module load below (issue #320, task 5: boot read +
 * subscription; the test reset re-defaults both sides together).
 */
let callQualityPref: CallQualityPref = 'auto'

/**
 * Issue #400 (task 1) — the preferred capture devices, wired to the Settings
 * store's `preferredCameraId`/`preferredMicId` fields at module load below
 * (the `callQualityPref` mold: boot read + subscription; the test reset
 * re-defaults both sides together). `null` is the browser default: the
 * capture constraints then carry no `deviceId` at all. A stale id (the
 * device was unplugged) never pins here — the capture helper falls back
 * once and KEEPS the preference, so a re-attached device is honored again.
 */
let preferredCameraId: string | null = null
let preferredMicId: string | null = null

/**
 * The per-kind capture constraints the media seam accepts (issue #400,
 * task 1's additive widening of the old `{ audio: boolean; video: boolean }`):
 * each kind stays `boolean` or becomes a `MediaTrackConstraints` object.
 * `getUserMedia` takes boolean-or-constraints natively, so the default
 * factory passes the object through verbatim — and structurally, every
 * existing boolean-only caller and fake keeps compiling and passing.
 */
export type CallMediaConstraints = {
  audio: boolean | MediaTrackConstraints
  video: boolean | MediaTrackConstraints
}

/**
 * The injectable media seam (tests inject structural fakes; roomManager
 * stays the only real-RTC file, R1). The engine touches only the stream's
 * track lists and track `kind`/`enabled`/`stop()`/`applyConstraints()` —
 * nothing else — so the fakes stay structural.
 */
export type CallMediaStreamFactory = (constraints: CallMediaConstraints) => Promise<MediaStream>

let callMediaStreamFactory: CallMediaStreamFactory | null = null

/** Installs (or clears) the media factory; tests only — production never calls this. */
export function setCallMediaStreamFactory(factory: CallMediaStreamFactory | null): void {
  callMediaStreamFactory = factory
}

/** The ONLY real capture path of the app (R1), used when no factory is injected. */
function defaultCallMediaStreamFactory(constraints: CallMediaConstraints): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || navigator.mediaDevices?.getUserMedia === undefined) {
    return Promise.reject(new Error('media capture unavailable'))
  }
  return navigator.mediaDevices.getUserMedia({ audio: constraints.audio, video: constraints.video })
}

/**
 * Issue #400 (task 1) — whether a capture rejection is a CONSTRAINT
 * rejection (the stale-device fallback's domain): `OverconstrainedError`
 * (the pinned device exists but cannot satisfy the constraints) or
 * `NotFoundError` (the pinned `deviceId: { exact }` matches no device —
 * the unplugged-camera case). Everything else — a permission denial, any
 * non-constraint failure — is NOT retried; the factory rejection propagates
 * as today's honest capture failure.
 */
function isConstraintRejection(error: unknown): boolean {
  const name = typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : undefined
  return name === 'OverconstrainedError' || name === 'NotFoundError'
}

/**
 * Issue #400 (task 1) — one kind's constraint value with the preferred
 * device pinned: boolean true → `{ deviceId: { exact: id } }`; an existing
 * constraints object → spread + add (any other keys survive); `false` stays
 * `false` — a kind that is off is never requested. `deviceId === null` (the
 * browser default) leaves the value untouched.
 */
function mergePreferredDevice(
  value: boolean | MediaTrackConstraints,
  deviceId: string | null,
): boolean | MediaTrackConstraints {
  if (deviceId === null) return value
  if (value === true) return { deviceId: { exact: deviceId } }
  if (typeof value === 'object') return { ...value, deviceId: { exact: deviceId } }
  return value
}

/**
 * Issue #400 (task 1) — the ONE capture helper behind `placeCall`,
 * `acceptCall` and `upgradeCallCamera` (one copy, three callers): merges the
 * current preference into each requested kind's constraints (a kind that is
 * `false` stays off), captures, and — on a CONSTRAINT rejection only
 * (`isConstraintRejection`) — retries ONCE with the caller's constraints
 * MINUS the deviceId merge (the plain ask, byte-identical to the
 * no-preference capture). The honest stale-device fallback: the call
 * proceeds on the browser default device while the PREFERENCE IS KEPT (the
 * device may come back, and the next capture re-merges and re-falls-back if
 * not). Invisible to callers — the same `Promise<MediaStream>` contract
 * either way; a second constraint rejection (or any non-constraint error)
 * propagates exactly as today's capture failure.
 */
async function captureWithDeviceFallback(constraints: CallMediaConstraints): Promise<MediaStream> {
  const merged: CallMediaConstraints = {
    audio: mergePreferredDevice(constraints.audio, preferredMicId),
    video: mergePreferredDevice(constraints.video, preferredCameraId),
  }
  const factory = callMediaStreamFactory ?? defaultCallMediaStreamFactory
  try {
    return await factory(merged)
  } catch (error) {
    if (!isConstraintRejection(error)) throw error
    // The pinned device is gone (or unusable): ONE plain retry with the
    // caller's unmerged constraints. The preference in settings is
    // deliberately untouched — see above.
    return factory(constraints)
  }
}

/**
 * Issue #395 (task 1) — the screen-share capture seam, the media seam's twin
 * (tests inject structural fakes; roomManager stays the only real-RTC file,
 * R1). Production's default is the app's only `getDisplayMedia`, pinned to
 * `{ video: true, audio: false }` (no screen audio in v1). The engine touches
 * only the stream's track lists and the tracks' `kind`/`enabled`/`stop()`/
 * `applyConstraints()` — the SAME contract comment as the media seam above —
 * plus the screen video track's `addEventListener('ended', ...)`/
 * `removeEventListener('ended', ...)`, installed ONLY when the track offers
 * that surface (a track without it — the structural fakes' contract — stays
 * legal; the browser's "Stop sharing" convergence simply has nothing to hook
 * and the explicit stop remains the one terminator).
 */
export type CallScreenStreamFactory = () => Promise<MediaStream>

let callScreenStreamFactory: CallScreenStreamFactory | null = null

/** Installs (or clears) the screen factory; tests only — production never calls this. */
export function setCallScreenStreamFactory(factory: CallScreenStreamFactory | null): void {
  callScreenStreamFactory = factory
}

/** The ONLY real screen-capture path of the app, used when no factory is injected. */
function defaultCallScreenStreamFactory(): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || navigator.mediaDevices?.getDisplayMedia === undefined) {
    return Promise.reject(new Error('screen capture unavailable'))
  }
  return navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
}

/**
 * Issue #400 (task 2) — the device ENUMERATION seam, the capture factories'
 * twin (R1: roomManager stays the app's ONE `navigator.mediaDevices` surface,
 * so `enumerateDevices`/`devicechange` live here behind the same injectable
 * discipline). Tests inject structural fakes; production's default reads
 * `navigator.mediaDevices` directly. Devices are returned RAW — pre-permission
 * lists carry empty `label`s and the UI renders its own honest "(unavailable)"/
 * "Camera 2" fallbacks; the engine fabricates no names.
 */
export interface CallMediaDeviceEnumerationSeam {
  listDevices(): Promise<MediaDeviceInfo[]>
  onDeviceChange(cb: () => void): () => void
}

let mediaDeviceEnumerationSeam: CallMediaDeviceEnumerationSeam | null = null

/**
 * Installs (or clears) the enumeration seam; tests only — production never
 * calls this. A swap detaches any live `devicechange` relay from the OLD seam
 * and re-attaches it on the new one (the ONE relay subscription invariant
 * below), so a test-installed fake never leaks into the default surface.
 */
export function setMediaDeviceEnumerationSeam(seam: CallMediaDeviceEnumerationSeam | null): void {
  detachDeviceChangeRelay()
  mediaDeviceEnumerationSeam = seam
  if (mediaDeviceChangeListeners.size > 0) attachDeviceChangeRelay()
}

/**
 * The ONLY real enumeration path of the app (R1), used when no seam is
 * injected. Guarded like `defaultCallMediaStreamFactory`: an environment
 * without `navigator.mediaDevices` gets the honest empty list and a no-op
 * unsubscribe — never a crash.
 */
const defaultMediaDeviceEnumerationSeam: CallMediaDeviceEnumerationSeam = {
  listDevices(): Promise<MediaDeviceInfo[]> {
    if (typeof navigator === 'undefined' || navigator.mediaDevices?.enumerateDevices === undefined) {
      return Promise.resolve([])
    }
    return navigator.mediaDevices.enumerateDevices()
  },
  onDeviceChange(cb: () => void): () => void {
    const mediaDevices = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices
    if (mediaDevices?.addEventListener === undefined) {
      return () => {}
    }
    mediaDevices.addEventListener('devicechange', cb)
    return () => {
      if (typeof navigator === 'undefined' || navigator.mediaDevices === undefined) return
      navigator.mediaDevices.removeEventListener('devicechange', cb)
    }
  },
}

/**
 * Issue #400 (task 2) — lists the browser's media devices split by kind:
 * `cameras` = `videoinput`, `microphones` = `audioinput` (audio OUTPUT is
 * deliberately out of scope — no `setSinkId` in v1). The devices come back
 * exactly as the seam produced them: empty `label`s (the pre-permission
 * shape) are passed through untouched.
 */
export async function listMediaDevices(): Promise<{
  cameras: MediaDeviceInfo[]
  microphones: MediaDeviceInfo[]
}> {
  const seam = mediaDeviceEnumerationSeam ?? defaultMediaDeviceEnumerationSeam
  const devices = await seam.listDevices()
  const cameras: MediaDeviceInfo[] = []
  const microphones: MediaDeviceInfo[] = []
  for (const device of devices) {
    if (device.kind === 'videoinput') cameras.push(device)
    else if (device.kind === 'audioinput') microphones.push(device)
  }
  return { cameras, microphones }
}

/**
 * The UI's `devicechange` refresh subscriptions (tasks 3–4). Every listener
 * lives in ONE module Set (the `callListeners` mold) fanned out by ONE relay
 * subscription on the ACTIVE seam — installed on the first subscriber,
 * released when the last unsubscribes, so the production default touches
 * `navigator.mediaDevices` only while someone is actually listening.
 */
const mediaDeviceChangeListeners = new Set<() => void>()
let deviceChangeRelayDetach: (() => void) | null = null

function attachDeviceChangeRelay(): void {
  if (deviceChangeRelayDetach !== null) return
  const seam = mediaDeviceEnumerationSeam ?? defaultMediaDeviceEnumerationSeam
  deviceChangeRelayDetach = seam.onDeviceChange(() => {
    for (const listener of [...mediaDeviceChangeListeners]) listener()
  })
}

function detachDeviceChangeRelay(): void {
  const detach = deviceChangeRelayDetach
  deviceChangeRelayDetach = null
  if (detach !== null) {
    try {
      detach()
    } catch {
      // A fake/dead seam's unsubscribe contributes nothing.
    }
  }
}

export function onMediaDevicesChanged(cb: () => void): () => void {
  mediaDeviceChangeListeners.add(cb)
  attachDeviceChangeRelay()
  return () => {
    mediaDeviceChangeListeners.delete(cb)
    if (mediaDeviceChangeListeners.size === 0) detachDeviceChangeRelay()
  }
}

/** Subscribes to engine change notifications; returns the unsubscribe function. */
export function onCallChange(listener: () => void): () => void {
  callListeners.add(listener)
  return () => {
    callListeners.delete(listener)
  }
}

/** Notifies the call listeners (empty set → free). */
function notifyCallListeners(): void {
  for (const listener of callListeners) listener()
}

/** The phases a live call can still be ended from (everything but idle/ended). */
function isLiveCallPhase(phase: CallPhase): boolean {
  return (
    phase === 'ringing-out' || phase === 'ringing-in' || phase === 'connecting' || phase === 'active'
  )
}

/** The ONE live call's peer, when any exists (v1: at most one). */
function findLiveCallPeer(): string | null {
  for (const [peerId, session] of callSessions) {
    if (isLiveCallPhase(session.phase)) return peerId
  }
  return null
}

function clearCallTimer(peerId: string): void {
  const id = callTimers.get(peerId)
  if (id !== undefined) {
    clearTimeout(id)
    callTimers.delete(peerId)
  }
}

function stopCallStatsLoop(peerId: string): void {
  const id = callStatsLoops.get(peerId)
  if (id !== undefined) {
    clearInterval(id)
    callStatsLoops.delete(peerId)
  }
}

/**
 * Opens the ladder once media is granted (`medium` for `'av'` — issue #320
 * open decision 4's confirmed DEFAULT STARTING TIER; `audio-only` for
 * `'audio'` — the granted media's floor, a grant not a degradation, so
 * `parked` stays false). The manual preference clamps at application time,
 * so the ladder itself always spans the full range.
 */
function ensureCallLadder(peerId: string, granted: CallMedia | null): void {
  const { initialLadderState } = requireFeatureEngines().call
  if (callLadders.has(peerId)) return
  callLadders.set(peerId, initialLadderState(granted === 'av' ? 'medium' : 'audio-only', Date.now()))
}

/**
 * Issue #320 (task 3) — the transport resolution every send-side seam shares:
 * the room shared connection FIRST (the exact task-2 `findSharedConnection`
 * resolution, byte-identical for the room swarm), then any registered
 * auxiliary host whose peer is present (the signal swarm — a call to a
 * swarm peer whose keys have landed), else null (`'no-peer'`).
 */
function resolveCallTransportHost(peerId: string): CallTransportHost | null {
  const shared = findSharedConnection(peerId)
  if (shared !== null) return shared.callHost
  for (const host of callTransportHosts.values()) {
    if (host.isPeerPresent(peerId)) return host
  }
  return null
}

// ---------------------------------------------------------------------------
// Call counters in the stats engine (issue #342, task 3) — event-driven
// observation at the EXISTING call folds (R2/R4/R5: memory-only counters in
// the conversation folds, gated by the HUD switch, zero wire additions)
// ---------------------------------------------------------------------------

/**
 * The stats fold a call's transitions attribute to (issue #342): the room
 * adapter's `room:<roomId>` host id maps to the room's fold key; every
 * other host id (the signal swarm registers `'signal'`) IS a fold key.
 */
function callStatsFoldKey(host: CallTransportHost): string {
  return host.id.startsWith('room:') ? host.id.slice('room:'.length) : host.id
}

/**
 * Folds one call-stats event into the transport conversation's counters.
 * The R4 gate (HUD off → a boolean check, nothing else) lives inside
 * `noteStatsWireEvent`; R5 — pure observation, nothing here touches the
 * wire.
 */
function noteCallStatsEvent(host: CallTransportHost | undefined, event: StatsEvent): void {
  if (host === undefined) return
  noteStatsWireEvent(callStatsFoldKey(host), event)
}

/**
 * Folds one call END into the stats counters (issue #342, task 3). The
 * end-reason → counter mapping below follows the engine's OWN transition
 * folds as ground truth (the CallBar end-reason switch renders exactly
 * these buckets):
 *
 * - a fold that ends an ACTIVE session adds ONLY its measured talk time
 *   (`endedAt − activeAt`, both stamps exist or nothing is emitted — R3):
 *   the double-count guard — an answered call that later drops counts as
 *   answered + talk time, never failed; a completed call's hang-up adds no
 *   outcome counter on top.
 * - endReason `'failed'` from a pre-active phase (ring/connect: peer
 *   departure, transport teardown, ICE failure) → the failed counter.
 * - endReason `'timeout'` → missed: the engine stamps it ONLY on the
 *   caller's unanswered ring (`fireRingTimeout` — the one producer of the
 *   `'timeout'` end reason).
 * - endReason `'declined' | 'busy' | 'unsupported'` → declined: these are
 *   the `call-decline` payload literals, so the engine can PROVE the
 *   explicit remote refusal of our outbound ring — all three count as the
 *   declines they are.
 * - endReason `'hung-up'` (or none) from a pre-active phase: the local user
 *   hung up their own ring / the handshake — no refusal, no unanswered
 *   inbound ring, no engine failure, so NO outcome counter (the engine's
 *   `'cancelled'` vocabulary is deliberately never an end reason; the
 *   callee's side of that same abort counts the missed half). A
 *   never-active call adds no talk time either.
 *
 * Placement/answer transitions are NOT endings and count separately:
 * `call-placed` at placeCall's invite fold, `call-answered` at the
 * media-established fold of an inbound session. Engine-automatic answers
 * (the cross-peer busy sweep, the cooldown drop) and refused placements
 * (`'no-peer'`/`'media-unavailable'`/`'in-call'`/`'cooldown'`) fold no
 * session and count nothing — the local user made no measurable call
 * decision.
 */
function noteCallStatsSessionEnd(
  host: CallTransportHost | undefined,
  before: CallSession,
  after: CallSession,
): void {
  // Only a fold that actually ENDED a live session counts — a no-op fold
  // (a stale or late payload the reducer ignored) is not a transition.
  if (!isLiveCallPhase(before.phase) || after.phase !== 'ended') return
  if (before.phase === 'active') {
    const { activeAt } = before
    const { endedAt } = after
    // Both stamps or nothing: a live call contributes no time until it
    // ends, and a call without its stamps contributes no guess (R3).
    if (activeAt === null || endedAt === null) return
    noteCallStatsEvent(host, { kind: 'call-ended', talkMs: endedAt - activeAt })
    return
  }
  switch (after.endReason) {
    case 'failed':
      noteCallStatsEvent(host, { kind: 'call-failed' })
      break
    case 'timeout':
      // The engine's one 'timeout' producer is the caller's unanswered ring.
      noteCallStatsEvent(host, { kind: 'call-missed' })
      break
    case 'declined':
    case 'busy':
    case 'unsupported':
      // The payload reason IS the end reason — a proven explicit refusal.
      noteCallStatsEvent(host, { kind: 'call-declined' })
      break
    default:
      // 'hung-up' before media established — no outcome bucket (see above).
      break
  }
}

// ---------------------------------------------------------------------------
// Engine API — the send-side seams the UI (task 5) consumes
// ---------------------------------------------------------------------------

/** Why a local place-call attempt was refused. */
export type PlaceCallOutcome =
  | { ok: true }
  | { ok: false; reason: 'in-call' | 'cooldown' | 'no-peer' | 'media-unavailable' }

/**
 * Places a call: the v1 one-live-call guard (any peer — ONE live call
 * locally, ACROSS swarms since task 3), the transport resolution
 * (`'no-peer'` — the room-shared connection first, then a registered
 * auxiliary swarm whose peer is present), task 1's `decidePlaceCall` (a live
 * same-peer session → `'in-call'`, a latched cooldown → `'cooldown'`), then
 * the capture — R8: the caller's button is the gesture, so `getUserMedia`
 * runs NOW and a refusal here is the typed `'media-unavailable'` outcome,
 * never a silently spinning card (no session was folded, nothing was sent).
 * On success the invite rides the wire targeted through the resolved host,
 * the 30 s ring timer arms, and the honest `'timeout'` hint is recorded
 * when it fires.
 */
export async function placeCall(peerId: string, media: CallMedia): Promise<PlaceCallOutcome> {
  if (findLiveCallPeer() !== null) return { ok: false, reason: 'in-call' }
  const host = resolveCallTransportHost(peerId)
  if (host === null) return { ok: false, reason: 'no-peer' }
  const { decidePlaceCall, RING_TIMEOUT_MS, reduceCallSession } = requireFeatureEngines().call
  const decision = decidePlaceCall({
    session: callSessions.get(peerId) ?? null,
    peerCooldownUntil: callCooldowns.get(peerId) ?? null,
    now: Date.now(),
  })
  if (decision.action === 'block') {
    return { ok: false, reason: decision.reason === 'cooldown' ? 'cooldown' : 'in-call' }
  }
  let local: MediaStream
  try {
    // Issue #400 (task 1) — the capture rides the preferred-device merge and
    // the one-shot stale-device fallback (`captureWithDeviceFallback`).
    local = await captureWithDeviceFallback({ audio: true, video: media === 'av' })
  } catch {
    return { ok: false, reason: 'media-unavailable' }
  }
  const now = Date.now()
  const callId = crypto.randomUUID()
  const session = reduceCallSession(
    callSessions.get(peerId) ?? null,
    { kind: 'invite-placed', callId, peerId, media, at: now },
    now,
  )
  // Unreachable in practice (invite-placed on a live session returns it
  // unchanged, non-null) — the fold's null is the honest refusal regardless.
  if (session === null) return { ok: false, reason: 'in-call' }
  callSessions.set(peerId, session)
  callConnections.set(peerId, host)
  callMedia.set(peerId, {
    local,
    remote: null,
    videoSender: null,
    localScreen: null,
    localScreenEndListener: null,
    remoteScreen: null,
  })
  callHints.delete(peerId)
  host.sendCallAction('call-invite', { callId, media } satisfies CallInvitePayload, peerId)
  // Issue #342 (task 3) — the placed counter: the invite folded AND crossed
  // the wire (a refused placement folds no session and counts nothing).
  noteCallStatsEvent(host, { kind: 'call-placed' })
  callTimers.set(
    peerId,
    setTimeout(() => {
      fireRingTimeout(peerId, callId)
    }, RING_TIMEOUT_MS),
  )
  notifyCallListeners()
  return { ok: true }
}

/** The caller's 30 s ring timeout: fold, `call-cancel` on the wire, hint, teardown. */
function fireRingTimeout(peerId: string, callId: string): void {
  const { reduceCallSession } = requireFeatureEngines().call
  callTimers.delete(peerId)
  const session = callSessions.get(peerId)
  if (session === undefined || session.callId !== callId || session.phase !== 'ringing-out') return
  const now = Date.now()
  const next = reduceCallSession(session, { kind: 'ring-timeout', at: now }, now)
  if (next !== null && next !== session) {
    callSessions.set(peerId, next)
    // Issue #342 (task 3) — the caller's unanswered ring: the engine's one
    // 'timeout' end reason maps to the missed counter.
    noteCallStatsSessionEnd(callConnections.get(peerId), session, next)
  }
  // The stale ring is dismissed honestly: `call-cancel` rides the wire (the
  // callee's card disappears even on a build without its own ring expiry)
  // and the hint is recorded for the caller's UI — task 4 renders the
  // "no answer" line.
  const host = callConnections.get(peerId)
  if (host !== undefined) {
    host.sendCallAction('call-cancel', { callId } satisfies CallCancelPayload, peerId)
  }
  callHints.set(peerId, 'timeout')
  clearCallTimersAndMedia(peerId)
  notifyCallListeners()
}

/**
 * Callee consent: only in ringing-in, capture at THIS moment (R8 — the
 * Accept tap is the gesture), the granted media is the honest echo (an
 * `'av'` ask whose returned stream carries no camera track downgrades to
 * `'audio'`), the accept rides the wire and the local stream attaches
 * targeted with the call metadata. A capture failure declines `'unsupported'`
 * (honest: the media cannot be granted), clears the card and latches the
 * cooldown — a decline-sent is a decline, the anti-ring-spam latch applies.
 */
export async function acceptCall(peerId: string): Promise<boolean> {
  const session = callSessions.get(peerId)
  if (session === undefined || session.phase !== 'ringing-in') return false
  const host = callConnections.get(peerId)
  // The bound transport must still carry the peer (a torn-down room, or a
  // left signal swarm, ends the call above this point anyway — belt and
  // braces here, the host reads it live).
  if (host === undefined || !host.isPeerPresent(peerId)) return false
  const { noteDecline, reduceCallSession } = requireFeatureEngines().call
  const requested = session.requestedMedia
  let local: MediaStream
  try {
    // Issue #400 (task 1) — the capture rides the preferred-device merge and
    // the one-shot stale-device fallback (`captureWithDeviceFallback`).
    local = await captureWithDeviceFallback({ audio: true, video: requested === 'av' })
  } catch {
    const now = Date.now()
    host.sendCallAction(
      'call-decline',
      { callId: session.callId, reason: 'unsupported' } satisfies CallDeclinePayload,
      peerId,
    )
    // Issue #342 (task 3) — a decline-sent is a decline (the engine's own
    // rule for this path): the capture failure counts as the explicit
    // 'unsupported' refusal it just sent, not as a missed or failed call.
    noteCallStatsEvent(host, { kind: 'call-declined' })
    callCooldowns.set(peerId, noteDecline(callCooldowns.get(peerId) ?? null, now))
    clearCallTimersAndMedia(peerId)
    callSessions.delete(peerId)
    notifyCallListeners()
    return false
  }
  const granted: CallMedia =
    requested === 'av' && local.getVideoTracks().length > 0 ? 'av' : 'audio'
  const now = Date.now()
  const next = reduceCallSession(
    session,
    { kind: 'accept-sent', callId: session.callId, granted, at: now },
    now,
  )
  if (next === null || next === session) return false
  callSessions.set(peerId, next)
  callMedia.set(peerId, {
    local,
    remote: null,
    videoSender: null,
    localScreen: null,
    localScreenEndListener: null,
    remoteScreen: null,
  })
  ensureCallLadder(peerId, granted)
  clearCallTimer(peerId)
  host.sendCallAction(
    'call-accept',
    { callId: session.callId, media: granted } satisfies CallAcceptPayload,
    peerId,
  )
  attachCallLocalStream(host, peerId, session.callId)
  notifyCallListeners()
  return true
}

/**
 * Callee refusal (ringing-in only): sends the directed decline, latches the
 * cooldown for that peer — MY decline-sent latches too, anti-ring-spam is
 * symmetric — and clears the card (a rejected ring leaves no session).
 */
export function declineCall(peerId: string, reason: CallDeclineReason): boolean {
  const session = callSessions.get(peerId)
  if (session === undefined || session.phase !== 'ringing-in') return false
  const host = callConnections.get(peerId) ?? resolveCallTransportHost(peerId)
  if (host === null) return false
  const { noteDecline } = requireFeatureEngines().call
  const now = Date.now()
  host.sendCallAction(
    'call-decline',
    { callId: session.callId, reason } satisfies CallDeclinePayload,
    peerId,
  )
  // Issue #342 (task 3) — the local user's explicit refusal of an inbound ring.
  noteCallStatsEvent(host, { kind: 'call-declined' })
  callCooldowns.set(peerId, noteDecline(callCooldowns.get(peerId) ?? null, now))
  clearCallTimersAndMedia(peerId)
  callSessions.delete(peerId)
  notifyCallListeners()
  return true
}

/**
 * The local hang-up: sends `call-hangup` targeted (the idempotent terminator
 * covers every live phase, the outgoing ring included), folds `local-hangup`
 * and tears everything down locally. The ended row stays (memory-only) for
 * the UI's transient "Call ended · duration" line until the next invite to
 * the peer replaces it.
 */
export function hangupCall(peerId: string): boolean {
  const session = callSessions.get(peerId)
  if (session === undefined || !isLiveCallPhase(session.phase)) return false
  const host = callConnections.get(peerId)
  if (host !== undefined) {
    host.sendCallAction('call-hangup', { callId: session.callId } satisfies CallHangupPayload, peerId)
  }
  endCallLocally(peerId, 'local-hangup')
  return true
}

/**
 * The camera toggle (issue #320 task 4's ONE engine touch). Two paths:
 *
 *  - The zero-bandwidth flip: the local video track's `enabled` invert — no
 *    renegotiation, no ladder interaction (the audio twin below is exactly
 *    this). False when no live call carries a camera track.
 *  - The mid-call UPGRADE: an audio-only call carries NO video track, so the
 *    flip-ON ask becomes a capture (`{ audio: false, video: true }` through
 *    the injectable factory — this is a gesture-time capture, R8), the new
 *    track joins the LIVE local stream and the stream re-attaches targeted
 *    with the SAME call metadata (Trystero renegotiates on the re-add,
 *    best-effort). Every failure rolls the upgrade back — the new track is
 *    stopped, the stream untouched — and reports false honestly; the engine
 *    state never changes on a failed upgrade. A call that ended while the
 *    capture was in flight refuses the same way (its teardown already ran).
 *
 * The sync paths return a plain boolean; the upgrade path is async (the
 * factory is), so the return is `boolean | Promise<boolean>` — callers
 * that do not care hand it to `Promise.resolve` (the snapshot's
 * `cameraEnabled` is the UI's source of truth either way, and it goes
 * tri-state by construction: `null` = no camera track = the upgrade path).
 */
export function toggleCamera(peerId: string): boolean | Promise<boolean> {
  const session = callSessions.get(peerId)
  if (session === undefined || !isLiveCallPhase(session.phase)) return false
  const media = callMedia.get(peerId)
  if (media === undefined) return false
  const track = media.local.getVideoTracks()[0] ?? null
  if (track === null) return upgradeCallCamera(peerId, session, media)
  return toggleCallTrackEnabled(track)
}

/** The microphone twin of `toggleCamera` (always the plain enabled flip). */
export function toggleMicrophone(peerId: string): boolean {
  const session = callSessions.get(peerId)
  if (session === undefined || !isLiveCallPhase(session.phase)) return false
  const media = callMedia.get(peerId)
  if (media === undefined) return false
  const track = media.local.getAudioTracks()[0] ?? null
  if (track === null) return false
  return toggleCallTrackEnabled(track)
}

/** The enabled flip both toggles share (false when a dead track refuses). */
function toggleCallTrackEnabled(track: MediaStreamTrack): boolean {
  try {
    track.enabled = !track.enabled
  } catch {
    return false
  }
  notifyCallListeners()
  return true
}

/**
 * The camera upgrade: capture → addTrack → re-attach, with the rollback
 * discipline of every engine seam (a failure stops the new track and leaves
 * the engine state exactly as it was). Deliberately NO tier interaction: the
 * ~2 s loop keeps governing the new track through the applied tier (a parked
 * `audio-only` floor disables it again on the next tier application), and
 * the video sender resolves once so the ceilings can reach it.
 */
async function upgradeCallCamera(
  peerId: string,
  session: CallSession,
  media: { local: MediaStream; remote: MediaStream | null; videoSender: RTCRtpSender | null },
): Promise<boolean> {
  const host = callConnections.get(peerId)
  if (host === undefined) return false
  let captured: MediaStream
  try {
    // Issue #400 (task 1) — the upgrade capture rides the preferred-device
    // merge and the one-shot stale-device fallback too (`audio: false` stays
    // off: the merge never requests a kind that is not being captured).
    captured = await captureWithDeviceFallback({ audio: false, video: true })
  } catch {
    // The gesture's capture was denied: nothing was folded, nothing was sent.
    return false
  }
  const videoTrack = captured.getVideoTracks()[0] ?? null
  // Stop every track the factory produced that we will not use — the engine
  // leaks no capture it does not hand to the call.
  for (const track of captured.getTracks()) {
    if (track !== videoTrack) {
      try {
        track.stop()
      } catch {
        // A fake/dead track contributes nothing to stop.
      }
    }
  }
  if (videoTrack === null) return false
  // The await raced an end/teardown: the session row and the media handles
  // must be the EXACT objects this upgrade started with.
  const live = callSessions.get(peerId)
  if (live !== session || !isLiveCallPhase(live.phase) || callMedia.get(peerId) !== media) {
    try {
      videoTrack.stop()
    } catch {
      // Nothing to stop on a fake.
    }
    return false
  }
  try {
    media.local.addTrack(videoTrack)
  } catch {
    try {
      videoTrack.stop()
    } catch {
      // Same policy.
    }
    return false
  }
  try {
    host.addStream(media.local, peerId, { callId: session.callId, kind: 'call' })
  } catch {
    // Roll the upgrade back: the stream returns to its pre-upgrade track set.
    try {
      media.local.removeTrack(videoTrack)
    } catch {
      // A stream that refuses removeTrack keeps the track object; the next
      // teardown stops it through the stream's own track list either way.
    }
    try {
      videoTrack.stop()
    } catch {
      // Same policy.
    }
    return false
  }
  resolveCallVideoSender(host, peerId)
  notifyCallListeners()
  return true
}

/**
 * Issue #400 (task 2) — whether a live track provably comes from the given
 * device: `track.getSettings().deviceId === deviceId`. Structural fakes have
 * no `getSettings` (the seam-contract guard mold), and a thrown or unusable
 * settings read simply reports false — the caller treats it as "not
 * determinable" and re-captures. NEVER a fabricated no-op: the capture
 * helper's stale-device fallback makes any "last captured device" unknowable,
 * so nothing else is tracked or guessed (the positive-evidence discipline).
 */
function trackComesFromDevice(track: MediaStreamTrack, deviceId: string | null): boolean {
  if (deviceId === null) return false
  if (typeof track.getSettings !== 'function') return false
  let settings: unknown
  try {
    settings = track.getSettings()
  } catch {
    return false
  }
  if (typeof settings !== 'object' || settings === null) return false
  return (settings as { deviceId?: unknown }).deviceId === deviceId
}

/**
 * Issue #400 (task 2) — the live mid-call device switch, the
 * `upgradeCallCamera` mold EXACTLY, for audio AND video (AC3): capture the
 * kind's new track from the CURRENT preference (re-read at switch time — the
 * switch means "capture from my preferred device now") MERGED WITH the active
 * tier's capture clamps (the `applyCallTierToMedia` constraint values, so the
 * switched-in track is born inside the tier, AC4; audio rides no tier
 * constraint, R9), stop the unused capture siblings, race-check, swap the
 * track in `media.local`, re-attach with the same `{ callId, kind: 'call' }`
 * metadata (Trystero renegotiates on the re-add — the one-beat media pause is
 * acceptable and honest per the issue), re-resolve the video sender (the
 * cached one is track-identity-stale after any swap) and re-apply the tier
 * ceiling onto it, notify. Every failure rolls fully back — the OLD track
 * stays live until the new one is attached, so a failed switch never
 * disrupts the call.
 *
 * Boundaries, deliberate:
 *  - Gates (honest false, no capture): no live session, a phase outside
 *    `connecting`/`active` (R6 — media negotiation only ever starts after an
 *    accept), a missing host, or a kind whose track the call does not carry.
 *    Switching camera on an audio-only call refuses HERE — introducing a
 *    camera into the call is `toggleCamera`'s upgrade path
 *    (`upgradeCallCamera`), not this function's job.
 *  - The no-op (AC6): when the live track provably already comes from the
 *    current preference for its kind (`trackComesFromDevice` above), the
 *    switch resolves true without capturing — idempotent; an undeterminable
 *    settings read re-captures instead of guessing.
 *  - Teardown adds nothing: the swapped-in track lives in `media.local`'s
 *    track list, so the existing `clearCallTimersAndMedia` sweep
 *    (`stream.getTracks()` loop over `media.local`) already stops it — no new
 *    state map, no duplicated sweep.
 *  - AUDIO switches do no sender bookkeeping (R9: audio senders are never
 *    tier-touched); the re-attach above already triggers Trystero's own
 *    renegotiation for the swapped mic.
 */
export async function switchCallDevice(peerId: string, kind: 'audio' | 'video'): Promise<boolean> {
  const session = callSessions.get(peerId)
  if (session === undefined || (session.phase !== 'connecting' && session.phase !== 'active')) {
    return false
  }
  const media = callMedia.get(peerId)
  if (media === undefined) return false
  const host = callConnections.get(peerId)
  if (host === undefined) return false
  const { CALL_TIERS } = requireFeatureEngines().call
  const oldTrack =
    kind === 'video'
      ? (media.local.getVideoTracks()[0] ?? null)
      : (media.local.getAudioTracks()[0] ?? null)
  // The kind-boundary gate: no live track of this kind → honest refusal.
  if (oldTrack === null) return false
  // The idempotent no-op (AC6): already on the preferred device.
  const preferredDeviceId = kind === 'video' ? preferredCameraId : preferredMicId
  if (trackComesFromDevice(oldTrack, preferredDeviceId)) return true
  // The active tier's capture clamps (AC4): the effective tier is recomputed
  // at switch time (manual pref + nudge ceiling — the same read
  // `applyEffectiveCallTier` applies); a call whose ladder row is somehow
  // absent reads the honest floor (`audio-only` — no capture clamps).
  const ladder = callLadders.get(peerId)
  const tier = ladder !== undefined ? effectiveCallTier(peerId, ladder.tier) : 'audio-only'
  const clamps = CALL_TIERS[tier]
  let captured: MediaStream
  try {
    captured = await captureWithDeviceFallback(
      kind === 'video'
        ? {
            audio: false,
            video:
              clamps.maxHeight === undefined && clamps.maxFps === undefined
                ? true
                : {
                    ...(clamps.maxHeight !== undefined ? { height: clamps.maxHeight } : {}),
                    ...(clamps.maxFps !== undefined ? { frameRate: clamps.maxFps } : {}),
                  },
          }
        : { audio: true, video: false },
    )
  } catch {
    // The gesture's capture was denied: nothing was folded, nothing was sent.
    return false
  }
  const newTrack =
    (kind === 'video' ? captured.getVideoTracks()[0] : captured.getAudioTracks()[0]) ?? null
  // Stop every track the factory produced that is not the new target — the
  // engine leaks no capture it does not hand to the call (the upgrade mold).
  for (const track of captured.getTracks()) {
    if (track !== newTrack) {
      try {
        track.stop()
      } catch {
        // A fake/dead track contributes nothing to stop.
      }
    }
  }
  if (newTrack === null) return false
  // The await raced an end/teardown: the session row and the media handles
  // must be the EXACT objects this switch began with.
  const live = callSessions.get(peerId)
  if (live !== session || !isLiveCallPhase(live.phase) || callMedia.get(peerId) !== media) {
    try {
      newTrack.stop()
    } catch {
      // Nothing to stop on a fake.
    }
    return false
  }
  // The swap: the old track comes off only once the new one is ready — it
  // stays live through every rollback window below.
  try {
    media.local.removeTrack(oldTrack)
  } catch {
    // A stream that refuses removeTrack keeps the old track object on its
    // list; the addTrack below still carries the switch, and the teardown
    // sweep stops every track through the stream's own list either way.
  }
  try {
    media.local.addTrack(newTrack)
  } catch {
    // Full rollback: the old track returns to the stream, the new one stops.
    try {
      media.local.addTrack(oldTrack)
    } catch {
      // Same policy as the removeTrack guard above.
    }
    try {
      newTrack.stop()
    } catch {
      // Same policy.
    }
    return false
  }
  try {
    host.addStream(media.local, peerId, { callId: session.callId, kind: 'call' })
  } catch {
    // Attach failed: remove the new track, restore the old one, stop the new
    // one — the pre-switch stream, byte for byte.
    try {
      media.local.removeTrack(newTrack)
    } catch {
      // A stream that refuses removeTrack keeps the track object; the next
      // teardown stops it through the stream's own track list either way.
    }
    try {
      media.local.addTrack(oldTrack)
    } catch {
      // Same policy.
    }
    try {
      newTrack.stop()
    } catch {
      // Same policy.
    }
    return false
  }
  // The swap succeeded: the old track is replaced — stop it NOW (it was kept
  // live through the whole rollback window above on purpose).
  try {
    oldTrack.stop()
  } catch {
    // A fake/dead track contributes nothing to stop.
  }
  if (kind === 'video') {
    // The cached video sender is track-identity-stale after a swap: reset and
    // re-resolve (the screen-share ladder's sender-by-track discipline), then
    // re-apply the tier so the constraints + sender ceiling land on the
    // switched-in leg (AC4). The applied-tier latch is cleared first — the
    // tier itself did not change, but its TARGET did, and the re-apply must
    // not short-circuit on the unchanged value.
    media.videoSender = null
    resolveCallVideoSender(host, peerId)
    callAppliedTiers.delete(peerId)
    applyEffectiveCallTier(peerId)
  }
  notifyCallListeners()
  return true
}

// ---------------------------------------------------------------------------
// Screen share (issue #395, task 1) — the SEND path. A share is its own
// second-tagged stream on the SAME callId (metadata `kind: 'screen'`): no
// replaceTrack exists on Trystero's stream API, so the attach is a fresh
// targeted `addStream` — the mid-call camera upgrade's renegotiation precedent
// (`upgradeCallCamera` above), with the same full-rollback discipline. The
// camera stream and the screen stream never mix, so the tier ladder's media
// application can never touch the screen track.
// ---------------------------------------------------------------------------

/**
 * Starts the local screen share for a live call (issue #395, task 1). ONE
 * screen share per call (v1 — a live share refuses a second start). The
 * capture runs through the injectable screen seam at THIS moment (the
 * caller's button is the gesture, the R8 mold); a ringing call refuses (R6 —
 * media negotiation only ever starts AFTER an accept, so the share attaches
 * only in `connecting`/`active`). The `upgradeCallCamera` rollback mold
 * governs every failure:
 *
 *  - factory rejection → false, nothing captured, nothing folded, nothing sent;
 *  - the post-await race check — the session row and the media handles must
 *    be the EXACT objects this start began with — else every captured track
 *    is stopped and nothing attaches;
 *  - attach failure → every track stopped, the handles state cleared, false.
 *
 * On success the stream is recorded on the peer's media handles, the screen
 * video track's `ended` listener is installed (the browser's own "Stop
 * sharing" converges on the same internal stop path as `stopScreenShare`),
 * the UI is notified and true is returned.
 *
 * Issue #395 (task 4) — the ladder policy for the share: the adaptive ladder
 * keeps governing the CALL, and the camera track stays its first drop, but
 * the screen track gets its own fixed ceiling — `CALL_SCREEN_MAX_BITRATE`
 * applied ONCE, here, right after the attach SUCCEEDS (and never again):
 * tier-independent by design (the screen is content the peer is actively
 * reading, so it neither rides `CALL_TIERS` nor steps with it) and never
 * ladder-disabled mid-share — a quality drop shrinks camera/framerate, it
 * does not blank the thing being looked at. See `applyCallScreenCeiling`
 * below and the deliberate out-of-reach note on `applyCallTierToMedia`.
 */
export async function startScreenShare(peerId: string): Promise<boolean> {
  const session = callSessions.get(peerId)
  if (session === undefined || !isLiveCallPhase(session.phase)) return false
  if (session.phase !== 'connecting' && session.phase !== 'active') return false
  const media = callMedia.get(peerId)
  if (media === undefined) return false
  // ONE screen share per call (v1): the already-live share refuses a restart.
  if (media.localScreen !== null) return false
  const host = callConnections.get(peerId)
  if (host === undefined) return false
  const factory = callScreenStreamFactory ?? defaultCallScreenStreamFactory
  let screenStream: MediaStream
  try {
    screenStream = await factory()
  } catch {
    // The gesture's capture was denied: nothing was folded, nothing was sent.
    return false
  }
  const videoTrack = screenStream.getVideoTracks()[0] ?? null
  if (videoTrack === null) {
    // A screen share without a screen track is not one: the whole capture is
    // stopped — the engine leaks no capture it does not hand to the call.
    try {
      for (const track of screenStream.getTracks()) track.stop()
    } catch {
      // Fake/dead tracks contribute nothing to stop.
    }
    return false
  }
  // The await raced an end/teardown: the session row and the media handles
  // must be the EXACT objects this start began with.
  const live = callSessions.get(peerId)
  if (live !== session || !isLiveCallPhase(live.phase) || callMedia.get(peerId) !== media) {
    try {
      for (const track of screenStream.getTracks()) track.stop()
    } catch {
      // Same policy.
    }
    return false
  }
  media.localScreen = screenStream
  try {
    host.addStream(screenStream, peerId, { callId: session.callId, kind: 'screen' })
  } catch {
    // Full rollback: no state, no live capture left behind.
    media.localScreen = null
    try {
      for (const track of screenStream.getTracks()) track.stop()
    } catch {
      // Same policy.
    }
    return false
  }
  // Issue #395 (task 4) — the attach SUCCEEDED, so the screen track gets its
  // own fixed sending ceiling now, applied ONCE at attach (never again; the
  // policy note on this docblock).
  applyCallScreenCeiling(host, peerId, screenStream)
  installScreenEndListener(peerId, media, videoTrack)
  notifyCallListeners()
  return true
}

/**
 * Applies the screen track's sending ceiling (issue #395, task 4): the
 * sender is resolved from the host's peer connection by scanning
 * `getSenders()` for the sender whose `track` IS the screen stream's video
 * track — deliberately NOT the `resolveCallVideoSender` camera path, which
 * keeps resolving only `media.local`'s video sender — and
 * `encodings[0].maxBitrate` is set to `CALL_SCREEN_MAX_BITRATE` via
 * `setParameters`, guarded like the tier's sender ceiling (the
 * `applyCallTierToMedia` discipline): every failed step (unusable handle, no
 * sender for the screen track, no encoding slot, a throwing/rejecting
 * `setParameters`) is omitted honestly — the share is already live either
 * way, and nothing ever crashes the attach. The ladder NEVER re-touches
 * these parameters: one ceiling, at attach.
 */
function applyCallScreenCeiling(
  host: CallTransportHost,
  peerId: string,
  screenStream: MediaStream,
): void {
  const { CALL_SCREEN_MAX_BITRATE } = requireFeatureEngines().call
  try {
    const peerConnection = host.peerConnection(peerId)
    if (peerConnection === null || typeof peerConnection.getSenders !== 'function') return
    const screenTrack = screenStream.getVideoTracks()[0] ?? null
    if (screenTrack === null) return
    const sender = peerConnection.getSenders().find((candidate) => candidate.track === screenTrack)
    if (sender === undefined) return
    const parameters = sender.getParameters()
    const encoding: RTCRtpEncodingParameters | undefined = parameters.encodings[0]
    if (encoding === undefined) return
    encoding.maxBitrate = CALL_SCREEN_MAX_BITRATE
    void Promise.resolve(sender.setParameters(parameters)).catch(() => {
      // A rejected ceiling is omitted honestly.
    })
  } catch {
    // An unusable handle or a synchronous fake refusal: the ceiling step is
    // omitted honestly, never a crash.
  }
}

/**
 * Stops the local screen share (issue #395, task 1) — the exported face of
 * the internal stop path the track-`ended` listener shares. Idempotent:
 * false only when nothing was shared. Best-effort detach first, then every
 * track of the screen stream stops, the handles state clears, the ended
 * listener is removed and the UI is notified.
 */
export function stopScreenShare(peerId: string): boolean {
  return stopScreenShareInternal(peerId)
}

/**
 * The ONE screen-share stop path, shared by the explicit `stopScreenShare`,
 * the track-`ended` listener (the browser's "Stop sharing" button) and every
 * teardown sweep. The handles field is cleared FIRST — the idempotence latch:
 * a re-entrant stop (the ended listener racing an explicit stop or a sweep)
 * finds nothing left to do.
 */
function stopScreenShareInternal(peerId: string): boolean {
  const media = callMedia.get(peerId)
  if (media === undefined || media.localScreen === null) return false
  const screenStream = media.localScreen
  media.localScreen = null
  removeScreenEndListener(media)
  const host = callConnections.get(peerId)
  if (host !== undefined) {
    try {
      host.removeStream(screenStream, peerId)
    } catch {
      // Best-effort: the transport may be gone already.
    }
  }
  try {
    for (const track of screenStream.getTracks()) track.stop()
  } catch {
    // A fake/dead stream contributes nothing to stop.
  }
  notifyCallListeners()
  return true
}

/**
 * Installs the screen video track's `ended` listener (issue #395, task 1):
 * the browser's own "Stop sharing" fires `ended` on the captured video track,
 * and this listener folds that origin into the SAME internal stop path as the
 * explicit `stopScreenShare` (idempotent — a double stop converges). The
 * listener is removed at every stop and every teardown sweep.
 */
function installScreenEndListener(
  peerId: string,
  media: CallMediaHandles,
  videoTrack: MediaStreamTrack,
): void {
  // Structural-fake guard: tracks without a listener surface keep the explicit
  // stop as the one terminator (the seam contract comment above).
  if (typeof videoTrack.addEventListener !== 'function') {
    media.localScreenEndListener = null
    return
  }
  const listener = () => {
    stopScreenShareInternal(peerId)
  }
  videoTrack.addEventListener('ended', listener)
  media.localScreenEndListener = () => {
    videoTrack.removeEventListener('ended', listener)
  }
}

/** Detaches the screen track's `ended` listener best-effort (null-safe). */
function removeScreenEndListener(media: CallMediaHandles): void {
  const detach = media.localScreenEndListener
  media.localScreenEndListener = null
  if (detach !== null) {
    try {
      detach()
    } catch {
      // A fake/dead track contributes nothing to detach.
    }
  }
}

/**
 * Issue #437 — a quality pref applied before the call engine loaded (the
 * bootstrap bind above). Re-applied on the first engine load, whatever
 * triggered it (room join or signal swarm join).
 */
let pendingQualityPref: CallQualityPref | null = null

onFeatureEnginesLoaded(() => {
  if (pendingQualityPref !== null) {
    const pref = pendingQualityPref
    pendingQualityPref = null
    setQualityPref(pref)
  }
})

/**
 * The manual quality preference (`'auto'` follows the ladder; a named tier
 * pins the applied tier exactly — the ladder is suspended). The Settings
 * store drives this setter (the wiring below); a JS caller's garbage falls
 * back to 'auto'. Re-applies to every live ladder at once — the immediate
 * mid-call re-apply: the effective tier is recomputed and the constraints/
 * ceiling re-applied the moment the pref changes, on the next tick at the
 * latest even without a live ladder row.
 */
export function setQualityPref(pref: CallQualityPref): void {
  // Issue #437 — the SPA bootstrap applies the persisted pref at bind time,
  // possibly before the first swarm join loaded the call engine. The pref is
  // parked and re-applied by the onFeatureEnginesLoaded subscription below
  // (the host's own subscription re-fires on every change, so only this
  // first bind needs the parking lot).
  if (peekFeatureEngines() === null) {
    pendingQualityPref = pref
    return
  }
  const { TIER_ORDER } = requireFeatureEngines().call
  callQualityPref = pref === 'auto' || TIER_ORDER.includes(pref) ? pref : 'auto'
  for (const peerId of [...callLadders.keys()]) {
    applyEffectiveCallTier(peerId)
  }
  notifyCallListeners()
}

/**
 * Issue #320 (task 5) — the Settings ⇄ engine wiring, the #431 seam mold:
 * the SUBSCRIPTION lives in the host (src/bootstrap subscribes to its own
 * settings store); the engine exposes `setQualityPref` as the seam and the
 * host drives it at boot (the persisted preference applies at bind, so a
 * call placed before any picker touch already honors it) and on every
 * picker change (a mid-call change re-applies INSTANTLY — see
 * `setQualityPref`). Reference comparison on the host side: `setSettings`
 * shallow-merges, so unrelated settings writes never re-apply.
 */

/**
 * Issue #400 (task 1) — the preferred capture devices' Settings ⇄ engine
 * wiring, the `callQuality` seam's mold exactly: the host reads its
 * settings store (boot read + ONE subscriber for both fields so the pair
 * can never be half-updated) and hands the pair to this seam. A change to
 * either preference re-reads the pair into the module lets above.
 */
export function setPreferredCaptureDevices(cameraId: string | null, micId: string | null): void {
  preferredCameraId = cameraId
  preferredMicId = micId
}

// ---------------------------------------------------------------------------
// Wire receive paths (the gate order tightens cost: mute → parse → cap →
// fold). Issue #320 (task 3): each swarm runs its OWN mute gate and caps
// (rooms through the connection budgets below; the signal swarm through its
// `signalChannel.ts` handlers, which validate + cap and then call the
// exported `engineHandleCall*` seams) — the `foldCall*` functions are the
// ONE copy of the state-machine/ladder/media logic, host-agnostic.
// ---------------------------------------------------------------------------

/**
 * `call-invite` receive path (room swarm): mute first, then the drop-whole
 * validator, the 4/min/peer rolling cap, then the shared invite fold.
 */
function handleCallInvite(connection: RoomInternals, data: unknown, peerId: string): void {
  const { parseCallInvite, CALL_INVITE_RATE_CAP, RATE_WINDOW_MS } = requireFeatureEngines().call
  if (isMuted(connection, peerId)) return
  const payload = parseCallInvite(data)
  if (payload === null) return
  if (
    !consumeRollingBudget(connection.callInviteTimes, peerId, CALL_INVITE_RATE_CAP, RATE_WINDOW_MS)
  ) {
    return
  }
  foldCallInvite(connection.callHost, peerId, payload)
}

/**
 * The shared invite fold (both swarms): the cross-peer busy sweep (a live
 * call with ANY other peer answers 'busy' without prompting), task 1's
 * same-peer decision table, and finally the consent card — the ringing-in
 * session IS the card, with a 30 s local expiry timer (a stale card is
 * dismissed silently, cancel-equivalent: the caller's own timeout drives
 * its side). A duplicate invite (same callId, still ringing-in) folds to
 * the unchanged session and leaves the timer alone.
 */
function foldCallInvite(host: CallTransportHost, peerId: string, payload: CallInvitePayload): void {
  const { RING_TIMEOUT_MS, decideInboundInvite, reduceCallSession } = requireFeatureEngines().call
  const livePeer = findLiveCallPeer()
  if (livePeer !== null && livePeer !== peerId) {
    host.sendCallAction(
      'call-decline',
      { callId: payload.callId, reason: 'busy' } satisfies CallDeclinePayload,
      peerId,
    )
    return
  }
  // A stale duplicate — the SAME callId while the session is still live — is
  // ignored silently (the reducer would fold it to the unchanged session
  // anyway; dropping here keeps a re-delivery from re-arming the ring).
  const duplicate = callSessions.get(peerId)
  if (
    duplicate !== undefined &&
    isLiveCallPhase(duplicate.phase) &&
    duplicate.callId === payload.callId
  ) {
    return
  }
  const now = Date.now()
  const decision = decideInboundInvite({
    session: callSessions.get(peerId) ?? null,
    peerCooldownUntil: callCooldowns.get(peerId) ?? null,
    now,
  })
  if (decision.action === 'drop') return
  if (decision.action === 'busy') {
    host.sendCallAction(
      'call-decline',
      { callId: payload.callId, reason: 'busy' } satisfies CallDeclinePayload,
      peerId,
    )
    return
  }
  const current = callSessions.get(peerId) ?? null
  const next = reduceCallSession(
    current,
    { kind: 'invite-received', callId: payload.callId, peerId, media: payload.media, at: now },
    now,
  )
  if (next === null || next === current) return
  callSessions.set(peerId, next)
  callConnections.set(peerId, host)
  callHints.delete(peerId)
  clearCallTimer(peerId)
  callTimers.set(
    peerId,
    setTimeout(() => {
      fireInboundRingExpiry(peerId, payload.callId)
    }, RING_TIMEOUT_MS),
  )
  notifyCallListeners()
}

/** The callee's 30 s ring expiry: the stale card disappears without a trace. */
function fireInboundRingExpiry(peerId: string, callId: string): void {
  callTimers.delete(peerId)
  const session = callSessions.get(peerId)
  if (session === undefined || session.callId !== callId || session.phase !== 'ringing-in') return
  // Issue #342 (task 3) — the inbound ring expired unanswered: the card
  // disappears without a trace, so the missed counter is the one honest
  // trace the stats keep of it.
  noteCallStatsEvent(callConnections.get(peerId), { kind: 'call-missed' })
  callSessions.delete(peerId)
  callConnections.delete(peerId)
  notifyCallListeners()
}

/**
 * `call-accept` receive path (room swarm, the caller side): mute → parse →
 * the shared accept fold.
 */
function handleCallAccept(connection: RoomInternals, data: unknown, peerId: string): void {
  const { parseCallAccept } = requireFeatureEngines().call
  if (isMuted(connection, peerId)) return
  const payload = parseCallAccept(data)
  if (payload === null) return
  foldCallAccept(connection.callHost, peerId, payload)
}

/**
 * The shared accept fold (the caller side, both swarms): the ring timer dies
 * and the LOCAL stream (captured at placeCall) attaches targeted with the
 * call metadata. Media negotiation only ever starts AFTER an accept (R6);
 * the remote one arrives through `onPeerStream`, and the session goes active
 * when both directions are attached.
 */
function foldCallAccept(host: CallTransportHost, peerId: string, payload: CallAcceptPayload): void {
  const { reduceCallSession } = requireFeatureEngines().call
  const current = callSessions.get(peerId)
  if (current === undefined) return
  const now = Date.now()
  const next = reduceCallSession(
    current,
    { kind: 'accept-received', callId: payload.callId, granted: payload.media, at: now },
    now,
  )
  if (next === null || next === current) return
  callSessions.set(peerId, next)
  callConnections.set(peerId, host)
  clearCallTimer(peerId)
  ensureCallLadder(peerId, next.grantedMedia)
  attachCallLocalStream(host, peerId, payload.callId)
  tryFoldCallMediaEstablished(peerId)
  notifyCallListeners()
}

/**
 * `call-decline` receive path (room swarm, the caller side): mute → parse →
 * the shared decline fold — the refusal ends the ringing-out session with
 * the payload reason and latches the re-invite cooldown for that peer (the
 * `noteDecline` latch, memory-only).
 */
function handleCallDecline(connection: RoomInternals, data: unknown, peerId: string): void {
  const { parseCallDecline } = requireFeatureEngines().call
  if (isMuted(connection, peerId)) return
  const payload = parseCallDecline(data)
  if (payload === null) return
  foldCallDecline(peerId, payload)
}

/** The shared decline fold (the caller side, both swarms). */
function foldCallDecline(peerId: string, payload: CallDeclinePayload): void {
  const { noteDecline, reduceCallSession } = requireFeatureEngines().call
  const current = callSessions.get(peerId)
  if (current === undefined) return
  const now = Date.now()
  const next = reduceCallSession(
    current,
    { kind: 'decline-received', reason: payload.reason, at: now },
    now,
  )
  if (next === null || next === current) return
  callSessions.set(peerId, next)
  // Issue #342 (task 3) — the remote's explicit refusal of our outbound ring:
  // the payload reason ('declined' | 'busy' | 'unsupported') IS the end
  // reason, so the engine can prove the decline.
  noteCallStatsSessionEnd(callConnections.get(peerId), current, next)
  callCooldowns.set(peerId, noteDecline(callCooldowns.get(peerId) ?? null, now))
  clearCallTimersAndMedia(peerId)
  notifyCallListeners()
}

/**
 * `call-cancel` receive path (room swarm, the callee side): mute → parse →
 * the shared cancel fold — the engine matches the payload's callId BEFORE
 * the fold (the pure `cancel-received` event carries no id, so a stale
 * cancel from a previous call must never dismiss a NEW ringing-in card). A
 * matched cancel deletes the card: a cancelled ring leaves no session
 * behind.
 */
function handleCallCancel(connection: RoomInternals, data: unknown, peerId: string): void {
  const { parseCallCancel } = requireFeatureEngines().call
  if (isMuted(connection, peerId)) return
  const payload = parseCallCancel(data)
  if (payload === null) return
  foldCallCancel(peerId, payload)
}

/** The shared cancel fold (the callee side, both swarms). */
function foldCallCancel(peerId: string, payload: CallCancelPayload): void {
  const { reduceCallSession } = requireFeatureEngines().call
  const current = callSessions.get(peerId)
  if (current === undefined || current.callId !== payload.callId) return
  const now = Date.now()
  const next = reduceCallSession(current, { kind: 'cancel-received', at: now }, now)
  if (next === current) return
  // Issue #342 (task 3) — the caller aborted before an answer: the callee's
  // honest view of that ring is a missed call (a cancelled ring leaves no
  // session, so the event carries the whole fact).
  noteCallStatsEvent(callConnections.get(peerId), { kind: 'call-missed' })
  clearCallTimersAndMedia(peerId)
  callSessions.delete(peerId)
  notifyCallListeners()
}

/**
 * `call-hangup` receive path (room swarm, either direction): mute → parse →
 * the shared hangup fold — the idempotent terminator: the fold ends a live
 * session ('hung-up') and the full local teardown runs EVEN when the session
 * was already ended locally, so a late hangup after a timeout still stops
 * every track the fold could not reach.
 */
function handleCallHangup(connection: RoomInternals, data: unknown, peerId: string): void {
  const { parseCallHangup } = requireFeatureEngines().call
  if (isMuted(connection, peerId)) return
  const payload = parseCallHangup(data)
  if (payload === null) return
  foldCallHangup(peerId, payload)
}

/** The shared hangup fold (either direction, both swarms). */
function foldCallHangup(peerId: string, payload: CallHangupPayload): void {
  const { reduceCallSession } = requireFeatureEngines().call
  const current = callSessions.get(peerId)
  if (current === undefined || current.callId !== payload.callId) return
  const now = Date.now()
  const next = reduceCallSession(current, { kind: 'hangup-received', at: now }, now)
  if (next !== null && next !== current) {
    callSessions.set(peerId, next)
    // Issue #342 (task 3) — an active call ended by the peer's hang-up adds
    // its measured talk time; a pre-active hang-up adds nothing.
    noteCallStatsSessionEnd(callConnections.get(peerId), current, next)
  }
  clearCallTimersAndMedia(peerId)
  notifyCallListeners()
}

/**
 * `call-q` receive path (room swarm): mute → parse → the 30/min/peer cap →
 * the shared quality fold.
 */
function handleCallQuality(connection: RoomInternals, data: unknown, peerId: string): void {
  const { parseCallQuality, CALL_Q_RATE_CAP, RATE_WINDOW_MS } = requireFeatureEngines().call
  if (isMuted(connection, peerId)) return
  const payload = parseCallQuality(data)
  if (payload === null) return
  if (!consumeRollingBudget(connection.callQTimes, peerId, CALL_Q_RATE_CAP, RATE_WINDOW_MS)) {
    return
  }
  foldCallQuality(peerId, payload)
}

/**
 * The shared quality fold (both swarms): the live, callId-matched session →
 * the nudge is stored as a sending-tier CEILING (latest wins, a higher one
 * lifts) and the tier is re-applied at once.
 */
function foldCallQuality(peerId: string, payload: CallQualityPayload): void {
  const session = callSessions.get(peerId)
  if (session === undefined || session.callId !== payload.callId) return
  if (session.phase !== 'connecting' && session.phase !== 'active') return
  callNudgeCeilings.set(peerId, payload.tier)
  applyEffectiveCallTier(peerId)
  notifyCallListeners()
}

/**
 * The room swarm's inbound-stream delivery (the signal swarm folds through
 * the exported seam below): the shared stream fold.
 */
function handleCallPeerStream(
  connection: RoomInternals,
  stream: MediaStream,
  context: { peerId: string; metadata?: unknown },
): void {
  foldCallPeerStream(connection.callHost, context.peerId, stream, context.metadata)
}

/**
 * The shared inbound-stream fold (both swarms), the two-kind matrix (issue
 * #395, task 2). The metadata must be a plain object carrying a string
 * callId that matches THIS peer's live session — a stream whose metadata
 * matches no live call is ignored, never rendered (R7). Then the metadata's
 * `kind` picks the branch:
 *
 *  - `kind: 'call'` or NO kind at all (old builds never send `kind` — the
 *    strict backward-compat pin): the camera leg, accepted only while the
 *    session is `connecting`. A matching stream becomes the remote leg and
 *    the session goes active when both directions are attached.
 *  - `kind: 'screen'`: the peer's screen share, accepted in BOTH media
 *    phases (`connecting` and `active` — a share typically arrives after the
 *    call is already active) and never during the ringing phases (R6 — no
 *    media before consent). It lands ONLY on `media.remoteScreen`: the
 *    camera leg, the video sender and the established transition stay
 *    untouched (a screen stream alone never flips the phase — that gate is
 *    the camera streams both ways). A second screen stream replaces the ref
 *    tolerantly (can't happen in v1 — one share per call — but the fold
 *    never throws), and the replaced stream's tracks are never stopped
 *    locally: the peer's own removeStream/hangup owns the remote lifecycle.
 *  - any other kind: ignored silently (an unknown stream is never rendered,
 *    R7).
 */
function foldCallPeerStream(
  host: CallTransportHost,
  peerId: string,
  stream: MediaStream,
  metadata: unknown,
): void {
  if (typeof metadata !== 'object' || metadata === null) return
  const parsed = metadata as { callId?: unknown; kind?: unknown }
  if (typeof parsed.callId !== 'string') return
  const isScreen = parsed.kind === 'screen'
  // The camera leg is `kind: 'call'` or the absent kind of the pre-#395
  // builds; every other value is garbage/unknown and folds nothing.
  if (!isScreen && parsed.kind !== 'call' && parsed.kind !== undefined) return
  const session = callSessions.get(peerId)
  if (session === undefined || session.callId !== parsed.callId) return
  const media = callMedia.get(peerId)
  if (media === undefined) return
  if (isScreen) {
    // Both media phases only — never during the ring (R6: no media before
    // consent), and never the established transition (the camera gate).
    if (session.phase !== 'connecting' && session.phase !== 'active') return
    media.remoteScreen = stream
    notifyCallListeners()
    return
  }
  if (session.phase !== 'connecting') return
  media.remote = stream
  resolveCallVideoSender(host, peerId)
  tryFoldCallMediaEstablished(peerId)
  notifyCallListeners()
}

// ---------------------------------------------------------------------------
// Auxiliary-host receive seams (issue #320, task 3) — the signal swarm's
// handlers in `lib/p2p/signalChannel.ts` run the swarm's own gates (the
// keys-derived fp route-nothing rule, the mute gate BEFORE parsing, the
// swarm-level rolling caps on `callInviteTimes`/`callQTimes`) and then fold
// the VALIDATED payload here, into the SAME engine state the room swarm
// uses. An unknown host id (swarm already left) drops silently.
// ---------------------------------------------------------------------------

/** The shared invite fold for a registered auxiliary host. */
export function engineHandleCallInvite(
  hostId: string,
  peerId: string,
  payload: CallInvitePayload,
): void {
  const host = callTransportHosts.get(hostId)
  if (host === undefined) return
  foldCallInvite(host, peerId, payload)
}

/** The shared accept fold for a registered auxiliary host. */
export function engineHandleCallAccept(
  hostId: string,
  peerId: string,
  payload: CallAcceptPayload,
): void {
  const host = callTransportHosts.get(hostId)
  if (host === undefined) return
  foldCallAccept(host, peerId, payload)
}

/** The shared decline fold for a registered auxiliary host. */
export function engineHandleCallDecline(
  hostId: string,
  peerId: string,
  payload: CallDeclinePayload,
): void {
  if (!callTransportHosts.has(hostId)) return
  foldCallDecline(peerId, payload)
}

/** The shared cancel fold for a registered auxiliary host. */
export function engineHandleCallCancel(
  hostId: string,
  peerId: string,
  payload: CallCancelPayload,
): void {
  if (!callTransportHosts.has(hostId)) return
  foldCallCancel(peerId, payload)
}

/** The shared hangup fold for a registered auxiliary host. */
export function engineHandleCallHangup(
  hostId: string,
  peerId: string,
  payload: CallHangupPayload,
): void {
  if (!callTransportHosts.has(hostId)) return
  foldCallHangup(peerId, payload)
}

/** The shared quality fold for a registered auxiliary host. */
export function engineHandleCallQuality(
  hostId: string,
  peerId: string,
  payload: CallQualityPayload,
): void {
  if (!callTransportHosts.has(hostId)) return
  foldCallQuality(peerId, payload)
}

/** The shared inbound-stream fold for a registered auxiliary host. */
export function engineHandleCallPeerStream(
  hostId: string,
  peerId: string,
  stream: MediaStream,
  metadata: unknown,
): void {
  const host = callTransportHosts.get(hostId)
  if (host === undefined) return
  foldCallPeerStream(host, peerId, stream, metadata)
}

// ---------------------------------------------------------------------------
// Media attach and the active transition
// ---------------------------------------------------------------------------

/** Best-effort targeted attach of the local stream with the call metadata. */
function attachCallLocalStream(host: CallTransportHost, peerId: string, callId: string): void {
  const media = callMedia.get(peerId)
  if (media === undefined) return
  host.addStream(media.local, peerId, { callId, kind: 'call' })
}

/** Resolves the bound peer connection's video sender once, for the ceilings. */
function resolveCallVideoSender(host: CallTransportHost, peerId: string): void {
  const media = callMedia.get(peerId)
  if (media === undefined || media.videoSender !== null) return
  try {
    const peerConnection = host.peerConnection(peerId)
    if (peerConnection === null || typeof peerConnection.getSenders !== 'function') return
    media.videoSender =
      peerConnection.getSenders().find((sender) => sender.track?.kind === 'video') ?? null
  } catch {
    // An unusable handle leaves the sender unresolved: the ceiling step is
    // omitted honestly, never guessed.
  }
}

/**
 * The active transition: both directions' streams are attached while the
 * session is connecting → the fold stamps `activeAt`, the ladder opens (the
 * granted media's tier), the ~2 s stats loop arms and the starting tier
 * applies at once.
 */
function tryFoldCallMediaEstablished(peerId: string): void {
  const { reduceCallSession } = requireFeatureEngines().call
  const session = callSessions.get(peerId)
  if (session === undefined || session.phase !== 'connecting') return
  const media = callMedia.get(peerId)
  if (media === undefined || media.remote === null) return
  const now = Date.now()
  const next = reduceCallSession(session, { kind: 'media-established', at: now }, now)
  if (next === null || next === session) return
  callSessions.set(peerId, next)
  // Issue #342 (task 3) — the honest "answered": media established both
  // ways on an INBOUND call. An accept whose media never establishes is not
  // an answer (it counts as failed if it dies connecting); the outbound
  // half of the handshake counts as placed at the invite.
  if (next.direction === 'in') {
    noteCallStatsEvent(callConnections.get(peerId), { kind: 'call-answered' })
  }
  ensureCallLadder(peerId, next.grantedMedia)
  startCallStatsLoop(peerId)
  applyEffectiveCallTier(peerId)
}

// ---------------------------------------------------------------------------
// The ~2 s quality loop (extends the #295/#321 sampler — ONE parse path)
// ---------------------------------------------------------------------------

function startCallStatsLoop(peerId: string): void {
  if (callStatsLoops.has(peerId)) return
  const id = setInterval(() => {
    void runCallStatsTick(peerId)
  }, CALL_STATS_INTERVAL_MS)
  callStatsLoops.set(peerId, id)
}

/**
 * One loop tick: the live session's bound connection is sampled through the
 * SHARED `samplePeerStatsReport` guard (never a second parse path), the
 * parsed report diffs against the previous sample, the judge classifies and
 * the ladder steps — then the effective tier applies and a sustained-bad
 * verdict nudges the peer. A tick with no determinable evidence (no peer
 * connection — the offline case —, a throwing sample, a report with nothing
 * readable) yields NO decision (R7): the loop keeps ticking, honest zeros
 * stay absent.
 */
async function runCallStatsTick(peerId: string): Promise<void> {
  const session = callSessions.get(peerId)
  if (session === undefined || session.phase !== 'active') {
    stopCallStatsLoop(peerId)
    return
  }
  const host = callConnections.get(peerId)
  // A transport torn down mid-call yields no evidence: the tick skips, it
  // never decides (the `sampleStatsWireBytes` mold).
  if (host === undefined) return
  const { initialLadderState, judgeCallSample, parseCallStatsReport, stepCallLadder } = requireFeatureEngines().call
  let peerConnection: RTCPeerConnection | null = null
  try {
    peerConnection = host.peerConnection(peerId)
  } catch {
    peerConnection = null
  }
  if (peerConnection === null) return
  const report = await samplePeerStatsReport(peerConnection)
  // The await raced an end/teardown: the session's fate is re-checked.
  const live = callSessions.get(peerId)
  if (live === undefined || live.phase !== 'active') return
  if (report === null) return
  const sample = parseCallStatsReport(report, callPrevSamples.get(peerId) ?? null)
  if (sample === undefined) return
  callPrevSamples.set(peerId, sample)
  const verdict = judgeCallSample(sample)
  callLastVerdicts.set(peerId, verdict)
  const now = Date.now()
  const current =
    callLadders.get(peerId) ??
    initialLadderState(live.grantedMedia === 'av' ? 'medium' : 'audio-only', now)
  // Sustained bad evidence = this verdict makes the streak reach the
  // ladder's own drop point (two consecutive bad samples) — checked BEFORE
  // the step, whose drop resets the streak.
  const sustainedBad = verdict === 'bad' && current.badStreak + 1 >= 2
  const ladder = stepCallLadder(current, verdict, now)
  callLadders.set(peerId, ladder)
  applyEffectiveCallTier(peerId)
  // Receiver nudge: sustained bad evidence tells the PEER to ease its
  // sending — the tier one below the effective tier this side just applied
  // (the symmetric ladders' honest local proxy of the peer's sending state),
  // or the audio-only floor itself. Directed at the counterpart, never
  // broadcast.
  if (sustainedBad) {
    sendCallQualityNudge(host, peerId, live.callId)
  }
  notifyCallListeners()
}

/** Sends the directed `call-q` nudge for a sustained-bad verdict. */
function sendCallQualityNudge(host: CallTransportHost, peerId: string, callId: string): void {
  const { TIER_ORDER } = requireFeatureEngines().call
  const applied = callAppliedTiers.get(peerId) ?? callLadders.get(peerId)?.tier ?? 'audio-only'
  const index = TIER_ORDER.indexOf(applied)
  const nudged = TIER_ORDER[Math.max(0, index - 1)]
  host.sendCallAction('call-q', { callId, tier: nudged } satisfies CallQualityPayload, peerId)
}

/**
 * Issue #320 (task 5) — the call engine's branch of the netWatch transition
 * hook (called from `handleNetWatchTransition`, the same pass that stamps
 * `statsNetOnline`; the pure policy in netWatch.ts is untouched). Memory
 * only — nothing is persisted, and recovery never re-rings:
 *
 * - `offline` (any live phase — ringing both ways, connecting, active): the
 *   honest, VISIBLE degradation — the `'offline'` hint goes up for the live
 *   call (task 4's CallBar renders the warning line). The stats loop keeps
 *   running (a tick with no peer connection yields no evidence and decides
 *   nothing, R7 — the ladder is never steered by absence). NEVER an
 *   auto-cancel and NEVER a re-ring: the call stays up, and the peer-leave
 *   → `'failed'` end stays the honest terminator if the peer truly vanished.
 * - `online`: the hint comes down and ONE immediate stats tick is forced for
 *   the live call — a single re-judge now, then the ladder resumes its
 *   normal ~2 s cadence (ladder state is NOT reset: the hysteresis windows
 *   and any dwell continue undisturbed). With no live call the transition
 *   is a no-op here.
 */
function handleCallNetWatchTransition(transition: NetWatchTransition): void {
  if (transition !== 'offline' && transition !== 'online') return
  const livePeerId = findLiveCallPeer()
  if (livePeerId === null) return
  if (transition === 'offline') {
    if (callHints.get(livePeerId) === 'offline') return
    callHints.set(livePeerId, 'offline')
    notifyCallListeners()
    return
  }
  const hinted = callHints.get(livePeerId) === 'offline'
  if (hinted) {
    callHints.delete(livePeerId)
    notifyCallListeners()
  }
  // The one forced re-judge (fire-and-forget: the tick guards its own live
  // session and samples through the shared seam; the await inside resolves
  // on the microtask queue — no timer involved).
  void runCallStatsTick(livePeerId)
}

/**
 * The tier that must ACTUALLY apply: the manual preference clamps the
 * ladder's tier (`'auto'` follows it, a named tier pins it exactly), then
 * the peer's nudge ceiling takes the LOWER of the two in `TIER_ORDER` — the
 * nudged tier is a ceiling, and a newer higher nudge lifts the clamp.
 */
function effectiveCallTier(peerId: string, ladderTier: CallTier): CallTier {
  const { effectiveTier, TIER_ORDER } = requireFeatureEngines().call
  let tier = effectiveTier(callQualityPref, ladderTier)
  const ceiling = callNudgeCeilings.get(peerId)
  if (ceiling !== undefined) {
    const clamped: CallTier | undefined =
      TIER_ORDER[Math.min(TIER_ORDER.indexOf(tier), TIER_ORDER.indexOf(ceiling))]
    if (clamped !== undefined) tier = clamped
  }
  return tier
}

/** Applies the effective tier when it CHANGED (first application included). */
function applyEffectiveCallTier(peerId: string): void {
  const session = callSessions.get(peerId)
  if (session === undefined || session.phase !== 'active') return
  const ladder = callLadders.get(peerId)
  if (ladder === undefined) return
  const tier = effectiveCallTier(peerId, ladder.tier)
  if (callAppliedTiers.get(peerId) === tier) return
  callAppliedTiers.set(peerId, tier)
  applyCallTierToMedia(peerId, tier)
}

/**
 * Applies one tier to the live media: the video track's enabled flip (the
 * `audio-only` floor drops video at zero bandwidth, no renegotiation; a
 * recovery re-enables), the capture constraints (`applyConstraints`, guarded)
 * and the sender ceiling (`encodings[0].maxBitrate` +
 * `degradationPreference: 'maintain-framerate'` via `setParameters`,
 * guarded). AUDIO parameters are never touched (R9): audio never drops, and
 * native Opus adapts on its own. Every failed step is omitted honestly —
 * never a crash.
 *
 * Issue #395 (task 4) — the screen share is deliberately OUT of reach here:
 * this application reads `media.local` only, while the share rides its own
 * separate MediaStream (`media.localScreen`, a second-tagged attach whose
 * sender carries the attach-time `CALL_SCREEN_MAX_BITRATE` ceiling from
 * `applyCallScreenCeiling`). No tier step can ever disable the screen track
 * or re-touch the screen sender's parameters: the camera stays the ladder's
 * first drop — the screen is never ladder-blanked.
 */
function applyCallTierToMedia(peerId: string, tier: CallTier): void {
  const { CALL_TIERS } = requireFeatureEngines().call
  // The handles destructure is the whole reach of a tier step: `local` (the
  // camera leg) and `videoSender` (its resolved sender). `localScreen` is a
  // separate MediaStream — structurally unreachable below (issue #395).
  const media = callMedia.get(peerId)
  if (media === undefined) return
  const config = CALL_TIERS[tier]
  const videoTrack = media.local.getVideoTracks()[0] ?? null
  if (videoTrack !== null) {
    if (!config.video) {
      try {
        videoTrack.enabled = false
      } catch {
        // A dead track is left as-is — the next tier change retries.
      }
    } else {
      try {
        videoTrack.enabled = true
      } catch {
        // Same policy.
      }
      if (config.maxHeight !== undefined || config.maxFps !== undefined) {
        try {
          void Promise.resolve(
            videoTrack.applyConstraints({ height: config.maxHeight, frameRate: config.maxFps }),
          ).catch(() => {
            // A failed capture clamp is omitted honestly.
          })
        } catch {
          // Same policy for synchronous fakes.
        }
      }
    }
  }
  const sender = media.videoSender
  if (sender !== null && config.video && typeof config.maxVideoBitrate === 'number') {
    try {
      const parameters = sender.getParameters()
      const encoding: RTCRtpEncodingParameters | undefined = parameters.encodings[0]
      if (encoding !== undefined) {
        encoding.maxBitrate = config.maxVideoBitrate
        parameters.degradationPreference = 'maintain-framerate'
        void Promise.resolve(sender.setParameters(parameters)).catch(() => {
          // A failed ceiling is omitted honestly.
        })
      }
    } catch {
      // Same policy for synchronous fakes.
    }
  }
}

// ---------------------------------------------------------------------------
// Teardown — every ending funnels through the same cleanup
// ---------------------------------------------------------------------------

/**
 * The media/timer/map cleanup of a call whose session fold already happened
 * (or needed none): stops EVERY track of the local and the remote stream,
 * removes the local stream best-effort, clears the ring timer and the stats
 * loop and deletes the per-peer engine entries. The SESSION ROW survives
 * (the UI's transient "Call ended · duration" line) — deleting it is the
 * caller's explicit decision (a cancelled/declined ring leaves no session).
 * Idempotent: late calls (the hangup terminator) contribute nothing.
 *
 * Issue #395 (task 1) — a live screen share dies here too, through the SAME
 * internal stop path the explicit stop uses (best-effort detach, every track
 * stopped, the `ended` listener removed): every ending funnels through this
 * pass — hangup fold, failed fold, decline/cancel folds, the ring timeout,
 * `teardownConnection`'s bound-call sweep, the panic `abortAllRooms`, identity
 * regeneration and `unregisterCallTransportHost`'s bound-call end — so "zero
 * live tracks left" includes the screen stream in ALL sweep passes.
 */
function clearCallTimersAndMedia(peerId: string): void {
  clearCallTimer(peerId)
  stopCallStatsLoop(peerId)
  stopScreenShareInternal(peerId)
  const host = callConnections.get(peerId)
  const media = callMedia.get(peerId)
  if (media !== undefined) {
    // Issue #395 (task 2) — the remote screen ref dies with the handles here;
    // its tracks join the same best-effort stop as the camera leg's (the
    // peer's own removeStream/hangup owns the remote lifecycle — this local
    // stop only guarantees zero live tracks left behind).
    for (const stream of [media.local, media.remote, media.remoteScreen]) {
      if (stream === null) continue
      try {
        for (const track of stream.getTracks()) track.stop()
      } catch {
        // A fake/dead stream contributes nothing to stop.
      }
    }
    if (host !== undefined) {
      host.removeStream(media.local, peerId)
    }
  }
  callMedia.delete(peerId)
  callLadders.delete(peerId)
  callPrevSamples.delete(peerId)
  callNudgeCeilings.delete(peerId)
  callAppliedTiers.delete(peerId)
  callLastVerdicts.delete(peerId)
  callConnections.delete(peerId)
}

/**
 * Ends a call locally, folding the terminal event while the session is still
 * live (`local-hangup` → 'hung-up', `call-failed` → 'failed'), then the
 * shared cleanup. Sends nothing — senders dispatch their own action first.
 */
function endCallLocally(peerId: string, fold: 'local-hangup' | 'call-failed' | null): void {
  const { reduceCallSession } = requireFeatureEngines().call
  if (fold !== null) {
    const session = callSessions.get(peerId)
    if (session !== undefined) {
      const now = Date.now()
      const next = reduceCallSession(session, { kind: fold, at: now }, now)
      if (next !== null && next !== session) {
        callSessions.set(peerId, next)
        // Issue #342 (task 3) — an active call adds its measured talk time
        // on ANY later end (a mid-call drop is an ended conversation, not a
        // second outcome); a pre-active 'call-failed' counts the failed row.
        noteCallStatsSessionEnd(callConnections.get(peerId), session, next)
      }
    }
  }
  clearCallTimersAndMedia(peerId)
  notifyCallListeners()
}

/**
 * The sweep half of `teardownConnection`: every call whose sending path was
 * THIS connection — matched through the room host's stable id
 * (`room:<roomId>`, issue #320 task 3's generalized binding).
 */
function endCallsBoundToConnection(connection: RoomInternals): void {
  const hostId = `room:${connection.roomId}`
  for (const [peerId, host] of [...callConnections]) {
    if (host.id !== hostId) continue
    endCallLocally(peerId, 'call-failed')
  }
}

/**
 * The full-sweep half shared by the panic wipe (`abortAllRooms`) and identity
 * regeneration: every live call ends 'failed' (the wire identity or the whole
 * session is gone), and the ENDED rows, the cooldowns and the hints die too —
 * state announced under the old identity or the wiped session is meaningless
 * afterwards.
 */
function endAllCallsOnSweep(): void {
  for (const peerId of [...callSessions.keys()]) {
    endCallLocally(peerId, 'call-failed')
  }
  callSessions.clear()
  callCooldowns.clear()
  callHints.clear()
  notifyCallListeners()
}

// ---------------------------------------------------------------------------
// Engine snapshot seam (plain data only — the §12.9 R1 parity)
// ---------------------------------------------------------------------------

/** The engine's read-out for the UI (task 5 renders it; R1: plain data). */
export interface CallEngineSnapshot {
  /** Every session row by peerId, ended rows included. */
  readonly sessions: Readonly<Record<string, CallSession>>
  /** The ONE live call's peer, when any exists. */
  readonly livePeerId: string | null
  /**
   * The live media refs the UI renders via `srcObject` (never the tracks).
   * Issue #395 adds the screen state: `localScreen` is the local share's
   * stream ref when live (the same discipline as `local`/`remote`),
   * `screenSharing` its boolean read, and `remoteScreen` the peer's screen
   * stream once the receive path folds it (task 2).
   */
  readonly media: Readonly<
    Record<
      string,
      {
        local: MediaStream | null
        remote: MediaStream | null
        localScreen: MediaStream | null
        screenSharing: boolean
        remoteScreen: MediaStream | null
      }
    >
  >
  /** The live call's local track states; null when no live call or track. */
  readonly micEnabled: boolean | null
  readonly cameraEnabled: boolean | null
  /** Per-peer quality read-out: the applied tier, the pref, the last verdict. */
  readonly quality: Readonly<
    Record<
      string,
      { tier: CallTier; pref: CallQualityPref; verdict: SampleVerdict | null; parked: boolean; nudged: boolean }
    >
  >
  /**
   * The honest call hints (task 4 renders the "no answer" line; task 5
   * adds the live-call `'offline'` outage warning).
   */
  readonly hints: Readonly<Record<string, 'timeout' | 'offline' | null>>
}

/**
 * The engine's read-out, rebuilt on every read (no live references): the
 * session snapshots, the media refs the UI renders via `srcObject`, the
 * track toggles, the per-peer quality state and the hints. No RTC surface
 * and no MediaStream tracks escape (R1, the §12.9 parity).
 */
export function getCallSnapshot(): CallEngineSnapshot {
  const sessions: Record<string, CallSession> = {}
  for (const [peerId, session] of callSessions) sessions[peerId] = session
  const media: Record<
    string,
    {
      local: MediaStream | null
      remote: MediaStream | null
      localScreen: MediaStream | null
      screenSharing: boolean
      remoteScreen: MediaStream | null
    }
  > = {}
  for (const [peerId, handles] of callMedia) {
    media[peerId] = {
      local: handles.local,
      remote: handles.remote,
      // Issue #395 — the local share's stream ref and its boolean read, plus
      // (task 2) the peer's screen stream folded from the `kind: 'screen'`
      // inbound leg.
      localScreen: handles.localScreen,
      screenSharing: handles.localScreen !== null,
      remoteScreen: handles.remoteScreen,
    }
  }
  const quality: Record<
    string,
    { tier: CallTier; pref: CallQualityPref; verdict: SampleVerdict | null; parked: boolean; nudged: boolean }
  > = {}
  for (const [peerId, ladder] of callLadders) {
    quality[peerId] = {
      tier: callAppliedTiers.get(peerId) ?? ladder.tier,
      pref: callQualityPref,
      verdict: callLastVerdicts.get(peerId) ?? null,
      parked: ladder.parked,
      nudged: callNudgeCeilings.has(peerId),
    }
  }
  const hints: Record<string, 'timeout' | 'offline' | null> = {}
  for (const [peerId, hint] of callHints) hints[peerId] = hint
  const livePeerId = findLiveCallPeer()
  let micEnabled: boolean | null = null
  let cameraEnabled: boolean | null = null
  if (livePeerId !== null) {
    const handles = callMedia.get(livePeerId)
    if (handles !== undefined) {
      const audioTrack = handles.local.getAudioTracks()[0] ?? null
      const videoTrack = handles.local.getVideoTracks()[0] ?? null
      micEnabled = audioTrack !== null ? audioTrack.enabled : null
      cameraEnabled = videoTrack !== null ? videoTrack.enabled : null
    }
  }
  return { sessions, livePeerId, media, micEnabled, cameraEnabled, quality, hints }
}

/**
 * Test-only reset: the engine starts pristine — sessions, cooldowns, ladders,
 * media handles, timers, listeners, the injected factories (media + screen)
 * and the preference. Never call from production code.
 */
function resetCallEngineState(): void {
  for (const peerId of [...callTimers.keys()]) clearCallTimer(peerId)
  for (const peerId of [...callStatsLoops.keys()]) stopCallStatsLoop(peerId)
  callSessions.clear()
  callCooldowns.clear()
  callLadders.clear()
  callPrevSamples.clear()
  callNudgeCeilings.clear()
  callMedia.clear()
  callConnections.clear()
  // Issue #320 (task 3) — the auxiliary-host registry starts pristine too
  // (the signal swarm re-registers at its own rejoin; the reset above ended
  // every call, so no host-bound session survives).
  callTransportHosts.clear()
  callAppliedTiers.clear()
  callLastVerdicts.clear()
  callHints.clear()
  callListeners.clear()
  callQualityPref = 'auto'
  // Issue #400 (task 1) — the preferred-device pair re-defaults with the
  // quality pref (the store side is re-defaulted by resetManagerForTests'
  // DEFAULT_SETTINGS setState, which also re-fires the subscription).
  preferredCameraId = null
  preferredMicId = null
  setCallMediaStreamFactory(null)
  // Issue #395 (task 1) — the screen seam starts pristine too; the screen
  // stream refs and their ended listeners live on the callMedia rows (cleared
  // above, with every track already stopped by the bound-call sweeps the
  // teardown loop ran), so no lingering screen state survives the reset.
  setCallScreenStreamFactory(null)
  // Issue #400 (task 2) — the enumeration seam starts pristine too: every
  // devicechange listener clears BEFORE the seam swap (a swap re-attaches its
  // relay while listeners exist), then the injected seam is dropped — the
  // relay's detach rides the swap itself (the reset discipline).
  mediaDeviceChangeListeners.clear()
  setMediaDeviceEnumerationSeam(null)
}

/**
 * Module-load wiring (the fileTransfer.ts mold): identity regeneration ends
 * every call — the media paths and every peerId were announced under the OLD
 * identity's transport peers, so nothing of the call survives the RF-07
 * sweep (zero live tracks left). Wiring, never disposable listener state.
 */
onSessionIdentityRegenerated(function endCallsOnIdentityRegeneration() {
  endAllCallsOnSweep()
})

function teardownConnection(connection: RoomInternals): void {
  disarmErrorHeuristic(connection)
  // Issue #103 (spec §12.4) — the room's file-transfer host dies with the
  // connection and its active transfers fail locally (no file-abort: the
  // channels are going away).
  // Issue #437 — null-safe: connections imply a join (engines loaded); the
  // guard only covers a defensive teardown before any load.
  peekFeatureEngines()?.files.roomTornDown(connection.roomId)
  // Issue #300 (spec §12.7, R2) — the board is memory-only per conversation:
  // it dies with the connection here (leave, the panic wipe, test reset all
  // run this pass), joining the same sweep as the file-transfer host. The
  // room's change subscribers are dropped with it (a dead conversation has
  // no board to notify about); unsubscribes after teardown stay harmless.
  connection.board = null
  boardChangeListeners.delete(connection.roomId)
  // M4 (RF-05) — leaving discards the room key: the password and its derived
  // key exist only for the lifetime of the connection.
  connection.roomKey = null
  connection.sendChain = Promise.resolve()
  if (connection.receiptTimer !== null) {
    clearTimeout(connection.receiptTimer)
    connection.receiptTimer = null
  }
  connection.pendingReceipts.clear()
  // Issue #301 (task 3, R7) — the room's unacked chats die with the
  // connection, and DM entries whose peer shares no other active room drop
  // with it (the pendingChats-on-teardown precedent; leaveRoom already
  // removed the connection from the map, so the reachability scan below
  // sees the post-leave world).
  connection.unackedChats.clear()
  pruneUnreachableDmEntries()
  connection.pendingChats = []
  // Issue #102 phase 3 — an unflushed history ask dies with the connection
  // (a leave before any peer joined simply loses the ask; the next join may
  // ask again, budget fresh).
  connection.pendingHistReq = null
  if (connection.typingTimer !== null) {
    clearInterval(connection.typingTimer)
    connection.typingTimer = null
  }
  // Issue #320 (task 2) — every call whose sending path was THIS connection
  // dies with it (room leave, the panic wipe's per-room pass, the test
  // reset): 'call-failed' folded honestly, every live track stopped, no
  // packets to a departing transport. The room's inbound-stream subscription
  // detaches too.
  endCallsBoundToConnection(connection)
  // Issue #321 (task 2, R2) — the room's stats fold (counters + per-peer
  // wire readings) dies with the conversation in the same sweep. Issue #342
  // (task 3) — AFTER the bound calls' 'call-failed'/talk-time folds above,
  // so the endings land in the dying fold instead of resurrecting a deleted
  // one (the file-transfer host's ending-first order at the top of this
  // pass).
  statsRoomTornDown(connection.roomId)
  // Issue #142 — 0.27 subscriptions detach through their handles (the old
  // null-assignable listener properties are gone). Issue #295 — the room's
  // onError subscription detaches the same way: no diagnostics fire for a
  // torn-down room.
  connection.unsubscribePeerJoin()
  connection.unsubscribePeerLeave()
  connection.unsubscribeError()
  connection.unsubscribePeerStream()
}

/**
 * Test-only reset: drops every connection without network side effects and
 * restores the pristine store state. Never call from production code.
 */
/**
 * Issue #431 — the explicit full-teardown lifecycle: every connection,
 * timer, dynamic listener registry and engine-held resource the room
 * manager owns goes away, with nothing left behind (no detached timers, no
 * orphaned listener sets, no live transport). Unlike `resetManagerForTests`
 * it does NOT re-install the module-load wiring (a destroyed engine stays
 * destroyed until its host re-binds and restarts it) and does NOT touch the
 * host's stores or the injected seams (those belong to the host). The
 * engine's own cross-module wiring subscriptions (identity regeneration)
 * survive by the same discipline the test reset documents: they are the
 * engine's wiring, not disposable listener state.
 */
export function destroy(): void {
  for (const connection of connections.values()) {
    teardownConnection(connection)
    try {
      void connection.trystero.leave()
    } catch {
      // Fake rooms may not implement leave; nothing to clean up in tests.
    }
  }
  connections.clear()
  pendingJoins.clear()
  seenDmIds.clear()
  // Issue #96 — the expired-id guard dies with the session like every dedup
  // window.
  expiredMessageIds.clear()
  // Issue #301 (task 3) — the resend engine's maps die too (the teardown
  // loop above cleared the per-room chats and pruned the DM map; the
  // explicit clear guarantees it regardless of reachability).
  noResendEnvelopeIds.clear()
  unackedDms.clear()
  // Issue #321 (task 2) — the stats engine dies (folds, gate, start stamp,
  // the UI's change listeners come with resetStatsEngineState).
  resetStatsEngineState(true)
  // The dynamic listener registries (the seams `onPong`/`onReact`/... hand
  // out) — destroy removes every subscription, no leaks.
  pongListeners.clear()
  reactListeners.clear()
  histRequestListeners.clear()
  recoveredListeners.clear()
  dmListeners.clear()
  mentionListeners.clear()
  // Issue #436 — the app-data seam dies with the engine, and the rate cap
  // returns to the protocol default (a host re-arms it at the next attach).
  appDataListeners.clear()
  appDataRateCap = APP_DATA_RATE_CAP
  // Issue #300 — the board engine's UI subscriptions and the DM board maps.
  boardChangeListeners.clear()
  dmBoards.clear()
  dmBoardChangeListeners.clear()
  dmBoardAskTimes.clear()
  // Issue #103 — the engine's records, sessions, hosts, rate budgets.
  // Issue #437 — null-safe: no engines loaded means no transfer ever existed.
  peekFeatureEngines()?.files.resetFileTransfersForTests()
  // Issue #320 (task 2) — the call engine: sessions, cooldowns, ladders,
  // media handles, timers, listeners, the injected media factories.
  resetCallEngineState()
  clearDmKeyCache()
  sessionIdentity = null
  identityPromise = null
  // Issue #93 — no session-ephemeral material survives either.
  setEphemeralSession(null)
  // Issue #433 — the zero-trace mode's in-memory records (the per-session
  // TOFU pins and recent rooms the persistence facade held) die with the
  // engine: destroy leaves NOTHING recoverable, from memory or storage.
  clearEngineEphemeralStorage()
  // Issue #291 — direct mode is session-only module state: destroy returns
  // the relay pool to 'auto' (a reload does the same).
  setDirectMode(false)
  // Issue #431 — the watcher's window listeners DETACH (the explicit
  // lifecycle stop): nothing this engine attached to the outside world
  // survives destroy(). The swarm surface stays registered — it is the
  // signal engine's module-load wiring (a callback interface into the
  // engine's own internals, not an external listener), the same discipline
  // as the identity-regeneration seam; tests unregister it explicitly.
  stopNetWatch()
}

/**
 * Re-installs the engine's module-load seam→store wiring: the inbound
 * reaction fold (issue #98), the history-gossip consent layer (issue #102)
 * and the recovered-state append (issue #102 phase 3) — the subscriptions
 * `destroy()` clears. The SPA never needs this (it binds once per page
 * load, before any destroy could run); a RE-BINDABLE host does — the SDK
 * client (issue #434) calls it at every creation so a second client after
 * a teardown inherits the same wiring the first page load installed.
 */
export function installEngineInboundWiring(): void {
  // Issue #98 phase 2 — the module-load seam→store wiring: tests only own
  // disposable listeners (see the subscription comment at onReact).
  onReact(applyInboundReactionToStore)
  // Issue #102 phases 2+3 — same for the consent layer and the recovered-
  // state append wiring: module-load wiring, not disposable listener state.
  onHistRequest(respondToHistoryRequest)
  onRecovered(appendRecoveredToStore)
  // Issue #321 (task 2) — the stats engine's module-load wiring into the
  // transfer listeners (the onReact mold).
  installStatsFileTransferWiring()
}

/**
 * The test reset: a full `destroy()` plus the pieces only tests need —
 * the module-load wiring re-installed (tests only own disposable listeners;
 * see the subscription comment at onReact), the navigator seam restored to
 * the real browser surface and the watcher restarted on it, and the host's
 * stores reset through the bound adapter.
 */
export function resetManagerForTests(): void {
  destroy()
  installEngineInboundWiring()
  // Issue #301 — the watcher's listeners return to the real navigator seam
  // (a test-installed fake is detached; the registration is a test concern,
  // like the joinRoom factory above) and the watcher restarts on it — the
  // exact pre-#431 state after a reset (attached, on the real seam).
  setNetWatchNavigator(null)
  startNetWatch()
  // Issue #431 — the store reset is the HOST's half of the test reset: the
  // engine asks the bound adapter to restore its stores (the SPA adapter
  // mirrors the previous direct INITIAL_APP_STATE / DEFAULT_SETTINGS
  // setState). The engine itself never touches the host's store modules.
  coreState().resetStoresForTests?.()
}

// ---------------------------------------------------------------------------
// Panic path (RF-08) — used by lib/panic.ts
// ---------------------------------------------------------------------------

/**
 * RF-08 — synchronously tears down every connection (WebRTC meshes closed
 * via `leave`, timers freed, room keys discarded) and clears the manager's
 * join bookkeeping. Best-effort: a fake/real transport that throws on leave
 * never blocks the wipe.
 */
export function abortAllRooms(): void {
  for (const connection of connections.values()) {
    teardownConnection(connection)
    try {
      void connection.trystero.leave()
    } catch {
      // Nothing to clean up beyond the teardown itself.
    }
  }
  connections.clear()
  pendingJoins.clear()
  // Issue #301 (task 3, R7) — the panic wipe takes the DM unacked map with
  // it (every room chat map died with its teardownConnection above).
  unackedDms.clear()
  // Issue #300 (task 3, R2) — the room-swarm DM boards die in the same
  // stroke (the per-peer prune ran with each teardown above; the explicit
  // clear guarantees it regardless of reachability), subscribers included.
  dmBoards.clear()
  dmBoardChangeListeners.clear()
  dmBoardAskTimes.clear()
  // Issue #321 (task 2, R2) — the stats engine dies with the wipe too: every
  // fold, the session start stamp, the net reading and the enable gate (the
  // settings reset that follows lands the HUD back at its default OFF).
  resetStatsEngineState(true)
  // Issue #320 (task 2, R2) — the panic kills every live call in the same
  // stroke (zero live tracks left) and takes the ended rows, the cooldowns
  // and the hints with it: a wiped session owes nobody a call card.
  endAllCallsOnSweep()
}

/**
 * RF-08 — drops the in-memory session identity (its keys are wiped).
 * Issue #93 (spec §12.1) — the session-ephemeral keypair dies in the same
 * stroke: a panic wipe must leave no DM-derivation material behind (the v2
 * DM key caches are already covered by clearDmKeyCache in panic.ts).
 */
export function resetSessionIdentity(): void {
  sessionIdentity = null
  identityPromise = null
  setEphemeralSession(null)
}
