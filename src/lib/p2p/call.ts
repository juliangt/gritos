/**
 * Pure call module (issue #320, task 1) — the vocabulary, the wire-payload
 * validators, the per-call session state machine and the adaptive
 * quality-ladder classifier for peer voice & video calls (spec §12.8).
 * Strictly pure and DOM/RTC/timer-free: no `getUserMedia`, no
 * `RTCPeerConnection`, no `setParameters`, no timers and no module state —
 * the call ENGINE (task 2) owns every clock, applies the caps through the
 * existing `consumeRollingBudget` helper, samples the reports through the
 * existing seams and folds the events below; the UI (task 5) renders i18n
 * labels, never tier constants from here. Dependency direction: the engine
 * imports THIS module; this module imports only from `./transportStats`
 * (the `StatsLike` plain-record types — same as `statsHud.ts`) and from
 * nothing else. Everything is unit-testable over table-driven literals
 * (tests/call.test.ts).
 *
 * Honesty discipline (the transportStats/statsHud mold, carried over):
 * - Wire payloads are validated drop-WHOLE (the §7.3 discipline): ANY
 *   violation — a wrong literal, a malformed or padded callId, a non-object
 *   — returns null; unknown extra fields never survive (the validators
 *   return normalized readonly copies).
 * - Stats evidence is parsed from PLAIN records (`StatsLike`) with
 *   defensive narrowing; anything malformed, ambiguous or undeterminable is
 *   OMITTED (`undefined` / absent field) rather than guessed (R7), and a
 *   counter that went backwards is EXPOSED (`reset: true`), never smoothed.
 * - The state machine ignores any event not listed for the current phase,
 *   and matches callId-bearing events against the session's callId: an
 *   event for another call is ignored entirely (stale-payload safe).
 */

import type { StatsLike, StatsReportLike } from './transportStats'

// ---------------------------------------------------------------------------
// Vocabulary and caps (issue #320 task 1)
// ---------------------------------------------------------------------------

/** What was asked of the camera: audio always, `'av'` adds video. */
export type CallMedia = 'audio' | 'av'

/**
 * The ladder tiers, floor → ceiling (`TIER_ORDER`). `'audio-only'` is the
 * floor the ladder parks at under sustained strain — video is expendable,
 * audio is not — and the tier a granted-audio call starts from.
 */
export type CallTier = 'audio-only' | 'low' | 'medium' | 'high'

/**
 * How a session ended, as the reducer records it. `'cancelled'` exists for
 * the wire/UI vocabulary (the `call-cancel` action and its copy) — the
 * reducer never ENDS a session with it: a cancelled ring leaves no session
 * at all (see reduceCallSession), and any engine-side "missed"/"cancelled"
 * surfacing is the engine's own transient, not modeled here.
 */
export type CallEndReason =
  'declined' | 'busy' | 'unsupported' | 'timeout' | 'cancelled' | 'hung-up' | 'failed'

/**
 * The phases of one 1:1 call session. `'idle'` is the vocabulary for "no
 * session" — the reducer represents it as `null`, and no CallSession ever
 * carries phase `'idle'`.
 */
export type CallPhase = 'idle' | 'ringing-out' | 'ringing-in' | 'connecting' | 'active' | 'ended'

/**
 * The callId cap, in raw characters. Honest senders emit a bare
 * session-generated UUID; oversize is attacker input and drops the whole
 * payload.
 */
export const CALL_ID_MAX_LENGTH = 64

/**
 * `call-invite` payloads RECEIVED per peer per rolling minute (the
 * `consumeRollingBudget` discipline — the engine applies it; anti-ring-spam
 * alongside DECLINE_COOLDOWN_MS). Cosmetic class (R3), pinned in tests.
 */
export const CALL_INVITE_RATE_CAP = 4

/**
 * `call-q` payloads RECEIVED per peer per rolling minute. Generous for
 * honest traffic (a receiver nudges the ladder a handful of times at
 * worst); bounds a flooder. The engine applies it.
 */
export const CALL_Q_RATE_CAP = 30

/** The ringing-out timeout (caller side): an unanswered invite gives up. */
export const RING_TIMEOUT_MS = 30_000

/**
 * The re-invite cooldown latched per peer after a decline (anti-ring-spam:
 * a declined call must not become a ring every 5 s). Memory-only, engine
 * stored (see noteDecline).
 */
export const DECLINE_COOLDOWN_MS = 60_000

/** The shared rolling window both receive-side rate caps ride. */
export const RATE_WINDOW_MS = 60_000

// ---------------------------------------------------------------------------
// Wire payloads and validators (the six directed call-* actions)
// ---------------------------------------------------------------------------

/** The exact `call-decline` reason literals — the callee's three refusals. */
export type CallDeclineReason = 'declined' | 'busy' | 'unsupported'

/** `call-invite` (caller → callee): the ask. */
export interface CallInvitePayload {
  readonly callId: string
  readonly media: CallMedia
}

/**
 * `call-accept` (callee → caller): the consent, echoing what was ACTUALLY
 * granted — an `'av'` invite may be granted `'audio'` (no camera), and the
 * echo is the truth both sides derive the starting tier from.
 */
export interface CallAcceptPayload {
  readonly callId: string
  readonly media: CallMedia
}

/** `call-decline` (callee → caller): the refusal and its reason. */
export interface CallDeclinePayload {
  readonly callId: string
  readonly reason: CallDeclineReason
}

/** `call-cancel` (caller → callee): abort before accept. */
export interface CallCancelPayload {
  readonly callId: string
}

/** `call-hangup` (either direction): end the call. */
export interface CallHangupPayload {
  readonly callId: string
}

/** `call-q` (receiver → caller, and back): the receiver's quality nudge. */
export interface CallQualityPayload {
  readonly callId: string
  readonly tier: CallTier
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// The Unicode Cc control block (C0 controls, DEL, C1 controls) — characters
// that never belong in an identifier. All control characters are BMP, so a
// char-code scan is complete.
function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true
  }
  return false
}

/**
 * The callId rule, shared by every `call-*` payload: a string of 1..64 RAW
 * characters (`CALL_ID_MAX_LENGTH`) with no control characters and no
 * whitespace padding — `trim()` differing from the raw value is attacker
 * padding (honest senders emit the bare id), and it is never trimmed
 * silently: the id is returned as-is or the whole payload drops. Any
 * violation is a whole-payload drop (the §7.3 discipline), never a partial
 * accept.
 */
function parseCallId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (value.length < 1 || value.length > CALL_ID_MAX_LENGTH) return null
  if (hasControlCharacter(value)) return null
  if (value.trim() !== value) return null
  return value
}

/** The exact `media` literals — no coercion, no case-folding. */
function parseMediaLiteral(value: unknown): CallMedia | null {
  return value === 'audio' || value === 'av' ? value : null
}

/** The exact decline-reason literals — no coercion. */
function parseDeclineReasonLiteral(value: unknown): CallDeclineReason | null {
  return value === 'declined' || value === 'busy' || value === 'unsupported' ? value : null
}

/** The exact tier literals — no coercion. */
function parseTierLiteral(value: unknown): CallTier | null {
  return value === 'audio-only' || value === 'low' || value === 'medium' || value === 'high'
    ? value
    : null
}

/**
 * `call-invite` payload validation, the parseKnock discipline: ANY
 * violation drops the WHOLE payload silently (§7.3), never just the
 * offending field. `callId` must satisfy the id rule (see parseCallId) and
 * `media` must be the exact literal `'audio'` or `'av'`. Unknown extra
 * fields never survive (normalized readonly copy).
 */
export function parseCallInvite(raw: unknown): CallInvitePayload | null {
  if (!isPlainObject(raw)) return null
  const callId = parseCallId(raw.callId)
  if (callId === null) return null
  const media = parseMediaLiteral(raw.media)
  if (media === null) return null
  return { callId, media }
}

/**
 * `call-accept` payload validation: the same id rule, and `media` must be
 * the exact literal actually granted (`'audio'` or `'av'` — the echo is the
 * truth, so it cannot be padded or coerced either). Drop-whole, normalized
 * copy.
 */
export function parseCallAccept(raw: unknown): CallAcceptPayload | null {
  if (!isPlainObject(raw)) return null
  const callId = parseCallId(raw.callId)
  if (callId === null) return null
  const media = parseMediaLiteral(raw.media)
  if (media === null) return null
  return { callId, media }
}

/**
 * `call-decline` payload validation: the same id rule, and `reason` must be
 * one of the three exact refusal literals (`'declined'`, `'busy'`,
 * `'unsupported'`) — an unknown reason is not mapped to a default, the
 * payload drops whole. Normalized copy.
 */
export function parseCallDecline(raw: unknown): CallDeclinePayload | null {
  if (!isPlainObject(raw)) return null
  const callId = parseCallId(raw.callId)
  if (callId === null) return null
  const reason = parseDeclineReasonLiteral(raw.reason)
  if (reason === null) return null
  return { callId, reason }
}

/**
 * `call-cancel` payload validation: the callId rule is the whole contract —
 * the action has no other field. Drop-whole, normalized copy.
 */
export function parseCallCancel(raw: unknown): CallCancelPayload | null {
  if (!isPlainObject(raw)) return null
  const callId = parseCallId(raw.callId)
  if (callId === null) return null
  return { callId }
}

/**
 * `call-hangup` payload validation: the callId rule is the whole contract.
 * Drop-whole, normalized copy.
 */
export function parseCallHangup(raw: unknown): CallHangupPayload | null {
  if (!isPlainObject(raw)) return null
  const callId = parseCallId(raw.callId)
  if (callId === null) return null
  return { callId }
}

/**
 * `call-q` payload validation: the same id rule, and `tier` must be one of
 * the four exact tier literals — a nudge outside the ladder is not evidence
 * of anything and drops whole. Normalized copy.
 */
export function parseCallQuality(raw: unknown): CallQualityPayload | null {
  if (!isPlainObject(raw)) return null
  const callId = parseCallId(raw.callId)
  if (callId === null) return null
  const tier = parseTierLiteral(raw.tier)
  if (tier === null) return null
  return { callId, tier }
}

// ---------------------------------------------------------------------------
// Session state machine (pure reducer — the engine owns the session map)
// ---------------------------------------------------------------------------

/**
 * One 1:1 call between the local user and one peer, as a plain immutable
 * snapshot (engine-held like `fileOffers`/boards — never a store row, never
 * persisted). `null` is the honest idle: no session exists. Timestamps are
 * stamped from the events that caused them (each event carries its `at`),
 * so the record is event-sourced, not clock-scraped.
 */
export interface CallSession {
  readonly callId: string
  /** The counterpart (the transport address the directed actions target). */
  readonly peerId: string
  /** Whether the local user placed (`'out'`) or received (`'in'`) the call. */
  readonly direction: 'out' | 'in'
  /** What the caller asked for on the invite. */
  readonly requestedMedia: CallMedia
  /**
   * What was actually granted, set once an accept lands (both sides) — the
   * truth: a granted `'audio'` on an `'av'` invite downgrades the call to
   * audio (the camera may still be added later); never guessed before an
   * accept.
   */
  readonly grantedMedia: CallMedia | null
  readonly phase: CallPhase
  readonly endReason: CallEndReason | null
  /** When ringing started — the RING_TIMEOUT_MS basis (out) / expiry (in). */
  readonly ringStartedAt: number | null
  /** When media established both ways (duration = endedAt − activeAt). */
  readonly activeAt: number | null
  readonly endedAt: number | null
}

/**
 * One thing that happened to the call, as the engine emits it (task 2 wires
 * the emissions; nothing here observes a transport). Events carry `at`
 * because the reducer stamps the session from them; the callId-bearing
 * events are matched against the session's callId (stale payloads for a
 * previous call are ignored entirely), the bare events apply to the current
 * session (the engine dispatches them per call after its own lookup).
 */
export type CallEvent =
  | { kind: 'invite-placed'; callId: string; peerId: string; media: CallMedia; at: number }
  | { kind: 'invite-received'; callId: string; peerId: string; media: CallMedia; at: number }
  | { kind: 'accept-sent'; callId: string; granted: CallMedia; at: number }
  | { kind: 'accept-received'; callId: string; granted: CallMedia; at: number }
  | { kind: 'media-established'; at: number }
  | { kind: 'decline-received'; reason: 'declined' | 'busy' | 'unsupported'; at: number }
  | { kind: 'cancel-received'; at: number }
  | { kind: 'hangup-received'; at: number }
  | { kind: 'local-hangup'; at: number }
  | { kind: 'ring-timeout'; at: number }
  | { kind: 'call-failed'; at: number }

/** The phases a live call can still be ended from (everything but idle/ended). */
const LIVE_PHASES: readonly CallPhase[] = ['ringing-out', 'ringing-in', 'connecting', 'active']

function isLivePhase(phase: CallPhase): boolean {
  return LIVE_PHASES.includes(phase)
}

function endSession(session: CallSession, reason: CallEndReason, at: number): CallSession {
  return { ...session, phase: 'ended', endReason: reason, endedAt: at }
}

/**
 * Folds one event into the session and returns the NEW snapshot (pure — the
 * input is never mutated; the engine decides where sessions live).
 *
 * Transition rules (any event not listed for the current phase is IGNORED —
 * the session comes back unchanged; so does a malformed event):
 *
 * - `null` + invite-placed → ringing-out; `null` + invite-received →
 *   ringing-in (ringStartedAt stamped).
 * - ringing-out + accept-received → connecting (grantedMedia set — the
 *   granted media is the truth even when it downgrades the ask);
 *   ringing-in + accept-sent → connecting (grantedMedia set).
 * - connecting + media-established → active (activeAt stamped).
 * - ringing-out + ring-timeout → ended('timeout'); ringing-out +
 *   decline-received → ended(payload reason); any live phase + call-failed
 *   → ended('failed').
 * - ringing-in + cancel-received → `null`: a cancelled ring leaves NO
 *   session (the card just disappears; the engine may surface "missed"
 *   from its own transient — not modeled here).
 * - hangup-received / local-hangup in any LIVE phase → ended('hung-up').
 *   The pinned list names ringing-in/active; the outgoing ring is included
 *   because the caller's abort has no other honest local ending — the
 *   engine folds a local hang-up next to the `call-cancel` it sends (the
 *   callee folds cancel-received → `null` for the same tap), and a hang-up
 *   from the peer for a live call must never strand a session.
 * - 'ended' is terminal: further events for the same callId are ignored. A
 *   NEW callId replaces it via invite-placed/invite-received (a fresh
 *   session); an event whose callId ≠ session.callId is ignored entirely.
 * - Events with a malformed `at` (or a malformed `now`) are ignored — a
 *   garbage timestamp must not enter the record; malformed event fields
 *   (bad media/granted/reason literals, empty peerId) drop the event whole.
 */
export function reduceCallSession(
  session: CallSession | null,
  event: CallEvent,
  now: number,
): CallSession | null {
  if (!Number.isFinite(now)) return session
  if (event === null || typeof event !== 'object') return session
  if (!Number.isFinite(event.at)) return session
  switch (event.kind) {
    case 'invite-placed':
    case 'invite-received': {
      if (!parseCallId(event.callId)) return session
      if (typeof event.peerId !== 'string' || event.peerId.length === 0) return session
      const media = parseMediaLiteral(event.media)
      if (media === null) return session
      // A live session is never replaced; an ended session is only replaced
      // by a NEW callId — a same-callId "re-invite" after the end is a stale
      // replay and drops (callIds are session-generated UUIDs).
      if (session !== null && (session.phase !== 'ended' || session.callId === event.callId)) {
        return session
      }
      const outgoing = event.kind === 'invite-placed'
      return {
        callId: event.callId,
        peerId: event.peerId,
        direction: outgoing ? 'out' : 'in',
        requestedMedia: media,
        grantedMedia: null,
        phase: outgoing ? 'ringing-out' : 'ringing-in',
        endReason: null,
        ringStartedAt: event.at,
        activeAt: null,
        endedAt: null,
      }
    }
    case 'accept-sent':
    case 'accept-received': {
      const expectedPhase = event.kind === 'accept-sent' ? 'ringing-in' : 'ringing-out'
      if (session === null || session.phase !== expectedPhase || event.callId !== session.callId) {
        return session
      }
      const granted = parseMediaLiteral(event.granted)
      if (granted === null) return session
      return { ...session, phase: 'connecting', grantedMedia: granted }
    }
    case 'media-established': {
      if (session === null || session.phase !== 'connecting') return session
      return { ...session, phase: 'active', activeAt: event.at }
    }
    case 'decline-received': {
      // Declines flow callee → caller: only the ringing-out side consumes
      // them, and the payload reason IS the end reason (declined/busy/
      // unsupported are CallEndReason members for exactly this).
      if (session === null || session.phase !== 'ringing-out') return session
      const reason = parseDeclineReasonLiteral(event.reason)
      if (reason === null) return session
      return endSession(session, reason, event.at)
    }
    case 'cancel-received': {
      // The caller aborted before accept: the card disappears and the ring
      // leaves NO session behind (see CallEndReason for the 'cancelled'
      // vocabulary note).
      if (session === null || session.phase !== 'ringing-in') return session
      return null
    }
    case 'hangup-received':
    case 'local-hangup': {
      if (session === null || !isLivePhase(session.phase)) return session
      return endSession(session, 'hung-up', event.at)
    }
    case 'ring-timeout': {
      // The engine's clock fired for ringing-out; the callee-side expiry is
      // the engine's own transient ("missed"), not modeled here.
      if (session === null || session.phase !== 'ringing-out') return session
      return endSession(session, 'timeout', event.at)
    }
    case 'call-failed': {
      // ICE/media failure at any live phase — the honest 'failed' end.
      if (session === null || !isLivePhase(session.phase)) return session
      return endSession(session, 'failed', event.at)
    }
    default:
      return session
  }
}

// ---------------------------------------------------------------------------
// Inbound/outbound invite decisions (the pure pre-session policy)
// ---------------------------------------------------------------------------

/** What the engine does with an inbound invite BEFORE touching session state. */
export type InboundInviteDecision = { action: 'card' } | { action: 'busy' } | { action: 'drop' }

/**
 * Decides an inbound invite: a live session with that peer (active,
 * connecting or ringing-in) auto-declines 'busy' without prompting; a
 * latched re-invite cooldown (now < peerCooldownUntil) silently drops
 * (anti-ring-spam — the offender learns nothing); anything else shows the
 * consent card. An ended session with the peer is fine to surface — calls
 * are replaceable after they end.
 */
export function decideInboundInvite(input: {
  session: CallSession | null
  peerCooldownUntil: number | null
  now: number
}): InboundInviteDecision {
  const { session, peerCooldownUntil, now } = input
  if (
    session !== null &&
    (session.phase === 'active' || session.phase === 'connecting' || session.phase === 'ringing-in')
  ) {
    return { action: 'busy' }
  }
  if (
    peerCooldownUntil !== null &&
    Number.isFinite(peerCooldownUntil) &&
    Number.isFinite(now) &&
    now < peerCooldownUntil
  ) {
    return { action: 'drop' }
  }
  return { action: 'card' }
}

/** What the engine does with a local place-call attempt BEFORE folding it. */
export type PlaceCallDecision =
  | { action: 'place' }
  | { action: 'block'; reason: 'cooldown' | 'already-active' | 'already-ringing' }

/**
 * The caller-side twin: a live session with the peer blocks the attempt
 * (connecting/active → 'already-active', either ring phase → 'already-
 *   ringing'); an ended session (or none) is fine to replace, but a latched
 * cooldown still blocks — a decline must buy the peer real quiet.
 */
export function decidePlaceCall(input: {
  session: CallSession | null
  peerCooldownUntil: number | null
  now: number
}): PlaceCallDecision {
  const { session, peerCooldownUntil, now } = input
  if (session !== null) {
    if (session.phase === 'active' || session.phase === 'connecting') {
      return { action: 'block', reason: 'already-active' }
    }
    if (session.phase === 'ringing-out' || session.phase === 'ringing-in') {
      return { action: 'block', reason: 'already-ringing' }
    }
    // 'ended' falls through: replaceable, subject to the cooldown latch.
  }
  if (
    peerCooldownUntil !== null &&
    Number.isFinite(peerCooldownUntil) &&
    Number.isFinite(now) &&
    now < peerCooldownUntil
  ) {
    return { action: 'block', reason: 'cooldown' }
  }
  return { action: 'place' }
}

/**
 * Latches the re-invite cooldown for a peer after a decline: returns the
 * moment the cooldown expires (declinedAt + DECLINE_COOLDOWN_MS). The
 * engine stores the latch per peer, memory-only; a second decline during a
 * live cooldown simply re-arms the window from the newest decline (the
 * incoming `_peerCooldownUntil` is accepted for call-site symmetry — the
 * engine reads-then-writes the one latch it holds — but the new latch is
 * computed from the decline alone).
 */
export function noteDecline(_peerCooldownUntil: number | null, declinedAt: number): number {
  return declinedAt + DECLINE_COOLDOWN_MS
}

// ---------------------------------------------------------------------------
// Quality ladder — the tier table
// ---------------------------------------------------------------------------

/** What one ladder tier means for capture and sending. */
export interface CallTierConfig {
  readonly video: boolean
  /** Capture constraint (pixels, height) — `track.applyConstraints`. */
  readonly maxHeight?: number
  /** Capture constraint (frames per second). */
  readonly maxFps?: number
  /** Sender ceiling, bps — `encodings[0].maxBitrate` via `setParameters`. */
  readonly maxVideoBitrate?: number
}

/**
 * The ladder's tier table (issue #320 — proposed values, tuned in the QA
 * task). The ENGINE applies the constraints and the sender ceilings; the UI
 * renders labels from i18n, never from here.
 */
export const CALL_TIERS: Record<CallTier, CallTierConfig> = {
  'audio-only': { video: false },
  low: { video: true, maxHeight: 160, maxFps: 15, maxVideoBitrate: 150_000 },
  medium: { video: true, maxHeight: 320, maxFps: 24, maxVideoBitrate: 400_000 },
  high: { video: true, maxHeight: 640, maxFps: 30, maxVideoBitrate: 1_200_000 },
}

/** The tiers, floor → ceiling: exactly one step in either direction. */
export const TIER_ORDER: readonly CallTier[] = ['audio-only', 'low', 'medium', 'high']

/**
 * The screen track's fixed sending ceiling, in bps (issue #395, task 4) —
 * deliberately TIER-INDEPENDENT, hence outside `CALL_TIERS`: the screen is
 * content the peer is actively reading, so it neither rides the ladder's
 * tier table (those ceilings govern the CAMERA track) nor steps with it. The
 * engine applies it ONCE, at the share's attach (`startScreenShare` →
 * `setParameters`); the ladder never re-touches it, and a quality drop
 * shrinks camera/framerate — it never blanks the thing being looked at.
 */
export const CALL_SCREEN_MAX_BITRATE = 1_500_000

// ---------------------------------------------------------------------------
// Quality ladder — the plain-record stats parser (the #295/#321 discipline)
// ---------------------------------------------------------------------------

/**
 * One call-quality reading for a call, parsed from a `getStats()` report
 * against the PREVIOUS sample. Every field is omitted when not determinable
 * — the judge works from evidence, never guesses:
 *
 * - `rttSeconds`: the best available RTT — the selected candidate pair's
 *   `currentRoundTripTime` under the exact classifyLink selection
 *   discipline (see the duplicated helpers below), else the first valid
 *   `remote-inbound-rtp` `roundTripTime`.
 * - `outFractionLost`: the `remote-inbound-rtp` `fractionLost` (0..1) — the
 *   PEER's view of OUR stream; when several entries exist, the max is taken
 *   only if ALL are valid — one invalid entry poisons the field (omit, not
 *   guess).
 * - the `inPackets*`/`inFrames*` deltas: inbound-rtp CUMULATIVE counters
 *   summed over the report's entries, diffed against the previous sample's
 *   totals. A counter that went backwards (a media flow re-established) is
 *   a fresh basis: its delta is absent for this sample and `reset: true` is
 *   exposed — never smoothed over (R3). The `in*Total` fields carry the
 *   cumulative sums so the NEXT parse can diff against them (the
 *   parseWireBytes mold: totals are the chainable basis, deltas are the
 *   per-interval evidence).
 */
export interface CallStatsSample {
  readonly rttSeconds?: number
  readonly outFractionLost?: number
  readonly inPacketsLostDelta?: number
  readonly inPacketsReceivedDelta?: number
  readonly inFramesDroppedDelta?: number
  readonly inFramesDecodedDelta?: number
  readonly inPacketsLostTotal?: number
  readonly inPacketsReceivedTotal?: number
  readonly inFramesDroppedTotal?: number
  readonly inFramesDecodedTotal?: number
  readonly reset?: true
}

/** A valid cumulative counter: a non-negative integer (excludes NaN/∞). */
function isValidCounter(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

/** A valid seconds reading: a finite number ≥ 0. */
function validSeconds(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

/** A candidate-pair entry whose both candidate ids resolved in the report. */
interface ResolvedPair {
  readonly entry: StatsLike
  readonly local: StatsLike
  readonly remote: StatsLike
}

// The pair-selection helpers below mirror transportStats.ts's private ones
// line for line (statsHud.ts duplicated them for the same reason): task 1's
// file scope forbids touching transportStats.ts, so the discipline is
// DUPLICATED here and pinned in tests — the invariant that matters is that
// the call ladder reads RTT from exactly the pair `classifyLink` would
// select, so quality evidence and the transport verdict never disagree
// about which path carries the call.

// Candidate entries of the report, keyed by stat id. A parsed entry is a
// candidate iff it carries a string `candidateType`.
function candidateEntries(report: StatsReportLike): Map<string, StatsLike> {
  const candidates = new Map<string, StatsLike>()
  for (const [id, entry] of Object.entries(report)) {
    if (typeof entry.candidateType === 'string') candidates.set(id, entry)
  }
  return candidates
}

/** Pair entries whose both candidate ids resolve — see the note above. */
function resolvablePairs(report: StatsReportLike): ResolvedPair[] {
  const candidates = candidateEntries(report)
  const pairs: ResolvedPair[] = []
  for (const entry of Object.values(report)) {
    const { localCandidateId, remoteCandidateId } = entry
    if (typeof localCandidateId !== 'string' || typeof remoteCandidateId !== 'string') continue
    const local = candidates.get(localCandidateId)
    const remote = candidates.get(remoteCandidateId)
    if (local === undefined || remote === undefined) continue
    pairs.push({ entry, local, remote })
  }
  return pairs
}

// The fallback's eligibility: a succeeded pair with a measured RTT.
function hasSucceededRtt(pair: ResolvedPair): boolean {
  return pair.entry.state === 'succeeded' && typeof pair.entry.currentRoundTripTime === 'number'
}

/**
 * The pair RTT under the classifyLink selection: the `selected === true`
 * pair first, else the UNIQUE succeeded-with-RTT pair (`nominated` is
 * deliberately not honored — the #295 discipline). The value itself is
 * narrowed to a finite ≥ 0 seconds reading; an invalid value is omitted
 * (the remote-inbound fallback below is the next-best evidence).
 */
function selectPairRtt(report: StatsReportLike): number | undefined {
  const pairs = resolvablePairs(report)
  const selected = pairs.filter((pair) => pair.entry.selected === true)
  let pair: ResolvedPair | undefined
  if (selected.length > 0) {
    pair = selected[0]
  } else {
    const measured = pairs.filter(hasSucceededRtt)
    if (measured.length === 1) pair = measured[0]
  }
  if (pair === undefined) return undefined
  return validSeconds(pair.entry.currentRoundTripTime)
}

/** First valid `remote-inbound-rtp` roundTripTime, in report order. */
function firstRemoteInboundRtt(report: StatsReportLike): number | undefined {
  for (const entry of Object.values(report)) {
    if (entry.type !== 'remote-inbound-rtp') continue
    const rtt = validSeconds(entry.roundTripTime)
    if (rtt !== undefined) return rtt
  }
  return undefined
}

/**
 * The `remote-inbound-rtp` fractionLost — the PEER's view of our stream.
 * Valid range 0..1; when several entries exist the MAX is returned only if
 * ALL are valid — one invalid entry poisons the field, which is omitted
 * (omit, not guess). No entries at all is not a poisoning: the field is
 * just absent.
 */
function maxRemoteInboundFractionLost(report: StatsReportLike): number | undefined {
  let max: number | undefined
  let seen = 0
  for (const entry of Object.values(report)) {
    if (entry.type !== 'remote-inbound-rtp') continue
    const value = entry.fractionLost
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
      return undefined
    }
    seen++
    max = max === undefined ? value : Math.max(max, value)
  }
  return seen > 0 ? max : undefined
}

/**
 * Sums one inbound-rtp cumulative counter over the report's entries.
 * Entries carrying a malformed value (negative/NaN/non-number) are skipped
 * — their contribution is unknown, and a sum over the KNOWN entries is the
 * honest best available; no valid entry at all yields `undefined`.
 */
function sumInboundCounter(report: StatsReportLike, field: string): number | undefined {
  let sum: number | undefined
  for (const entry of Object.values(report)) {
    if (entry.type !== 'inbound-rtp') continue
    const value = entry[field]
    if (!isValidCounter(value)) continue
    sum = (sum ?? 0) + value
  }
  return sum
}

/** The four inbound-rtp counters the ladder reads, and their sample keys. */
const INBOUND_COUNTERS: readonly {
  readonly field: 'packetsLost' | 'packetsReceived' | 'framesDropped' | 'framesDecoded'
  readonly totalKey:
    | 'inPacketsLostTotal'
    | 'inPacketsReceivedTotal'
    | 'inFramesDroppedTotal'
    | 'inFramesDecodedTotal'
  readonly deltaKey:
    | 'inPacketsLostDelta'
    | 'inPacketsReceivedDelta'
    | 'inFramesDroppedDelta'
    | 'inFramesDecodedDelta'
}[] = [
  { field: 'packetsLost', totalKey: 'inPacketsLostTotal', deltaKey: 'inPacketsLostDelta' },
  {
    field: 'packetsReceived',
    totalKey: 'inPacketsReceivedTotal',
    deltaKey: 'inPacketsReceivedDelta',
  },
  { field: 'framesDropped', totalKey: 'inFramesDroppedTotal', deltaKey: 'inFramesDroppedDelta' },
  { field: 'framesDecoded', totalKey: 'inFramesDecodedTotal', deltaKey: 'inFramesDecodedDelta' },
]

/**
 * Parses one call-quality sample from a parsed `getStats()` report (plain
 * `StatsLike` records, the same shape transportStats.ts consumes) against
 * the call's PREVIOUS sample, or `undefined` when NOTHING is determinable —
 * the omit-rather-than-guess rule (R7): a sample with no RTT, no loss and
 * no counters is not a sample.
 *
 * `previous` that is malformed behaves as none (a garbage baseline must not
 * manufacture deltas or hide resets); per counter, a valid previous total
 * yields a delta (or a fresh basis + `reset` when the counter went
 * backwards), while a missing/garbage previous total yields the fresh
 * basis only.
 */
export function parseCallStatsReport(
  report: StatsReportLike,
  previous?: CallStatsSample | null,
): CallStatsSample | undefined {
  const prev =
    previous !== null && previous !== undefined && typeof previous === 'object'
      ? previous
      : undefined
  const rtt = selectPairRtt(report) ?? firstRemoteInboundRtt(report)
  const outFractionLost = maxRemoteInboundFractionLost(report)
  let reset = false
  const part: {
    rttSeconds?: number
    outFractionLost?: number
    inPacketsLostDelta?: number
    inPacketsReceivedDelta?: number
    inFramesDroppedDelta?: number
    inFramesDecodedDelta?: number
    inPacketsLostTotal?: number
    inPacketsReceivedTotal?: number
    inFramesDroppedTotal?: number
    inFramesDecodedTotal?: number
    reset?: true
  } = {}
  if (rtt !== undefined) part.rttSeconds = rtt
  if (outFractionLost !== undefined) part.outFractionLost = outFractionLost
  for (const counter of INBOUND_COUNTERS) {
    const total = sumInboundCounter(report, counter.field)
    if (total === undefined) continue
    part[counter.totalKey] = total
    const prevTotal = prev?.[counter.totalKey]
    if (isValidCounter(prevTotal)) {
      if (total < prevTotal) reset = true
      else part[counter.deltaKey] = total - prevTotal
    }
  }
  if (reset) part.reset = true
  if (Object.keys(part).length === 0) return undefined
  return part
}

// ---------------------------------------------------------------------------
// Quality ladder — the judge and the hysteresis stepper
// ---------------------------------------------------------------------------

/** The verdict for one quality sample: measured, or honestly unknown. */
export type SampleVerdict = 'good' | 'bad' | 'unknown'

/** Loss strain threshold (fraction 0..1) — outbound or derived inbound. */
const STRAIN_FRACTION_LOST = 0.05

/** RTT strain threshold, in seconds. */
const STRAIN_RTT_SECONDS = 0.5

/**
 * Minimum received-packet delta before derived inbound loss counts as
 * evidence — a tiny denominator manufactures fake 100% loss.
 */
const DERIVED_LOSS_MIN_PACKETS = 50

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

/**
 * Judges one sample. `bad` iff ANY determinable evidence crosses strain —
 * outFractionLost > 0.05, rttSeconds > 0.5, or derived inbound loss
 * (inPacketsLostDelta / inPacketsReceivedDelta, only when receivedDelta ≥
 * 50 packets) > 0.05. `good` iff nothing crosses AND at least one of
 * (outFractionLost, rttSeconds) is determinable — derived inbound loss is
 * one-way evidence: it can condemn a sample but never alone bless one (a
 * clean rise needs positive outbound evidence). `unknown` otherwise: omit
 * rather than guess (R7).
 */
export function judgeCallSample(sample: CallStatsSample | undefined): SampleVerdict {
  if (sample === null || typeof sample !== 'object') return 'unknown'
  const outLoss = finiteNonNegative(sample.outFractionLost)
  const rtt = finiteNonNegative(sample.rttSeconds)
  const lostDelta = finiteNonNegative(sample.inPacketsLostDelta)
  const receivedDelta = finiteNonNegative(sample.inPacketsReceivedDelta)
  const derivedLoss =
    lostDelta !== undefined &&
    receivedDelta !== undefined &&
    receivedDelta >= DERIVED_LOSS_MIN_PACKETS
      ? lostDelta / receivedDelta
      : undefined
  const strained =
    (outLoss !== undefined && outLoss > STRAIN_FRACTION_LOST) ||
    (rtt !== undefined && rtt > STRAIN_RTT_SECONDS) ||
    (derivedLoss !== undefined && derivedLoss > STRAIN_FRACTION_LOST)
  if (strained) return 'bad'
  if (outLoss !== undefined || rtt !== undefined) return 'good'
  return 'unknown'
}

/**
 * The ladder's state, as a plain snapshot the caller folds (pure — no
 * module state, R2). `lastGoodAt` is the moment the CURRENT run of good
 * evidence began: it is set when a good sample follows anything that is not
 * a continuing good run (a bad sample, a tier drop, the ladder's start) and
 * is KEPT while good samples keep coming (unknown samples preserve it — the
 * pinned "streak preserved" rule). That is what makes `now − lastGoodAt ≥
 * 10 s` read as "10 s of clean evidence" at the sample being judged.
 */
export interface CallLadderState {
  readonly tier: CallTier
  /** Consecutive bad samples since the last tier change (or ladder start). */
  readonly badStreak: number
  /** Last tier transition (or ladder start) — the rise-side dwell window. */
  readonly lastChangeAt: number
  readonly lastGoodAt: number | null
  /** True once degradation reached audio-only (the visible honest label). */
  readonly parked: boolean
}

/** Consecutive bad samples before one ladder drop (≈ 4 s at the 2 s cadence). */
const BAD_STREAK_TO_DROP = 2

/** Clean-evidence dwell (both windows) before one ladder rise. */
const RISE_CLEAN_MS = 10_000

/**
 * Opens a ladder at `startingTier` (the granted media's tier or the user's
 * pinned preference). `parked` starts FALSE: starting AT audio-only is a
 * grant or a preference, not degradation — the flag flips true only when a
 * ladder DROP lands on the floor.
 */
export function initialLadderState(startingTier: CallTier, now: number): CallLadderState {
  return { tier: startingTier, badStreak: 0, lastChangeAt: now, lastGoodAt: null, parked: false }
}

/**
 * Steps the ladder by one verdict (hysteresis in BOTH directions, never
 * skipping tiers):
 *
 * - `bad` → badStreak+1; at ≥ 2 consecutive bad samples (≈ 4 s at the 2 s
 *   cadence) the tier drops exactly ONE step (badStreak resets, the clean
 *   run restarts, lastChangeAt stamps). Reaching `'audio-only'` sets
 *   `parked` — the floor stays while strain continues: video is expendable,
 *   audio is not.
 * - `good` → the clean run continues or restarts (see lastGoodAt); when the
 *   ladder has dwelt ≥ 10 s since its last change AND the clean run spans
 *   ≥ 10 s, the tier rises exactly ONE step (streaks reset, lastChangeAt
 *   stamps, `parked` clears — recovery is gradual and honest).
 * - `unknown` → NO decision: the state comes back unchanged — streaks
 *   preserved, no rise (a clean rise needs positive good evidence; omit
 *   rather than guess).
 */
export function stepCallLadder(
  state: CallLadderState,
  verdict: SampleVerdict,
  now: number,
): CallLadderState {
  if (!Number.isFinite(now)) return state
  if (verdict === 'unknown') return state
  const index = TIER_ORDER.indexOf(state.tier)
  if (verdict === 'bad') {
    const badStreak = state.badStreak + 1
    if (badStreak < BAD_STREAK_TO_DROP || index <= 0) {
      // No drop yet (or already at the floor): the streak keeps counting,
      // the clean run is broken.
      return { ...state, badStreak, lastGoodAt: null }
    }
    const tier = TIER_ORDER[index - 1]
    return {
      tier,
      badStreak: 0,
      lastChangeAt: now,
      lastGoodAt: null,
      parked: tier === 'audio-only',
    }
  }
  // good: continue the clean run, or restart it after anything else.
  const continuing = state.badStreak === 0 && state.lastGoodAt !== null
  const streakStart = continuing ? (state.lastGoodAt as number) : now
  const canRise = index >= 0 && index < TIER_ORDER.length - 1
  if (canRise && now - state.lastChangeAt >= RISE_CLEAN_MS && now - streakStart >= RISE_CLEAN_MS) {
    return {
      tier: TIER_ORDER[index + 1],
      badStreak: 0,
      lastChangeAt: now,
      lastGoodAt: now,
      parked: false,
    }
  }
  return { ...state, badStreak: 0, lastGoodAt: streakStart }
}

// ---------------------------------------------------------------------------
// Manual quality preference clamp (task 5's Settings picker reads this)
// ---------------------------------------------------------------------------

/** `'auto'` follows the ladder; a named tier pins it exactly. */
export type CallQualityPref = 'auto' | CallTier

/**
 * Clamps the manual preference onto the ladder: `'auto'` → the ladder's
 * tier; an explicit pref pins the tier EXACTLY (the ladder is suspended —
 * honest fixed quality). A pref outside the vocabulary (a JS caller) falls
 * back to the ladder rather than guessing a tier.
 */
export function effectiveTier(pref: CallQualityPref, ladderTier: CallTier): CallTier {
  if (pref === 'auto') return ladderTier
  return TIER_ORDER.includes(pref) ? pref : ladderTier
}
