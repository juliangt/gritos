import type { RoomStatus } from '../../stores/useAppStore'

/**
 * Pure net watcher + recovery policy (issue #301, task 1) — decides, from a
 * network transition (`online` / `offline` / `visibility-visible`) and the
 * per-room/per-swarm FACTS, the latch/clear/re-judge ACTIONS the recovery
 * engine (task 2's wiring in `roomManager`) executes. It is the decision
 * half of the micro-outage watchdog; the effects half lives in the engine.
 *
 * Strictly pure and transport-free: this module never imports the transport
 * layer, never touches `navigator`, never opens or reads a socket, and holds
 * no timers, listeners or module state of its own — every input arrives as
 * an explicit fact and every output leaves as an explicit decision value the
 * caller executes. The relay-socket health check itself is injected as a
 * predicate per call (`areRelaysHealthy`), the same guarded-seam discipline
 * as `roomManager`'s `trackersReachable` — so the policy is fully
 * unit-testable over table-driven literals (tests/netWatch.test.ts).
 *
 * The policy contract (issue #301, Proposal A + behavior rules):
 *
 * - R2 — LATCH, NOT STATUS. `netRecovering` is the `iceBlocked` latch
 *   pattern (#295): a per-room/per-swarm boolean, never a `RoomStatus`
 *   member. The §10.3 union stays frozen at
 *   `'searching' | 'connected' | 'error'`; this module's `rejudgeTo` flips a
 *   stale `'error'` back to the EXISTING `'searching'` row and nothing else.
 * - On `offline`: every active room and the joined swarm latch
 *   `netRecovering`, and latching disarms the 15 s error heuristic
 *   (`disarmHeuristic`) — during a local outage "relays unreachable" is the
 *   wrong diagnosis. A recovering room also suppresses the peerless hint
 *   (#125): the banner slot renders nothing new while recovering.
 * - On `online`: the recovering latch clears (onOnline owns it) and the
 *   room re-judges ONCE: healthy relay sockets + a room stuck in `'error'`
 *   → `rejudgeTo: 'searching'` (the library's re-announce + backoff does
 *   the actual reconnection — no retry loop is decided here); unhealthy
 *   sockets → the honest `'error'` stands (it re-enters via the freshly
 *   armed heuristic, `rearmHeuristic`).
 * - `visibility-visible` re-judges with the SAME action shape as `online`
 *   (a backgrounded recovery lands on focus — R9) but never touches the
 *   recovering latch: clearing it is onOnline's job alone (the one uniform
 *   exception is the exclusion repair — see `applyExclusions`).
 * - R3 — the re-judge never rules on a latched `iceBlocked` verdict: never
 *   into it (a blocked room gets no `rejudgeTo` even when an earlier relay
 *   death wrote `'error'` over the latch) and never out of it (no decision
 *   here clears the verdict — it clears on a peer join, leave/teardown,
 *   reconnectAll or an `iceServers` change, exactly as #295 pinned).
 * - R6 — the parked refusal: while direct mode holds the relays parked,
 *   EVERY transition refuses — no latch, no clear, no re-judge. The parked
 *   state is the user's chosen reality (issue #291); auto-recovery must
 *   respect it, not fight it.
 * - Mutual exclusion by construction — the banner slot priority is
 *   `error > iceBlocked > netRecovering > peerless`, and the pairs that
 *   must never coexist hold in every decision this module returns:
 *   `iceBlocked` requires healthy relays while `netRecovering` means they
 *   were down (an offline skip is the verdict's own exclusion: a blocked
 *   room never takes a recovering latch, which would be dead state — the
 *   blocked banner outranks it anyway), and `netRecovering` clears the
 *   peerless hint (the #295 both-directions discipline: a recovering room
 *   is not an empty one). `recoveryExclusionsHold` re-states the invariant
 *   as a predicate so tests and the engine can assert it on any decision.
 * - Bounded by construction: one decision per transition, no retry loops,
 *   no timers — if the relays are genuinely down, the honest `'error'`
 *   returns through the freshly armed heuristic the decision re-arms.
 */

// ---------------------------------------------------------------------------
// Transitions — the watcher's injectable inputs
// ---------------------------------------------------------------------------

/**
 * A network transition the session-wide watcher (task 2's wiring — the only
 * place that listens to `navigator`) feeds into the policy. The module
 * itself never observes the browser: tests inject the transition by calling
 * the matching policy function directly.
 */
export type NetWatchTransition = 'online' | 'offline' | 'visibility-visible'

// ---------------------------------------------------------------------------
// Facts — the per-room/per-swarm snapshot each decision consumes
// ---------------------------------------------------------------------------

/**
 * One room's facts at transition time, gathered by the caller from the
 * connection internals and the store (plain data only — the module sees no
 * `Room` object, no connection and no socket). `netRecovering` and
 * `peerlessHint` are the caller's latch readings; this module never reads
 * the store itself.
 */
export interface NetWatchRoomFacts {
  /** The room's current §10.3 status (the frozen union — R2). */
  readonly status: RoomStatus
  /** The room is active: a live connection exists (false = joined-out or teardown). */
  readonly active: boolean
  /** The room's `netRecovering` latch, as the store holds it right now. */
  readonly netRecovering: boolean
  /** The room's latched `iceBlocked` verdict (#295), as the store holds it. */
  readonly iceBlocked: boolean
  /** The room's latched peerless hint (#125), as the store holds it. */
  readonly peerlessHint: boolean
}

/**
 * The opt-in signal swarm's facts (issue #105). The swarm has no §10.3
 * status of its own and no 15 s heuristic — its only recoverable state is
 * the `netRecovering` latch (the swarm's relays park and re-announce with
 * every room's, so the latch keeps the swarm surfaces honest during an
 * outage too).
 */
export interface NetWatchSwarmFacts {
  /** The swarm is joined (the session's signal swarm is live). */
  readonly active: boolean
  /** The swarm's `netRecovering` latch, as the store holds it right now. */
  readonly netRecovering: boolean
}

/**
 * Everything one decision needs — the injectable seam in one plain object.
 * `areRelaysHealthy` is the ONLY live input and it is injected per call:
 * the policy evaluates it exactly once per decision (uniformly, so the
 * decision records the reading even on `offline`, where the outcome is
 * policy-irrelevant — sockets may still report OPEN at the instant the
 * event fires, which is precisely why the offline latch is unconditional)
 * and treats a provider throw as UNHEALTHY, the guarded-seam default that
 * never turns a broken probe into an error surface.
 */
export interface NetWatchFacts {
  /** Direct mode holds the relays parked (#291) — every transition refuses (R6). */
  readonly directModeParked: boolean
  /**
   * Relay socket health, injected: true iff at least one pooled relay
   * socket is OPEN (the caller passes its `trackersReachable`-style
   * predicate — this module never touches sockets). A throw reads as
   * `false` (unhealthy), never as an error.
   */
  readonly areRelaysHealthy: () => boolean
  /**
   * The document's visibility at transition time. Only
   * `onVisibilityVisible` consults it — a `visibility-visible` transition
   * over hidden-document facts is a caller bug, and the policy refuses it
   * instead of acting on contradictory input.
   */
  readonly documentVisible: boolean
  /** Per-room facts, keyed by room id; the decision covers every entry. */
  readonly rooms: Record<string, NetWatchRoomFacts>
  /** The signal swarm's facts; the decision always covers it. */
  readonly swarm: NetWatchSwarmFacts
}

// ---------------------------------------------------------------------------
// Decisions — the pure values the recovery engine executes
// ---------------------------------------------------------------------------

/**
 * Why a target's decision came out the way it did — the typed vocabulary
 * the table tests assert on and the banner-slot priority enforces. For
 * rooms on re-judging transitions the reason names the RE-JUDGE outcome
 * (the latch outcome is the decision's post-state fields); on `offline` it
 * names the latch outcome; refusals name their cause.
 */
export type NetWatchReason =
  /** R6 — direct mode parks the relays: the transition refuses everything. */
  | 'parked'
  /** The room is not active / the swarm is not joined: nothing to decide. */
  | 'inactive'
  /**
   * R3 — a latched `iceBlocked` verdict stands: the offline latch skips the
   * room (a blocked room never carries a recovering latch) and the
   * re-judge never rules on it (no `rejudgeTo`, even over a stale
   * `'error'`; a peer join clears the verdict, nothing here does).
   */
  | 'ice-blocked-verdict'
  /** `offline` — the recovering latch applied; the heuristic is disarmed. */
  | 'latched'
  /** `online` — the recovering latch cleared (onOnline owns the latch). */
  | 'cleared'
  /** `visibility-visible` — the latch is onOnline's; left as the facts hold it. */
  | 'latch-not-owned'
  /** `visibility-visible` over hidden-document facts — contradictory input, refused. */
  | 'not-visible'
  /** Healthy relays + a room stuck in `'error'` — re-judged back to `'searching'`. */
  | 'rejudged'
  /** Unhealthy relays — the honest `'error'` stands (the re-armed heuristic re-judges later). */
  | 'relays-unhealthy'
  /** Nothing to re-judge: the room is not sitting in `'error'`. */
  | 'no-stale-error'

/**
 * One room's decision: the POST-TRANSITION state of its latches (what the
 * engine writes — already resolved for the transition, idempotent to apply)
 * plus the re-judge actions. No effect lives here; the engine (task 2)
 * executes every field against the store and the connection internals.
 */
export interface NetWatchRoomDecision {
  /**
   * The room's `netRecovering` latch AFTER the transition executes: set by
   * `offline` (latchable rooms), cleared by `online` (which owns it, for
   * every active room), left exactly as the facts hold it by
   * `visibility-visible` and by every refusal.
   */
  readonly netRecovering: boolean
  /**
   * The room's peerless hint AFTER the transition executes: a latched
   * recovering room suppresses it (recovering ⟂ peerless — the banner
   * slot's mutual-exclusion discipline), and no transition of this module
   * sets or rules on it otherwise.
   */
  readonly peerlessHint: boolean
  /**
   * Disarm the room's 15 s error heuristic (§10.3): true only when
   * `offline` latches — during a local outage "relays unreachable" is the
   * wrong diagnosis, so the outage-time expiry must not fire into
   * `'error'`.
   */
  readonly disarmHeuristic: boolean
  /**
   * Re-arm the heuristic fresh (a clean full window): true for active rooms
   * on the re-judging transitions (`online` / `visibility-visible`). The
   * honest `'error'` of a genuinely dead relay pool re-enters through this
   * freshly armed window — the policy decides no retry loop (R3).
   */
  readonly rearmHeuristic: boolean
  /**
   * The re-judge verdict: `'searching'` when healthy relay sockets meet a
   * room stuck in `'error'` and no latched `iceBlocked` verdict stands (R3
   * — the verdict is never re-judged into or out of); null otherwise. The
   * only target is the EXISTING `'searching'` row — the §10.3 union is
   * frozen and the library's re-announce does the actual reconnecting.
   */
  readonly rejudgeTo: 'searching' | null
  /** Why — the typed vocabulary the tests and banner priority read. */
  readonly reason: NetWatchReason
}

/**
 * The signal swarm's decision. The swarm has no §10.3 status and no 15 s
 * heuristic (those are per-room), so its decision is the latch's
 * post-transition state and the reason for it.
 */
export interface NetWatchSwarmDecision {
  /** The swarm's `netRecovering` latch AFTER the transition executes. */
  readonly netRecovering: boolean
  /** Why — same vocabulary as the rooms. */
  readonly reason: NetWatchReason
}

/**
 * One transition's complete decision — the value the recovery engine
 * executes. `relaysHealthy` records the injected predicate's reading for
 * this call (evaluated exactly once, guarded); on `offline` the reading is
 * diagnostic only (the latch is unconditional — sockets can still report
 * OPEN at the instant the network drops).
 */
export interface NetWatchDecision {
  /** Which transition produced this decision. */
  readonly transition: NetWatchTransition
  /** The injected health predicate's guarded reading for this call. */
  readonly relaysHealthy: boolean
  /** Per-room decisions, keyed by the facts' room ids. */
  readonly rooms: Record<string, NetWatchRoomDecision>
  /** The swarm's decision. */
  readonly swarm: NetWatchSwarmDecision
}

// ---------------------------------------------------------------------------
// The policy functions — one pure decision per transition
// ---------------------------------------------------------------------------

/**
 * Guards the injected health predicate: a provider throw degrades to
 * UNHEALTHY (the conservative honest default — `trackersReachable`'s
 * discipline), never an error surface. `=== true` narrows non-boolean
 * returns defensively, like every seam read in this codebase.
 */
function evaluateRelayHealth(areRelaysHealthy: () => boolean): boolean {
  try {
    return areRelaysHealthy() === true
  } catch {
    return false
  }
}

/**
 * The banner-slot exclusions, enforced on EVERY emitted room post-state:
 * the `netRecovering` latch may never stand beside the room's `iceBlocked`
 * verdict or a surviving peerless hint (the banner priority's
 * never-coexist pairs). This module owns the latch's semantics, so the
 * rule is applied uniformly — the branches that compute the latch
 * themselves already satisfy it by construction, and the passthrough
 * branches (refusals, inactive rooms, the visibility latch onOnline owns)
 * pass honest facts through UNCHANGED while repairing drifted ones on
 * sight — mirroring #295's both-directions discipline. Refusing a
 * transition under parked relays or contradictory visibility facts means
 * refusing to ACT (no new latch, no re-judge, no heuristic interplay); it
 * does not mean preserving an impossible combination this policy's own
 * vocabulary forbids.
 */
function applyExclusions(facts: NetWatchFacts, decision: NetWatchDecision): NetWatchDecision {
  const rooms: Record<string, NetWatchRoomDecision> = {}
  for (const [roomId, roomDecision] of Object.entries(decision.rooms)) {
    const roomFacts = facts.rooms[roomId]
    const forbidden =
      roomFacts !== undefined && roomDecision.netRecovering && (roomFacts.iceBlocked || roomDecision.peerlessHint)
    rooms[roomId] = forbidden ? { ...roomDecision, netRecovering: false } : roomDecision
  }
  return { ...decision, rooms }
}

/**
 * The refusal shape (R6, and the visibility guard): no latch movement, no
 * heuristic interplay, no re-judge — every target keeps its facts (within
 * `applyExclusions`, uniformly).
 */
function refuseAll(facts: NetWatchFacts, transition: NetWatchTransition, relaysHealthy: boolean, reason: NetWatchReason): NetWatchDecision {
  const rooms: Record<string, NetWatchRoomDecision> = {}
  for (const [roomId, roomFacts] of Object.entries(facts.rooms)) {
    rooms[roomId] = {
      netRecovering: roomFacts.netRecovering,
      peerlessHint: roomFacts.peerlessHint,
      disarmHeuristic: false,
      rearmHeuristic: false,
      rejudgeTo: null,
      reason,
    }
  }
  return {
    transition,
    relaysHealthy,
    rooms,
    swarm: { netRecovering: facts.swarm.netRecovering, reason },
  }
}

/**
 * The `offline` decision (Proposal A): every active room and the joined
 * swarm latch `netRecovering`, latching disarms the 15 s error heuristic,
 * and a latched room suppresses its peerless hint (recovering ⟂ peerless).
 * The latch is UNCONDITIONAL for latchable targets — relay sockets can
 * still report OPEN at the instant the network drops, so the injected
 * health reading is recorded but never consulted here.
 *
 * Refusals: direct mode parked → everything (R6 — the typed refusal: no
 * latch under parked relays, the state is the user's chosen reality); a
 * room that is not active or a swarm that is not joined → itself; a room
 * with a latched `iceBlocked` verdict → the verdict stands (R3/banners: a
 * blocked room never carries a recovering latch — the exclusion enforced in
 * both directions, post-state `netRecovering: false`, and only a peer join
 * clears the verdict itself).
 */
export function onOffline(facts: NetWatchFacts): NetWatchDecision {
  const relaysHealthy = evaluateRelayHealth(facts.areRelaysHealthy)
  if (facts.directModeParked) return applyExclusions(facts, refuseAll(facts, 'offline', relaysHealthy, 'parked'))

  const rooms: Record<string, NetWatchRoomDecision> = {}
  for (const [roomId, roomFacts] of Object.entries(facts.rooms)) {
    if (!roomFacts.active) {
      rooms[roomId] = {
        netRecovering: roomFacts.netRecovering,
        peerlessHint: roomFacts.peerlessHint,
        disarmHeuristic: false,
        rearmHeuristic: false,
        rejudgeTo: null,
        reason: 'inactive',
      }
    } else if (roomFacts.iceBlocked) {
      // R3 — the verdict outranks the latch and only a peer join clears it:
      // no recovering latch under a blocked verdict (dead state the banner
      // priority would shadow anyway), and a drifted recovering latch under
      // one is repaired here — the pairs never coexist.
      rooms[roomId] = {
        netRecovering: false,
        peerlessHint: roomFacts.peerlessHint,
        disarmHeuristic: false,
        rearmHeuristic: false,
        rejudgeTo: null,
        reason: 'ice-blocked-verdict',
      }
    } else {
      rooms[roomId] = {
        netRecovering: true,
        peerlessHint: false,
        disarmHeuristic: true,
        rearmHeuristic: false,
        rejudgeTo: null,
        reason: 'latched',
      }
    }
  }

  return applyExclusions(facts, {
    transition: 'offline',
    relaysHealthy,
    rooms,
    swarm: facts.swarm.active
      ? { netRecovering: true, reason: 'latched' }
      : { netRecovering: facts.swarm.netRecovering, reason: 'inactive' },
  })
}

/**
 * The re-judge outcome for one active room on a re-judging transition —
 * the shared logic of `onOnline` and `onVisibilityVisible` (same action
 * shape by contract, R9): healthy relays + a stale `'error'` → re-judge to
 * `'searching'`; a latched `iceBlocked` verdict is never ruled on (R3);
 * unhealthy relays leave the honest `'error'` standing; anything else has
 * nothing to re-judge.
 */
function rejudgeDecision(roomFacts: NetWatchRoomFacts, relaysHealthy: boolean, latchPostState: boolean): NetWatchRoomDecision {
  const rejudgeTo = relaysHealthy && roomFacts.status === 'error' && !roomFacts.iceBlocked ? 'searching' : null
  const reason: NetWatchReason =
    roomFacts.status !== 'error'
      ? 'no-stale-error'
      : roomFacts.iceBlocked
        ? 'ice-blocked-verdict'
        : relaysHealthy
          ? 'rejudged'
          : 'relays-unhealthy'
  return {
    netRecovering: latchPostState,
    peerlessHint: roomFacts.peerlessHint,
    disarmHeuristic: false,
    rearmHeuristic: true,
    rejudgeTo,
    reason,
  }
}

/**
 * The `online` decision: the recovering latch CLEARS for every active room
 * and the joined swarm (onOnline owns the latch — clearing is
 * unconditional and idempotent), the heuristic re-arms fresh, and the room
 * re-judges ONCE — healthy relay sockets + a room stuck in `'error'` →
 * `rejudgeTo: 'searching'`; unhealthy sockets → the honest `'error'`
 * stands (reason `'relays-unhealthy'`; it re-enters via the freshly armed
 * heuristic). The re-judge never rules on a latched `iceBlocked` verdict
 * (R3): no `rejudgeTo` for a blocked room even over a stale `'error'` — a
 * peer join clears the verdict, nothing here does. The peerless hint is
 * not owned by this transition and is left as the facts hold it.
 *
 * Refusals: direct mode parked → everything (R6 — no auto-recovery under
 * parked relays); not-active rooms and an unjoined swarm → themselves.
 */
export function onOnline(facts: NetWatchFacts): NetWatchDecision {
  const relaysHealthy = evaluateRelayHealth(facts.areRelaysHealthy)
  if (facts.directModeParked) return applyExclusions(facts, refuseAll(facts, 'online', relaysHealthy, 'parked'))

  const rooms: Record<string, NetWatchRoomDecision> = {}
  for (const [roomId, roomFacts] of Object.entries(facts.rooms)) {
    if (!roomFacts.active) {
      rooms[roomId] = {
        netRecovering: roomFacts.netRecovering,
        peerlessHint: roomFacts.peerlessHint,
        disarmHeuristic: false,
        rearmHeuristic: false,
        rejudgeTo: null,
        reason: 'inactive',
      }
      continue
    }
    // R3 — the verdict is never re-judged into or out of: the room keeps
    // its blocked diagnosis (and any 'error' a later relay death wrote
    // over it) until a peer join clears the verdict.
    rooms[roomId] = rejudgeDecision(roomFacts, relaysHealthy, false)
  }

  return applyExclusions(facts, {
    transition: 'online',
    relaysHealthy,
    rooms,
    swarm: facts.swarm.active
      ? { netRecovering: false, reason: 'cleared' }
      : { netRecovering: facts.swarm.netRecovering, reason: 'inactive' },
  })
}

/**
 * The `visibility-visible` decision (R9 — a backgrounded recovery lands on
 * focus): the SAME re-judge action shape as `onOnline` — healthy sockets +
 * a stale `'error'` → `rejudgeTo: 'searching'`, unhealthy → honest error,
 * heuristic re-armed, `iceBlocked` verdict never ruled on — but the
 * recovering latch is NOT touched: clearing it is onOnline's job alone
 * (the `online` event fires promptly even in throttled tabs, so the latch
 * is expected to be gone already; this transition only re-judges — within
 * `applyExclusions`, which uniformly holds the latch's never-coexist
 * vocabulary).
 *
 * Refusals: direct mode parked → everything (R6); hidden-document facts
 * under a visible transition → refused as contradictory input
 * (`'not-visible'`); not-active rooms and an unjoined swarm → themselves
 * (the swarm's latch reads `'latch-not-owned'` when joined).
 */
export function onVisibilityVisible(facts: NetWatchFacts): NetWatchDecision {
  const relaysHealthy = evaluateRelayHealth(facts.areRelaysHealthy)
  if (facts.directModeParked) return applyExclusions(facts, refuseAll(facts, 'visibility-visible', relaysHealthy, 'parked'))
  if (!facts.documentVisible)
    return applyExclusions(facts, refuseAll(facts, 'visibility-visible', relaysHealthy, 'not-visible'))

  const rooms: Record<string, NetWatchRoomDecision> = {}
  for (const [roomId, roomFacts] of Object.entries(facts.rooms)) {
    if (!roomFacts.active) {
      rooms[roomId] = {
        netRecovering: roomFacts.netRecovering,
        peerlessHint: roomFacts.peerlessHint,
        disarmHeuristic: false,
        rearmHeuristic: false,
        rejudgeTo: null,
        reason: 'inactive',
      }
      continue
    }
    rooms[roomId] = rejudgeDecision(roomFacts, relaysHealthy, roomFacts.netRecovering)
  }

  return applyExclusions(facts, {
    transition: 'visibility-visible',
    relaysHealthy,
    rooms,
    swarm: facts.swarm.active
      ? { netRecovering: facts.swarm.netRecovering, reason: 'latch-not-owned' }
      : { netRecovering: facts.swarm.netRecovering, reason: 'inactive' },
  })
}

// ---------------------------------------------------------------------------
// The exclusion invariant — the banner priority as a checkable predicate
// ---------------------------------------------------------------------------

/**
 * The banner-slot exclusions as a pure predicate (issue #301 Proposal A —
 * priority `error > iceBlocked > netRecovering > peerless`, and the pairs
 * that never coexist): in the decision's post-transition state, NO room
 * carries `netRecovering` together with the `iceBlocked` verdict (which
 * this module never writes and never clears — the facts' verdict stands
 * through every transition) or together with a surviving peerless hint.
 * True for every decision this module returns; the engine and the tests
 * assert it rather than trusting the construction.
 */
export function recoveryExclusionsHold(facts: NetWatchFacts, decision: NetWatchDecision): boolean {
  for (const [roomId, roomDecision] of Object.entries(decision.rooms)) {
    if (!roomDecision.netRecovering) continue
    const roomFacts = facts.rooms[roomId]
    if (roomFacts === undefined || roomFacts.iceBlocked) return false
    if (roomDecision.peerlessHint) return false
  }
  return true
}
