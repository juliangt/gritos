import { describe, expect, it } from 'vitest'
import {
  onOffline,
  onOnline,
  onVisibilityVisible,
  recoveryExclusionsHold,
  type NetWatchDecision,
  type NetWatchFacts,
  type NetWatchRoomFacts,
} from '../src/lib/p2p/netWatch'

// ---------------------------------------------------------------------------
// Fact fixtures (issue #301, task 1) — plain per-room/per-swarm snapshots
// ---------------------------------------------------------------------------

/** One room's facts: active and searching, no latches, by default. */
function roomFacts(overrides: Partial<NetWatchRoomFacts> = {}): NetWatchRoomFacts {
  return {
    status: 'searching',
    active: true,
    netRecovering: false,
    iceBlocked: false,
    peerlessHint: false,
    ...overrides,
  }
}

/**
 * One session's facts: relays healthy, document visible, one active room
 * `room-a` and the swarm joined. Tests override per case.
 */
function facts(overrides: Partial<NetWatchFacts> = {}): NetWatchFacts {
  return {
    directModeParked: false,
    areRelaysHealthy: () => true,
    documentVisible: true,
    rooms: { 'room-a': roomFacts() },
    swarm: { active: true, netRecovering: false },
    ...overrides,
  }
}

/** A throw for the injected health predicate — a broken probe, not a verdict. */
function throwingHealth(): boolean {
  throw new Error('probe exploded')
}

/**
 * Folds a decision's post-state back into facts — the composition tests'
 * pure stand-in for the task-2 engine: it writes exactly what the engine
 * would (the latch post-states plus the re-judge flip) and nothing else.
 */
function applyDecision(previous: NetWatchFacts, decision: NetWatchDecision): NetWatchFacts {
  return {
    ...previous,
    rooms: Object.fromEntries(
      Object.entries(previous.rooms).map(([roomId, room]) => {
        const roomDecision = decision.rooms[roomId]
        return roomDecision === undefined
          ? [roomId, room]
          : [
              roomId,
              {
                ...room,
                netRecovering: roomDecision.netRecovering,
                peerlessHint: roomDecision.peerlessHint,
                status: roomDecision.rejudgeTo ?? room.status,
              },
            ]
      }),
    ),
    swarm: { ...previous.swarm, netRecovering: decision.swarm.netRecovering },
  }
}

// ---------------------------------------------------------------------------
// onOffline — latch + disarm per active room and the swarm (Proposal A)
// ---------------------------------------------------------------------------

describe('onOffline (issue #301: latch netRecovering and disarm the heuristic)', () => {
  it.each<{ name: string; status: NetWatchRoomFacts['status'] }>([
    { name: 'searching room → latch + disarm', status: 'searching' },
    { name: 'connected room → latch + disarm', status: 'connected' },
    { name: 'error room → latch + disarm', status: 'error' },
  ])('$name', ({ status }) => {
    const snapshot = facts({ rooms: { 'room-a': roomFacts({ status }) } })
    const decision = onOffline(snapshot)

    expect(decision.transition).toBe('offline')
    expect(decision.rooms['room-a']).toEqual({
      netRecovering: true,
      peerlessHint: false,
      disarmHeuristic: true,
      rearmHeuristic: false,
      rejudgeTo: null,
      reason: 'latched',
    })
    // The swarm latches with the rooms.
    expect(decision.swarm).toEqual({ netRecovering: true, reason: 'latched' })
    // Pure: the facts the caller gathered are never mutated.
    expect(snapshot.rooms['room-a']).toEqual(roomFacts({ status }))
  })

  it('latching a peerless room suppresses the hint (recovering ⟂ peerless)', () => {
    const decision = onOffline(facts({ rooms: { 'room-a': roomFacts({ peerlessHint: true }) } }))
    expect(decision.rooms['room-a']?.netRecovering).toBe(true)
    expect(decision.rooms['room-a']?.peerlessHint).toBe(false)
    expect(decision.rooms['room-a']?.disarmHeuristic).toBe(true)
  })

  it('latches unconditionally: an OPEN-socket reading at the instant of the event does not block it', () => {
    // Sockets can still report healthy at the moment `offline` fires — the
    // reading is recorded but never consulted on this transition.
    const decision = onOffline(facts({ areRelaysHealthy: () => true }))
    expect(decision.relaysHealthy).toBe(true)
    expect(decision.rooms['room-a']?.netRecovering).toBe(true)
    expect(decision.rooms['room-a']?.disarmHeuristic).toBe(true)
  })

  it('direct mode parked: the typed refusal — nothing latches anywhere (R6)', () => {
    const decision = onOffline(
      facts({
        directModeParked: true,
        rooms: {
          'room-a': roomFacts({ status: 'error' }),
          'room-idle': roomFacts({ active: false }),
        },
      }),
    )
    expect(decision.rooms['room-a']).toEqual({
      netRecovering: false,
      peerlessHint: false,
      disarmHeuristic: false,
      rearmHeuristic: false,
      rejudgeTo: null,
      reason: 'parked',
    })
    expect(decision.rooms['room-idle']?.reason).toBe('parked')
    expect(decision.swarm).toEqual({ netRecovering: false, reason: 'parked' })
  })

  it('an inactive room is nothing to decide', () => {
    const decision = onOffline(facts({ rooms: { 'room-a': roomFacts({ active: false }) } }))
    expect(decision.rooms['room-a']).toEqual({
      netRecovering: false,
      peerlessHint: false,
      disarmHeuristic: false,
      rearmHeuristic: false,
      rejudgeTo: null,
      reason: 'inactive',
    })
  })

  it('an unjoined swarm is nothing to decide', () => {
    const decision = onOffline(facts({ swarm: { active: false, netRecovering: false } }))
    expect(decision.swarm).toEqual({ netRecovering: false, reason: 'inactive' })
  })

  it('a latched iceBlocked verdict stands: no recovering latch under it (R3)', () => {
    const decision = onOffline(facts({ rooms: { 'room-a': roomFacts({ iceBlocked: true }) } }))
    expect(decision.rooms['room-a']).toEqual({
      netRecovering: false,
      peerlessHint: false,
      disarmHeuristic: false,
      rearmHeuristic: false,
      rejudgeTo: null,
      reason: 'ice-blocked-verdict',
    })
  })

  it('repairs a drifted recovering latch under a blocked verdict (the pairs never coexist)', () => {
    const decision = onOffline(
      facts({ rooms: { 'room-a': roomFacts({ iceBlocked: true, netRecovering: true }) } }),
    )
    expect(decision.rooms['room-a']?.netRecovering).toBe(false)
    expect(decision.rooms['room-a']?.reason).toBe('ice-blocked-verdict')
  })
})

// ---------------------------------------------------------------------------
// onOnline — clear the latch and re-judge once (healthy → searching)
// ---------------------------------------------------------------------------

describe('onOnline (issue #301: clear the latch, re-judge a stale error)', () => {
  it('healthy sockets + a room stuck in error → clears the latch and re-judges to searching', () => {
    const snapshot = facts({
      rooms: { 'room-a': roomFacts({ status: 'error', netRecovering: true }) },
      swarm: { active: true, netRecovering: true },
    })
    const decision = onOnline(snapshot)

    expect(decision.transition).toBe('online')
    expect(decision.rooms['room-a']).toEqual({
      netRecovering: false,
      peerlessHint: false,
      disarmHeuristic: false,
      rearmHeuristic: true,
      rejudgeTo: 'searching',
      reason: 'rejudged',
    })
    expect(decision.swarm).toEqual({ netRecovering: false, reason: 'cleared' })
  })

  it('unhealthy sockets → clears the latch, no re-judge (the honest error stands)', () => {
    const decision = onOnline(
      facts({
        areRelaysHealthy: () => false,
        rooms: { 'room-a': roomFacts({ status: 'error', netRecovering: true }) },
      }),
    )
    expect(decision.relaysHealthy).toBe(false)
    expect(decision.rooms['room-a']?.netRecovering).toBe(false)
    expect(decision.rooms['room-a']?.rejudgeTo).toBeNull()
    expect(decision.rooms['room-a']?.rearmHeuristic).toBe(true)
    expect(decision.rooms['room-a']?.reason).toBe('relays-unhealthy')
  })

  it('a broken health probe reads as unhealthy — no error surface, no re-judge', () => {
    const decision = onOnline(
      facts({
        areRelaysHealthy: throwingHealth,
        rooms: { 'room-a': roomFacts({ status: 'error', netRecovering: true }) },
      }),
    )
    expect(decision.relaysHealthy).toBe(false)
    expect(decision.rooms['room-a']?.rejudgeTo).toBeNull()
    expect(decision.rooms['room-a']?.reason).toBe('relays-unhealthy')
  })

  it.each<{ name: string; status: NetWatchRoomFacts['status'] }>([
    { name: 'searching', status: 'searching' },
    { name: 'connected', status: 'connected' },
  ])('healthy sockets + a $name room → clears the latch, nothing to re-judge', ({ status }) => {
    const decision = onOnline(
      facts({
        rooms: { 'room-a': roomFacts({ status, netRecovering: true }) },
        swarm: { active: true, netRecovering: true },
      }),
    )
    expect(decision.rooms['room-a']?.netRecovering).toBe(false)
    expect(decision.rooms['room-a']?.rejudgeTo).toBeNull()
    expect(decision.rooms['room-a']?.reason).toBe('no-stale-error')
    expect(decision.swarm).toEqual({ netRecovering: false, reason: 'cleared' })
  })

  it('clears the latch unconditionally for active rooms (idempotent on a not-latched room)', () => {
    const decision = onOnline(facts())
    expect(decision.rooms['room-a']?.netRecovering).toBe(false)
    expect(decision.rooms['room-a']?.reason).toBe('no-stale-error')
  })

  it('a latched iceBlocked verdict is never re-judged: no flip even over a stale error (R3)', () => {
    const decision = onOnline(
      facts({
        rooms: { 'room-a': roomFacts({ status: 'error', iceBlocked: true, netRecovering: false }) },
      }),
    )
    expect(decision.rooms['room-a']?.netRecovering).toBe(false)
    expect(decision.rooms['room-a']?.rejudgeTo).toBeNull()
    expect(decision.rooms['room-a']?.reason).toBe('ice-blocked-verdict')
  })

  it('a blocked verdict in searching: no flip, no verdict movement (R3)', () => {
    const decision = onOnline(
      facts({ rooms: { 'room-a': roomFacts({ status: 'searching', iceBlocked: true }) } }),
    )
    expect(decision.rooms['room-a']?.rejudgeTo).toBeNull()
    expect(decision.rooms['room-a']?.reason).toBe('no-stale-error')
  })

  it('the peerless hint is not owned by onOnline — left as the facts hold it', () => {
    const decision = onOnline(
      facts({
        rooms: { 'room-a': roomFacts({ peerlessHint: true, netRecovering: true }) },
      }),
    )
    expect(decision.rooms['room-a']?.peerlessHint).toBe(true)
    expect(decision.rooms['room-a']?.netRecovering).toBe(false)
  })

  it('direct mode parked: the typed refusal — no clear, no re-judge, no re-arm (R6)', () => {
    const decision = onOnline(
      facts({
        directModeParked: true,
        rooms: { 'room-a': roomFacts({ status: 'error', netRecovering: true }) },
        swarm: { active: true, netRecovering: true },
      }),
    )
    expect(decision.rooms['room-a']).toEqual({
      netRecovering: true,
      peerlessHint: false,
      disarmHeuristic: false,
      rearmHeuristic: false,
      rejudgeTo: null,
      reason: 'parked',
    })
    expect(decision.swarm).toEqual({ netRecovering: true, reason: 'parked' })
  })

  it('an inactive room and an unjoined swarm are nothing to decide', () => {
    const decision = onOnline(
      facts({
        rooms: { 'room-a': roomFacts({ active: false, netRecovering: true }) },
        swarm: { active: false, netRecovering: true },
      }),
    )
    expect(decision.rooms['room-a']?.reason).toBe('inactive')
    expect(decision.rooms['room-a']?.netRecovering).toBe(true) // untouched
    expect(decision.swarm).toEqual({ netRecovering: true, reason: 'inactive' })
  })
})

// ---------------------------------------------------------------------------
// onVisibilityVisible — the same re-judge shape, the latch not owned (R9)
// ---------------------------------------------------------------------------

describe('onVisibilityVisible (issue #301 R9: a backgrounded recovery lands on focus)', () => {
  it('healthy sockets + a stale error → re-judges to searching without touching the latch', () => {
    const decision = onVisibilityVisible(
      facts({
        rooms: { 'room-a': roomFacts({ status: 'error', netRecovering: true }) },
      }),
    )
    expect(decision.transition).toBe('visibility-visible')
    expect(decision.rooms['room-a']).toEqual({
      netRecovering: true, // the latch is onOnline's — left as the facts hold it
      peerlessHint: false,
      disarmHeuristic: false,
      rearmHeuristic: true,
      rejudgeTo: 'searching',
      reason: 'rejudged',
    })
    expect(decision.swarm).toEqual({ netRecovering: false, reason: 'latch-not-owned' })
  })

  it('unhealthy sockets → no re-judge; the honest error stands', () => {
    const decision = onVisibilityVisible(
      facts({
        areRelaysHealthy: () => false,
        rooms: { 'room-a': roomFacts({ status: 'error' }) },
      }),
    )
    expect(decision.rooms['room-a']?.rejudgeTo).toBeNull()
    expect(decision.rooms['room-a']?.reason).toBe('relays-unhealthy')
    expect(decision.rooms['room-a']?.rearmHeuristic).toBe(true)
  })

  it('a latched iceBlocked verdict is never re-judged on focus either (R3)', () => {
    const decision = onVisibilityVisible(
      facts({
        rooms: { 'room-a': roomFacts({ status: 'error', iceBlocked: true }) },
      }),
    )
    expect(decision.rooms['room-a']?.rejudgeTo).toBeNull()
    expect(decision.rooms['room-a']?.reason).toBe('ice-blocked-verdict')
  })

  it('hidden-document facts under a visible transition are refused as contradictory input', () => {
    const decision = onVisibilityVisible(
      facts({
        documentVisible: false,
        rooms: { 'room-a': roomFacts({ status: 'error', netRecovering: true }) },
        swarm: { active: true, netRecovering: true },
      }),
    )
    expect(decision.rooms['room-a']).toEqual({
      netRecovering: true,
      peerlessHint: false,
      disarmHeuristic: false,
      rearmHeuristic: false,
      rejudgeTo: null,
      reason: 'not-visible',
    })
    expect(decision.swarm).toEqual({ netRecovering: true, reason: 'not-visible' })
  })

  it('direct mode parked: the typed refusal (R6)', () => {
    const decision = onVisibilityVisible(
      facts({
        directModeParked: true,
        rooms: { 'room-a': roomFacts({ status: 'error' }) },
      }),
    )
    expect(decision.rooms['room-a']?.reason).toBe('parked')
    expect(decision.rooms['room-a']?.rejudgeTo).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Mutual exclusion — the banner priority holds in every output
// ---------------------------------------------------------------------------

describe('recoveryExclusionsHold (issue #301: netRecovering never coexists with iceBlocked or peerless)', () => {
  const latchCombos = [
    { netRecovering: false, iceBlocked: false, peerlessHint: false },
    { netRecovering: true, iceBlocked: false, peerlessHint: false },
    { netRecovering: false, iceBlocked: true, peerlessHint: false },
    { netRecovering: false, iceBlocked: false, peerlessHint: true },
    { netRecovering: true, iceBlocked: true, peerlessHint: false }, // drifted facts
    { netRecovering: true, iceBlocked: false, peerlessHint: true }, // drifted facts
  ]
  const statuses: NetWatchRoomFacts['status'][] = ['searching', 'connected', 'error']
  const healthReadings = [true, false]
  const transitions = [onOffline, onOnline, onVisibilityVisible]

  it('no transition × latch combo × status × health reading ever emits both latches', () => {
    for (const policy of transitions) {
      for (const latches of latchCombos) {
        for (const status of statuses) {
          for (const healthy of healthReadings) {
            const snapshot = facts({
              areRelaysHealthy: () => healthy,
              rooms: { 'room-a': roomFacts({ status, ...latches }) },
            })
            const decision = policy(snapshot)
            const roomDecision = decision.rooms['room-a']
            expect(roomDecision).toBeDefined()
            // The verdict is never written or cleared by this module: the
            // decision carries no iceBlocked field at all — exclusion means
            // a recovering latch never stands beside the facts' verdict…
            if (latches.iceBlocked) expect(roomDecision?.netRecovering).toBe(false)
            // …and never beside a surviving peerless hint.
            if (roomDecision?.netRecovering) expect(roomDecision.peerlessHint).toBe(false)
            expect(recoveryExclusionsHold(snapshot, decision)).toBe(true)
          }
        }
      }
    }
  })

  it('drift is repaired on sight even where the latch is passthrough — the vocabulary holds in any output', () => {
    // visibility-visible leaves the latch to onOnline, yet a recovered-plus-
    // verdict drift cannot survive its output: applyExclusions holds the
    // pairs uniformly.
    const drifted = facts({
      rooms: { 'room-a': roomFacts({ status: 'searching', iceBlocked: true, netRecovering: true }) },
    })
    const decision = onVisibilityVisible(drifted)
    expect(decision.rooms['room-a']?.reason).toBe('no-stale-error')
    expect(decision.rooms['room-a']?.netRecovering).toBe(false)
    expect(recoveryExclusionsHold(drifted, decision)).toBe(true)
  })

  it('even the parked refusal never emits the forbidden pair (drift repaired, nothing acted)', () => {
    const snapshot = facts({
      directModeParked: true,
      rooms: { 'room-a': roomFacts({ iceBlocked: true, netRecovering: true }) },
    })
    const decision = onOffline(snapshot)
    expect(decision.rooms['room-a']?.reason).toBe('parked')
    expect(decision.rooms['room-a']?.netRecovering).toBe(false) // repaired, not acted on
    expect(recoveryExclusionsHold(snapshot, decision)).toBe(true)
  })

  it('flags a violation if a decision contradicted the facts', () => {
    const snapshot = facts({ rooms: { 'room-a': roomFacts({ iceBlocked: true }) } })
    const honest = onOffline(snapshot)
    expect(recoveryExclusionsHold(snapshot, honest)).toBe(true)
    // A hand-broken decision (both latched) is caught: the invariant is a
    // checked contract, not trusted construction.
    const broken: NetWatchDecision = {
      ...honest,
      rooms: {
        'room-a': { ...(honest.rooms['room-a'] as NetWatchDecision['rooms'][string]), netRecovering: true },
      },
    }
    expect(recoveryExclusionsHold(snapshot, broken)).toBe(false)
  })

  it('fails closed: a decision for a room the facts do not carry cannot be certified', () => {
    const snapshot = facts()
    const honest = onOffline(snapshot)
    const roomDecision = honest.rooms['room-a']
    expect(roomDecision).toBeDefined()
    const phantom: NetWatchDecision = {
      ...honest,
      rooms: { ...honest.rooms, ghost: { ...roomDecision, netRecovering: true } },
    }
    // No facts row → no verdict to check the latch against → the invariant
    // refuses to certify the decision. The engine never decides for rooms
    // it holds no facts for, so this only trips on a caller bug.
    expect(recoveryExclusionsHold(snapshot, phantom)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Idempotence — the same transition over the same facts decides the same
// ---------------------------------------------------------------------------

describe('idempotence (issue #301: repeating a transition yields stable decisions)', () => {
  const snapshots = [
    facts(),
    facts({ areRelaysHealthy: () => false }),
    facts({ directModeParked: true }),
    facts({ rooms: { 'room-a': roomFacts({ status: 'error', netRecovering: true }) } }),
    facts({ rooms: { 'room-a': roomFacts({ status: 'error', iceBlocked: true, peerlessHint: true }) } }),
    facts({ documentVisible: false }),
  ]

  const policies = [
    ['onOffline', onOffline],
    ['onOnline', onOnline],
    ['onVisibilityVisible', onVisibilityVisible],
  ] as const

  it.each(policies)('%s twice on the same facts → deep-equal decisions', (_name, policy) => {
    for (const snapshot of snapshots) {
      expect(policy(snapshot)).toEqual(policy(snapshot))
    }
  })

  it('the second offline over already-latched facts is the same decision', () => {
    const first = onOffline(facts())
    const second = onOffline(applyDecision(facts(), first))
    expect(second.rooms['room-a']).toEqual(first.rooms['room-a'])
    expect(second.swarm).toEqual(first.swarm)
  })
})

// ---------------------------------------------------------------------------
// Composition — chaining offline → online → offline through the pure engine
// ---------------------------------------------------------------------------

describe('composition (issue #301: an outage cycle through applyDecision)', () => {
  it('offline → online (healthy) → offline: latch, re-judge, latch again', () => {
    const start = facts({ rooms: { 'room-a': roomFacts({ status: 'error' }) } })

    const duringOutage = onOffline(start)
    const outageFacts = applyDecision(start, duringOutage)
    expect(outageFacts.rooms['room-a']?.netRecovering).toBe(true)
    expect(outageFacts.rooms['room-a']?.status).toBe('error') // latched, not re-statused (R2)

    const afterReturn = onOnline(outageFacts)
    const recoveredFacts = applyDecision(outageFacts, afterReturn)
    expect(afterReturn.rooms['room-a']?.rejudgeTo).toBe('searching')
    expect(recoveredFacts.rooms['room-a']?.netRecovering).toBe(false)
    expect(recoveredFacts.rooms['room-a']?.status).toBe('searching') // the only flip the policy makes

    const secondOutage = onOffline(recoveredFacts)
    const secondOutageFacts = applyDecision(recoveredFacts, secondOutage)
    expect(secondOutage.rooms['room-a']?.reason).toBe('latched')
    expect(secondOutage.rooms['room-a']?.disarmHeuristic).toBe(true)
    expect(secondOutageFacts.rooms['room-a']?.netRecovering).toBe(true)
    // The whole cycle stays inside the exclusion contract.
    expect(recoveryExclusionsHold(recoveredFacts, secondOutage)).toBe(true)
  })

  it('offline → online (unhealthy): the honest error survives the cycle', () => {
    const start = facts({
      areRelaysHealthy: () => true,
      rooms: { 'room-a': roomFacts({ status: 'error' }) },
    })
    const outageFacts = applyDecision(start, onOffline(start))
    expect(outageFacts.rooms['room-a']?.netRecovering).toBe(true)
    expect(outageFacts.rooms['room-a']?.status).toBe('error')

    const relaysStillDown = { ...outageFacts, areRelaysHealthy: () => false }
    const afterReturn = onOnline(relaysStillDown)
    const recoveredFacts = applyDecision(relaysStillDown, afterReturn)
    expect(afterReturn.rooms['room-a']?.rejudgeTo).toBeNull()
    expect(afterReturn.rooms['room-a']?.reason).toBe('relays-unhealthy')
    expect(recoveredFacts.rooms['room-a']?.status).toBe('error') // untouched — the re-armed heuristic owns the honest verdict
    expect(recoveredFacts.rooms['room-a']?.netRecovering).toBe(false) // the latch still clears
  })

  it('offline under parked relays chains into nothing (R6)', () => {
    const parked = facts({ directModeParked: true, rooms: { 'room-a': roomFacts({ status: 'searching' }) } })
    const stillParked = applyDecision(parked, onOffline(parked))
    expect(stillParked.rooms['room-a']?.netRecovering).toBe(false)
    const afterWake = applyDecision(stillParked, onOnline(stillParked))
    expect(afterWake.rooms['room-a']?.netRecovering).toBe(false)
    expect(afterWake.rooms['room-a']?.status).toBe('searching')
  })
})
