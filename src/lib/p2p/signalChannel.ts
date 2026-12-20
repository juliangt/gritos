import {
  canonicalFingerprint,
  decryptDm,
  dmHeaderAad,
  encryptDm,
  getCachedDmKeyV3,
  sealDmEnvelope,
} from '../crypto/dm'
import { computeFingerprint } from '../crypto/identity'
import { newMessageId } from '../crypto/hashes'
import { ensureEphemeralSession } from '../crypto/sessionEphemeral'
import type { DmTransport } from './dmTransport'
// Issue #437 — the feature engines (board/call/fileTransfer/dmTransport) load
// at the first swarm join, before any wire traffic (see ./featureEngines).
import { loadFeatureEngines, requireFeatureEngines } from './featureEngines'
import {
  MAX_PLAINTEXT_LENGTH,
  MAX_RECEIPT_BATCH,
  BoundedSeenIds,
  DM_PROTOCOL_VERSION,
  buildPresenceCaps,
  createEnvelope,
  derivePeerCompat,
  filterDmForSelf,
  isOversized,
  parseEnvelope,
  parsePresenceCaps,
  shouldProcess,
  validateReceipt,
  type Envelope,
  type PeerCaps,
  type ReceiptPayload,
  type TypingPayload,
} from './protocol'
import type { BoardState, BoardChangeListener, DrawOp, Stroke } from './board'
import {
  MAX_RESEND_BURST,
  RAW_PUBLIC_KEY_LENGTH,
  RECEIPT_DEBOUNCE_MS,
  TYPING_TTL_MS,
  byFirstSentAt,
  consumeRollingBudget,
  engineHandleCallAccept,
  engineHandleCallCancel,
  engineHandleCallDecline,
  engineHandleCallHangup,
  engineHandleCallInvite,
  engineHandleCallPeerStream,
  engineHandleCallQuality,
  ensureSessionIdentity,
  getSessionIdentity,
  joinAuxiliarySwarm,
  noteSignalStatsWireEvent,
  onIdentityMaterialRebroadcast,
  registerCallTransportHost,
  registerSwarmNetWatchSurface,
  resetSignalStatsFold,
  sweepDeadUnacked,
  unregisterCallTransportHost,
  type AuxiliarySwarmRoom,
  type CallTransportHost,
  type UnackedEntry,
} from './roomManager'
import { setIdentityNicknameAnnouncer } from '../core/identityAnnounce'
import type {
  CallAcceptPayload,
  CallCancelPayload,
  CallDeclinePayload,
  CallHangupPayload,
  CallInvitePayload,
  CallQualityPayload,
} from './call'
import {
  KNOCK_RATE_CAP,
  MAX_SIGNAL_PRESENCE,
  NOTE_MAX_LENGTH,
  WHOAMI_RATE_CAP,
  deriveSignalRoomId,
  parseKnock,
  parseKnockAck,
  parseWhoami,
  type KnockAckPayload,
  type KnockPayload,
  type WhoamiPayload,
} from './signalChannelConstants'
// Issue #431 — the engine ↔ host boundary: host state is read through the
// facades (live getters over the bound CoreStateAdapter) and every write is
// a typed CoreEvent through the sink — the store singletons are no longer
// imported here.
import { appHost, settingsHost } from '../core/host'
import { getTofuFingerprint, isTofuVerified, pinMatchesFingerprint, pinTofuFingerprint } from '../tofu'

/**
 * Issue #105 (spec §12.5) — the global DM signaling channel manager ("canal
 * global"): an isolated, well-known Trystero swarm where opt-in peers can be
 * knocked BY IDENTITY FINGERPRINT; an accepted knock opens an E2EE DM backed
 * by that same swarm. The channel is dumb by contract — it carries whoami
 * (nick + fingerprint presence, plus issue #298's coarse `caps` capability
 * announce), knocks, acks and the keys/ephkeys announces
 * (so the DM v3 derivation works over signal-backed channels exactly as §9.2
 * defines it) — never conversation content: DMs only flow AFTER consent,
 * inside the signal-backed DmChannel both sides open on accept.
 *
 * Issue #320 (task 3, spec §12.8) — the six directed `call-*` actions ride
 * this swarm too, with the SAME names/payloads/caps/validators as the room
 * swarm and the SAME engine state (roomManager's call engine holds every
 * session, cooldown, ladder and media handle behind the registered
 * `CallTransportHost` below): ONE live call locally ACROSS both swarms, one
 * seam API, media over this swarm's own peer connections after a
 * `call-accept` only (R6). Still not conversation content — the call
 * control plane is signaling, gated by the same keys-derived-fp identity
 * rule (route-nothing) and the same mute gate as every swarm surface.
 *
 * Lifecycle: join/leave is strictly bound to `Settings.globalDm` (default
 * OFF) through a module-level subscription to the settings store — the
 * react/history module-load wiring precedent — so the phase-3 toggle works
 * with zero further wiring and a panic wipe (settings reset) tears the swarm
 * down deterministically. Leaving destroys ALL in-memory swarm state
 * (presence LRU, knock budgets, pending acks) and lands every signal-backed
 * channel in the RF-04 «El par se ha desconectado» state — history stays in
 * memory, nothing persists (spec §8.2: no new `gritos:*` key; the only
 * persisted trace is the TOFU pins of peers a channel was OPENED for —
 * presence alone never writes `gritos:tofu`, so the swarm cannot become a
 * local stranger directory).
 *
 * Keying (§12.5): signal channels live in the SAME `dms` store slice as room
 * DMs, keyed by the CANONICAL IDENTITY FINGERPRINT (the fp is the product's
 * address; the swarm peerId is ephemeral per session), marked `global: true`
 * — the marker-icon sibling of the manual one (§10.10). Room channels
 * are keyed by Trystero peerId, a disjoint namespace (46-char ids vs 32-hex
 * fingerprints), so the two DM kinds coexist in `DmList` without colliding.
 *
 * Identity (issue #150 — ENFORCED rule, not an advisory): the swarm's ONLY
 * identity is the KEYS-DERIVED fingerprint (SHA-256 of the announced
 * identity key — the value spec §9.1 calls trusted). The store channel keys,
 * DM routing, knock targeting, TOFU pins, consent cards and presence are ALL
 * keyed by it, and NOTHING routes, pins, appends or opens before a peer's
 * `keys` announce has landed (honest builds send it in the same join burst
 * as whoami, so the window is only the async hash, milliseconds). The
 * self-declared `whoami.fp` / `knock.from.fp` are IGNORED on receive — they
 * are still SENT unchanged (older builds trust them; parseKnock/parseWhoami
 * require the field — mixed-build compat: what an honest build declares is
 * its own real fp, so old peers keep routing us correctly). A spoofed
 * declaration therefore cannot take over a contact's channel (the attacker's
 * sealed DM lands in `dms[fpM]`, its OWN contact — never in the victim's
 * `dms[fpC]`), cannot steal a knock addressed to a present contact, cannot
 * get a key pinned under another peer's fingerprint (every pin under fp key
 * K carries exactly K), and cannot flush the presence LRU (whoami is
 * rate-capped per transport peer and presence rows are keyed by the derived
 * fp — one transport peer holds at most one row). The one residual
 * impersonation path — announcing a COPY of another peer's identity PUBLIC
 * key — is spec §9.5's accepted threat, and it fails CLOSED here exactly as
 * §9.5 promises: the v3 derivation (issue #138) needs the copied key's
 * PRIVATE half, so the impostor cannot seal or open anything — the channel
 * fails GCM authentication in both directions instead of leaking. Issue
 * #149's consent-card seam (`identityFp`, the [Mute] key) is reconciled by
 * construction: a card only exists after the sender's keys landed (a knock
 * from an unidentified transport peer is dropped, §7.3), so `identityFp` is
 * always non-null and equals the card's `fp` — a knock DECLARING a third
 * party's fingerprint surfaces as the SENDER's own derived identity and can
 * never mute that third party.
 *
 * All Trystero access goes through roomManager's seams (`joinAuxiliarySwarm`,
 * `AuxiliarySwarmRoom`, identity/ephemeral material): this module never
 * imports trystero (plan §3 — roomManager is the app's single Trystero
 * surface).
 */

/** Rolling window over which KNOCK_RATE_CAP applies (spec §12.5: per minute). */
export const KNOCK_RATE_WINDOW_MS = 60_000

/** Rolling window over which WHOAMI_RATE_CAP applies (issue #150: per minute). */
export const WHOAMI_RATE_WINDOW_MS = 60_000

/** Typed refusal of `knockPeer` (the issue's typed-error discipline). */
export class KnockError extends Error {
  /** `signal-off`: the swarm is not joined; `peer-not-present`: the fingerprint is not in the presence LRU. */
  readonly reason: 'signal-off' | 'peer-not-present' | 'invalid-knock'

  constructor(reason: KnockError['reason']) {
    super(
      reason === 'signal-off'
        ? 'The global channel is disabled'
        : reason === 'peer-not-present'
          ? 'That fingerprint is not present on the global channel'
          : 'The knock is not valid',
    )
    this.name = 'KnockError'
    this.reason = reason
  }
}

/** An inbound knock awaiting the phase-3 consent card (per-session state). */
export interface SignalKnock {
  /**
   * Issue #150 — the sender's KEYS-DERIVED fingerprint (canonical): the only
   * identity this swarm recognizes. It keys the card, the accept flow and
   * the channel the accept opens. (Pre-#150 builds keyed the card by the
   * knock's DECLARED `from.fp`; that declared value is now ignored on
   * receive, so a knock naming a third party surfaces under the SENDER's
   * own identity instead of the third party's.)
   */
  readonly fp: string
  /**
   * Issue #149 — the sender's keys-derived fingerprint: the ONLY value the
   * consent card's [Mute] may key on. Since issue #150 a card only exists
   * after the sender's `keys` announce landed (unidentified senders are
   * dropped, §7.3), so this is always non-null and equal to `fp`. It is
   * kept as an explicit field so the mute seam stays self-describing — and
   * because no declared value survives reception at all, a knock declaring
   * a third party's fingerprint can never cause that third party to be
   * muted.
   */
  readonly identityFp: string
  readonly nick: string
  readonly note?: string
}

/** The consent-card seam: validated, capped, mute-gated inbound knocks. */
export type SignalKnockListener = (knock: SignalKnock) => void

const knockListeners = new Set<SignalKnockListener>()

/**
 * Subscribes to inbound knocks (phase 3's consent card); returns the
 * unsubscribe function. DISPOSABLE listener state: cleared by
 * `resetSignalChannelForTests` (the onReact-seam discipline — the
 * settings/nickname subscriptions below are wiring and never cleared).
 */
export function onKnock(listener: SignalKnockListener): () => void {
  knockListeners.add(listener)
  return () => {
    knockListeners.delete(listener)
  }
}

/** How an OUTGOING knock ended (phase 3's waiting state resolves on this). */
export interface KnockResolution {
  /** The TARGET fingerprint the knock was addressed to (the channel key). */
  readonly fp: string
  readonly accepted: boolean
}

const knockResolutionListeners = new Set<(resolution: KnockResolution) => void>()

/**
 * Subscribes to outgoing-knock resolutions (the phase-3 dialog's
 * «esperando respuesta» → landed/rejected transition); returns the
 * unsubscribe function. Fired exactly once per acked knock, AFTER the
 * accept path has opened the channel (the listener can navigate straight
 * into the DM view). A knock dropped without an ack (the peer leaving)
 * never resolves — the dialog stays cancellable. DISPOSABLE listener
 * state: cleared by `resetSignalChannelForTests`.
 */
export function onKnockResolved(listener: (resolution: KnockResolution) => void): () => void {
  knockResolutionListeners.add(listener)
  return () => {
    knockResolutionListeners.delete(listener)
  }
}

/** Notifies every resolution listener (the handleKnockAck tail). */
function resolveKnock(fp: string, accepted: boolean): void {
  for (const listener of knockResolutionListeners) {
    listener({ fp, accepted })
  }
}

interface PresenceEntry {
  readonly nick: string
  readonly peerId: string
  readonly lastSeen: number
}

interface InboundKnock {
  readonly nick: string
  /** Issue #149/#150 — the sender's keys-derived fp (knocks without it drop). */
  readonly identityFp: string
  readonly note?: string
  readonly peerId: string
}

/**
 * Issue #321 (task 2) — the swarm's action bag with the stats-shimmed actions
 * (the DM-transport trio `dm` / `typing` / `receipt`, plus — since issue #320
 * task 3 — the six directed `call-*` actions) carrying the shim's
 * observational surface: the wrapped handles expose exactly the send/onMessage
 * pair the manager touches; every other action keeps its full library type.
 */
type SignalActions = ReturnType<typeof makeSignalActions>
type StatsShimmedSignalActions = Omit<
  SignalActions,
  | 'dm'
  | 'typing'
  | 'receipt'
  | 'call-invite'
  | 'call-accept'
  | 'call-decline'
  | 'call-cancel'
  | 'call-hangup'
  | 'call-q'
> & {
  dm: SwarmAction<Envelope>
  typing: SwarmAction<TypingPayload>
  receipt: SwarmAction<ReceiptPayload>
  'call-invite': SwarmAction<CallInvitePayload>
  'call-accept': SwarmAction<CallAcceptPayload>
  'call-decline': SwarmAction<CallDeclinePayload>
  'call-cancel': SwarmAction<CallCancelPayload>
  'call-hangup': SwarmAction<CallHangupPayload>
  'call-q': SwarmAction<CallQualityPayload>
}

interface SignalSwarm {
  readonly roomId: string
  readonly room: AuxiliarySwarmRoom
  /**
   * Issue #142 — the signal swarm's local Trystero peerId. Issue #154
   * correction: 0.27's endpoint identity is ONE per page load (the old
   * tab-wide `selfId` is gone, but every swarm — rooms included — shares the
   * same value), so `joinSignalSwarm` resolves it before any handler is
   * armed and every self-gate/sender identity reads the page-load-wide id.
   */
  readonly selfPeerId: string
  readonly actions: StatsShimmedSignalActions
  /** Per-swarm dedup window for dm envelopes (spec §7.3). */
  readonly seenDmIds: BoundedSeenIds
  /** Transport peerId → announced identity raw key / its derived fp. */
  readonly peerKeys: Map<string, Uint8Array>
  readonly peerKeyFps: Map<string, string>
  /** Transport peerId → announced session-ephemeral key / its derived fp. Never pinned (§12.1). */
  readonly peerEphKeys: Map<string, Uint8Array>
  readonly peerEphFps: Map<string, string>
  /**
   * Issue #298 (spec §7.1/§12.1) — the `PeerCaps` each transport peer
   * ANNOUNCED via the `whoami` `caps` field (the §7.1 `presence` mold; LATEST
   * announce wins). Feeds the per-peer `PeerChannelCompat` recompute for the
   * fp-keyed channels — a UX hint only, it gates no envelope (§7.3). Dies
   * with the peer (leave) and the swarm teardown.
   */
  readonly peerCaps: Map<string, PeerCaps>
  /**
   * Keys-derived canonical fp → presence entry; LRU capped at
   * MAX_SIGNAL_PRESENCE. Issue #150 — keyed by the fp derived from the
   * announced identity key, never by a self-declared value: an entry under
   * fp X is by construction a transport peer whose announced key derives X.
   */
  readonly presence: Map<string, PresenceEntry>
  /**
   * Issue #150 — whoami nick per transport peerId, buffered while the
   * peer's `keys` announce has not landed (its derived fp is the presence
   * key, so the nick has nowhere to live yet); flushed by `handleKeys`.
   * Bounded at MAX_SIGNAL_PRESENCE — the presence LRU it feeds can never
   * exceed that, so a larger buffer would only help a flooder.
   */
  readonly pendingWhoamiNicks: Map<string, string>
  /** Received-knock timestamps per transport peerId (KNOCK_RATE_CAP budget). */
  readonly knockTimes: Map<string, number[]>
  /** Received-whoami timestamps per transport peerId (WHOAMI_RATE_CAP budget, issue #150). */
  readonly whoamiTimes: Map<string, number[]>
  /** Knocker canonical fp → inbound knock awaiting consent. */
  readonly inboundKnocks: Map<string, InboundKnock>
  /** Target canonical fp → transport peerId (knocks awaiting an ack). */
  readonly pendingKnocks: Map<string, string>
  /** Receipt ids per author transport peerId, flushed debounced (§7.1). */
  readonly pendingReceipts: Map<string, string[]>
  /**
   * Issue #301 (task 3, R7) — the swarm's own unacked DM envelopes (the
   * bounded resend engine's signal-swarm scope), keyed by envelope id under
   * the addressed channel key (the peer's KEYS-DERIVED fp, the store's
   * `dms` key). Same entry shape, bounds and removal rules as the room
   * engine's maps (the shared helpers) — the swarm parity is by
   * construction. Cleared by leaveSignalSwarm (the toggle-off AND panic
   * passes) and the identity-regeneration rebroadcast pass.
   */
  readonly unackedDms: Map<string, Map<string, UnackedEntry>>
  /**
   * Issue #300 (task 3, spec §12.7) — the swarm's per-conversation DM
   * boards, keyed by the channel key (the peer's KEYS-DERIVED canonical fp,
   * the store's `dms` key — the SAME key every signal DM surface uses),
   * lazily materialized on the first effective op. Pure-reducer state
   * (`lib/p2p/board.ts`); memory-only, dying with the swarm teardown (the
   * toggle-off and panic passes), the identity-regeneration sweep and the
   * test reset.
   */
  readonly boards: Map<string, BoardState | null>
  /** Received-draw timestamps per transport peerId (DRAW_RATE_CAP budget). */
  readonly drawTimes: Map<string, number[]>
  /** Received-draw-req timestamps per transport peerId (DRAW_REQ_RATE_CAP). */
  readonly drawReqTimes: Map<string, number[]>
  /** Received-draw-log timestamps per transport peerId (DRAW_LOG_RATE_CAP). */
  readonly drawLogTimes: Map<string, number[]>
  /** Received-draw-undo timestamps per transport peerId (DRAW_UNDO_RATE_CAP). */
  readonly drawUndoTimes: Map<string, number[]>
  /** Received-draw-clear timestamps per transport peerId (DRAW_CLEAR_RATE_CAP). */
  readonly drawClearTimes: Map<string, number[]>
  /** This tab's own catch-up ask budget, per channel key (DRAW_REQ_RATE_CAP). */
  readonly boardAskTimes: Map<string, number[]>
  /**
   * Issue #320 (task 3, spec §12.8) — the rolling receive-path budgets of the
   * two capped call actions on THIS swarm: `call-invite` at
   * `CALL_INVITE_RATE_CAP` (4/min/peer) and `call-q` at `CALL_Q_RATE_CAP`
   * (30/min/peer), the `reactTimes`/`drawTimes` discipline verbatim (kept
   * across peer leaves — clearing on leave would let rejoin churn reset the
   * cap — and freed with the swarm teardown).
   */
  readonly callInviteTimes: Map<string, number[]>
  readonly callQTimes: Map<string, number[]>
  receiptTimer: ReturnType<typeof setTimeout> | null
  typingTimer: ReturnType<typeof setInterval> | null
  /**
   * Issue #142 — 0.27 listener subscriptions return unsubscribe handles
   * instead of the old null-assignable properties; `leaveSignalSwarm`
   * invokes these to detach the peer join/leave wiring.
   */
  readonly unsubscribePeerJoin: () => void
  readonly unsubscribePeerLeave: () => void
  /**
   * Issue #320 (task 3) — the swarm's inbound-stream subscription handle
   * (call media arrives through the same peer connections the DM path
   * holds); detached in `leaveSignalSwarm` like every 0.27 subscription.
   */
  readonly unsubscribePeerStream: () => void
}

/**
 * Structural action handle — the shape of trystero's `makeAction` result the
 * manager actually touches (the real type lives behind roomManager's import).
 * Issue #142: 0.27 listeners are subscribe-style — `onMessage(handler)`
 * registers the handler and returns the unsubscribe function (the 0.26
 * null-assignable property is gone).
 */
interface SwarmAction<T> {
  send: (data: T, options?: { target?: string }) => Promise<void>
  onMessage: (handler: (data: T, context: { peerId: string }) => unknown) => () => void
}

function makeSignalActions(room: AuxiliarySwarmRoom) {
  return {
    // §12.5 — the swarm's own actions (presence, the door, the answer).
    whoami: room.makeAction<WhoamiPayload>('whoami'),
    knock: room.makeAction<KnockPayload>('knock'),
    'knock-ack': room.makeAction<KnockAckPayload>('knock-ack'),
    // §7.1 key announces, same binary discipline as rooms (issue #93).
    keys: room.makeAction<Uint8Array | ArrayBuffer>('keys'),
    ephkeys: room.makeAction<Uint8Array | ArrayBuffer>('ephkeys'),
    // The DmTransport wire (§12.5): sealed v2 dm envelopes, typing and
    // receipts exactly as the room path sends them.
    dm: room.makeAction<Envelope>('dm'),
    typing: room.makeAction<TypingPayload>('typing'),
    receipt: room.makeAction<ReceiptPayload>('receipt'),
    // Issue #300 (task 3, spec §12.7) — the shared-board actions over the
    // signal swarm. Every board conversation here IS a DM (the swarm has no
    // room boards), so — unlike the room swarm — no `dm` marker and no
    // routing: each op rides the sender's fp-keyed DM board, and DM ops are
    // DIRECTED at the peer (a broadcast board op would paint every other
    // swarm member's DM board for the sender). The payloads are the §7.1
    // shapes (`{stroke}` / `{}` / `{batch}` / `{ids}`); lib/p2p/board.ts's
    // pure parsers are the single validation gate.
    draw: room.makeAction<SignalDrawStrokePayload>('draw'),
    'draw-req': room.makeAction<SignalDrawEmptyPayload>('draw-req'),
    'draw-log': room.makeAction<SignalDrawLogPayload>('draw-log'),
    'draw-undo': room.makeAction<SignalDrawUndoPayload>('draw-undo'),
    'draw-clear': room.makeAction<SignalDrawEmptyPayload>('draw-clear'),
    // Issue #320 (task 3, spec §12.8) — the six peer-call actions ride the
    // signal swarm with the SAME names and payloads as the room swarm (§7.1
    // shapes; lib/p2p/call.ts's pure parsers are the single validation gate).
    // Same mixed-build tolerance as every additive name (§12.3's spike
    // result: actions route by name — an old build parks these payloads
    // without firing a handler), and the media half is SAFE with mixed
    // builds, not just silent, through the engine's capability gate (R6):
    // no `addStream` ever leaves this build before a `call-accept` from the
    // peer, so a peer that never registered the call actions never receives
    // a stream — its invites simply never arrive, and the caller's own 30 s
    // ring timeout ends the attempt honestly (the `call-cancel` it parks is
    // harmless). All six are DIRECTED at the call's counterpart (`target`).
    'call-invite': room.makeAction<CallInvitePayload>('call-invite'),
    'call-accept': room.makeAction<CallAcceptPayload>('call-accept'),
    'call-decline': room.makeAction<CallDeclinePayload>('call-decline'),
    'call-cancel': room.makeAction<CallCancelPayload>('call-cancel'),
    'call-hangup': room.makeAction<CallHangupPayload>('call-hangup'),
    'call-q': room.makeAction<CallQualityPayload>('call-q'),
  }
}

/** Issue #300 (task 3) — the §7.1 board payload shapes (aliases, the
 * protocol.ts convention; the `kind` discriminant IS the action name). */
type SignalDrawStrokePayload = { readonly stroke: Stroke }
type SignalDrawLogPayload = { readonly batch: Stroke[] }
type SignalDrawUndoPayload = { readonly ids: string[] }
type SignalDrawEmptyPayload = Record<string, never>

/**
 * Issue #321 (task 2, DM parity) — wraps a swarm action with the same
 * observational shims the room-swarm actions carry: the outbound shim counts
 * the dispatched payload before delegating, the inbound shim counts each
 * delivered payload before the registered handler runs. `dm` counts as a
 * message AND the DM split, `typing`/`receipt` as control traffic, and —
 * since issue #320 task 3 — the six `call-*` actions count as control
 * traffic under the same classification table; everything folds into the
 * `signal` pseudo-room fold (see roomManager's engine section). Task 3
 * renames the task-2 `shimSignalDmActionForStats` to this generic name: the
 * call actions ride the SAME discipline, not a second one. Purely
 * observational, and HUD-off makes each shim a boolean check (R4/R6).
 */
function shimSignalActionForStats<T>(name: string, action: SwarmAction<T>): SwarmAction<T> {
  const count = (direction: 'in' | 'out'): void => {
    noteSignalStatsWireEvent(name, direction)
  }
  return {
    send: (data, options) => {
      count('out')
      return action.send(data, options)
    },
    onMessage: (handler) =>
      action.onMessage((data, context) => {
        count('in')
        return handler(data, context)
      }),
  }
}

// ---------------------------------------------------------------------------
// Module state
// ---------------------------------------------------------------------------

/** The joined swarm, or null while the setting is off (or still joining). */
let swarmRef: SignalSwarm | null = null

/** Serializes concurrent enable flaps so joins never double-join. */
let joining = false

/**
 * Issue #301 — the swarm's `netRecovering` latch: the ONE recoverable state
 * the signal swarm has (it has no §10.3 status of its own and no 15 s
 * heuristic — those are per-room), latched by the session-wide net watcher
 * in roomManager when the browser fires `offline` and cleared on `online`,
 * exactly like every active room's latch. The swarm's relays park and
 * re-announce with the rooms', so the latch keeps the swarm's surfaces
 * honest during an outage too. Engine state (R1/R7): it lives in THIS
 * module's memory, drives no UI, is guarded here (a refused transition
 * never moves it), dies with the swarm teardown (`leaveSignalSwarm` — the
 * toggle-off AND panic passes) and is cleared by the identity-regeneration
 * rebroadcast pass (RF-07).
 */
let swarmNetRecovering = false

/**
 * Test/observability seam: the swarm's issue-#301 recovering latch (the
 * `isSignalChannelJoined` discipline — a read, never a write path).
 */
export function isSignalSwarmNetRecovering(): boolean {
  return swarmNetRecovering
}

/**
 * Sends an action payload, swallowing rejections from channels that closed
 * mid-flight (the roomManager safeSend policy — best-effort sends never
 * surface transport errors to the UI).
 */
function safeSend<T>(action: SwarmAction<T>, data: T, options?: { target: string }): void {
  try {
    void Promise.resolve(action.send(data, options)).catch(() => {
      // Channel closed — nothing to report for best-effort sends.
    })
  } catch {
    // Fake transports in tests may throw synchronously; same policy.
  }
}

function globalDmEnabled(): boolean {
  return settingsHost.settings.globalDm
}

/**
 * Issue #298 (spec §7.1/§12.1) — the whoami payload this build announces:
 * the §12.5 shape (nick + our own honest fp, kept for older builds) plus the
 * coarse `caps` capability announce of §7.1's `presence` mold. Strictly
 * ADDITIVE: pre-#298 receivers ignore the unknown field via their validator,
 * so their behavior is byte-identical. (The intersection annotation is what
 * lets the extra field past the WhoamiPayload action type without touching
 * the payload contract in signalChannelConstants.ts.)
 *
 * Issue #405 (task 3) — the caps deliberately carry NO `dmGate` bit: the
 * contacts-only gate (the task-2 receiver gate) is room-backed by
 * construction — the signal-swarm receive paths never enter it — so a gate
 * holder claiming the bit here would promise a drop that never happens on
 * THIS swarm. The bare pair stays the honest wire form; the bit rides the
 * room swarms' announces only (buildPresenceCaps' default keeps this call
 * bit-less).
 */
function whoamiAnnounce(nick: string, fp: string): WhoamiPayload {
  const payload: WhoamiPayload & { caps: PeerCaps } = {
    nick,
    fp,
    caps: buildPresenceCaps(),
  }
  return payload
}

/** The canonical identity fingerprint of THIS peer, when the identity exists. */
function ownFingerprint(): string | null {
  const identity = getSessionIdentity()
  return identity === null ? null : canonicalFingerprint(identity.identity.fingerprint)
}

/**
 * The store channel key of a transport peer: its KEYS-DERIVED fingerprint,
 * once the `keys` announce landed and its async hash settled. null before
 * that — issue #150's enforced rule: NOTHING routes, pins, appends or opens
 * for an unidentified peer. Honest builds announce `keys` in the same join
 * burst as whoami, so the window is milliseconds of hashing; a peer that
 * withholds keys stays unreachable by construction (§7.3 silent).
 */
function channelKeyOf(swarm: SignalSwarm, peerId: string): string | null {
  return swarm.peerKeyFps.get(peerId) ?? null
}

/**
 * The transport peer whose KEYS-DERIVED fingerprint is `fp`, if connected
 * (issue #150): the scan runs over `peerKeyFps` — the fingerprints computed
 * from each peer's announced identity key — so a transport peer whose
 * derived fp is X is the ONLY one reachable as X. A peer that merely
 * DECLARES X (in a whoami or a knock) without announcing an identity key
 * that derives X is invisible to this resolution — the DM-routing and
 * knock-stealing impersonation of issue #150 is structurally impossible.
 */
function peerIdForChannelKey(swarm: SignalSwarm, fp: string): string | null {
  for (const [peerId, derived] of swarm.peerKeyFps) {
    if (derived === fp) return peerId
  }
  return null
}

/**
 * Writes/refreshes the presence entry of the transport peer whose
 * keys-derived fingerprint is `canonicalFp` (issue #150 — presence is keyed
 * by the DERIVED fp; the declared whoami fp never lands anywhere). The
 * delete+set re-insertion is the LRU refresh (Map insertion order); any of
 * the peer's previous rows under a DIFFERENT fingerprint (an identity
 * regeneration re-keyed it) is swept so one transport peer holds at most one
 * row, and the LRU bound evaporates the least-recently-SEEN entry past
 * MAX_SIGNAL_PRESENCE — engine state, never a browsable directory (§12.5).
 * Issue #153 — the announced whoami nick is the display authority: an
 * EXISTING channel's label follows it (a rename re-announces whoami).
 * Presence never OPENS a channel — the guard keeps creation on the
 * accept/send/receive paths, where the same announced source is preferred
 * over the envelope `nick`.
 */
function writePresence(swarm: SignalSwarm, peerId: string, canonicalFp: string, nick: string): void {
  for (const [fp, entry] of swarm.presence) {
    if (entry.peerId === peerId && fp !== canonicalFp) swarm.presence.delete(fp)
  }
  swarm.presence.delete(canonicalFp)
  swarm.presence.set(canonicalFp, { nick, peerId, lastSeen: Date.now() })
  while (swarm.presence.size > MAX_SIGNAL_PRESENCE) {
    const oldest = swarm.presence.keys().next().value
    if (oldest === undefined) break
    swarm.presence.delete(oldest)
  }
  if (appHost.dms[canonicalFp] !== undefined) {
    reconcileSignalChannel(canonicalFp, nick, canonicalFp)
  }
}

/** Local moderation gate (issue #95): a muted fp drops, canonical form. */
function isMutedFingerprint(fingerprint: string): boolean {
  return settingsHost.settings.mutedFingerprints.includes(canonicalFingerprint(fingerprint))
}

// ---------------------------------------------------------------------------
// Channel reconciliation (TOFU under the fp-keyed channel) — the room
// syncDmTofuState semantics over `ensureGlobalDmChannel`
// ---------------------------------------------------------------------------

/**
 * Creates (or refreshes) the signal-backed channel for `channelKey` under
 * the room TOFU discipline: the pinned first-seen fingerprint is displayed
 * once it exists, a live fingerprint that differs flags `keyChanged`
 * (advisory) instead of silently rotating the shown identity, and a
 * divergence pins the displayed value to the pin.
 */
function reconcileSignalChannel(channelKey: string, peerNick: string, liveFp: string | null): void {
  const pinned = getTofuFingerprint(channelKey)
  const pinStaleForLive =
    pinned !== null && liveFp !== null && !pinMatchesFingerprint(pinned, liveFp)
  const state = appHost
  state.ensureGlobalDmChannel(channelKey, peerNick, pinStaleForLive ? pinned : (liveFp ?? pinned))
  state.setDmKeyChanged(channelKey, pinStaleForLive)
  // Audit G2 (issue #267) — same verification-mark mirror as the room path.
  state.setDmVerified(channelKey, isTofuVerified(channelKey))
}

/**
 * The keys-path variant: reconciles an EXISTING channel only — receiving
 * keys never opens channels (they are created on demand: accept/send/
 * receive, the RF-04 rule).
 */
function reconcileExistingSignalChannel(channelKey: string, liveFp: string): void {
  if (appHost.dms[channelKey] === undefined) return
  reconcileSignalChannel(channelKey, '', liveFp)
}

// ---------------------------------------------------------------------------
// Receive paths
// ---------------------------------------------------------------------------

/**
 * Issue #298 (spec §12.1) — recomputes the `PeerChannelCompat` of the
 * fp-keyed channel backed by transport peer `peerId`, from its two live
 * signals: the last announced `whoami` caps (if any) and the session-
 * ephemeral announce. The exact `derivePeerCompat` verdict the room swarm's
 * `refreshDmAvailability` computes, over this swarm's maps. No-op while the
 * peer's keys-derived fp has not landed (issue #150: no channel can exist
 * for it) — every caller is an async tail that may run after a leave.
 * Returns the verdict it wrote (or found).
 */
function refreshSignalDmCompat(swarm: SignalSwarm, peerId: string): 'compatible' | 'legacy' | 'formatIncompatible' | null {
  const channelKey = channelKeyOf(swarm, peerId)
  if (channelKey === null) return null
  const compat = derivePeerCompat(
    swarm.peerCaps.get(peerId),
    swarm.peerEphKeys.has(peerId),
    DM_PROTOCOL_VERSION,
  )
  const channel = appHost.dms[channelKey]
  if (channel === undefined) return null
  if (compat !== channel.compat) appHost.setDmCompat(channelKey, compat)
  return compat
}

function handleWhoami(swarm: SignalSwarm, data: unknown, peerId: string): void {
  // Issue #298 (spec §7.1/§7.3) — the optional `caps` announce rides the
  // presence mold under the SAME drop-whole discipline as every payload
  // field: a caps that fails the strict parse voids the ENTIRE whoami (a
  // capability announcement is never partially honored) — no presence row,
  // no buffered nick, no budget spent.
  const caps = parsePresenceCaps(data)
  if (caps === null) return
  const payload = parseWhoami(data)
  if (payload === null) return
  // Issue #150 — per-transport-peer rate cap (WHOAMI_RATE_CAP 30/min,
  // rolling, the consumeRollingBudget discipline): honest peers announce on
  // each DIRECTED peer-join (one per new swarm member) plus a nickname
  // change — a handful per minute at the very worst, an order of magnitude
  // under the cap — while the hundreds-per-minute a presence-LRU flush
  // flood needs (issue #150's second scenario) is dropped whole, §7.3
  // silently, exactly like the knock cap.
  if (!consumeRollingBudget(swarm.whoamiTimes, peerId, WHOAMI_RATE_CAP, WHOAMI_RATE_WINDOW_MS)) {
    return
  }
  // Issue #298 — the per-peer capability state tracks the LATEST announce
  // (a build either always announces or never does), and the channel compat
  // recompute runs at the tail — the announce may be the first signal that
  // a channel's peer is format-incompatible.
  if (caps === undefined) swarm.peerCaps.delete(peerId)
  else swarm.peerCaps.set(peerId, caps)
  // The DECLARED payload.fp is IGNORED on receive (issue #150): the nick is
  // the only content a whoami still carries — display-only, sanitized by
  // parseWhoami, the same trust level as a room presence nick. Presence is
  // keyed by the fp derived from the peer's announced identity key.
  const derivedFp = swarm.peerKeyFps.get(peerId)
  if (derivedFp !== undefined) {
    writePresence(swarm, peerId, derivedFp, payload.nick)
    refreshSignalDmCompat(swarm, peerId)
    return
  }
  // The keys announce has not landed (or its async hash is still settling):
  // buffer the nick per transport peer — bounded at MAX_SIGNAL_PRESENCE, the
  // exact size of the presence LRU this buffer feeds — and let `handleKeys`
  // flush it into presence once the derived fp exists. A peer that never
  // announces keys never reaches presence at all (route-nothing rule).
  swarm.pendingWhoamiNicks.delete(peerId)
  swarm.pendingWhoamiNicks.set(peerId, payload.nick)
  while (swarm.pendingWhoamiNicks.size > MAX_SIGNAL_PRESENCE) {
    const oldest = swarm.pendingWhoamiNicks.keys().next().value
    if (oldest === undefined) break
    swarm.pendingWhoamiNicks.delete(oldest)
  }
}

function handleKeys(swarm: SignalSwarm, data: unknown, peerId: string): void {
  // Trystero delivers binary payloads as ArrayBuffers (or TypedArrays);
  // only an exact uncompressed P-256 public key (65 bytes) is accepted.
  const bytes =
    data instanceof Uint8Array ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : null
  if (bytes === null) return
  if (isOversized(bytes.byteLength) || bytes.byteLength !== RAW_PUBLIC_KEY_LENGTH) return
  swarm.peerKeys.set(peerId, bytes)
  void computeFingerprint(bytes).then((fingerprint) => {
    // The peer may have left (or the swarm torn down) while hashing.
    if (swarmRef !== swarm || !swarm.peerKeys.has(peerId)) return
    // CANONICAL form: the signal channel's key space is canonical (the room
    // path keeps the spaced display form; the v3 derivation canonicalizes
    // either way — this only normalizes the signal swarm's own maps).
    const canonicalFp = canonicalFingerprint(fingerprint)
    // Issue #150 — from THIS moment the peer has an identity on this swarm:
    // the derived fp keys its channel, its pins, its presence row and its
    // knock cards.
    swarm.peerKeyFps.set(peerId, canonicalFp)
    // Flush a whoami nick that arrived before the fp existed (the honest
    // join burst sends whoami first): presence becomes keyed by the
    // KEYS-DERIVED fp, replacing any stale row of this peer under an older
    // fp (identity regeneration).
    const bufferedNick = swarm.pendingWhoamiNicks.get(peerId)
    if (bufferedNick !== undefined) {
      swarm.pendingWhoamiNicks.delete(peerId)
      writePresence(swarm, peerId, canonicalFp, bufferedNick)
    }
    // TOFU pin under the KEYS-DERIVED fp, carrying exactly that fp — issue
    // #150's acceptance invariant: an entry under fingerprint key K is only
    // ever written with fingerprint K (the attacker-declared-fp pin of the
    // old code is structurally impossible: nothing else computes this key).
    // And ONLY when a channel for this peer already exists (it was opened by
    // the accept flow or a received dm): unlike the room path, keys/presence
    // alone never write `gritos:tofu`, so sweeping the signal swarm cannot
    // leave a persisted stranger directory behind (spec §12.5's no-directory
    // constraint — the room swarm pins every peer, the signal swarm pins
    // every CONTACT). Issue #122: pinned and reconciled in the SAME
    // canonical form `openSignalChannel` uses.
    if (appHost.dms[canonicalFp] === undefined) return
    pinTofuFingerprint(canonicalFp, canonicalFp)
    reconcileExistingSignalChannel(canonicalFp, canonicalFp)
    // The peer is connected with its identity known: an existing channel
    // for it is (back) reachable — the join-burst reachability of
    // `handleSignalPeerJoin`, evaluated at the moment the fp that keys the
    // channel is actually known (issue #150: before that, nothing routes).
    const channelBefore = appHost.dms[canonicalFp]
    appHost.setDmAvailable(canonicalFp, true)
    // Issue #298 — the channel just became addressable: recompute its compat
    // state from the signals landed so far (the `ephkeys` announce may still
    // be milliseconds away, and a peer that never sends one stays `legacy`,
    // exactly the room swarm's join-time evaluation).
    const compat = refreshSignalDmCompat(swarm, peerId)
    // Issue #301 (task 3) — trigger (c), ONE pass per re-reachability,
    // gated on full DM sendability: the availability flip may land here
    // while the `ephkeys` announce is still milliseconds away (compat
    // `legacy` — the pass would burn attempts on an undeliverable shot), so
    // the pass fires only when the verdict says the seal can derive. When
    // the announce lands later, the `handleEphKeys` tail recomputes the
    // verdict and the transition into `compatible` fires the pass there.
    const flipped = channelBefore !== undefined && channelBefore.available !== true
    const compatEntered = compat === 'compatible' && channelBefore?.compat !== 'compatible'
    if ((flipped || compatEntered) && compat === 'compatible') {
      resendSignalDmsOnAvailabilityFlip(swarm, canonicalFp)
    }
  })
}

function handleEphKeys(swarm: SignalSwarm, data: unknown, peerId: string): void {
  // Issue #93 (spec §12.1) discipline, verbatim: same binary gate as keys —
  // and deliberately NO pin and no display: the ephemeral fp never touches
  // `gritos:tofu` (the long-lived identity key stays the TOFU anchor).
  const bytes =
    data instanceof Uint8Array ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : null
  if (bytes === null) return
  if (isOversized(bytes.byteLength) || bytes.byteLength !== RAW_PUBLIC_KEY_LENGTH) return
  swarm.peerEphKeys.set(peerId, bytes)
  void computeFingerprint(bytes).then((fingerprint) => {
    if (swarmRef !== swarm || !swarm.peerEphKeys.has(peerId)) return
    // Canonical, matching peerKeyFps — crypto-trust only, never pinned.
    swarm.peerEphFps.set(peerId, canonicalFingerprint(fingerprint))
    // Issue #298 — from this moment the peer has the reactive DM-capable
    // signal: recompute its channel's compat state (an announce-less peer
    // leaves `legacy`, exactly in the room path's async-tail style). The
    // channel key is the keys-derived fp (issue #150) — null until the
    // identity `keys` landed, in which case there is no channel to touch.
    const channelKeyBefore = channelKeyOf(swarm, peerId)
    const channelBefore =
      channelKeyBefore !== null ? appHost.dms[channelKeyBefore] : undefined
    const compat = refreshSignalDmCompat(swarm, peerId)
    // Issue #301 (task 3) — trigger (c)'s sendable moment: the ephemeral
    // announce just landed (the raw key AND now its fingerprint), so a
    // queued DM's seal can finally derive its key and the material gate of
    // the pass is satisfied. Fires on every ephkeys landing over an
    // available, compatible channel — the rejoin announce is the
    // re-reachability event itself — and the pass's own guards make a
    // redundant call a cheap no-op.
    const channelKey = channelKeyOf(swarm, peerId)
    const channel = channelKey !== null ? appHost.dms[channelKey] : undefined
    if (
      compat === 'compatible' &&
      channel !== undefined &&
      channel.available === true &&
      channelBefore !== undefined
    ) {
      resendSignalDmsOnAvailabilityFlip(swarm, channelKey as string)
    }
  })
}

function handleKnock(swarm: SignalSwarm, data: unknown, peerId: string): void {
  // MUTE GATE FIRST (spec §12.5 via §12.4's door): a muted sender's knock
  // drops before any parse or budget — resolved through the keys-derived fp
  // (crypto-trusted), the exact room-path posture.
  const transportFp = swarm.peerKeyFps.get(peerId)
  if (transportFp !== undefined && isMutedFingerprint(transportFp)) return
  const payload = parseKnock(data)
  if (payload === null) return
  // ISSUE #150 — route nothing before the peer's keys announce has landed:
  // the knocker's identity IS its keys-derived fp, and until it is known
  // there is no trustworthy sender to key the card, the accept path or the
  // mute gate on. The knock drops silently (§7.3); the honest join burst
  // carries `keys` in the same breath as the knock, so the window is only
  // the async hash — an honest knocker whose card seems to vanish can simply
  // re-knock. (Keeping a disabled card instead was rejected: it would
  // display an unverified sender as if routable, and the accept flow could
  // not open a channel for it anyway.)
  const identityFp = swarm.peerKeyFps.get(peerId)
  if (identityFp === undefined) return
  // The self-knock gate compares the sender's KEYS-DERIVED fp with ours —
  // the declared `from.fp` is attacker input and gates nothing (the old
  // declared comparison let a spoofer only waste its own knock).
  const own = ownFingerprint()
  if (own !== null && identityFp === own) return
  // Rate cap (KNOCK_RATE_CAP 5/min/peer, rolling): the excess is discarded
  // silently — the same mitigation class as the room-path cosmetic caps.
  if (!consumeRollingBudget(swarm.knockTimes, peerId, KNOCK_RATE_CAP, KNOCK_RATE_WINDOW_MS)) return
  // The DECLARED `from.fp` was validated by parseKnock for WIRE compatibility
  // and is otherwise ignored (issue #150): the card is keyed by the
  // keys-derived fp. Issue #149's seam reconciled by construction — the
  // card's mute key (`identityFp`) exists whenever a card does, and equals
  // `fp`: a knock naming a third party surfaces under the SENDER's derived
  // identity and can never silence that third party. The nick stays
  // display-only (parseKnock-sanitized; same trust as a room nick).
  swarm.inboundKnocks.set(identityFp, {
    nick: payload.from.nick,
    identityFp,
    ...(payload.note !== undefined ? { note: payload.note } : {}),
    peerId,
  })
  for (const listener of knockListeners) {
    listener({
      fp: identityFp,
      identityFp,
      nick: payload.from.nick,
      ...(payload.note !== undefined ? { note: payload.note } : {}),
    })
  }
}

function handleKnockAck(swarm: SignalSwarm, data: unknown, peerId: string): void {
  const payload = parseKnockAck(data)
  if (payload === null) return
  // The ack's fp echoes the KNOCKER's — ours. A foreign ack is not ours to
  // match (defense in depth; acks also arrive directed via target).
  const own = ownFingerprint()
  if (own === null || payload.fp !== own) return
  // Match ONE pending knock by transport peer; an ack matching none of the
  // pending knocks is discarded at the manager layer (spec §12.5).
  let targetFp: string | null = null
  for (const [fp, pendingPeerId] of swarm.pendingKnocks) {
    if (pendingPeerId === peerId) {
      targetFp = fp
      break
    }
  }
  if (targetFp === null) return
  swarm.pendingKnocks.delete(targetFp)
  if (!payload.accept) {
    // Rejected: no channel, the knock is forgotten — the UI learns through
    // the resolution seam (phase 3's inline «rechazado» state).
    resolveKnock(targetFp, false)
    return
  }
  // Issue #150 — `targetFp` is the fingerprint `knockPeer` targeted, whose
  // transport peerId (matched above) is by construction a peer whose
  // keys-derived fp IS targetFp; `openSignalChannel` resolves it through the
  // derived map (`peerIdForChannelKey` over `peerKeyFps`).
  const entry = swarm.presence.get(targetFp)
  openSignalChannel(swarm, targetFp, entry?.nick ?? 'par')
  // Fired AFTER the channel exists: the dialog can land in the DM view
  // directly from this callback.
  resolveKnock(targetFp, true)
}

function handleSignalTyping(swarm: SignalSwarm, payload: TypingPayload, peerId: string): void {
  if (typeof payload?.on !== 'boolean') return
  // Issue #95 — a muted peer's typing flags never land (same gate as rooms).
  const transportFp = swarm.peerKeyFps.get(peerId)
  if (transportFp !== undefined && isMutedFingerprint(transportFp)) return
  const channelKey = channelKeyOf(swarm, peerId)
  if (channelKey === null) return
  appHost.setDmTyping(channelKey, payload.on ? Date.now() : null)
  if (payload.on) ensureSignalTypingSweeper()
}

function handleSignalReceipt(swarm: SignalSwarm, payload: ReceiptPayload, peerId: string): void {
  if (!validateReceipt(payload)) return
  const channelKey = channelKeyOf(swarm, peerId)
  if (channelKey === null) return
  appHost.markDmMessagesDelivered(channelKey, payload.ids)
  // Issue #301 (task 3, R5) — the receipt IS the ACK: the same pass drops
  // the covered ids from the swarm's unacked map. No new wire action.
  removeUnackedSignalDmsOnReceipt(swarm, channelKey, payload.ids)
}

// ---------------------------------------------------------------------------
// Shared drawing board — the GLOBAL-CHANNEL DM half (issue #300, task 3)
// ---------------------------------------------------------------------------

/**
 * Issue #300 (task 3, spec §12.7) — the board engine's signal-swarm half. A
 * signal-backed DM conversation is keyed by the peer's KEYS-DERIVED
 * canonical fingerprint (the store's `dms` key), and every board op arriving
 * over this swarm is a DM op BY CONSTRUCTION (the swarm has no room boards)
 * — no marker, no routing: the fold lands in the sender's fp-keyed board.
 * DM ops travel DIRECTED at the peer (`target`), so a swarm member never
 * paints another member's DM board (a broadcast op WOULD: every receiver
 * folds into its board for the sender — the directed discipline is what
 * keeps a DM board 1:1).
 *
 * Gate order (the cosmetic-class discipline, §9.5 — the signal-swarm mold of
 * `handleSignalTyping`/`handleSignalDm`): the sender's keys-derived fp MUST
 * have landed (route-nothing, issue #150 — it is both the board's key and
 * the mute key), then the local-mute gate BEFORE any parsing, then the pure
 * board validators (drop-whole), then the per-peer rolling caps (transport
 * peerId keyed — the same figures as the room engine), and only then the
 * reducer fold under the SENDER's transport peerId (R4's author key — the
 * same key the directed `draw-undo`/`draw-clear` are honored by). Zero
 * arrival effects beyond the board itself (R5).
 */

/**
 * The sender gate the board AND call folds share (issue #320, task 3): the
 * sender's keys-derived fp must exist and the sender must not be muted.
 */
function signalSenderFp(swarm: SignalSwarm, peerId: string): string | null {
  const senderFp = swarm.peerKeyFps.get(peerId)
  if (senderFp === undefined) return null // route-nothing (issue #150): no key → no identity to route
  if (isMutedFingerprint(senderFp)) return null // the mute gate, pre-parse (issue #95)
  return senderFp
}

/** Folds one validated op into `channelKey`'s board under `authorPeerId`. */
function applySignalBoardOp(
  swarm: SignalSwarm,
  channelKey: string,
  op: DrawOp,
  authorPeerId: string,
): void {
  const { emptyBoard, applyDrawOp } = requireFeatureEngines().board
  const before = swarm.boards.get(channelKey) ?? emptyBoard()
  const next = applyDrawOp(before, op, authorPeerId)
  if (next === before) return
  swarm.boards.set(channelKey, next)
  notifySignalBoardChange(channelKey, next)
}

/** Receive path of one directed `draw {stroke}` (the room handler's gates). */
function handleSignalDraw(swarm: SignalSwarm, data: unknown, peerId: string): void {
  const { parseStroke, DRAW_RATE_CAP, DRAW_RATE_WINDOW_MS } = requireFeatureEngines().board
  const senderFp = signalSenderFp(swarm, peerId)
  if (senderFp === null) return
  const stroke = parseStroke((data as { stroke?: unknown } | null)?.stroke)
  if (stroke === null) return
  if (!consumeRollingBudget(swarm.drawTimes, peerId, DRAW_RATE_CAP, DRAW_RATE_WINDOW_MS)) return
  applySignalBoardOp(swarm, senderFp, { kind: 'draw', stroke }, peerId)
}

/**
 * Receive path of one directed `draw-req {}`: answered from this side's
 * board FOR THE ASKER (keyed by the asker's fp) with directed `draw-log`
 * batches (never broadcast — a DM answer must not paint the other swarm
 * members' boards for us). A peer holding no strokes answers nothing.
 */
function handleSignalDrawRequest(swarm: SignalSwarm, data: unknown, peerId: string): void {
  const { isDrawControlPayload, DRAW_REQ_RATE_CAP, DRAW_REQ_RATE_WINDOW_MS, takeLogBatches } = requireFeatureEngines().board
  const senderFp = signalSenderFp(swarm, peerId)
  if (senderFp === null) return
  if (!isDrawControlPayload(data)) return
  if (!consumeRollingBudget(swarm.drawReqTimes, peerId, DRAW_REQ_RATE_CAP, DRAW_REQ_RATE_WINDOW_MS)) {
    return
  }
  const board = swarm.boards.get(senderFp)
  if (board === null || board === undefined || board.strokes.length === 0) return
  for (const batch of takeLogBatches(board)) {
    safeSend(swarm.actions['draw-log'], { batch } satisfies SignalDrawLogPayload, {
      target: peerId,
    })
  }
}

/** Receive path of one directed `draw-log {batch}` catch-up answer. */
function handleSignalDrawLog(swarm: SignalSwarm, data: unknown, peerId: string): void {
  const { parseDrawBatch, DRAW_LOG_RATE_CAP, DRAW_LOG_RATE_WINDOW_MS } = requireFeatureEngines().board
  const senderFp = signalSenderFp(swarm, peerId)
  if (senderFp === null) return
  const batch = parseDrawBatch(data)
  if (batch === null) return
  if (!consumeRollingBudget(swarm.drawLogTimes, peerId, DRAW_LOG_RATE_CAP, DRAW_LOG_RATE_WINDOW_MS)) {
    return
  }
  applySignalBoardOp(swarm, senderFp, { kind: 'draw-log', batch }, peerId)
}

/** Receive path of one directed `draw-undo {ids}` (author-scoped, R4). */
function handleSignalDrawUndoOp(swarm: SignalSwarm, data: unknown, peerId: string): void {
  const { parseDrawUndo, DRAW_UNDO_RATE_CAP, DRAW_UNDO_RATE_WINDOW_MS } = requireFeatureEngines().board
  const senderFp = signalSenderFp(swarm, peerId)
  if (senderFp === null) return
  const ids = parseDrawUndo(data)
  if (ids === null) return
  if (
    !consumeRollingBudget(
      swarm.drawUndoTimes,
      peerId,
      DRAW_UNDO_RATE_CAP,
      DRAW_UNDO_RATE_WINDOW_MS,
    )
  ) {
    return
  }
  applySignalBoardOp(swarm, senderFp, { kind: 'draw-undo', ids }, peerId)
}

/** Receive path of one directed `draw-clear {}` (author-scoped, R4). */
function handleSignalDrawClearOp(swarm: SignalSwarm, data: unknown, peerId: string): void {
  const { isDrawControlPayload, DRAW_CLEAR_RATE_CAP, DRAW_CLEAR_RATE_WINDOW_MS } = requireFeatureEngines().board
  const senderFp = signalSenderFp(swarm, peerId)
  if (senderFp === null) return
  if (!isDrawControlPayload(data)) return
  if (
    !consumeRollingBudget(
      swarm.drawClearTimes,
      peerId,
      DRAW_CLEAR_RATE_CAP,
      DRAW_CLEAR_RATE_WINDOW_MS,
    )
  ) {
    return
  }
  applySignalBoardOp(swarm, senderFp, { kind: 'draw-clear' }, peerId)
}

// ---------------------------------------------------------------------------
// Peer calls over the signal swarm (issue #320, task 3 — spec §12.8 parity)
// ---------------------------------------------------------------------------

/**
 * The six directed `call-*` actions ride this swarm with the SAME names,
 * payloads, validators, caps and engine folds as the room swarm (§12.8, one
 * engine — no session logic duplicated here, R1). Each receive path runs the
 * swarm's own gates in the tightening order: the sender gate (the
 * keys-derived fp MUST have landed — route-nothing, issue #150: it is both
 * the mute key and the only trustworthy sender identity — then the local
 * mute gate BEFORE any parsing, issue #95, the `signalSenderFp` mold), then
 * the pure validator (drop-whole, §7.3), then the swarm-level rolling cap
 * (`callInviteTimes`/`callQTimes`), and only then the shared engine fold
 * through the exported `engineHandleCall*` seam (the ONE copy of the
 * state machine, the cooldowns, the busy auto-decline, the media lifecycle
 * and the ladder — all living in roomManager). No extra consent gate is
 * added at the engine level: a call needs the swarm joined and the peer
 * present (the host's `isPeerPresent`), nothing more.
 */

/** The host id the swarm's call-transport adapter registers under. */
const SIGNAL_CALL_HOST_ID = 'signal'

/**
 * Issue #320 (task 3) — the swarm's `CallTransportHost` adapter: the minimal
 * engine surface over THIS swarm (the room connection's adapter is the
 * mold). Liveness reads `swarmRef` live — after a leave every member reads
 * inert (absent peers, no RTC handle, no sends), so a stale host never
 * carries a call. Sends go through the shimmed actions (never-throw, the
 * `sendSignalDm` safeSend policy); the stream pair attaches to THIS swarm's
 * own peer connections (media rides the swarm, DTLS-SRTP, no TURN
 * assumption — the same posture as the room swarm).
 */
function makeSignalCallHost(swarm: SignalSwarm): CallTransportHost {
  return {
    id: SIGNAL_CALL_HOST_ID,
    isPeerPresent: (peerId) => swarmRef === swarm && swarm.peerKeys.has(peerId),
    peerConnection: (peerId) => {
      if (swarmRef !== swarm) return null
      try {
        return swarm.room.getPeers()[peerId]?.connection ?? null
      } catch {
        return null
      }
    },
    sendCallAction: (action, payload, target) => {
      safeSend(swarm.actions[action] as SwarmAction<object>, payload, { target })
    },
    addStream: (stream, target, metadata) => {
      if (swarmRef !== swarm) return
      try {
        void Promise.resolve(swarm.room.addStream(stream, { target, metadata })).catch(() => {
          // Channel closed mid-handshake — best-effort, like every directed send.
        })
      } catch {
        // Fake transports in tests may throw synchronously; same policy.
      }
    },
    removeStream: (stream, target) => {
      if (swarmRef !== swarm) return
      try {
        swarm.room.removeStream(stream, { target })
      } catch {
        // Best-effort: the transport may be gone already.
      }
    },
  }
}

/** `call-invite` receive path: sender gate → validator → 4/min/peer cap → fold. */
function handleSignalCallInvite(swarm: SignalSwarm, data: unknown, peerId: string): void {
  const { parseCallInvite, CALL_INVITE_RATE_CAP, RATE_WINDOW_MS } = requireFeatureEngines().call
  if (signalSenderFp(swarm, peerId) === null) return
  const payload = parseCallInvite(data)
  if (payload === null) return
  if (!consumeRollingBudget(swarm.callInviteTimes, peerId, CALL_INVITE_RATE_CAP, RATE_WINDOW_MS)) {
    return
  }
  engineHandleCallInvite(SIGNAL_CALL_HOST_ID, peerId, payload)
}

/** `call-accept` receive path: sender gate → validator → fold (no cap). */
function handleSignalCallAccept(swarm: SignalSwarm, data: unknown, peerId: string): void {
  const { parseCallAccept } = requireFeatureEngines().call
  if (signalSenderFp(swarm, peerId) === null) return
  const payload = parseCallAccept(data)
  if (payload === null) return
  engineHandleCallAccept(SIGNAL_CALL_HOST_ID, peerId, payload)
}

/** `call-decline` receive path: sender gate → validator → fold (no cap). */
function handleSignalCallDecline(swarm: SignalSwarm, data: unknown, peerId: string): void {
  const { parseCallDecline } = requireFeatureEngines().call
  if (signalSenderFp(swarm, peerId) === null) return
  const payload = parseCallDecline(data)
  if (payload === null) return
  engineHandleCallDecline(SIGNAL_CALL_HOST_ID, peerId, payload)
}

/** `call-cancel` receive path: sender gate → validator → fold (no cap). */
function handleSignalCallCancel(swarm: SignalSwarm, data: unknown, peerId: string): void {
  const { parseCallCancel } = requireFeatureEngines().call
  if (signalSenderFp(swarm, peerId) === null) return
  const payload = parseCallCancel(data)
  if (payload === null) return
  engineHandleCallCancel(SIGNAL_CALL_HOST_ID, peerId, payload)
}

/** `call-hangup` receive path: sender gate → validator → fold (no cap). */
function handleSignalCallHangup(swarm: SignalSwarm, data: unknown, peerId: string): void {
  const { parseCallHangup } = requireFeatureEngines().call
  if (signalSenderFp(swarm, peerId) === null) return
  const payload = parseCallHangup(data)
  if (payload === null) return
  engineHandleCallHangup(SIGNAL_CALL_HOST_ID, peerId, payload)
}

/** `call-q` receive path: sender gate → validator → 30/min/peer cap → fold. */
function handleSignalCallQuality(swarm: SignalSwarm, data: unknown, peerId: string): void {
  const { parseCallQuality, CALL_Q_RATE_CAP, RATE_WINDOW_MS } = requireFeatureEngines().call
  if (signalSenderFp(swarm, peerId) === null) return
  const payload = parseCallQuality(data)
  if (payload === null) return
  if (!consumeRollingBudget(swarm.callQTimes, peerId, CALL_Q_RATE_CAP, RATE_WINDOW_MS)) {
    return
  }
  engineHandleCallQuality(SIGNAL_CALL_HOST_ID, peerId, payload)
}

/**
 * DM receive path over the signal swarm — the room path's guard sequence
 * (mute pre-parse → parseEnvelope v3-only → directed-to-self → dedup →
 * announced material present → v3 decrypt), resolved through THIS swarm's
 * key maps and appended to the fp-keyed channel. §7.3 silence everywhere on
 * refusal. Issue #150 — the channel key is the sender's KEYS-DERIVED
 * fingerprint, made part of the same guard as the key material: an
 * impersonation channel is structurally impossible, because an attacker
 * sealing a DM lands it in `dms[fpM]` — its OWN contact, keyed by the fp its
 * announced key derives — never in the victim's `dms[fpC]`.
 */
function handleSignalDm(swarm: SignalSwarm, data: unknown, transportPeerId: string): void {
  const senderIdFp = swarm.peerKeyFps.get(transportPeerId)
  if (senderIdFp !== undefined && isMutedFingerprint(senderIdFp)) return
  const envelope = parseEnvelope(data)
  if (envelope === null || envelope.kind !== 'dm') return
  // Issue #142 — the directed-to-self gate compares against the signal
  // swarm's local peerId (the page-load-wide endpoint identity).
  if (filterDmForSelf(envelope, swarm.selfPeerId) === null) return
  if (!shouldProcess(envelope, swarm.seenDmIds)) return
  if (!envelope.enc || envelope.iv === null) return

  const identity = getSessionIdentity()
  const senderRawKey = swarm.peerKeys.get(transportPeerId)
  const senderEphRaw = swarm.peerEphKeys.get(transportPeerId)
  const senderEphFp = swarm.peerEphFps.get(transportPeerId)
  // The sender's identity fp (keys-derived), identity key AND
  // session-ephemeral announce must have landed; otherwise nothing can be
  // routed, pinned or decrypted (§7.3 silent discard). Issue #150: the
  // derived fp is REQUIRED here — a DM from a peer whose keys have not
  // landed has no channel to land in.
  if (identity === null || senderIdFp === undefined || senderRawKey === undefined) return
  if (senderEphRaw === undefined || senderEphFp === undefined) return

  void (async () => {
    try {
      const theirIdFp = senderIdFp
      const ownSession = await ensureEphemeralSession()
      // The v3 derivation (spec §9.2, issue #138): ECDH over the session-
      // ephemeral pairs PLUS the two identity×ephemeral terms (the sender's
      // announced identity raw key in), BOTH fingerprint pairs (identity +
      // ephemeral) in the HKDF salt — the exact shared key the sender
      // derived, unreachable without this session's identity private key.
      const key = await getCachedDmKeyV3(
        identity.keypair.privateKey,
        ownSession.keypair.privateKey,
        senderRawKey,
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
      if (text.length > MAX_PLAINTEXT_LENGTH) return
      // Issue #150 — channelKey === theirIdFp by construction now: the
      // append, the pin (key K carries exactly fp K) and the reconcile all
      // happen under the fp the sender's announced key derives.
      const channelKey = theirIdFp
      const channel = appHost.dms[channelKey]
      // The receive path MAY open the channel (RF-04: created on open/send/
      // receive), carrying the global marker icon, pinning the keys-derived
      // identity fp on
      // creation (the first-write-wins TOFU anchor for this contact).
      // Issue #153 — the label is created from the sender's ANNOUNCED whoami
      // nickname (presence, keyed by the same derived fp), never from the
      // envelope `nick`: a correctly sealed DM claiming another contact's
      // name cannot rename the channel. The envelope nick is the display-only
      // fallback when no presence entry exists (LRU eviction).
      if (channel === undefined) {
        pinTofuFingerprint(channelKey, theirIdFp)
        const announcedNick = swarm.presence.get(channelKey)?.nick ?? ''
        reconcileSignalChannel(channelKey, announcedNick !== '' ? announcedNick : envelope.nick, theirIdFp)
        appHost.setDmAvailable(channelKey, true)
      } else {
        reconcileExistingSignalChannel(channelKey, theirIdFp)
      }
      // Issue #96 — expiry on the RECEIVER clock, never the author ts.
      const expiresAt = envelope.ttl === undefined ? undefined : Date.now() + envelope.ttl * 1000
      appHost.appendDmMessage(channelKey, {
        id: envelope.id,
        roomId: `dm:${channelKey}`,
        authorId: channelKey,
        authorNick: envelope.nick,
        text,
        ts: envelope.ts,
        encrypted: false,
        status: 'delivered',
        kind: 'user',
        // Issue #405 (task 4) — every DM row's content was opened from the
        // v3-sealed ciphertext: the receive mirror always stamps the
        // local-only sealed marker (the room path's rule verbatim).
        sealed: true,
        ...(expiresAt !== undefined ? { expiresAt } : {}),
        // Issue #388 (task 4) — the DM receive mirror, the room path's
        // appendRoomChat spread verbatim (absent → absent).
        ...(envelope.replyTo !== undefined ? { replyTo: envelope.replyTo } : {}),
        ...(envelope.replyExcerpt !== undefined ? { replyExcerpt: envelope.replyExcerpt } : {}),
        ...(envelope.replyAuthor !== undefined ? { replyAuthor: envelope.replyAuthor } : {}),
      })
      // §6.4/§7.1 — the debounced directed receipt (✓✓), like rooms.
      queueSignalReceipt(swarm, transportPeerId, envelope.id)
    } catch {
      // Wrong key, tampered tag or malformed payload (§7.3): silent discard.
    }
  })()
}

/** Debounced directed receipt queue (§7.1, the room-path discipline). */
function queueSignalReceipt(swarm: SignalSwarm, authorPeerId: string, messageId: string): void {
  const ids = swarm.pendingReceipts.get(authorPeerId)
  if (ids === undefined) swarm.pendingReceipts.set(authorPeerId, [messageId])
  else ids.push(messageId)
  if (swarm.receiptTimer === null) {
    swarm.receiptTimer = setTimeout(() => {
      swarm.receiptTimer = null
      flushSignalReceipts(swarm)
    }, RECEIPT_DEBOUNCE_MS)
  }
}

function flushSignalReceipts(swarm: SignalSwarm): void {
  for (const [authorPeerId, ids] of [...swarm.pendingReceipts]) {
    swarm.pendingReceipts.delete(authorPeerId)
    while (ids.length > 0) {
      const batch = ids.splice(0, MAX_RECEIPT_BATCH)
      safeSend(swarm.actions.receipt, { ids: batch } satisfies ReceiptPayload, {
        target: authorPeerId,
      })
    }
  }
}

/** RF-04 — signal-channel typing entries expire after TYPING_TTL_MS. */
function ensureSignalTypingSweeper(): void {
  const swarm = swarmRef
  if (swarm === null || swarm.typingTimer !== null) return
  swarm.typingTimer = setInterval(() => {
    const active = swarmRef === swarm ? pruneSignalTyping(Date.now()) : false
    if (!active && swarm.typingTimer !== null) {
      clearInterval(swarm.typingTimer)
      swarm.typingTimer = null
    }
  }, 1_000)
}

/** Clears expired typing entries on the swarm's channels; true while any remain. */
function pruneSignalTyping(now: number): boolean {
  let active = false
  const state = appHost
  for (const [key, channel] of Object.entries(state.dms)) {
    if (channel.global !== true) continue
    const ts = channel.typing[key]
    if (ts === undefined) continue
    if (now - ts >= TYPING_TTL_MS) state.setDmTyping(key, null)
    else active = true
  }
  return active
}

// ---------------------------------------------------------------------------
// Peer join / leave
// ---------------------------------------------------------------------------

function handleSignalPeerJoin(swarm: SignalSwarm, peerId: string): void {
  // Announce whoami + identity keys + session-ephemeral key, directed at the
  // joiner — the room join burst over the signal swarm (§12.5: keys/ephkeys
  // announce as in a room). Issue #150: the whoami's `fp` is our OWN honest
  // identity fingerprint and stays on the wire ONLY for older builds that
  // trust the declared value (mixed-build compat) — pre-#150 peers route us
  // by it; post-#150 peers ignore it and resolve our keys-derived fp.
  const identity = getSessionIdentity()
  if (identity !== null) {
    // Issue #298 — the whoami burst carries the `caps` announce like every
    // presence send (additive; pre-#298 joiners ignore the unknown field).
    safeSend(
      swarm.actions.whoami,
      whoamiAnnounce(identity.identity.nickname, identity.identity.fingerprint),
      { target: peerId },
    )
    safeSend(swarm.actions.keys, identity.rawPublicKey, { target: peerId })
    void ensureEphemeralSession().then((session) => {
      safeSend(swarm.actions.ephkeys, session.rawPublicKey, { target: peerId })
    })
  }
  // A peer that was already in a channel with us is (back) reachable. With
  // the issue #150 keying this only fires when its derived fp is already
  // known (a fresh joiner resolves nothing here); the common re-reachability
  // moment is the `handleKeys` tail below, once the fp that keys the channel
  // has landed. Issue #301 (task 3) — a false→true availability flip here is
  // trigger (c), gated on full DM sendability like the keys tail (one pass
  // per re-reachability; a not-yet-sendable peer burns nothing).
  const channelKey = channelKeyOf(swarm, peerId)
  if (channelKey !== null) {
    const channel = appHost.dms[channelKey]
    const flipped = channel !== undefined && channel.available !== true
    appHost.setDmAvailable(channelKey, true)
    if (flipped && channel !== undefined && channel.compat === 'compatible') {
      resendSignalDmsOnAvailabilityFlip(swarm, channelKey)
    }
  }
}

function handleSignalPeerLeave(swarm: SignalSwarm, peerId: string): void {
  const channelKey = channelKeyOf(swarm, peerId)
  // Issue #150 — presence is keyed by the keys-derived fp: sweep every row
  // this transport peer holds (its derived fp may have re-keyed mid-session).
  for (const [fp, entry] of swarm.presence) {
    if (entry.peerId === peerId) swarm.presence.delete(fp)
  }
  swarm.pendingWhoamiNicks.delete(peerId)
  swarm.peerKeys.delete(peerId)
  swarm.peerKeyFps.delete(peerId)
  swarm.peerEphKeys.delete(peerId)
  swarm.peerEphFps.delete(peerId)
  // Issue #298 — the announced caps die with the peer too.
  swarm.peerCaps.delete(peerId)
  // Knock state dies with the peer: their ack could never land, and an
  // inbound consent card for a departed peer is stale.
  for (const [fp, knock] of [...swarm.inboundKnocks]) {
    if (knock.peerId === peerId) swarm.inboundKnocks.delete(fp)
  }
  for (const [fp, pendingPeerId] of [...swarm.pendingKnocks]) {
    if (pendingPeerId === peerId) swarm.pendingKnocks.delete(fp)
  }
  // The channel passes to the RF-04 disconnected state — history stays.
  // Issue #298 — the compat state clears with the peer's signals gone (the
  // room recompute's unavailable ⇒ `compatible` semantics): a rejoin
  // re-derives it from the fresh join burst.
  if (channelKey !== null) {
    const state = appHost
    state.setDmAvailable(channelKey, false)
    state.setDmTyping(channelKey, null)
    state.setDmCompat(channelKey, 'compatible')
  }
}

// ---------------------------------------------------------------------------
// Join / leave (bound to Settings.globalDm)
// ---------------------------------------------------------------------------

async function joinSignalSwarm(): Promise<void> {
  // Issue #437 — the feature engines load here, BEFORE the swarm's Trystero
  // room is created (same contract as roomManager.doJoinRoom): by the time
  // any relay payload can arrive, the engines are resident and every
  // handler below stays synchronous.
  await loadFeatureEngines()
  if (swarmRef !== null || joining) return
  joining = true
  try {
    // The identity must exist before anything can announce itself.
    await ensureSessionIdentity()
    const roomId = await deriveSignalRoomId()
    // Re-check AFTER the awaits: a toggle-off racing the join must not
    // install a swarm (nothing was joined yet — the factory call follows).
    if (!globalDmEnabled() || swarmRef !== null) return
    const room = joinAuxiliarySwarm(roomId)
    // Issue #142 — resolve the local peerId BEFORE arming any handler: it
    // derives from an async signing-key resolution, and nothing may gate or
    // announce on a peerId that has not landed. Issue #154 correction: the
    // endpoint identity is ONE per page load, so this observes the same
    // shared value every room join reports. `getSelf` awaits only local work
    // (crypto/IndexedDB, no network), so it settles
    // fast and works offline; a rejection propagates like any other join
    // failure (the `joining` flag resets in the finally below).
    const selfInfo = await room.getSelf()
    // Issue #321 (task 2, DM parity) — the DM-transport trio rides the same
    // observational stats shims as the room swarm; issue #320 (task 3) adds
    // the six `call-*` actions to the same shim discipline. The rest of the
    // swarm's actions (presence/knock/keys/board) stay unshimmed per the
    // original task scopes.
    const rawActions = makeSignalActions(room)
    const actions: StatsShimmedSignalActions = {
      ...rawActions,
      dm: shimSignalActionForStats('dm', rawActions.dm),
      typing: shimSignalActionForStats('typing', rawActions.typing),
      receipt: shimSignalActionForStats('receipt', rawActions.receipt),
      'call-invite': shimSignalActionForStats('call-invite', rawActions['call-invite']),
      'call-accept': shimSignalActionForStats('call-accept', rawActions['call-accept']),
      'call-decline': shimSignalActionForStats('call-decline', rawActions['call-decline']),
      'call-cancel': shimSignalActionForStats('call-cancel', rawActions['call-cancel']),
      'call-hangup': shimSignalActionForStats('call-hangup', rawActions['call-hangup']),
      'call-q': shimSignalActionForStats('call-q', rawActions['call-q']),
    }
    // Issue #142 — 0.27 listeners are subscribe-style: onPeerJoin(handler)
    // returns the unsubscribe handle `leaveSignalSwarm` invokes (the old
    // null-assignable properties are gone). The closures below read `swarm`
    // only once it is fully built.
    const unsubscribePeerJoin = room.onPeerJoin((context) =>
      handleSignalPeerJoin(swarm, context.peerId),
    )
    const unsubscribePeerLeave = room.onPeerLeave((context) =>
      handleSignalPeerLeave(swarm, context.peerId),
    )
    // Issue #320 (task 3) — inbound call media arrives through the same peer
    // connections the DM path holds; the ONE subscription feeds the shared
    // engine fold (R7 metadata validation inside). Detached in
    // `leaveSignalSwarm` like every 0.27 subscription.
    const unsubscribePeerStream = room.onPeerStream((stream, context) => {
      engineHandleCallPeerStream(SIGNAL_CALL_HOST_ID, context.peerId, stream, context.metadata)
    })
    const swarm: SignalSwarm = {
      roomId,
      room,
      selfPeerId: selfInfo.peerId,
      actions,
      seenDmIds: new BoundedSeenIds(),
      peerKeys: new Map(),
      peerKeyFps: new Map(),
      peerEphKeys: new Map(),
      peerEphFps: new Map(),
      peerCaps: new Map(),
      presence: new Map(),
      pendingWhoamiNicks: new Map(),
      knockTimes: new Map(),
      whoamiTimes: new Map(),
      inboundKnocks: new Map(),
      pendingKnocks: new Map(),
      pendingReceipts: new Map(),
      unackedDms: new Map<string, Map<string, UnackedEntry>>(),
      boards: new Map<string, BoardState | null>(),
      drawTimes: new Map<string, number[]>(),
      drawReqTimes: new Map<string, number[]>(),
      drawLogTimes: new Map<string, number[]>(),
      drawUndoTimes: new Map<string, number[]>(),
      drawClearTimes: new Map<string, number[]>(),
      boardAskTimes: new Map<string, number[]>(),
      callInviteTimes: new Map<string, number[]>(),
      callQTimes: new Map<string, number[]>(),
      receiptTimer: null,
      typingTimer: null,
      unsubscribePeerJoin,
      unsubscribePeerLeave,
      unsubscribePeerStream,
    }
    actions.whoami.onMessage((data, context) => handleWhoami(swarm, data, context.peerId))
    actions.knock.onMessage((data, context) => handleKnock(swarm, data, context.peerId))
    actions['knock-ack'].onMessage((data, context) => handleKnockAck(swarm, data, context.peerId))
    actions.keys.onMessage((data, context) => handleKeys(swarm, data, context.peerId))
    actions.ephkeys.onMessage((data, context) => handleEphKeys(swarm, data, context.peerId))
    actions.dm.onMessage((data, context) => handleSignalDm(swarm, data, context.peerId))
    actions.typing.onMessage((data, context) => handleSignalTyping(swarm, data, context.peerId))
    actions.receipt.onMessage((data, context) => handleSignalReceipt(swarm, data, context.peerId))
    // Issue #300 (task 3) — the board receive paths (mute gate first, inside
    // each handler — the signal swarm's gate resolves the fp from the keys
    // announce, the same door as typing/dm).
    actions.draw.onMessage((data, context) => handleSignalDraw(swarm, data, context.peerId))
    actions['draw-req'].onMessage((data, context) => handleSignalDrawRequest(swarm, data, context.peerId))
    actions['draw-log'].onMessage((data, context) => handleSignalDrawLog(swarm, data, context.peerId))
    actions['draw-undo'].onMessage((data, context) => handleSignalDrawUndoOp(swarm, data, context.peerId))
    actions['draw-clear'].onMessage((data, context) => handleSignalDrawClearOp(swarm, data, context.peerId))
    // Issue #320 (task 3) — the call receive paths (the sender gate first,
    // inside each handler: keys-derived fp route-nothing + mute gate, then
    // the pure validator, the swarm-level rolling cap, and the shared engine
    // fold — the gate order tightens cost exactly like the room swarm's).
    actions['call-invite'].onMessage((data, context) => handleSignalCallInvite(swarm, data, context.peerId))
    actions['call-accept'].onMessage((data, context) => handleSignalCallAccept(swarm, data, context.peerId))
    actions['call-decline'].onMessage((data, context) => handleSignalCallDecline(swarm, data, context.peerId))
    actions['call-cancel'].onMessage((data, context) => handleSignalCallCancel(swarm, data, context.peerId))
    actions['call-hangup'].onMessage((data, context) => handleSignalCallHangup(swarm, data, context.peerId))
    actions['call-q'].onMessage((data, context) => handleSignalCallQuality(swarm, data, context.peerId))
    swarmRef = swarm
    // Issue #320 (task 3) — THIS swarm's call-transport host joins the
    // engine's registry: `placeCall` resolves the room shared connection
    // first, then this host (one engine, one live call across swarms).
    // `leaveSignalSwarm` unregisters it (ending the calls riding it).
    registerCallTransportHost(makeSignalCallHost(swarm))
  } finally {
    joining = false
  }
}

/**
 * §12.5 teardown: leaves the swarm EN EL ACTO and destroys ALL in-memory
 * channel state — presence, knock budgets, pending acks. With
 * `markDisconnected` (the toggle path) every signal-backed channel passes to
 * the RF-04 «El par se ha desconectado» state, history in memory; the panic
 * path passes false (the store reset follows immediately, the room
 * abortAllRooms/abortAllManualDms convention).
 */
function leaveSignalSwarm(markDisconnected: boolean): void {
  const swarm = swarmRef
  swarmRef = null
  if (swarm === null) return
  // Issue #142 — 0.27 subscriptions detach through their handles (the old
  // null-assignable listener properties are gone). Issue #320 (task 3) —
  // the inbound-call-media subscription detaches the same way.
  swarm.unsubscribePeerJoin()
  swarm.unsubscribePeerLeave()
  swarm.unsubscribePeerStream()
  try {
    void swarm.room.leave()
  } catch {
    // Fake transports may not implement leave; nothing further to clean.
  }
  if (swarm.receiptTimer !== null) {
    clearTimeout(swarm.receiptTimer)
    swarm.receiptTimer = null
  }
  if (swarm.typingTimer !== null) {
    clearInterval(swarm.typingTimer)
    swarm.typingTimer = null
  }
  // Issue #301 (R7) — the recovering latch dies with the swarm teardown:
  // the toggle-off pass and the panic wipe (abortSignalChannel) both come
  // through here. Issue #301 (task 3) — the unacked map dies in the same
  // pass (memory-only; no envelope outlives its swarm).
  swarmNetRecovering = false
  swarm.pendingReceipts.clear()
  swarm.unackedDms.clear()
  // Issue #300 (task 3, R2) — the DM boards die with the swarm teardown in
  // the same stroke (the toggle-off AND panic passes both come through
  // here), their change subscribers with them.
  swarm.boards.clear()
  swarm.drawTimes.clear()
  swarm.drawReqTimes.clear()
  swarm.drawLogTimes.clear()
  swarm.drawUndoTimes.clear()
  swarm.drawClearTimes.clear()
  swarm.boardAskTimes.clear()
  // Issue #320 (task 3, R2) — the call budgets die with the swarm, and the
  // swarm's call-transport host unregisters: the engine ends every call
  // riding it ('call-failed', zero live tracks left) and drops the registry
  // entry. The RF-08 panic pass needs no extra wiring here — panic's
  // `abortAllRooms` has already ended EVERY call (both swarms) before
  // `abortSignalChannel` runs, making this sweep idempotent there; the
  // toggle-off pass (`setGlobalDmEnabled(false)`) relies on it.
  swarm.callInviteTimes.clear()
  swarm.callQTimes.clear()
  unregisterCallTransportHost(SIGNAL_CALL_HOST_ID)
  // Issue #321 (task 2, R2) — the swarm's stats fold (its DM-transport
  // counters) dies with the swarm in the same sweep. Issue #342 (task 3) —
  // AFTER the unregister pass above, so a live call's 'call-failed' ending
  // folds into the dying fold instead of resurrecting a deleted one.
  resetSignalStatsFold()
  signalBoardChangeListeners.clear()
  if (markDisconnected) {
    const state = appHost
    for (const [key, channel] of Object.entries(state.dms)) {
      if (channel.global !== true) continue
      state.setDmAvailable(key, false)
      state.setDmTyping(key, null)
    }
  }
}

/**
 * Applies a Settings.globalDm change: ON joins (+ announces on the first
 * peer join), OFF tears everything down. Also the module's boot path — the
 * subscription below only fires on CHANGES, so a persisted ON setting
 * (reload with the toggle set) joins right here.
 */
function applyGlobalDmSetting(): void {
  if (globalDmEnabled()) void joinSignalSwarm()
  else leaveSignalSwarm(true)
}

// ---------------------------------------------------------------------------
// Host-facing seams (issue #431) — the module previously wired its own
// store subscriptions here at load; the subscriptions moved to the host
// (src/bootstrap subscribes to its own stores). The engine exposes the
// reactions as idempotent seams the host calls from its subscribers, and
// the boot read as an explicit init the host calls once after binding.
// ---------------------------------------------------------------------------

/**
 * The host's `settings.globalDm` subscriber calls this on every change of
 * that one field: on → join the swarm, off → leave it (tearing down the
 * swarm state).
 */
export function noteGlobalDmSettingChanged(): void {
  applyGlobalDmSetting()
}

/**
 * The boot read (previously a module-load statement): joins the signal
 * swarm immediately when the host's persisted setting is already on. The
 * host calls this ONCE from its bind, after the state adapter is installed.
 */
export function initSignalChannelFromSettings(): void {
  if (globalDmEnabled()) void joinSignalSwarm()
}

/**
 * The host's identity subscriber calls this whenever the session identity's
 * NICKNAME changed (spec §12.5: presence re-announces on connect and on
 * nickname change). Issue #150: the `fp` field stays on the wire for older
 * builds only (our own honest value — mixed-build compat); post-#150
 * receivers derive it.
 */
export function noteIdentityNicknameChanged(): void {
  const swarm = swarmRef
  const identity = appHost.identity
  if (swarm === null || identity === null) return
  // Issue #298 — the re-announce carries the `caps` field like every send.
  safeSend(swarm.actions.whoami, whoamiAnnounce(identity.nickname, identity.fingerprint))
}

// Identity regeneration: re-announce the FINAL new material (identity keys +
// fresh session-ephemeral key) to every present peer, room-path parity —
// signal-backed channels keep working across an RF-07 regeneration. Peers on
// issue-#150 builds re-derive our fp from the new `keys` announce and re-key
// everything (presence row swept, channels re-resolved) — no declared value
// involved.
onIdentityMaterialRebroadcast((session, ephemeral) => {
  const swarm = swarmRef
  if (swarm === null) return
  // Issue #298 — the rebroadcast whoami carries the `caps` field too.
  safeSend(swarm.actions.whoami, whoamiAnnounce(session.identity.nickname, session.identity.fingerprint))
  for (const peerId of swarm.peerKeys.keys()) {
    safeSend(swarm.actions.keys, session.rawPublicKey, { target: peerId })
    safeSend(swarm.actions.ephkeys, ephemeral.rawPublicKey, { target: peerId })
  }
  // Issue #301 (R7) — the regeneration sweep clears the swarm's recovering
  // latch in the same pass (roomManager clears the per-room ones in its own
  // half of the sweep): memory-only latch state never outlives an RF-07.
  // Issue #301 (task 3) — the unacked map dies in the same sweep (the old
  // identity's envelopes are meaningless under the new keys; the room
  // engine clears its own maps in its half of the pass). Issue #300 (task
  // 3, R2) — the DM boards die in the same stroke: every stroke arrived
  // under the OLD identity's transport peerIds, so the R4 author key is
  // meaningless afterwards (the room engine clears its room + room-swarm DM
  // boards in its own half; the manual manager its own).
  swarmNetRecovering = false
  swarm.unackedDms.clear()
  swarm.boards.clear()
  for (const listeners of signalBoardChangeListeners.values()) {
    for (const listener of [...listeners]) listener(null)
  }
})

// ---------------------------------------------------------------------------
// Net watcher registration (issue #301, R1) — module-load wiring
// ---------------------------------------------------------------------------

/**
 * Registers this engine as the swarm side of the session-wide net watcher:
 * the watcher (in roomManager, the ONE navigator listener) reads the
 * swarm's joined/latch facts here at every transition and writes the
 * decision's latch post-state back through the guarded setter below — the
 * same direction every other seam flows (this module imports roomManager,
 * never the reverse, plan §3). The registration is wiring, never disposable
 * state; the LATCH VALUE is state (reset by leaveSignalSwarm and the
 * regeneration pass above, and by resetSignalChannelForTests through the
 * teardown).
 */
registerSwarmNetWatchSurface({
  isActive: () => swarmRef !== null,
  readNetRecovering: () => swarmNetRecovering,
  writeNetRecovering: (recovering) => {
    swarmNetRecovering = recovering
  },
  // Issue #301 (task 3) — trigger (b)'s swarm half: the latch just cleared,
  // so the swarm's unacked DMs take their one more directed shot (the
  // swarm scope's own burst cap).
  resendOnRecovery: resendAllSignalDms,
})

// ---------------------------------------------------------------------------
// Nickname re-announce registration (issue #432) — module-load wiring
// ---------------------------------------------------------------------------

/**
 * Registers this engine as the signal-swarm half of the nickname
 * re-announce (spec §12.5): the room manager's `setNickname` fires the
 * neutral `announceIdentityNicknameChange` seam after its room broadcast,
 * and this module's `noteIdentityNicknameChanged` sends the swarm's whoami.
 * Previously that half rode a HOST-side store subscription (src/bootstrap);
 * the engine-side firing serves SDK hosts that drive the engine directly,
 * with the same single announce per change. Wiring, not disposable state —
 * never cleared by resetSignalChannelForTests (the announcer reads the live
 * `swarmRef`, so it no-ops honestly while the swarm is not joined).
 */
setIdentityNicknameAnnouncer(noteIdentityNicknameChanged)

// ---------------------------------------------------------------------------
// Public surface
// ---------------------------------------------------------------------------

/** Whether the global-DM opt-in is currently on (the setting, live). */
export function isGlobalDmEnabled(): boolean {
  return globalDmEnabled()
}

/**
 * The toggle (phase 3's Settings → Privacy switch): writes the setting;
 * the module-level subscription performs the actual join/leave, so UI wiring
 * stays declarative.
 */
export function setGlobalDmEnabled(on: boolean): void {
  settingsHost.setSettings({ globalDm: on })
}

/** Test/observability seam: whether the signal swarm is currently joined. */
export function isSignalChannelJoined(): boolean {
  return swarmRef !== null
}

/**
 * Engine-state presence snapshot (spec §12.5: engine state, never a
 * browsable UI directory — this exists for tests and the phase-3 «Contacto
 * "Contact by fingerprint" lookup, capped at MAX_SIGNAL_PRESENCE by construction).
 */
export function getSignalPresence(): Array<{ fp: string; nick: string }> {
  const swarm = swarmRef
  if (swarm === null) return []
  return [...swarm.presence.entries()].map(([fp, entry]) => ({ fp, nick: entry.nick }))
}

/** Inbound knocks awaiting consent (the phase-3 card's state source). */
export function getPendingKnocks(): SignalKnock[] {
  const swarm = swarmRef
  if (swarm === null) return []
  return [...swarm.inboundKnocks.entries()].map(([fp, knock]) => ({
    fp,
    identityFp: knock.identityFp,
    nick: knock.nick,
    ...(knock.note !== undefined ? { note: knock.note } : {}),
  }))
}

/**
 * Knocking OUT (§12.5 "Contact by fingerprint"): sends a directed knock to
 * the peer whose presence entry is keyed `fp`. Issue #150 — presence is
 * keyed by the KEYS-DERIVED fingerprint, so the targeting invariant ("a
 * knock only ever targets a transport peer whose keys-derived fingerprint is
 * the target fp") holds BY CONSTRUCTION; the explicit `peerKeyFps` check
 * below is belt and braces against a stale row (an identity regeneration
 * re-keying the peer between its whoami and this lookup) and fails with the
 * same typed error, §7.3-silently. Throws the typed KnockError when the
 * swarm is off (`signal-off`), the fingerprint is not present
 * (`peer-not-present`) or the knock cannot be built (`invalid-knock`). The
 * knock is remembered until its ack (or the peer's leave) so the accept path
 * can open the channel.
 */
export function knockPeer(fp: string, note?: string): void {
  const swarm = swarmRef
  if (swarm === null) throw new KnockError('signal-off')
  const canonical = canonicalFingerprint(fp)
  const entry = swarm.presence.get(canonical)
  if (entry === undefined) throw new KnockError('peer-not-present')
  if (swarm.peerKeyFps.get(entry.peerId) !== canonical) throw new KnockError('peer-not-present')
  const identity = getSessionIdentity()
  if (identity === null) throw new KnockError('signal-off')
  // Issue #150 — the outgoing `from.fp` is our OWN honest identity
  // fingerprint, kept for older builds (mixed-build compat, see the module
  // doc): post-#150 receivers ignore it and resolve our keys-derived fp.
  const payload = parseKnock({
    type: 'knock',
    from: { fp: identity.identity.fingerprint, nick: identity.identity.nickname },
    ...(note !== undefined ? { note: note.slice(0, NOTE_MAX_LENGTH) } : {}),
  })
  if (payload === null) throw new KnockError('invalid-knock')
  swarm.pendingKnocks.set(canonical, entry.peerId)
  safeSend(swarm.actions.knock, payload, { target: entry.peerId })
}

/**
 * Consent (phase 3's [Accept]): answers the knocker with
 * `knock-ack {accept: true, fp: <knocker>}` and opens the signal-backed
 * channel on BOTH sides' convention — here (the acceptor's) immediately; the
 * knocker opens on its ack. No-op for an unknown/stale knock.
 */
export function acceptKnock(fp: string): void {
  const swarm = swarmRef
  if (swarm === null) return
  const canonical = canonicalFingerprint(fp)
  const knock = swarm.inboundKnocks.get(canonical)
  if (knock === undefined) return
  swarm.inboundKnocks.delete(canonical)
  safeSend(swarm.actions['knock-ack'], { accept: true, fp: canonical } satisfies KnockAckPayload, {
    target: knock.peerId,
  })
  openSignalChannel(swarm, canonical, knock.nick)
}

/**
 * Rejection (phase 3's [Decline]): answers `knock-ack {accept: false}` and
 * forgets the knocker — no channel, nothing remembered (no contact store;
 * per-session state, spec §12.5). No-op for an unknown/stale knock.
 */
export function rejectKnock(fp: string): void {
  const swarm = swarmRef
  if (swarm === null) return
  const canonical = canonicalFingerprint(fp)
  const knock = swarm.inboundKnocks.get(canonical)
  if (knock === undefined) return
  swarm.inboundKnocks.delete(canonical)
  safeSend(swarm.actions['knock-ack'], { accept: false, fp: canonical } satisfies KnockAckPayload, {
    target: knock.peerId,
  })
}

/** Opens (or retakes) the signal-backed channel for `channelKey`. */
function openSignalChannel(swarm: SignalSwarm, channelKey: string, peerNick: string): void {
  // Issue #150 — the peerId resolves through the KEYS-DERIVED map, so when
  // the peer is connected `liveFp` is by construction === channelKey and the
  // pin under fp key K carries exactly K (the acceptance invariant).
  const peerId = peerIdForChannelKey(swarm, channelKey)
  const liveFp = peerId !== null ? channelKeyOf(swarm, peerId) : null
  // First pin (if any key material is known yet) + channel + availability.
  if (liveFp !== null) pinTofuFingerprint(channelKey, liveFp)
  reconcileSignalChannel(channelKey, peerNick, liveFp)
  appHost.setDmAvailable(channelKey, true)
  // Issue #298 — the room swarm recomputes the per-peer compat state when a
  // channel OPENS (openDmChannel → refreshDmAvailability); this is the
  // fp-keyed mirror, so a channel accepted from a peer whose signals say
  // `legacy`/`formatIncompatible` opens with the honest state, not the
  // store default.
  if (peerId !== null) refreshSignalDmCompat(swarm, peerId)
}

/**
 * The SIGNAL backing of the DmTransport interface (§12.5): the same surface
 * the room transport exposes, resolved over this swarm's key maps and
 * directed sends. Returns null while the swarm is off or the fingerprint is
 * not a connected peer.
 */
export function signalDmTransport(fp: string): DmTransport | null {
  const swarm = swarmRef
  if (swarm === null) return null
  const channelKey = canonicalFingerprint(fp)
  // Issue #150 — the peerId resolves through the keys-derived map: only a
  // peer whose announced identity key derives `channelKey` is reachable as
  // it (a declared fp resolves nothing).
  const peerId = peerIdForChannelKey(swarm, channelKey)
  if (peerId === null) return null
  return {
    kind: 'signal',
    channelKey,
    peerId,
    available: () =>
      swarmRef === swarm &&
      swarm.peerKeyFps.has(peerId) &&
      appHost.dms[channelKey] !== undefined,
    peerIdentityFingerprint: () => channelKeyOf(swarm, peerId),
    peerIdentityKey: () => {
      const rawKey = swarm.peerKeys.get(peerId)
      const fingerprint = channelKeyOf(swarm, peerId)
      return rawKey !== undefined && fingerprint !== null ? { rawKey, fingerprint } : null
    },
    peerEphemeralKey: () => {
      const rawKey = swarm.peerEphKeys.get(peerId)
      const fingerprint = swarm.peerEphFps.get(peerId)
      return rawKey !== undefined && fingerprint !== undefined ? { rawKey, fingerprint } : null
    },
    sendDmEnvelope: (envelope) => safeSend(swarm.actions.dm, envelope, { target: peerId }),
    sendTyping: (on) =>
      safeSend(swarm.actions.typing, { on, dm: true } satisfies TypingPayload, {
        target: peerId,
      }),
    sendReceipts: (ids) =>
      safeSend(swarm.actions.receipt, { ids } satisfies ReceiptPayload, { target: peerId }),
  }
}

// ---------------------------------------------------------------------------
// Bounded resend engine — the signal-swarm scope (issue #301, task 3)
// ---------------------------------------------------------------------------

/** The swarm scope's unacked bucket of one channel key, created on demand. */
function signalUnackedBucket(swarm: SignalSwarm, channelKey: string): Map<string, UnackedEntry> {
  let entries = swarm.unackedDms.get(channelKey)
  if (entries === undefined) {
    entries = new Map()
    swarm.unackedDms.set(channelKey, entries)
  }
  return entries
}

/** Tracks an own directed DM right after its first wire send (attempt 1 —
 * the transport's safeSend keeps swallowing; the record is the wrapper's
 * whole job at this boundary, the room engine's sendTracked policy). */
function trackSentSignalDm(swarm: SignalSwarm, channelKey: string, envelope: Envelope): void {
  signalUnackedBucket(swarm, channelKey).set(envelope.id, {
    envelope,
    pending: null,
    firstSentAt: Date.now(),
    attempts: 1,
  })
}

/** Parks a queued DM (decision (a)): the echo row exists under `pending.id`;
 * the plaintext waits for the peer's availability flip (trigger (c)). */
function trackQueuedSignalDm(
  swarm: SignalSwarm,
  channelKey: string,
  pending: NonNullable<UnackedEntry['pending']>,
): void {
  signalUnackedBucket(swarm, channelKey).set(pending.id, {
    envelope: null,
    pending,
    firstSentAt: Date.now(),
    attempts: 0,
  })
}

/** Receipt-driven removal (R5): the swarm's receipt pass drops the covered
 * ids of the channel it receipted. Shared bounds helpers keep the parity
 * with the room engine exact. */
function removeUnackedSignalDmsOnReceipt(
  swarm: SignalSwarm,
  channelKey: string,
  ids: readonly string[],
): void {
  const entries = swarm.unackedDms.get(channelKey)
  if (entries === undefined) return
  for (const id of ids) entries.delete(id)
}

/**
 * Trigger (c)'s queued half for the signal swarm: the channel just became
 * available — seal each queued DM over its pre-generated echo id and send
 * it DIRECTED. The seal re-runs the guards (the peer may have flapped away
 * mid-crypto); success clears the row's queued marker (markDmQueuedSent)
 * and joins the entry as sent-unacked with its first attempt recorded.
 */
function flushQueuedSignalDm(swarm: SignalSwarm, channelKey: string, entry: UnackedEntry): void {
  const pending = entry.pending
  const identity = getSessionIdentity()
  const transport = signalDmTransport(channelKey)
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
      const channel = appHost.dms[channelKey]
      if (key === null || channel === undefined || channel.available !== true) return
      if (entry.pending !== pending || entry.envelope !== null) return
      // Built here (not by sealDmEnvelope) because the echo row's id was
      // pre-generated at queue time and the header rides the GCM additional
      // data (issue #152): the id is fixed BEFORE sealing. createEnvelope
      // stamps ts at this build instant — the envelope's wire birth, fresh
      // for the receiver's freshness gate (issue #19); nothing mutates the
      // header after the seal.
      const envelope = createEnvelope({
        // Issue #142 — the sender identity is the signal swarm's local
        // peerId: the page-load-wide endpoint identity every swarm shares.
        from: swarm.selfPeerId,
        nick: pending.nick,
        kind: 'dm',
        to: transport.peerId,
        enc: true,
        iv: '',
        body: '',
        v: DM_PROTOCOL_VERSION,
        ...(pending.ttl !== undefined ? { ttl: pending.ttl } : {}),
        // Issue #388 (task 4) — the queued reply's fields ride the flush,
        // the room flushQueuedDm mold verbatim.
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
      appHost.markDmQueuedSent(channelKey, [envelope.id])
    } finally {
      entry.flushing = false
    }
  })()
}

/**
 * Trigger (c), signal-swarm scope (R3): the fp-keyed channel became
 * reachable AND derivable — the queued DMs seal and go out first (typing
 * order), then the sent-but-unacked ones get their directed shot (same id,
 * R4), one burst budget for the whole flip. Self-gating: a peer whose
 * announce material has not fully landed (identity key + fingerprint, or
 * the ephemeral pair) would fail the seal's key derivation, so the pass
 * refuses to burn attempts on an undeliverable shot and waits for the
 * `handleEphKeys` tail, which fires it again at the true sendable moment.
 */
function resendSignalDmsOnAvailabilityFlip(swarm: SignalSwarm, channelKey: string): void {
  const entries = swarm.unackedDms.get(channelKey)
  if (entries === undefined || entries.size === 0) return
  const channel = appHost.dms[channelKey]
  if (channel === undefined || channel.available !== true || channel.compat !== 'compatible') {
    return
  }
  const transport = signalDmTransport(channelKey)
  if (transport === null) return
  if (transport.peerIdentityKey() === null || transport.peerEphemeralKey() === null) return
  const now = Date.now()
  sweepDeadUnacked(entries, now)
  const budget = { left: MAX_RESEND_BURST }
  const queued = [...entries.values()].filter((entry) => entry.pending !== null).sort(byFirstSentAt)
  for (const entry of queued) {
    if (budget.left <= 0) return
    flushQueuedSignalDm(swarm, channelKey, entry)
    budget.left -= 1
  }
  const sent = [...entries.values()].filter((entry) => entry.envelope !== null).sort(byFirstSentAt)
  for (const entry of sent) {
    if (budget.left <= 0) return
    entry.attempts += 1 // the transport's safeSend keeps swallowing — record here
    transport.sendDmEnvelope(entry.envelope as Envelope)
    budget.left -= 1
  }
}

/**
 * Trigger (b)'s swarm half, registered through the net-watch surface: the
 * swarm's netRecovering latch just cleared — one more directed shot for
 * EVERY channel's unacked DMs, bounded by the swarm scope's burst cap.
 */
function resendAllSignalDms(): void {
  const swarm = swarmRef
  if (swarm === null) return
  const budget = { left: MAX_RESEND_BURST }
  for (const channelKey of swarm.unackedDms.keys()) {
    if (budget.left <= 0) return
    const channel = appHost.dms[channelKey]
    if (channel === undefined || channel.available !== true) continue
    const transport = signalDmTransport(channelKey)
    if (transport === null) continue
    const entries = swarm.unackedDms.get(channelKey)
    if (entries === undefined) continue
    sweepDeadUnacked(entries, Date.now())
    const sent = [...entries.values()]
      .filter((entry) => entry.envelope !== null && entry.pending === null)
      .sort(byFirstSentAt)
    for (const entry of sent) {
      if (budget.left <= 0) return
      entry.attempts += 1
      transport.sendDmEnvelope(entry.envelope as Envelope)
      budget.left -= 1
    }
  }
}

/**
 * Sends a dm over the signal-backed channel (the room sendDm mirror through
 * the shared DmTransport key resolution): seals with the cached v3 key,
 * delivers directed, echoes into `dms[channelKey]`. Returns false — nothing
 * SENT — when the swarm is off, the channel is unknown, the text exceeds
 * the protocol cap, or the key cannot be derived (a peer whose announces
 * have not landed). Never throws.
 *
 * Issue #301 (task 3, decision (a)) — a DM to a KNOWN but UNAVAILABLE
 * channel is no longer lost: the echo appends immediately with the existing
 * `queued` marker (parity with rooms' parked chats) and the plaintext waits
 * for the peer's availability flip (trigger (c)), freshness-bounded, in the
 * swarm's unacked map. The envelope only exists once the peer is reachable
 * (the seal needs its announced material), so the echo row's id is
 * pre-generated and the eventual wire envelope is sealed over THAT id.
 *
 * Issue #388 (task 4) — the optional reply fields ride exactly like the
 * room sendDm's: stamped on the v4 header via sealDmEnvelope, mirrored into
 * both echo rows and carried by the queued pending so the flip-time flush
 * stamps them too. Absent fields keep the wire form byte-identical.
 */
export async function sendSignalDm(
  fp: string,
  text: string,
  ttl?: number,
  opts?: { replyTo?: string; replyExcerpt?: string; replyAuthor?: string },
): Promise<boolean> {
  const identity = getSessionIdentity()
  const swarm = swarmRef
  if (identity === null || swarm === null) return false
  if (text.length > MAX_PLAINTEXT_LENGTH) return false
  const { deriveDmSessionKey } = requireFeatureEngines().dm
  const channelKey = canonicalFingerprint(fp)
  const transport = signalDmTransport(fp)
  if (transport === null || !transport.available()) {
    // Issue #301 (task 3, decision (a)) — queue it: echo now (queued
    // marker), wire send on the availability flip. An unknown channel has
    // no feed to echo into (plain refusal); an incompatible peer's channel
    // is blocked by build, not reachability — no flip will ever carry it.
    const channel = appHost.dms[channelKey]
    if (channel === undefined || channel.compat !== 'compatible') return false
    const id = newMessageId()
    appHost.appendDmMessage(channelKey, {
      id,
      roomId: `dm:${channelKey}`,
      authorId: 'self',
      authorNick: identity.identity.nickname,
      text,
      ts: Date.now(),
      encrypted: false,
      status: 'sent',
      queued: true,
      kind: 'user',
      // Issue #405 (task 4) — DM echoes badge like their received siblings
      // (the queued echo's content rides the seal once the flip flush runs).
      sealed: true,
      ...(ttl !== undefined ? { expiresAt: Date.now() + ttl * 1000 } : {}),
      // Issue #388 (task 4) — the queued echo mirrors the reply fields (the
      // room sendDm queued-row mold); the pending below carries them for
      // the flip-time flush.
      ...(opts?.replyTo !== undefined ? { replyTo: opts.replyTo } : {}),
      ...(opts?.replyExcerpt !== undefined ? { replyExcerpt: opts.replyExcerpt } : {}),
      ...(opts?.replyAuthor !== undefined ? { replyAuthor: opts.replyAuthor } : {}),
    })
    trackQueuedSignalDm(swarm, channelKey, {
      text,
      id,
      nick: identity.identity.nickname,
      ...(ttl !== undefined ? { ttl } : {}),
      ...(opts?.replyTo !== undefined ? { replyTo: opts.replyTo } : {}),
      ...(opts?.replyExcerpt !== undefined ? { replyExcerpt: opts.replyExcerpt } : {}),
      ...(opts?.replyAuthor !== undefined ? { replyAuthor: opts.replyAuthor } : {}),
    })
    return false
  }
  const key = await deriveDmSessionKey(
    identity.identity.fingerprint,
    identity.keypair.privateKey,
    transport,
  )
  if (key === null) return false
  // Issue #152 — the v4 seal authenticates the ENTIRE envelope header
  // (AES-GCM additional data): an edited id/ts/ttl/to/nick fails the GCM
  // tag on the receiving end instead of steering delivery.
  const envelope = await sealDmEnvelope(
    key,
    {
      // Issue #142 — the sender identity is the signal swarm's local peerId:
      // the page-load-wide endpoint identity every swarm shares.
      from: swarm.selfPeerId,
      nick: identity.identity.nickname,
      to: transport.peerId,
      ...(ttl !== undefined ? { ttl } : {}),
      ...(opts?.replyTo !== undefined ? { replyTo: opts.replyTo } : {}),
      ...(opts?.replyExcerpt !== undefined ? { replyExcerpt: opts.replyExcerpt } : {}),
      ...(opts?.replyAuthor !== undefined ? { replyAuthor: opts.replyAuthor } : {}),
    },
    text,
  )
  // Issue #301 (task 3) — the dispatch is the envelope's first wire
  // attempt: tracked (attempt 1), removed by the covering receipt (R5).
  transport.sendDmEnvelope(envelope)
  trackSentSignalDm(swarm, channelKey, envelope)
  const liveFp = transport.peerIdentityFingerprint()
  if (liveFp !== null) reconcileExistingSignalChannel(channelKey, liveFp)
  const expiresAt = ttl === undefined ? undefined : Date.now() + ttl * 1000
  appHost.appendDmMessage(channelKey, {
    id: envelope.id,
    roomId: `dm:${channelKey}`,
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
    // room sendDm sent-echo mold).
    ...(opts?.replyTo !== undefined ? { replyTo: opts.replyTo } : {}),
    ...(opts?.replyExcerpt !== undefined ? { replyExcerpt: opts.replyExcerpt } : {}),
    ...(opts?.replyAuthor !== undefined ? { replyAuthor: opts.replyAuthor } : {}),
  })
  return true
}

/** §7.1 DM typing over the signal channel (best-effort, like the room path). */
export function sendSignalDmTyping(fp: string, on: boolean): void {
  signalDmTransport(fp)?.sendTyping(on)
}

// ---------------------------------------------------------------------------
// DM board seams (issue #300, task 3) — the UI (task 4) reads/writes here
// ---------------------------------------------------------------------------

/**
 * Per-channel DM board-change subscriptions (the room engine's listener-set
 * mold, keyed by the canonical fp). Engine wiring only — entries die at
 * unsubscribe, on the swarm teardown (a dead conversation has no board to
 * notify about) and in the test reset.
 */
const signalBoardChangeListeners = new Map<string, Set<BoardChangeListener>>()

/**
 * Issue #300 (task 3) — subscribes to one signal DM conversation's board
 * changes; returns the unsubscribe function (the room seam's contract:
 * fires on every effective op, never on a no-op, callback gets the new
 * state and can compare references).
 */
export function onSignalDmBoardChange(fp: string, listener: BoardChangeListener): () => void {
  const channelKey = canonicalFingerprint(fp)
  let listeners = signalBoardChangeListeners.get(channelKey)
  if (listeners === undefined) {
    listeners = new Set<BoardChangeListener>()
    signalBoardChangeListeners.set(channelKey, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) signalBoardChangeListeners.delete(channelKey)
  }
}

function notifySignalBoardChange(channelKey: string, state: BoardState): void {
  const listeners = signalBoardChangeListeners.get(channelKey)
  if (listeners === undefined) return
  for (const listener of listeners) {
    listener(state)
  }
}

/**
 * Issue #300 (task 3) — the signal DM conversation's board as plain state
 * for the UI: null while the swarm is off, the channel is unknown or no
 * effective op has ever landed; otherwise the current `BoardState`.
 * Read-only by convention — mutate nothing, re-render through
 * `onSignalDmBoardChange`.
 */
export function getSignalDmBoardSnapshot(fp: string): BoardState | null {
  const swarm = swarmRef
  if (swarm === null) return null
  return swarm.boards.get(canonicalFingerprint(fp)) ?? null
}

/**
 * Issue #300 (task 3) — the signal DM board's send seam for a LOCAL op
 * (R1: the canvas never touches the transport). The op folds into the
 * channel's board under the swarm's local transport peerId (the R4 author
 * key receivers honor) and goes out DIRECTED at the peer (the
 * `signalDmTransport` resolution: only a peer whose announced key derives
 * `channelKey` is reachable). The local fold applies even while the peer is
 * unreachable (draw alone locally, R6 — the strokes reach the peer at its
 * next catch-up ask); the wire send is best-effort and skips silently then.
 * `draw-req`/`draw-log` are protocol-internal and refuse. False when the
 * swarm is off or the op is invalid. Never throws.
 */
export function sendSignalDmDrawOp(fp: string, op: DrawOp): boolean {
  const { parseStroke } = requireFeatureEngines().board
  const swarm = swarmRef
  if (swarm === null) return false
  const channelKey = canonicalFingerprint(fp)
  const transport = signalDmTransport(channelKey)
  switch (op.kind) {
    case 'draw': {
      const stroke = parseStroke(op.stroke)
      if (stroke === null) return false
      applySignalBoardOp(swarm, channelKey, { kind: 'draw', stroke }, swarm.selfPeerId)
      if (transport !== null) {
        safeSend(swarm.actions.draw, { stroke } satisfies SignalDrawStrokePayload, {
          target: transport.peerId,
        })
      }
      return true
    }
    case 'draw-undo':
      return sendSignalDmDrawUndo(channelKey, op.ids)
    case 'draw-clear':
      return sendSignalDmDrawClear(channelKey)
    case 'draw-req':
    case 'draw-log':
      return false
  }
}

/**
 * Issue #300 (task 3) — the signal DM board's undo seam (R1/R4): drops the
 * LOCAL user's own strokes from the channel's board and sends `draw-undo`
 * DIRECTED at the peer, author-keyed on the swarm's local transport peerId.
 */
export function sendSignalDmDrawUndo(fp: string, ids: string[]): boolean {
  const { parseDrawUndo } = requireFeatureEngines().board
  const swarm = swarmRef
  if (swarm === null) return false
  const channelKey = canonicalFingerprint(fp)
  const validated = parseDrawUndo({ ids })
  if (validated === null) return false
  const transport = signalDmTransport(channelKey)
  applySignalBoardOp(swarm, channelKey, { kind: 'draw-undo', ids: validated }, swarm.selfPeerId)
  if (transport !== null) {
    safeSend(swarm.actions['draw-undo'], { ids: validated } satisfies SignalDrawUndoPayload, {
      target: transport.peerId,
    })
  }
  return true
}

/**
 * Issue #300 (task 3) — the signal DM board's clear seam (R1/R4): wipes the
 * LOCAL user's own strokes from the channel's board and sends `draw-clear`
 * DIRECTED at the peer — author-scoped everywhere.
 */
export function sendSignalDmDrawClear(fp: string): boolean {
  const swarm = swarmRef
  if (swarm === null) return false
  const channelKey = canonicalFingerprint(fp)
  const transport = signalDmTransport(channelKey)
  applySignalBoardOp(swarm, channelKey, { kind: 'draw-clear' }, swarm.selfPeerId)
  if (transport !== null) {
    safeSend(swarm.actions['draw-clear'], {} satisfies SignalDrawEmptyPayload, {
      target: transport.peerId,
    })
  }
  return true
}

/**
 * Issue #300 (task 3) — the signal DM board's catch-up ask (the room
 * `requestBoardSync` mold): one `draw-req {}` DIRECTED at the peer so it
 * answers from its board FOR US with directed `draw-log` batches. The same
 * politeness budget (one ask per channel per rolling minute, the
 * DRAW_REQ_RATE_CAP figure both sides agree on), consumed when the ask is
 * ACCEPTED; refused without consuming while the swarm is off or the peer is
 * not reachable (a signal DM board has no hunting state to park an ask in).
 * Returns whether the ask was accepted. Never throws.
 */
export function requestSignalDmBoardSync(fp: string): boolean {
  const swarm = swarmRef
  if (swarm === null) return false
  const channelKey = canonicalFingerprint(fp)
  const transport = signalDmTransport(channelKey)
  if (transport === null) return false
  const { DRAW_REQ_RATE_CAP, DRAW_REQ_RATE_WINDOW_MS } = requireFeatureEngines().board
  if (
    !consumeRollingBudget(swarm.boardAskTimes, channelKey, DRAW_REQ_RATE_CAP, DRAW_REQ_RATE_WINDOW_MS)
  ) {
    return false
  }
  safeSend(swarm.actions['draw-req'], {} satisfies SignalDrawEmptyPayload, {
    target: transport.peerId,
  })
  return true
}

// ---------------------------------------------------------------------------
// Panic + tests
// ---------------------------------------------------------------------------

/**
 * RF-08 support — synchronously tears the signal swarm down (leave + every
 * in-memory map dropped). Channel bookkeeping is skipped: the panic path
 * resets the store right after (the abortAllManualDms convention).
 */
export function abortSignalChannel(): void {
  leaveSignalSwarm(false)
}

/**
 * Test-only reset: tears the swarm down (channels marked disconnected so a
 * following store reset starts pristine either way) and clears the
 * disposable knock listeners. The module-load wiring (settings/nickname/
 * rebroadcast subscriptions) is intentionally kept — it is wiring, not
 * state. resetManagerForTests restores DEFAULT_SETTINGS, whose globalDm:
 * false trips the module subscription and tears the swarm down too; this
 * explicit reset keeps signal-channel tests independent of that ordering.
 */
export function resetSignalChannelForTests(): void {
  leaveSignalSwarm(true)
  knockListeners.clear()
  knockResolutionListeners.clear()
}

/**
 * Issue #431 — the explicit teardown lifecycle (the twin of the room
 * manager's `destroy`): leaves the swarm, dropping every piece of
 * signal-swarm state, and clears the knock listener registries — no
 * listener or transport survives the call. Same body as the test reset by
 * design: the swarm engine holds no other dynamic state.
 */
export const destroySignalChannel = resetSignalChannelForTests

/**
 * Issue #300 (task 4) — the swarm's OWN transport peer id, the author key
 * the board engine stamps this side's ops under (the R4 undo/clear key for
 * the tools' "own strokes" reading). Page-load-wide (the `selfPeerId`
 * docblock), never identity-bearing.
 */
export function getSignalSelfPeerId(): string {
  return swarmRef?.selfPeerId ?? ''
}
