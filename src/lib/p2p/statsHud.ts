/**
 * Pure Stats-HUD module (issue #321, task 1) — the session-scoped event
 * counters, the wire-byte record parser and the per-room / per-peer
 * aggregation the floating stats HUD (spec §12.9) will render in later
 * tasks. Strictly pure and RTC/DOM-free: this module never constructs an
 * `RTCPeerConnection`, never calls `getStats()`, holds no module state and
 * runs no timers — the engine (task 2) folds the events and samples the
 * reports through the existing seams, and the UI (task 4) reads the plain
 * snapshots through the seam hook. Everything here is unit-testable over
 * table-driven literals (tests/statsHud.test.ts), like transportStats.ts.
 *
 * Rules it serves (issue #321):
 * - R2 memory-only: counters are session-scoped numbers the CALLER stores;
 *   this module owns no state, no storage key and nothing survives a
 *   reload/teardown by construction (the five-`gritos:*`-keys invariant
 *   stays untouched).
 * - R3 measured honesty: every number comes from a typed engine event or a
 *   defensively narrowed `getStats()` record; anything malformed, ambiguous
 *   or undeterminable is OMITTED — never guessed, never a zero-that-lies —
 *   and wire-byte counter resets are EXPOSED (`reset: true`), never
 *   smoothed over.
 * - R5 no wire additions: the HUD is a local read-out only. No new actions,
 *   no new probes, no new storage key; the parser reads the same reports
 *   the issue #295 sampler already parses, on the same cadence.
 * - R6 light: event-driven folds (the reducer validates and drops bad
 *   events whole — the §7.3 drop-whole discipline) and byte parsing that
 *   rides the existing sampling cadence; nothing here ticks.
 *
 * Counting discipline (issue #321 "Counting discipline", open decision 2):
 * message counters are totals + DM split (a DM message increments BOTH the
 * total and the DM half — the split is a subset, not a separate stream),
 * while control traffic (typing / receipts / presence / hist) is its own
 * aggregate pair and never mixes into the message totals. Counters are
 * event-driven facts: zero after no events is honest. Wire bytes are the
 * opposite: they need a determinable selected candidate pair, and no
 * reading at all is omitted rather than rendered as a zero.
 *
 * Issue #342 (task 3) extends the union with the session CALL counters,
 * folded where the engine already folds call transitions (roomManager's
 * shared call folds): one outcome event per call end at most (placed /
 * answered are the placement/answer transitions, not endings), and talk
 * time is summed ONLY over calls that were active, as the measured
 * `endedAt − activeAt` — no stamps, no fact (R3; never a guess).
 */

import { formatFileSize } from '../fileSize'
import type { StatsLike, StatsReportLike } from './transportStats'

// ---------------------------------------------------------------------------
// Counter types + the event-driven reducer (issue #321, task 1 item 1)
// ---------------------------------------------------------------------------

/**
 * One counted thing that happened, as the engine's shims emit it (task 2
 * wires the emissions; nothing here observes a transport). The field values
 * are narrowed defensively at fold time — events cross runtime boundaries
 * inside the engine, so a malformed one drops whole instead of poisoning a
 * counter (the §7.3 discipline: never a partial accept).
 */
export type StatsEvent =
  /** One chat message received (`dm` — room-swarm or swarm/manual DM). */
  | { readonly kind: 'message-in'; readonly dm: boolean }
  /** One chat message sent. */
  | { readonly kind: 'message-out'; readonly dm: boolean }
  /** One control payload received (typing / receipts / presence / hist). */
  | { readonly kind: 'control-in' }
  /** One control payload sent. */
  | { readonly kind: 'control-out' }
  /** One file transfer COMPLETED, with its application bytes. */
  | { readonly kind: 'file-sent'; readonly bytes: number }
  /** One file transfer COMPLETED, with its application bytes. */
  | { readonly kind: 'file-received'; readonly bytes: number }
  /** One file transfer ended in an abort (local or peer). */
  | { readonly kind: 'file-aborted' }
  /** One file transfer ended in a failure (crypto, size, stall, ...). */
  | { readonly kind: 'file-failed' }
  // Issue #342 (task 3) — the session call counters. Each event is ONE call
  // transition the engine already folds; the outcome events are mutually
  // exclusive per call end (the engine's mapping comment in roomManager is
  // the ground truth), and `call-ended` carries the measured talk time.
  /** One call placed by this peer (the outbound invite folded and sent). */
  | { readonly kind: 'call-placed' }
  /** One inbound call actually ANSWERED — media established both ways. */
  | { readonly kind: 'call-answered' }
  /** One call explicitly declined (the local user's refusal, or the remote's explicit refusal of our outbound ring). */
  | { readonly kind: 'call-declined' }
  /** One unanswered ring (an inbound ring expired or was cancelled before an answer; the caller's own ring timing out). */
  | { readonly kind: 'call-missed' }
  /** One call that ended in the engine's failure bucket before media established. */
  | { readonly kind: 'call-failed' }
  /**
   * One call that had been ACTIVE ended, with its measured talk time in
   * milliseconds (`endedAt − activeAt`, the same unit as the snapshot's
   * `uptimeMs`). A talk time that is not a real non-negative integer drops
   * the event whole — half a measurement is not a fact.
   */
  | { readonly kind: 'call-ended'; readonly talkMs: number }

/**
 * The session's counters, as a plain snapshot (never a store row, never
 * persisted — R2). `dmMessagesIn`/`dmMessagesOut` are SUBSETS of the
 * message totals (open decision 2: totals + DM split); the control pair is
 * the one aggregate row; file byte counters carry APPLICATION bytes of
 * COMPLETED transfers only — aborted/failed transfers are counted as
 * transfers and contribute no bytes (a partial byte attribution would be a
 * guess).
 *
 * Issue #342 (task 3) — the call counters follow the same event-driven-fact
 * discipline: `callsPlaced`/`callsAnswered` count the placement/answer
 * transitions, `callsDeclined`/`callsMissed`/`callsFailed` are mutually
 * exclusive outcome buckets (exactly one per call end — the engine's
 * end-reason mapping in roomManager documents the proven cases), and
 * `callsTalkMs` sums `endedAt − activeAt` over calls that reached the
 * active phase, in the same millisecond unit the snapshot's `uptimeMs`
 * uses. A call still live contributes nothing until it ends, and a call
 * that never stamped `activeAt` contributes no talk time (R3 — measured
 * honesty, no guesses).
 */
export interface StatsCounters {
  readonly messagesIn: number
  readonly messagesOut: number
  readonly dmMessagesIn: number
  readonly dmMessagesOut: number
  readonly controlIn: number
  readonly controlOut: number
  readonly filesSent: number
  readonly filesReceived: number
  readonly fileBytesSent: number
  readonly fileBytesReceived: number
  readonly filesAborted: number
  readonly filesFailed: number
  readonly callsPlaced: number
  readonly callsAnswered: number
  readonly callsDeclined: number
  readonly callsMissed: number
  readonly callsFailed: number
  readonly callsTalkMs: number
}

/** The zero counters a session starts from — zeros are facts, not guesses. */
export function emptyStatsCounters(): StatsCounters {
  return {
    messagesIn: 0,
    messagesOut: 0,
    dmMessagesIn: 0,
    dmMessagesOut: 0,
    controlIn: 0,
    controlOut: 0,
    filesSent: 0,
    filesReceived: 0,
    fileBytesSent: 0,
    fileBytesReceived: 0,
    filesAborted: 0,
    filesFailed: 0,
    callsPlaced: 0,
    callsAnswered: 0,
    callsDeclined: 0,
    callsMissed: 0,
    callsFailed: 0,
    callsTalkMs: 0,
  }
}

/**
 * Folds one event into the counters and returns a NEW plain snapshot (pure
 * fold — the input is never mutated, the engine decides where snapshots
 * live). A malformed event — non-object, unknown kind, non-boolean `dm`,
 * bytes or talk milliseconds that are not a real counted unit — drops WHOLE
 * and the counters come back unchanged: a count without its measured bytes
 * (or a talk time without its measurement) would be a half-fact.
 */
export function reduceStats(counters: StatsCounters, event: StatsEvent): StatsCounters {
  if (event === null || typeof event !== 'object') return counters
  switch (event.kind) {
    case 'message-in': {
      if (typeof event.dm !== 'boolean') return counters
      return {
        ...counters,
        messagesIn: counters.messagesIn + 1,
        dmMessagesIn: counters.dmMessagesIn + (event.dm ? 1 : 0),
      }
    }
    case 'message-out': {
      if (typeof event.dm !== 'boolean') return counters
      return {
        ...counters,
        messagesOut: counters.messagesOut + 1,
        dmMessagesOut: counters.dmMessagesOut + (event.dm ? 1 : 0),
      }
    }
    case 'control-in':
      return { ...counters, controlIn: counters.controlIn + 1 }
    case 'control-out':
      return { ...counters, controlOut: counters.controlOut + 1 }
    case 'file-sent': {
      if (!isValidCount(event.bytes)) return counters
      return {
        ...counters,
        filesSent: counters.filesSent + 1,
        fileBytesSent: counters.fileBytesSent + event.bytes,
      }
    }
    case 'file-received': {
      if (!isValidCount(event.bytes)) return counters
      return {
        ...counters,
        filesReceived: counters.filesReceived + 1,
        fileBytesReceived: counters.fileBytesReceived + event.bytes,
      }
    }
    case 'file-aborted':
      return { ...counters, filesAborted: counters.filesAborted + 1 }
    case 'file-failed':
      return { ...counters, filesFailed: counters.filesFailed + 1 }
    // Issue #342 (task 3) — the call counters. The four outcome events are
    // bare facts (the engine emits at most one per call end); the talk-time
    // event validates its measurement whole — a talk time that is not a
    // real non-negative integer drops the event (no count, no time), the
    // same never-a-half-fact rule as the byte counters.
    case 'call-placed':
      return { ...counters, callsPlaced: counters.callsPlaced + 1 }
    case 'call-answered':
      return { ...counters, callsAnswered: counters.callsAnswered + 1 }
    case 'call-declined':
      return { ...counters, callsDeclined: counters.callsDeclined + 1 }
    case 'call-missed':
      return { ...counters, callsMissed: counters.callsMissed + 1 }
    case 'call-failed':
      return { ...counters, callsFailed: counters.callsFailed + 1 }
    case 'call-ended': {
      if (!isValidCount(event.talkMs)) return counters
      return { ...counters, callsTalkMs: counters.callsTalkMs + event.talkMs }
    }
    default:
      return counters
  }
}

/** Sums counter snapshots (the per-room folds) into one aggregate. */
export function summarizeCounters(counterSets: Iterable<StatsCounters>): StatsCounters {
  const total = { ...emptyStatsCounters() } as { -readonly [K in keyof StatsCounters]: number }
  for (const set of counterSets) {
    total.messagesIn += set.messagesIn
    total.messagesOut += set.messagesOut
    total.dmMessagesIn += set.dmMessagesIn
    total.dmMessagesOut += set.dmMessagesOut
    total.controlIn += set.controlIn
    total.controlOut += set.controlOut
    total.filesSent += set.filesSent
    total.filesReceived += set.filesReceived
    total.fileBytesSent += set.fileBytesSent
    total.fileBytesReceived += set.fileBytesReceived
    total.filesAborted += set.filesAborted
    total.filesFailed += set.filesFailed
    total.callsPlaced += set.callsPlaced
    total.callsAnswered += set.callsAnswered
    total.callsDeclined += set.callsDeclined
    total.callsMissed += set.callsMissed
    total.callsFailed += set.callsFailed
    total.callsTalkMs += set.callsTalkMs
  }
  return total
}

// ---------------------------------------------------------------------------
// Wire-byte record parsing (issue #321, task 1 item 2) — the getStats() side
// ---------------------------------------------------------------------------

/**
 * One wire-byte reading for a peer: the ICE-level CUMULATIVE totals of the
 * selected candidate pair (what actually crossed the connection — DTLS and
 * ICE overhead included, honestly; open decision 3). `reset` is present
 * (`true`) iff this reading is the FRESH basis after a counter reset — the
 * UI renders "reset on reconnect" from it — and the numbers are never
 * summed across the reset: the pre-reset bytes are gone from the
 * connection's counters and faking continuity would be a lie (R3).
 */
export interface WireBytesSample {
  readonly bytesSent: number
  readonly bytesReceived: number
  readonly reset?: true
}

/** The aggregate over peers: plain sums plus whether any peer reset. */
export interface WireBytesSummary {
  readonly bytesSent: number
  readonly bytesReceived: number
  /** True iff at least one summed peer's latest reading was a post-reset basis. */
  readonly reset: boolean
}

/** A real counted unit (bytes, talk milliseconds): an integer ≥ 0 (`Number.isInteger` excludes NaN/∞). */
function isValidCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

/** A candidate-pair entry whose both candidate ids resolved in the report. */
interface ResolvedPair {
  readonly entry: StatsLike
  readonly local: StatsLike
  readonly remote: StatsLike
}

// The pair-selection helpers below mirror transportStats.ts's private ones
// line for line. Task 1's file scope forbids touching transportStats.ts, so
// the discipline is DUPLICATED here and pinned twice in tests instead: the
// invariant that matters (and that tests/statsHud.test.ts asserts alongside
// tests/transportStats.test.ts) is that `parseWireBytes` yields a reading
// exactly when `classifyLink` yields a determinable path — same selection,
// so the HUD never shows bytes for a peer whose path it cannot classify.

// Candidate entries of the report, keyed by stat id. A parsed entry is a
// candidate iff it carries a string `candidateType`.
function candidateEntries(report: StatsReportLike): Map<string, StatsLike> {
  const candidates = new Map<string, StatsLike>()
  for (const [id, entry] of Object.entries(report)) {
    if (typeof entry.candidateType === 'string') candidates.set(id, entry)
  }
  return candidates
}

/** Pair entries whose both candidate ids resolve — see parseWireBytes. */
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
 * Reads one peer's wire-byte totals from a parsed `getStats()` report
 * (plain `StatsLike` records, the same shape transportStats.ts consumes)
 * against the peer's PREVIOUS sample, or `undefined` when not determinable.
 *
 * Selection discipline — IDENTICAL to `classifyLink` (issue #295), so the
 * two parsers agree peer by peer:
 *
 * 1. Prefer the pair with `selected === true` (first in report order if a
 *    stack ever emitted several).
 * 2. Otherwise fall back to a UNIQUE pair with `state === 'succeeded'` AND
 *    a numeric `currentRoundTripTime`; `nominated` is deliberately not
 *    honored (the #295 discipline — legacy Firefox classifies through the
 *    RTT fallback).
 * 3. Pair entries count only when both candidate ids resolve in the report
 *    — a pair whose candidate stats are missing is not evidence of
 *    anything, and neither are its byte counters.
 * 4. From the selected pair, BOTH `bytesSent` and `bytesReceived` must be
 *    valid byte counts (integers ≥ 0). One present and one missing is
 *    ambiguous, not a half-reading → omitted. Bytes on NON-selected pairs
 *    are never read.
 *
 * Reset handling (R3): when `previous` is a real reading and the new one is
 * SMALLER on either counter (a peer connection re-established — WebRTC
 * resets its byte counters), the return is the fresh totals plus
 * `reset: true` — the new delta basis, exposed, never prev+new. A malformed
 * `previous` is treated as no previous: a garbage baseline must not be able
 * to manufacture (or hide) a reset.
 */
export function parseWireBytes(
  report: StatsReportLike,
  previous?: WireBytesSample | null,
): WireBytesSample | undefined {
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
  const { bytesSent, bytesReceived } = pair.entry
  if (!isValidCount(bytesSent) || !isValidCount(bytesReceived)) return undefined
  const hasPrevious =
    previous !== null &&
    previous !== undefined &&
    isValidCount(previous.bytesSent) &&
    isValidCount(previous.bytesReceived)
  if (hasPrevious && (bytesSent < previous.bytesSent || bytesReceived < previous.bytesReceived)) {
    return { bytesSent, bytesReceived, reset: true }
  }
  return { bytesSent, bytesReceived }
}

/**
 * Aggregates per-peer readings into the wire-byte summary: sums the valid
 * samples and reports whether ANY of them is a post-reset basis. Entries
 * that are not a real reading are skipped; with no valid sample at all the
 * summary is `undefined` — the UI renders nothing rather than zeros-that-lie
 * (R3; a sum over nothing is not a measurement).
 */
export function summarizeWireBytes(
  samples: Iterable<WireBytesSample | undefined | null>,
): WireBytesSummary | undefined {
  let bytesSent = 0
  let bytesReceived = 0
  let counted = false
  let reset = false
  for (const sample of samples) {
    if (sample === null || sample === undefined) continue
    if (!isValidCount(sample.bytesSent) || !isValidCount(sample.bytesReceived)) continue
    bytesSent += sample.bytesSent
    bytesReceived += sample.bytesReceived
    counted = true
    if (sample.reset === true) reset = true
  }
  if (!counted) return undefined
  return { bytesSent, bytesReceived, reset }
}

// ---------------------------------------------------------------------------
// Aggregation (issue #321, task 1 item 3) — the snapshot the HUD will read
// ---------------------------------------------------------------------------

/**
 * One conversation's engine-side fold (task 2 holds these keyed per room —
 * and per DM conversation under its own key): the room's counters plus the
 * latest determinable wire reading per peer. Peers without a determinable
 * reading are simply absent from the map (omit, never guess).
 */
export interface RoomStatsFold {
  readonly counters: StatsCounters
  readonly peers: Readonly<Record<string, WireBytesSample>>
}

/** One room's row in the HUD snapshot: the fold plus the room wire summary. */
export interface RoomStatsSnapshot extends RoomStatsFold {
  /** Sum over the room's determinable peers; omitted when none is readable. */
  readonly wireBytes?: WireBytesSummary
}

/**
 * The whole HUD read-out (task 4 consumes this through the seam hook, on
 * the throttled tick — R6): the session counters (sum over rooms), the
 * per-room rows, the wire bytes summed over EVERY determinable peer, and
 * the session uptime. Optional fields are OMITTED (the key is absent) when
 * the fact is not determinable — the snapshot never carries
 * undefined-valued guesses.
 */
export interface StatsHudSnapshot {
  /** Epoch ms of engine start (task 2 stamps it; memory-only, R2). */
  readonly startedAt: number
  /** `now - startedAt`, clamped at 0; omitted when the timestamps are garbage. */
  readonly uptimeMs?: number
  readonly counters: StatsCounters
  readonly rooms: Readonly<Record<string, RoomStatsSnapshot>>
  /** Sum over all rooms' peers; omitted when no peer reading is determinable. */
  readonly wireBytes?: WireBytesSummary
  /**
   * Issue #321 (task 2) — the session read-outs the ENGINE (roomManager's
   * seam) folds in on top of `aggregateStats`'s pure result; this pure module
   * never sets them (no store reads, no engine state here). Optional and
   * omitted-when-undeterminable per R3:
   *
   * - `handshakeFailures`: the Live-status source reused as-is — the sum of
   *   the store rooms' memory-only `handshakeFailures` tallies (#295 task 2).
   * - `roomsJoined` / `dmsOpen`: the engine's active connections and the
   *   store's open DM channels, counted at read time (a fact, not a counter).
   * - `online`: the netWatch online/offline state (#301); absent when the
   *   platform offers no reading (omit, never guess).
   */
  readonly handshakeFailures?: number
  readonly roomsJoined?: number
  readonly dmsOpen?: number
  readonly online?: boolean
}

/**
 * Derives the session uptime from the engine-start timestamp and the
 * caller's `now` (pure — the tick supplies the clock, no timer here). A
 * clock that appears to run backwards clamps to 0 (an honest "just
 * started", never a negative); non-finite timestamps yield `undefined` —
 * omit the fact rather than render a guess.
 */
export function sessionUptimeMs(startedAt: number, now: number): number | undefined {
  if (!Number.isFinite(startedAt) || !Number.isFinite(now)) return undefined
  return Math.max(0, now - startedAt)
}

/**
 * Builds the HUD snapshot from the per-room folds: counters sum over rooms
 * (event-driven facts — an empty session sums to honest zeros), wire bytes
 * sum over peers (determinable readings only — no readings → omitted), the
 * reset flag propagates from any peer, and the uptime derives from the
 * supplied timestamps. Malformed fold entries are skipped whole.
 */
export function aggregateStats(
  startedAt: number,
  now: number,
  rooms: Readonly<Record<string, RoomStatsFold>>,
): StatsHudSnapshot {
  const roomRows: Record<string, RoomStatsSnapshot> = {}
  const counterSets: StatsCounters[] = []
  const peerSamples: WireBytesSample[] = []
  for (const [roomId, fold] of Object.entries(rooms)) {
    if (fold === null || typeof fold !== 'object') continue
    counterSets.push(fold.counters)
    const samples = Object.values(fold.peers)
    peerSamples.push(...samples)
    const roomWire = summarizeWireBytes(samples)
    roomRows[roomId] = {
      counters: fold.counters,
      peers: fold.peers,
      // Omit the key, never carry an undefined-valued guess (R3).
      ...(roomWire !== undefined ? { wireBytes: roomWire } : {}),
    }
  }
  const uptime = sessionUptimeMs(startedAt, now)
  const wire = summarizeWireBytes(peerSamples)
  return {
    startedAt,
    counters: summarizeCounters(counterSets),
    rooms: roomRows,
    ...(uptime !== undefined ? { uptimeMs: uptime } : {}),
    ...(wire !== undefined ? { wireBytes: wire } : {}),
  }
}

// ---------------------------------------------------------------------------
// Formatting glue (issue #321, task 1 item 4) — thin, honest display only
// ---------------------------------------------------------------------------

/**
 * Human-readable byte display through the existing `formatFileSize` (the
 * #103/#119 glue: one decimal, locale separator). Display-only — the
 * numeric counters stay the source of truth. A value that is not a real
 * byte count (non-number, non-finite, fractional, negative) yields
 * `undefined` so the UI omits the fact instead of rendering a guessed `0 B`.
 */
export function formatByteCount(bytes: unknown): string | undefined {
  if (!isValidCount(bytes)) return undefined
  return formatFileSize(bytes)
}
