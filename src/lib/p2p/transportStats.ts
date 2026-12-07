/**
 * Pure WebRTC transport classifier (issue #295, task 1) — decides whether a
 * peer connection's media path is 'direct' (peer-to-peer) or 'relay' (via a
 * TURN server) from a PARSED `RTCPeerConnection.getStats()` report, plus the
 * room-level aggregation over per-peer results (spec §"Transport taxonomy").
 *
 * Strictly pure and RTC-free: this module never constructs an
 * `RTCPeerConnection`, never calls `getStats()` itself, and does not even
 * reference the DOM stats types — the only RTC touch in the app stays inside
 * `roomManager.ts` (seam rule R1), which samples the live connections, parses
 * each report into the plain records consumed here, and is also the only
 * place a getStats() rejection can occur. That keeps the classifier fully
 * unit-testable over table-driven literals (tests/transportStats.test.ts).
 *
 * Honesty rules (issue #295 R2 — never guessed):
 * - The verdict comes from the SELECTED candidate pair only, read by
 *   `candidateType` — NEVER from candidate addresses: mDNS-obfuscated hosts
 *   (`*.local`) are ordinary host candidates and stay 'direct' (pinned in
 *   tests). Note that `PeerInfo.direct` is a DIFFERENT fact (it marks local
 *   peer entries, hops 1, vs mesh-routed ones): a peer reached through TURN
 *   is still `direct: true` there, so this classifier is the real signal.
 * - `'relay'` iff the local OR the remote candidate of the selected pair is
 *   a `relay` candidate (traffic crosses a TURN server on either leg).
 * - `'direct'` for a determinable non-relay pair (host/srflx/prflx — or any
 *   other non-relay `candidateType` a stack might emit — on both sides).
 * - `'unknown'` whenever the pair cannot be determined: no selected pair and
 *   an ambiguous (or RTT-less, or failed) fallback, or pair entries whose
 *   candidate ids do not resolve in the report (missing candidate stats).
 *
 * The report entries arrive as `unknown`-valued records on purpose: real
 * `RTCStats` objects carry dozens of per-browser fields, so every field this
 * module uses is narrowed defensively instead of trusting a cast.
 */

/**
 * Per-peer transport verdict (issue #295, the `linkPath` taxonomy).
 * 'unknown' is a real member: diagnostics omit rather than guess.
 */
export type LinkPath = 'direct' | 'relay' | 'unknown'

/**
 * Room-level aggregate over per-peer paths: all determinable peers direct →
 * 'direct'; all relay → 'relay'; a mix of determinable peers → 'mixed'
 * (direct + TURN); nothing determinable (empty input or only 'unknown'
 * entries) → 'unknown' — the UI renders nothing in that case.
 */
export type LinkSummary = 'direct' | 'relay' | 'mixed' | 'unknown'

/**
 * The shape of one parsed `getStats()` entry, restricted to the fields this
 * module reads (`type`, `state`, `selected`, `currentRoundTripTime`,
 * `localCandidateId`, `remoteCandidateId`, `candidateType`). Every field is
 * optional `unknown` — real reports are per-browser and unvalidated — plus
 * an index signature so full real-world entries (and richer test fixtures,
 * e.g. the mDNS `address`/`url` fields) flow through without stripping.
 */
export interface StatsLike {
  readonly type?: unknown
  readonly state?: unknown
  readonly selected?: unknown
  readonly currentRoundTripTime?: unknown
  readonly localCandidateId?: unknown
  readonly remoteCandidateId?: unknown
  readonly candidateType?: unknown
  readonly [key: string]: unknown
}

/** A fully parsed `getStats()` report: stat id → entry. */
export type StatsReportLike = Record<string, StatsLike>

/** A candidate-pair entry whose both candidate ids resolved in the report. */
interface ResolvedPair {
  readonly entry: StatsLike
  readonly local: StatsLike
  readonly remote: StatsLike
}

/**
 * Classifies one peer connection's transport path from its parsed stats
 * report. Selection rule (issue #295, the standard "selected candidate
 * pair" read of `getStats()`):
 *
 * 1. Prefer the pair with `selected === true` (the modern Chrome/Safari
 *    marker; emitted on at most one pair). If a stack ever emitted several,
 *    the first in report order wins — insertion order, i.e. the order the
 *    parser walked the report.
 * 2. Otherwise fall back to a UNIQUE pair with `state === 'succeeded'` AND a
 *    present numeric `currentRoundTripTime` — one path with a measured RTT
 *    is unambiguous; two (or zero) are not. Legacy Firefox flags the active
 *    pair with `nominated` instead of `selected`, but its succeeded pairs
 *    carry `currentRoundTripTime`, so they classify through this fallback —
 *    `nominated` is deliberately not honored as a selection marker.
 * 3. Pair entries are recognized by carrying both `localCandidateId` and
 *    `remoteCandidateId` (every variant does: the standard
 *    `type: 'candidate-pair'` and the legacy `google-candidate-pair` shape)
 *    AND both ids resolving to candidate entries in the report — a pair
 *    whose candidate stats are missing is not evidence of anything.
 * 4. The selected pair is `'relay'` iff either candidate's `candidateType`
 *    is `'relay'`, `'direct'` otherwise; no pair at all → `'unknown'`.
 */
export function classifyLink(report: StatsReportLike): LinkPath {
  const pairs = resolvablePairs(report)
  const selected = pairs.filter((pair) => pair.entry.selected === true)
  let pair: ResolvedPair | undefined
  if (selected.length > 0) {
    pair = selected[0]
  } else {
    const measured = pairs.filter(hasSucceededRtt)
    if (measured.length === 1) pair = measured[0]
  }
  if (pair === undefined) return 'unknown'
  return isRelayPair(pair) ? 'relay' : 'direct'
}

/**
 * Aggregates per-peer paths into the room-level fact (issue #295: "all
 * determinable peers direct → direct; all relay → via TURN; a mix → direct +
 * TURN; nothing determinable → omit"). 'unknown' entries among determinable
 * ones are ignored — the aggregate speaks about the paths that COULD be
 * determined; only when no path is determinable (including empty input) is
 * the result 'unknown', which the UI renders as nothing.
 */
export function summarizeLink(paths: Iterable<LinkPath>): LinkSummary {
  let sawDirect = false
  let sawRelay = false
  for (const path of paths) {
    if (path === 'direct') sawDirect = true
    else if (path === 'relay') sawRelay = true
  }
  if (sawDirect && sawRelay) return 'mixed'
  if (sawDirect) return 'direct'
  if (sawRelay) return 'relay'
  return 'unknown'
}

// Candidate entries of the report, keyed by stat id. A parsed entry is a
// candidate iff it carries a string `candidateType` — true of the standard
// `local-candidate`/`remote-candidate` types and every legacy variant.
function candidateEntries(report: StatsReportLike): Map<string, StatsLike> {
  const candidates = new Map<string, StatsLike>()
  for (const [id, entry] of Object.entries(report)) {
    if (typeof entry.candidateType === 'string') candidates.set(id, entry)
  }
  return candidates
}

/** Pair entries whose both candidate ids resolve — see classifyLink step 3. */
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

// R2 — 'relay' iff either leg crosses a TURN relay candidate.
function isRelayPair(pair: ResolvedPair): boolean {
  return pair.local.candidateType === 'relay' || pair.remote.candidateType === 'relay'
}
