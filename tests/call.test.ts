import { describe, expect, it } from 'vitest'
import {
  CALL_ID_MAX_LENGTH,
  CALL_INVITE_RATE_CAP,
  CALL_Q_RATE_CAP,
  CALL_TIERS,
  DECLINE_COOLDOWN_MS,
  RATE_WINDOW_MS,
  RING_TIMEOUT_MS,
  TIER_ORDER,
  decideInboundInvite,
  decidePlaceCall,
  effectiveTier,
  initialLadderState,
  judgeCallSample,
  noteDecline,
  parseCallAccept,
  parseCallCancel,
  parseCallDecline,
  parseCallHangup,
  parseCallInvite,
  parseCallQuality,
  parseCallStatsReport,
  reduceCallSession,
  stepCallLadder,
  type CallEvent,
  type CallLadderState,
  type CallMedia,
  type CallPhase,
  type CallSession,
  type CallStatsSample,
  type InboundInviteDecision,
  type PlaceCallDecision,
  type SampleVerdict,
} from '../src/lib/p2p/call'
import type { StatsLike, StatsReportLike } from '../src/lib/p2p/transportStats'

/**
 * Issue #320 task 1 (spec §12.8 skeleton) — the pure call module, driven
 * over table-driven literals on the transportStats/statsHud mold: the six
 * `call-*` wire validators (drop-whole, normalized copies, the callId rule
 * with no silent trim), the per-call session state machine (happy paths in
 * both directions, every ending, stale-callId and malformed-event guards,
 * terminal ended phase), the inbound/place decision tables, the cooldown
 * latch, the plain-record stats parser (pair-selection RTT under the
 * classifyLink discipline, remote-inbound fractionLost, inbound counter
 * deltas with exposed resets) and the quality ladder (drop after exactly 2
 * bad, one tier at a time, audio-only floor + parked, rise after 10 s of
 * clean evidence, unknown preserves and blocks, the preference clamp). No
 * transport, no media, no DOM — the module under test is pure by contract
 * and the suite never leaves plain data.
 */

// ---------------------------------------------------------------------------
// Session fixtures
// ---------------------------------------------------------------------------

const T0 = 1_000_000

/** Folds events from `null` starting at T0, asserting each step survives. */
function walk(...events: CallEvent[]): CallSession {
  let session: CallSession | null = null
  for (const event of events) {
    const next = reduceCallSession(session, event, event.at)
    if (next === null) throw new Error(`fixture walk died at ${event.kind}`)
    session = next
  }
  if (session === null) throw new Error('fixture walk produced no session')
  return session
}

function ringOut(callId = 'call-1', media: CallMedia = 'av'): CallSession {
  return walk({ kind: 'invite-placed', callId, peerId: 'peer-a', media, at: T0 })
}

function ringIn(callId = 'call-1', media: CallMedia = 'av'): CallSession {
  return walk({ kind: 'invite-received', callId, peerId: 'peer-a', media, at: T0 })
}

function connectOut(callId = 'call-1', granted: CallMedia = 'av'): CallSession {
  return walk(
    { kind: 'invite-placed', callId, peerId: 'peer-a', media: 'av', at: T0 },
    { kind: 'accept-received', callId, granted, at: T0 + 1000 },
  )
}

function activeSession(callId = 'call-1'): CallSession {
  return walk(
    { kind: 'invite-placed', callId, peerId: 'peer-a', media: 'av', at: T0 },
    { kind: 'accept-received', callId, granted: 'av', at: T0 + 1000 },
    { kind: 'media-established', at: T0 + 2000 },
  )
}

function endedSession(reason: CallSession['endReason'], callId = 'call-1'): CallSession {
  const active = activeSession(callId)
  const ended = reduceCallSession(active, { kind: 'local-hangup', at: T0 + 3000 }, T0 + 3000)
  if (ended === null || ended.endReason !== reason) throw new Error('fixture endedSession died')
  return ended
}

const LIVE_PHASE_SESSIONS: { phase: CallPhase; session: CallSession }[] = [
  { phase: 'ringing-out', session: ringOut() },
  { phase: 'ringing-in', session: ringIn() },
  { phase: 'connecting', session: connectOut() },
  { phase: 'active', session: activeSession() },
]

// ---------------------------------------------------------------------------
// Stats-report fixtures (the transportStats.test.ts mold)
// ---------------------------------------------------------------------------

/** A selected host/host candidate pair with an overridable pair entry. */
function pairReport(pair: StatsLike = {}): StatsReportLike {
  return {
    'pair-1': {
      type: 'candidate-pair',
      state: 'succeeded',
      selected: true,
      currentRoundTripTime: 0.04,
      localCandidateId: 'local-cand',
      remoteCandidateId: 'remote-cand',
      ...pair,
    },
    'local-cand': { type: 'local-candidate', candidateType: 'host', address: '10.0.0.1' },
    'remote-cand': { type: 'remote-candidate', candidateType: 'host', address: '10.0.0.2' },
  }
}

/** Appends extra entries (remote-inbound-rtp, inbound-rtp, ...) to a base. */
function withEntries(base: StatsReportLike, extra: Record<string, StatsLike>): StatsReportLike {
  return { ...base, ...extra }
}

// ---------------------------------------------------------------------------
// Caps and tier table (pinned — the engine applies them, tests pin them)
// ---------------------------------------------------------------------------

describe('caps constants (issue #320, pinned values)', () => {
  it('pins CALL_ID_MAX_LENGTH', () => {
    expect(CALL_ID_MAX_LENGTH).toBe(64)
  })
  it('pins CALL_INVITE_RATE_CAP', () => {
    expect(CALL_INVITE_RATE_CAP).toBe(4)
  })
  it('pins CALL_Q_RATE_CAP', () => {
    expect(CALL_Q_RATE_CAP).toBe(30)
  })
  it('pins RING_TIMEOUT_MS', () => {
    expect(RING_TIMEOUT_MS).toBe(30_000)
  })
  it('pins DECLINE_COOLDOWN_MS', () => {
    expect(DECLINE_COOLDOWN_MS).toBe(60_000)
  })
  it('pins RATE_WINDOW_MS', () => {
    expect(RATE_WINDOW_MS).toBe(60_000)
  })
})

describe('CALL_TIERS / TIER_ORDER (pinned tier table)', () => {
  it('pins the tier table values', () => {
    expect(CALL_TIERS).toEqual({
      'audio-only': { video: false },
      low: { video: true, maxHeight: 160, maxFps: 15, maxVideoBitrate: 150_000 },
      medium: { video: true, maxHeight: 320, maxFps: 24, maxVideoBitrate: 400_000 },
      high: { video: true, maxHeight: 640, maxFps: 30, maxVideoBitrate: 1_200_000 },
    })
  })
  it('pins the floor → ceiling order', () => {
    expect(TIER_ORDER).toEqual(['audio-only', 'low', 'medium', 'high'])
  })
})

// ---------------------------------------------------------------------------
// Wire payload validators
// ---------------------------------------------------------------------------

const CALL_ID_VIOLATIONS: { name: string; callId: unknown }[] = [
  { name: 'empty callId', callId: '' },
  { name: '65-char callId (one over the cap)', callId: 'a'.repeat(65) },
  { name: 'newline inside', callId: 'call\nid' },
  { name: 'NUL inside', callId: 'call\u0000id' },
  { name: 'tab inside', callId: 'call\tid' },
  { name: 'DEL inside', callId: 'call\u007fid' },
  { name: 'C1 control inside', callId: 'call\u009fid' },
  { name: 'leading-space padding', callId: ' call-id' },
  { name: 'trailing-space padding', callId: 'call-id ' },
  { name: 'whitespace-only callId', callId: '   ' },
  { name: 'non-string callId', callId: 42 },
  { name: 'null callId', callId: null },
  { name: 'missing callId', callId: undefined },
]

const NON_OBJECT_INPUTS: { name: string; input: unknown }[] = [
  { name: 'null', input: null },
  { name: 'undefined', input: undefined },
  { name: 'number', input: 42 },
  { name: 'string', input: 'call-invite' },
  { name: 'array', input: [] },
  { name: 'boolean', input: true },
]

describe('parseCallInvite (call-invite)', () => {
  it('accepts and normalizes — unknown extra fields never survive', () => {
    const raw = { callId: 'c-1', media: 'av', junk: 1, nested: { x: 2 } }
    const parsed = parseCallInvite(raw)
    expect(parsed).toEqual({ callId: 'c-1', media: 'av' })
    expect(parsed).not.toBe(raw)
  })
  it('accepts the audio literal', () => {
    expect(parseCallInvite({ callId: 'c-1', media: 'audio' })).toEqual({
      callId: 'c-1',
      media: 'audio',
    })
  })
  it.each(CALL_ID_VIOLATIONS)('drops whole: $name', ({ callId }) => {
    expect(parseCallInvite({ callId, media: 'audio' })).toBeNull()
  })
  it.each([
    { name: "wrong literal 'video'", media: 'video' },
    { name: "case-mangled literal 'AV'", media: 'AV' },
    { name: 'null media', media: null },
    { name: 'numeric media', media: 1 },
    { name: 'missing media', media: undefined },
  ])('drops whole: $name', ({ media }) => {
    expect(parseCallInvite({ callId: 'c-1', media })).toBeNull()
  })
  it.each(NON_OBJECT_INPUTS)('drops whole: non-object input ($name)', ({ input }) => {
    expect(parseCallInvite(input)).toBeNull()
  })
})

describe('parseCallAccept (call-accept)', () => {
  it('accepts and normalizes — unknown extra fields never survive', () => {
    const raw = { callId: 'c-1', media: 'audio', echo: true }
    expect(parseCallAccept(raw)).toEqual({ callId: 'c-1', media: 'audio' })
  })
  it.each(CALL_ID_VIOLATIONS)('drops whole: $name', ({ callId }) => {
    expect(parseCallAccept({ callId, media: 'av' })).toBeNull()
  })
  it.each([
    { name: "wrong literal 'video'", media: 'video' },
    { name: 'null media', media: null },
    { name: 'missing media', media: undefined },
  ])('drops whole: $name', ({ media }) => {
    expect(parseCallAccept({ callId: 'c-1', media })).toBeNull()
  })
  it.each(NON_OBJECT_INPUTS)('drops whole: non-object input ($name)', ({ input }) => {
    expect(parseCallAccept(input)).toBeNull()
  })
})

describe('parseCallDecline (call-decline)', () => {
  it.each(['declined', 'busy', 'unsupported'] as const)('accepts reason %s', (reason) => {
    expect(parseCallDecline({ callId: 'c-1', reason })).toEqual({ callId: 'c-1', reason })
  })
  it('normalizes — unknown extra fields never survive', () => {
    expect(parseCallDecline({ callId: 'c-1', reason: 'busy', msg: 'please' })).toEqual({
      callId: 'c-1',
      reason: 'busy',
    })
  })
  it.each(CALL_ID_VIOLATIONS)('drops whole: $name', ({ callId }) => {
    expect(parseCallDecline({ callId, reason: 'busy' })).toBeNull()
  })
  it.each([
    { name: "wrong literal 'timeout'", reason: 'timeout' },
    { name: "wrong literal 'cancelled'", reason: 'cancelled' },
    { name: 'null reason', reason: null },
    { name: 'missing reason', reason: undefined },
  ])('drops whole: $name', ({ reason }) => {
    expect(parseCallDecline({ callId: 'c-1', reason })).toBeNull()
  })
  it.each(NON_OBJECT_INPUTS)('drops whole: non-object input ($name)', ({ input }) => {
    expect(parseCallDecline(input)).toBeNull()
  })
})

describe('parseCallCancel (call-cancel)', () => {
  it('accepts — the callId is the whole contract', () => {
    expect(parseCallCancel({ callId: 'c-1', extra: 'junk' })).toEqual({ callId: 'c-1' })
  })
  it('accepts boundary callIds: 1 char and exactly 64 chars', () => {
    expect(parseCallCancel({ callId: 'a' })).toEqual({ callId: 'a' })
    expect(parseCallCancel({ callId: 'a'.repeat(64) })).toEqual({ callId: 'a'.repeat(64) })
  })
  it.each(CALL_ID_VIOLATIONS)('drops whole: $name', ({ callId }) => {
    expect(parseCallCancel({ callId })).toBeNull()
  })
  it.each(NON_OBJECT_INPUTS)('drops whole: non-object input ($name)', ({ input }) => {
    expect(parseCallCancel(input)).toBeNull()
  })
})

describe('parseCallHangup (call-hangup)', () => {
  it('accepts — the callId is the whole contract', () => {
    expect(parseCallHangup({ callId: 'c-1', extra: 'junk' })).toEqual({ callId: 'c-1' })
  })
  it.each(CALL_ID_VIOLATIONS)('drops whole: $name', ({ callId }) => {
    expect(parseCallHangup({ callId })).toBeNull()
  })
  it.each(NON_OBJECT_INPUTS)('drops whole: non-object input ($name)', ({ input }) => {
    expect(parseCallHangup(input)).toBeNull()
  })
})

describe('parseCallQuality (call-q)', () => {
  it.each(['audio-only', 'low', 'medium', 'high'] as const)('accepts tier %s', (tier) => {
    expect(parseCallQuality({ callId: 'c-1', tier })).toEqual({ callId: 'c-1', tier })
  })
  it('normalizes — unknown extra fields never survive', () => {
    expect(parseCallQuality({ callId: 'c-1', tier: 'low', why: ' Choppy' })).toEqual({
      callId: 'c-1',
      tier: 'low',
    })
  })
  it.each(CALL_ID_VIOLATIONS)('drops whole: $name', ({ callId }) => {
    expect(parseCallQuality({ callId, tier: 'low' })).toBeNull()
  })
  it.each([
    { name: "wrong literal 'ultra'", tier: 'ultra' },
    { name: "wrong literal 'audio'", tier: 'audio' },
    { name: 'null tier', tier: null },
    { name: 'missing tier', tier: undefined },
  ])('drops whole: $name', ({ tier }) => {
    expect(parseCallQuality({ callId: 'c-1', tier })).toBeNull()
  })
  it.each(NON_OBJECT_INPUTS)('drops whole: non-object input ($name)', ({ input }) => {
    expect(parseCallQuality(input)).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// State machine — the full happy paths, both directions
// ---------------------------------------------------------------------------

describe('reduceCallSession — outgoing happy path (ring → accept → active → hangup)', () => {
  it('invite-placed on null → ringing-out with the ring stamped', () => {
    expect(
      reduceCallSession(
        null,
        { kind: 'invite-placed', callId: 'c-1', peerId: 'peer-a', media: 'av', at: T0 },
        T0,
      ),
    ).toEqual({
      callId: 'c-1',
      peerId: 'peer-a',
      direction: 'out',
      requestedMedia: 'av',
      grantedMedia: null,
      phase: 'ringing-out',
      endReason: null,
      ringStartedAt: T0,
      activeAt: null,
      endedAt: null,
    })
  })
  it('accept-received → connecting with grantedMedia set (the echo is the truth)', () => {
    expect(
      reduceCallSession(
        ringOut(),
        { kind: 'accept-received', callId: 'call-1', granted: 'av', at: T0 + 1000 },
        T0 + 1000,
      ),
    ).toEqual({ ...ringOut(), phase: 'connecting', grantedMedia: 'av' })
  })
  it("a granted 'audio' on an 'av' invite downgrades — grantedMedia is the truth, requestedMedia stays", () => {
    const next = reduceCallSession(
      ringOut(),
      { kind: 'accept-received', callId: 'call-1', granted: 'audio', at: T0 + 1000 },
      T0 + 1000,
    )
    expect(next).toEqual({ ...ringOut(), phase: 'connecting', grantedMedia: 'audio' })
    expect(next?.requestedMedia).toBe('av')
  })
  it('media-established in connecting → active with activeAt stamped', () => {
    const next = reduceCallSession(
      connectOut(),
      { kind: 'media-established', at: T0 + 2000 },
      T0 + 2000,
    )
    expect(next).toEqual({ ...connectOut(), phase: 'active', activeAt: T0 + 2000 })
  })
  it('hangup-received in active → ended(hung-up) with endedAt stamped (duration computable)', () => {
    const next = reduceCallSession(
      activeSession(),
      { kind: 'hangup-received', at: T0 + 90_000 },
      T0 + 90_000,
    )
    expect(next).toEqual({
      ...activeSession(),
      phase: 'ended',
      endReason: 'hung-up',
      endedAt: T0 + 90_000,
    })
  })
})

describe('reduceCallSession — incoming happy path (ring → accept-sent → active → local hangup)', () => {
  it('invite-received on null → ringing-in', () => {
    expect(
      reduceCallSession(
        null,
        { kind: 'invite-received', callId: 'c-2', peerId: 'peer-b', media: 'audio', at: T0 },
        T0,
      ),
    ).toEqual({
      callId: 'c-2',
      peerId: 'peer-b',
      direction: 'in',
      requestedMedia: 'audio',
      grantedMedia: null,
      phase: 'ringing-in',
      endReason: null,
      ringStartedAt: T0,
      activeAt: null,
      endedAt: null,
    })
  })
  it('accept-sent → connecting with the granted media recorded', () => {
    expect(
      reduceCallSession(
        ringIn(),
        { kind: 'accept-sent', callId: 'call-1', granted: 'audio', at: T0 + 1000 },
        T0 + 1000,
      ),
    ).toEqual({ ...ringIn(), phase: 'connecting', grantedMedia: 'audio' })
  })
  it('walks ring-in → connecting → active → local-hangup end to end', () => {
    const ended = walk(
      { kind: 'invite-received', callId: 'call-1', peerId: 'peer-a', media: 'av', at: T0 },
      { kind: 'accept-sent', callId: 'call-1', granted: 'av', at: T0 + 1000 },
      { kind: 'media-established', at: T0 + 2000 },
      { kind: 'local-hangup', at: T0 + 50_000 },
    )
    expect(ended.phase).toBe('ended')
    expect(ended.endReason).toBe('hung-up')
    expect(ended.endedAt).toBe(T0 + 50_000)
    expect(ended.activeAt).toBe(T0 + 2000)
    expect(ended.direction).toBe('in')
  })
})

// ---------------------------------------------------------------------------
// State machine — every ending
// ---------------------------------------------------------------------------

describe('reduceCallSession — decline, timeout, cancel, failure endings', () => {
  it.each([
    { reason: 'declined', expected: 'declined' },
    { reason: 'busy', expected: 'busy' },
    { reason: 'unsupported', expected: 'unsupported' },
  ] as const)(
    'decline-received ($reason) in ringing-out → ended($expected)',
    ({ reason, expected }) => {
      const next = reduceCallSession(
        ringOut(),
        { kind: 'decline-received', reason, at: T0 + 5000 },
        T0 + 5000,
      )
      expect(next).toEqual({
        ...ringOut(),
        phase: 'ended',
        endReason: expected,
        endedAt: T0 + 5000,
      })
    },
  )
  it('ring-timeout in ringing-out → ended(timeout)', () => {
    const next = reduceCallSession(
      ringOut(),
      { kind: 'ring-timeout', at: T0 + RING_TIMEOUT_MS },
      T0 + RING_TIMEOUT_MS,
    )
    expect(next).toEqual({
      ...ringOut(),
      phase: 'ended',
      endReason: 'timeout',
      endedAt: T0 + RING_TIMEOUT_MS,
    })
  })
  it('cancel-received in ringing-in → null: a cancelled ring leaves no session', () => {
    expect(
      reduceCallSession(ringIn(), { kind: 'cancel-received', at: T0 + 4000 }, T0 + 4000),
    ).toBeNull()
  })
  it.each(LIVE_PHASE_SESSIONS)('call-failed in $phase → ended(failed)', ({ session }) => {
    const next = reduceCallSession(session, { kind: 'call-failed', at: T0 + 6000 }, T0 + 6000)
    expect(next?.phase).toBe('ended')
    expect(next?.endReason).toBe('failed')
    expect(next?.endedAt).toBe(T0 + 6000)
  })
  it.each(LIVE_PHASE_SESSIONS.map((row) => [row.phase, 'hangup-received'] as const))(
    'hangup-received in $0 → ended(hung-up)',
    (phase, kind) => {
      const session = LIVE_PHASE_SESSIONS.find((row) => row.phase === phase)?.session ?? null
      const next = reduceCallSession(session, { kind, at: T0 + 7000 } as CallEvent, T0 + 7000)
      expect(next?.phase).toBe('ended')
      expect(next?.endReason).toBe('hung-up')
    },
  )
  it.each(LIVE_PHASE_SESSIONS.map((row) => [row.phase, 'local-hangup'] as const))(
    'local-hangup in $0 → ended(hung-up)',
    (phase, kind) => {
      const session = LIVE_PHASE_SESSIONS.find((row) => row.phase === phase)?.session ?? null
      const next = reduceCallSession(session, { kind, at: T0 + 7000 } as CallEvent, T0 + 7000)
      expect(next?.phase).toBe('ended')
      expect(next?.endReason).toBe('hung-up')
    },
  )
})

// ---------------------------------------------------------------------------
// State machine — staleness, terminal phase, malformed events
// ---------------------------------------------------------------------------

describe('reduceCallSession — stale callIds, terminal ended, malformed events', () => {
  it('an event whose callId ≠ session.callId is ignored entirely', () => {
    const session = ringIn()
    expect(
      reduceCallSession(
        session,
        { kind: 'accept-sent', callId: 'call-OTHER', granted: 'av', at: T0 + 1000 },
        T0 + 1000,
      ),
    ).toBe(session)
  })
  it('an invite-received for a different callId while ringing-in is ignored (stale, not a replacement)', () => {
    const session = ringIn()
    expect(
      reduceCallSession(
        session,
        { kind: 'invite-received', callId: 'call-2', peerId: 'peer-a', media: 'av', at: T0 + 1000 },
        T0 + 1000,
      ),
    ).toBe(session)
  })
  it('ended is terminal: further events for the same callId are ignored', () => {
    const ended = endedSession('hung-up')
    expect(reduceCallSession(ended, { kind: 'hangup-received', at: T0 + 4000 }, T0 + 4000)).toBe(
      ended,
    )
    expect(
      reduceCallSession(
        ended,
        { kind: 'accept-received', callId: 'call-1', granted: 'av', at: T0 + 4000 },
        T0 + 4000,
      ),
    ).toBe(ended)
    expect(reduceCallSession(ended, { kind: 'call-failed', at: T0 + 4000 }, T0 + 4000)).toBe(ended)
  })
  it('a NEW callId replaces an ended session with a fresh one', () => {
    const ended = endedSession('hung-up')
    const next = reduceCallSession(
      ended,
      {
        kind: 'invite-placed',
        callId: 'call-2',
        peerId: 'peer-a',
        media: 'audio',
        at: T0 + 10_000,
      },
      T0 + 10_000,
    )
    expect(next).toEqual({
      callId: 'call-2',
      peerId: 'peer-a',
      direction: 'out',
      requestedMedia: 'audio',
      grantedMedia: null,
      phase: 'ringing-out',
      endReason: null,
      ringStartedAt: T0 + 10_000,
      activeAt: null,
      endedAt: null,
    })
  })
  it('a same-callId invite after the end is a stale replay — ignored', () => {
    const ended = endedSession('hung-up')
    expect(
      reduceCallSession(
        ended,
        { kind: 'invite-placed', callId: 'call-1', peerId: 'peer-a', media: 'av', at: T0 + 10_000 },
        T0 + 10_000,
      ),
    ).toBe(ended)
  })
  it('a live session is never replaced by an invite event, even with the same callId', () => {
    const session = ringOut()
    expect(
      reduceCallSession(
        session,
        { kind: 'invite-placed', callId: 'call-1', peerId: 'peer-a', media: 'av', at: T0 + 1000 },
        T0 + 1000,
      ),
    ).toBe(session)
  })
  it('events not listed for the current phase are ignored: media-established while ringing', () => {
    const ringingOut = ringOut()
    expect(
      reduceCallSession(ringingOut, { kind: 'media-established', at: T0 + 1000 }, T0 + 1000),
    ).toBe(ringingOut)
    const ringingIn = ringIn()
    expect(
      reduceCallSession(ringingIn, { kind: 'media-established', at: T0 + 1000 }, T0 + 1000),
    ).toBe(ringingIn)
  })
  it('accept-received only applies to ringing-out; accept-sent only to ringing-in', () => {
    const ringingIn = ringIn()
    expect(
      reduceCallSession(
        ringingIn,
        { kind: 'accept-received', callId: 'call-1', granted: 'av', at: T0 + 1000 },
        T0 + 1000,
      ),
    ).toBe(ringingIn)
    const ringingOut = ringOut()
    expect(
      reduceCallSession(
        ringingOut,
        { kind: 'accept-sent', callId: 'call-1', granted: 'av', at: T0 + 1000 },
        T0 + 1000,
      ),
    ).toBe(ringingOut)
    const connecting = connectOut()
    expect(
      reduceCallSession(
        connecting,
        { kind: 'accept-received', callId: 'call-1', granted: 'av', at: T0 + 1500 },
        T0 + 1500,
      ),
    ).toBe(connecting)
  })
  it('ring-timeout only applies to ringing-out', () => {
    for (const session of [ringIn(), connectOut(), activeSession()]) {
      expect(
        reduceCallSession(session, { kind: 'ring-timeout', at: T0 + 31_000 }, T0 + 31_000),
      ).toBe(session)
    }
  })
  it('decline-received only applies to ringing-out (the callee never receives a decline)', () => {
    for (const session of [ringIn(), connectOut(), activeSession()]) {
      expect(
        reduceCallSession(
          session,
          { kind: 'decline-received', reason: 'declined', at: T0 + 1000 },
          T0 + 1000,
        ),
      ).toBe(session)
    }
  })
  it('cancel-received only applies to ringing-in', () => {
    for (const session of [ringOut(), connectOut(), activeSession()]) {
      expect(
        reduceCallSession(session, { kind: 'cancel-received', at: T0 + 1000 }, T0 + 1000),
      ).toBe(session)
    }
  })
  it('events on null (no session) come back null', () => {
    expect(reduceCallSession(null, { kind: 'hangup-received', at: T0 }, T0)).toBeNull()
    expect(reduceCallSession(null, { kind: 'media-established', at: T0 }, T0)).toBeNull()
    expect(
      reduceCallSession(null, { kind: 'accept-sent', callId: 'c', granted: 'av', at: T0 }, T0),
    ).toBeNull()
    expect(reduceCallSession(null, { kind: 'call-failed', at: T0 }, T0)).toBeNull()
  })
  it('a malformed at (NaN / Infinity / missing) ignores the event', () => {
    expect(
      reduceCallSession(
        null,
        { kind: 'invite-placed', callId: 'c-1', peerId: 'p', media: 'audio', at: Number.NaN },
        T0,
      ),
    ).toBeNull()
    const session = activeSession()
    expect(
      reduceCallSession(session, { kind: 'hangup-received', at: Number.POSITIVE_INFINITY }, T0),
    ).toBe(session)
    expect(
      reduceCallSession(
        session,
        { kind: 'hangup-received', at: undefined } as unknown as CallEvent,
        T0,
      ),
    ).toBe(session)
  })
  it('a malformed now ignores the event', () => {
    expect(
      reduceCallSession(
        null,
        { kind: 'invite-placed', callId: 'c-1', peerId: 'p', media: 'audio', at: T0 },
        Number.NaN,
      ),
    ).toBeNull()
    const session = activeSession()
    expect(reduceCallSession(session, { kind: 'hangup-received', at: T0 + 1 }, Number.NaN)).toBe(
      session,
    )
  })
  it('malformed event fields drop the event whole', () => {
    expect(
      reduceCallSession(
        null,
        {
          kind: 'invite-placed',
          callId: 'c-1',
          peerId: 'p',
          media: 'video' as unknown as CallMedia,
          at: T0,
        },
        T0,
      ),
    ).toBeNull()
    expect(
      reduceCallSession(
        null,
        { kind: 'invite-received', callId: 'c-1', peerId: '', media: 'audio', at: T0 },
        T0,
      ),
    ).toBeNull()
    const ringingOut = ringOut()
    expect(
      reduceCallSession(
        ringingOut,
        {
          kind: 'accept-received',
          callId: 'call-1',
          granted: 'screen' as unknown as CallMedia,
          at: T0 + 1,
        },
        T0 + 1,
      ),
    ).toBe(ringingOut)
    expect(
      reduceCallSession(
        ringingOut,
        { kind: 'decline-received', reason: 'timeout' as unknown as 'declined', at: T0 + 1 },
        T0 + 1,
      ),
    ).toBe(ringingOut)
  })
})

// ---------------------------------------------------------------------------
// Inbound / place decisions + the cooldown latch
// ---------------------------------------------------------------------------

describe('decideInboundInvite', () => {
  const ended = endedSession('hung-up')
  const cases: {
    name: string
    session: CallSession | null
    cooldownUntil: number | null
    now: number
    expected: InboundInviteDecision
  }[] = [
    {
      name: 'no session, no cooldown → card',
      session: null,
      cooldownUntil: null,
      now: T0,
      expected: { action: 'card' },
    },
    {
      name: 'ringing-in session → busy',
      session: ringIn(),
      cooldownUntil: null,
      now: T0 + 5000,
      expected: { action: 'busy' },
    },
    {
      name: 'connecting session → busy',
      session: connectOut(),
      cooldownUntil: null,
      now: T0 + 5000,
      expected: { action: 'busy' },
    },
    {
      name: 'active session → busy',
      session: activeSession(),
      cooldownUntil: null,
      now: T0 + 5000,
      expected: { action: 'busy' },
    },
    {
      name: 'ringing-out with this peer is NOT a busy state for an inbound invite → card (glare is the card)',
      session: ringOut(),
      cooldownUntil: null,
      now: T0 + 5000,
      expected: { action: 'card' },
    },
    {
      name: 'ended session with the peer → card (replaceable)',
      session: ended,
      cooldownUntil: null,
      now: T0 + 9000,
      expected: { action: 'card' },
    },
    {
      name: 'live cooldown → drop',
      session: null,
      cooldownUntil: T0 + 60_000,
      now: T0 + 59_999,
      expected: { action: 'drop' },
    },
    {
      name: 'cooldown exactly reached → card',
      session: null,
      cooldownUntil: T0 + 60_000,
      now: T0 + 60_000,
      expected: { action: 'card' },
    },
    {
      name: 'expired cooldown → card',
      session: null,
      cooldownUntil: T0 + 1000,
      now: T0 + 2000,
      expected: { action: 'card' },
    },
    {
      name: 'a live call outranks the cooldown → busy (never drop a real call into silence)',
      session: activeSession(),
      cooldownUntil: T0 + 60_000,
      now: T0 + 1000,
      expected: { action: 'busy' },
    },
    {
      name: 'an ended session still rides the cooldown → drop',
      session: ended,
      cooldownUntil: T0 + 60_000,
      now: T0 + 1000,
      expected: { action: 'drop' },
    },
  ]
  it.each(cases)('$name', ({ session, cooldownUntil, now, expected }) => {
    expect(decideInboundInvite({ session, peerCooldownUntil: cooldownUntil, now })).toEqual(
      expected,
    )
  })
})

describe('decidePlaceCall', () => {
  const ended = endedSession('hung-up')
  const cases: {
    name: string
    session: CallSession | null
    cooldownUntil: number | null
    now: number
    expected: PlaceCallDecision
  }[] = [
    {
      name: 'no session, no cooldown → place',
      session: null,
      cooldownUntil: null,
      now: T0,
      expected: { action: 'place' },
    },
    {
      name: 'ended session with the peer → place (replaceable)',
      session: ended,
      cooldownUntil: null,
      now: T0 + 9000,
      expected: { action: 'place' },
    },
    {
      name: 'ringing-out → already-ringing',
      session: ringOut(),
      cooldownUntil: null,
      now: T0 + 1000,
      expected: { action: 'block', reason: 'already-ringing' },
    },
    {
      name: 'ringing-in → already-ringing',
      session: ringIn(),
      cooldownUntil: null,
      now: T0 + 1000,
      expected: { action: 'block', reason: 'already-ringing' },
    },
    {
      name: 'connecting → already-active',
      session: connectOut(),
      cooldownUntil: null,
      now: T0 + 1000,
      expected: { action: 'block', reason: 'already-active' },
    },
    {
      name: 'active → already-active',
      session: activeSession(),
      cooldownUntil: null,
      now: T0 + 1000,
      expected: { action: 'block', reason: 'already-active' },
    },
    {
      name: 'live cooldown blocks a fresh call',
      session: null,
      cooldownUntil: T0 + 60_000,
      now: T0 + 1000,
      expected: { action: 'block', reason: 'cooldown' },
    },
    {
      name: 'the cooldown latch still blocks an otherwise-replaceable ended session',
      session: ended,
      cooldownUntil: T0 + 60_000,
      now: T0 + 1000,
      expected: { action: 'block', reason: 'cooldown' },
    },
    {
      name: 'expired cooldown → place',
      session: null,
      cooldownUntil: T0 + 1000,
      now: T0 + 1001,
      expected: { action: 'place' },
    },
    {
      name: 'cooldown exactly reached → place',
      session: null,
      cooldownUntil: T0 + 1000,
      now: T0 + 1000,
      expected: { action: 'place' },
    },
    {
      name: 'a live session state outranks the cooldown latch',
      session: activeSession(),
      cooldownUntil: T0 + 60_000,
      now: T0 + 1000,
      expected: { action: 'block', reason: 'already-active' },
    },
  ]
  it.each(cases)('$name', ({ session, cooldownUntil, now, expected }) => {
    expect(decidePlaceCall({ session, peerCooldownUntil: cooldownUntil, now })).toEqual(expected)
  })
})

describe('noteDecline (the per-peer cooldown latch)', () => {
  it('arms DECLINE_COOLDOWN_MS from the decline', () => {
    expect(noteDecline(null, T0)).toBe(T0 + DECLINE_COOLDOWN_MS)
  })
  it('re-arms from the newest decline (the old latch is not extended)', () => {
    expect(noteDecline(T0 + 10_000, T0 + 5000)).toBe(T0 + 5000 + DECLINE_COOLDOWN_MS)
  })
})

// ---------------------------------------------------------------------------
// parseCallStatsReport — the plain-record parser
// ---------------------------------------------------------------------------

describe('parseCallStatsReport (issue #320: parsed plain-record call stats)', () => {
  const previous: CallStatsSample = { inPacketsLostTotal: 10, inPacketsReceivedTotal: 1000 }

  it('parses the full evidence: pair RTT, fractionLost, counter deltas and totals', () => {
    const sample = parseCallStatsReport(
      withEntries(pairReport(), {
        ri: { type: 'remote-inbound-rtp', fractionLost: 0.02, roundTripTime: 0.3 },
        inA: {
          type: 'inbound-rtp',
          packetsLost: 12,
          packetsReceived: 1100,
          framesDropped: 5,
          framesDecoded: 900,
        },
      }),
      previous,
    )
    expect(sample).toEqual({
      rttSeconds: 0.04,
      outFractionLost: 0.02,
      inPacketsLostDelta: 2,
      inPacketsReceivedDelta: 100,
      // frames have no previous totals: fresh basis, totals only
      inFramesDroppedTotal: 5,
      inFramesDecodedTotal: 900,
      inPacketsLostTotal: 12,
      inPacketsReceivedTotal: 1100,
    })
  })
  it('without a previous sample: fresh totals, no deltas, no reset', () => {
    const sample = parseCallStatsReport(
      withEntries(pairReport(), {
        inA: { type: 'inbound-rtp', packetsLost: 12, packetsReceived: 1100 },
      }),
    )
    expect(sample).toEqual({
      rttSeconds: 0.04,
      inPacketsLostTotal: 12,
      inPacketsReceivedTotal: 1100,
    })
  })
  it('sums counters over several inbound-rtp entries (audio + video flows)', () => {
    const sample = parseCallStatsReport(
      withEntries(pairReport(), {
        inAudio: { type: 'inbound-rtp', packetsLost: 1, packetsReceived: 300 },
        inVideo: {
          type: 'inbound-rtp',
          packetsLost: 2,
          packetsReceived: 700,
          framesDecoded: 600,
          framesDropped: 4,
        },
      }),
      {
        inPacketsLostTotal: 0,
        inPacketsReceivedTotal: 900,
        inFramesDecodedTotal: 500,
        inFramesDroppedTotal: 0,
      },
    )
    expect(sample?.inPacketsLostDelta).toBe(3)
    expect(sample?.inPacketsReceivedDelta).toBe(100)
    expect(sample?.inFramesDecodedDelta).toBe(100)
    expect(sample?.inFramesDroppedDelta).toBe(4)
  })
  it('a counter going backwards is a fresh basis: reset exposed, that delta absent, other deltas kept', () => {
    const sample = parseCallStatsReport(
      withEntries(pairReport(), {
        inA: { type: 'inbound-rtp', packetsLost: 3, packetsReceived: 50 },
      }),
      { inPacketsLostTotal: 100, inPacketsReceivedTotal: 40 },
    )
    expect(sample?.reset).toBe(true)
    expect(sample?.inPacketsLostDelta).toBeUndefined()
    expect(sample?.inPacketsLostTotal).toBe(3)
    expect(sample?.inPacketsReceivedDelta).toBe(10)
    expect(sample?.inPacketsReceivedTotal).toBe(50)
  })
  it('a malformed previous behaves as none (no deltas, no manufactured reset)', () => {
    for (const garbage of [null, undefined, 'x', 42, { inPacketsLostTotal: 'many' }]) {
      const sample = parseCallStatsReport(
        withEntries(pairReport(), {
          inA: { type: 'inbound-rtp', packetsLost: 3, packetsReceived: 50 },
        }),
        garbage as CallStatsSample | null | undefined,
      )
      expect(sample).toEqual({
        rttSeconds: 0.04,
        inPacketsLostTotal: 3,
        inPacketsReceivedTotal: 50,
      })
    }
  })
  it('malformed counter values in an entry are skipped; entries are omitted when nothing valid remains', () => {
    const sample = parseCallStatsReport(
      withEntries(pairReport(), {
        inA: { type: 'inbound-rtp', packetsLost: -5, packetsReceived: 100 },
        inB: { type: 'inbound-rtp', packetsLost: 2, packetsReceived: 'many' },
      }),
      { inPacketsLostTotal: 0, inPacketsReceivedTotal: 50 },
    )
    expect(sample?.inPacketsLostDelta).toBe(2)
    expect(sample?.inPacketsLostTotal).toBe(2)
    expect(sample?.inPacketsReceivedTotal).toBe(100)
    expect(sample?.inPacketsReceivedDelta).toBe(50)
    expect(sample?.inFramesDecodedTotal).toBeUndefined()
  })
  it('RTT falls back to remote-inbound roundTripTime when no pair is determinable', () => {
    const sample = parseCallStatsReport({
      ri: { type: 'remote-inbound-rtp', fractionLost: 0.01, roundTripTime: 0.42 },
    })
    expect(sample).toEqual({ rttSeconds: 0.42, outFractionLost: 0.01 })
  })
  it('an invalid pair RTT (negative) falls back to the remote-inbound RTT', () => {
    const sample = parseCallStatsReport(
      withEntries(pairReport({ currentRoundTripTime: -0.1 }), {
        ri: { type: 'remote-inbound-rtp', fractionLost: 0.01, roundTripTime: 0.3 },
      }),
    )
    expect(sample?.rttSeconds).toBe(0.3)
  })
  it('no RTT anywhere: the sample still carries what IS determinable', () => {
    const sample = parseCallStatsReport(
      withEntries(
        pairReport({ currentRoundTripTime: undefined, selected: undefined, state: 'new' }),
        {
          ri: { type: 'remote-inbound-rtp', fractionLost: 0.01 },
          inA: { type: 'inbound-rtp', packetsReceived: 100 },
        },
      ),
    )
    expect(sample).toEqual({ outFractionLost: 0.01, inPacketsReceivedTotal: 100 })
  })
  it('several remote-inbound entries: fractionLost is the max only when ALL are valid', () => {
    const good = withEntries(pairReport(), {
      riA: { type: 'remote-inbound-rtp', fractionLost: 0.02, roundTripTime: 0.1 },
      riB: { type: 'remote-inbound-rtp', fractionLost: 0.04, roundTripTime: 0.2 },
    })
    expect(parseCallStatsReport(good)?.outFractionLost).toBe(0.04)
    const poisoned = withEntries(pairReport(), {
      riA: { type: 'remote-inbound-rtp', fractionLost: 0.02, roundTripTime: 0.1 },
      riB: { type: 'remote-inbound-rtp', fractionLost: 1.5, roundTripTime: 0.2 },
    })
    expect(parseCallStatsReport(poisoned)?.outFractionLost).toBeUndefined()
    const missing = withEntries(pairReport(), {
      riA: { type: 'remote-inbound-rtp', fractionLost: 0.02, roundTripTime: 0.1 },
      riB: { type: 'remote-inbound-rtp', roundTripTime: 0.2 },
    })
    expect(parseCallStatsReport(missing)?.outFractionLost).toBeUndefined()
  })
  it.each([
    { name: 'above 1', fractionLost: 1.5 },
    { name: 'negative', fractionLost: -0.1 },
    { name: 'NaN', fractionLost: Number.NaN },
    { name: 'non-number', fractionLost: '2%' },
  ])('fractionLost $name drops the field', ({ fractionLost }) => {
    const sample = parseCallStatsReport(
      withEntries(pairReport(), { ri: { type: 'remote-inbound-rtp', fractionLost } }),
    )
    expect(sample?.outFractionLost).toBeUndefined()
  })
  it('fractionLost boundaries 0 and 1 are valid', () => {
    expect(
      parseCallStatsReport(
        withEntries(pairReport(), { ri: { type: 'remote-inbound-rtp', fractionLost: 0 } }),
      )?.outFractionLost,
    ).toBe(0)
    expect(
      parseCallStatsReport(
        withEntries(pairReport(), { ri: { type: 'remote-inbound-rtp', fractionLost: 1 } }),
      )?.outFractionLost,
    ).toBe(1)
  })
  it('an empty or evidence-free report → undefined (omit rather than guess)', () => {
    expect(parseCallStatsReport({})).toBeUndefined()
    // A pair that neither selects nor falls back (failed, RTT-less) is no evidence.
    expect(
      parseCallStatsReport(
        pairReport({ selected: undefined, state: 'failed', currentRoundTripTime: undefined }),
      ),
    ).toBeUndefined()
    expect(
      parseCallStatsReport({
        'local-cand': { type: 'local-candidate', candidateType: 'host' },
        unrelated: { type: 'certificate', fingerprint: 'ab' },
      }),
    ).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// judgeCallSample — the thresholds, pinned
// ---------------------------------------------------------------------------

describe('judgeCallSample (thresholds pinned: loss > 0.05, rtt > 0.5, denominator ≥ 50)', () => {
  const cases: { name: string; sample: CallStatsSample | undefined; expected: SampleVerdict }[] = [
    { name: 'no sample → unknown', sample: undefined, expected: 'unknown' },
    {
      name: 'null sample → unknown',
      sample: null as unknown as CallStatsSample,
      expected: 'unknown',
    },
    { name: 'empty sample → unknown', sample: {}, expected: 'unknown' },
    { name: 'outFractionLost 0.06 → bad', sample: { outFractionLost: 0.06 }, expected: 'bad' },
    {
      name: 'outFractionLost exactly 0.05 → good (strict >)',
      sample: { outFractionLost: 0.05 },
      expected: 'good',
    },
    { name: 'outFractionLost 0.01 → good', sample: { outFractionLost: 0.01 }, expected: 'good' },
    { name: 'rtt 0.51 → bad', sample: { rttSeconds: 0.51 }, expected: 'bad' },
    { name: 'rtt exactly 0.5 → good (strict >)', sample: { rttSeconds: 0.5 }, expected: 'good' },
    { name: 'rtt 0.2 → good', sample: { rttSeconds: 0.2 }, expected: 'good' },
    {
      name: 'clean loss but strained rtt → bad (either crossing condemns)',
      sample: { rttSeconds: 0.6, outFractionLost: 0.01 },
      expected: 'bad',
    },
    {
      name: 'clean rtt but strained loss → bad',
      sample: { rttSeconds: 0.1, outFractionLost: 0.2 },
      expected: 'bad',
    },
    {
      name: 'both clean → good',
      sample: { rttSeconds: 0.1, outFractionLost: 0 },
      expected: 'good',
    },
    {
      name: 'derived inbound loss 6/100 > 0.05 → bad (counts as evidence too)',
      sample: { inPacketsLostDelta: 6, inPacketsReceivedDelta: 100 },
      expected: 'bad',
    },
    {
      name: 'derived inbound loss exactly 5/100 → not bad, but alone → unknown (one-way evidence)',
      sample: { inPacketsLostDelta: 5, inPacketsReceivedDelta: 100 },
      expected: 'unknown',
    },
    {
      name: 'derived inbound loss clean + rtt determinable → good',
      sample: { rttSeconds: 0.2, inPacketsLostDelta: 2, inPacketsReceivedDelta: 100 },
      expected: 'good',
    },
    {
      name: 'tiny denominator (49 packets) manufactures nothing → unknown',
      sample: { inPacketsLostDelta: 49, inPacketsReceivedDelta: 49 },
      expected: 'unknown',
    },
    {
      name: 'garbage fields are not evidence → unknown',
      sample: { rttSeconds: 'fast', outFractionLost: Number.NaN } as unknown as CallStatsSample,
      expected: 'unknown',
    },
  ]
  it.each(cases)('$name', ({ sample, expected }) => {
    expect(judgeCallSample(sample)).toBe(expected)
  })
})

// ---------------------------------------------------------------------------
// The quality ladder — hysteresis in both directions
// ---------------------------------------------------------------------------

/** Steps the ladder with good samples every 2 s from `from`, k times. */
function goods(state: CallLadderState, k: number, from: number): CallLadderState {
  let next = state
  for (let i = 1; i <= k; i++) next = stepCallLadder(next, 'good', from + i * 2000)
  return next
}

describe('initialLadderState', () => {
  it('opens at the starting tier with zero streaks and no clean run', () => {
    expect(initialLadderState('medium', T0)).toEqual({
      tier: 'medium',
      badStreak: 0,
      lastChangeAt: T0,
      lastGoodAt: null,
      parked: false,
    })
  })
  it('starting AT audio-only is a grant, not degradation — parked starts false', () => {
    expect(initialLadderState('audio-only', T0).parked).toBe(false)
  })
})

describe('stepCallLadder — dropping (bad streak, one tier at a time, audio-only floor)', () => {
  it('one bad sample never drops', () => {
    const next = stepCallLadder(initialLadderState('medium', T0), 'bad', T0 + 2000)
    expect(next.tier).toBe('medium')
    expect(next.badStreak).toBe(1)
  })
  it('the second consecutive bad drops exactly one tier and resets the streak', () => {
    const state = stepCallLadder(initialLadderState('medium', T0), 'bad', T0 + 2000)
    const next = stepCallLadder(state, 'bad', T0 + 4000)
    expect(next.tier).toBe('low')
    expect(next.badStreak).toBe(0)
    expect(next.lastChangeAt).toBe(T0 + 4000)
    expect(next.parked).toBe(false)
  })
  it('after a drop it takes two MORE bad samples to drop again (streak resets)', () => {
    let state = stepCallLadder(initialLadderState('high', T0), 'bad', T0 + 2000)
    state = stepCallLadder(state, 'bad', T0 + 4000) // high → medium
    expect(state.tier).toBe('medium')
    state = stepCallLadder(state, 'bad', T0 + 6000)
    expect(state.tier).toBe('medium') // one bad is not enough
    state = stepCallLadder(state, 'bad', T0 + 8000)
    expect(state.tier).toBe('low') // medium → low
  })
  it('never skips tiers on the way down', () => {
    let state = initialLadderState('high', T0)
    state = stepCallLadder(state, 'bad', T0 + 2000)
    state = stepCallLadder(state, 'bad', T0 + 4000)
    expect(state.tier).toBe('medium')
    state = stepCallLadder(state, 'bad', T0 + 6000)
    state = stepCallLadder(state, 'bad', T0 + 8000)
    expect(state.tier).toBe('low')
    state = stepCallLadder(state, 'bad', T0 + 10_000)
    state = stepCallLadder(state, 'bad', T0 + 12_000)
    expect(state.tier).toBe('audio-only')
    expect(state.parked).toBe(true)
  })
  it('audio-only is the floor: the streak keeps counting but never drops below, parked stays true', () => {
    let state = initialLadderState('audio-only', T0)
    state = stepCallLadder(state, 'bad', T0 + 2000)
    state = stepCallLadder(state, 'bad', T0 + 4000)
    state = stepCallLadder(state, 'bad', T0 + 6000)
    expect(state.tier).toBe('audio-only')
    expect(state.badStreak).toBe(3)
    expect(state.parked).toBe(false) // never DEGRADED to the floor — it started there
  })
  it('reaching audio-only through degradation parks the ladder', () => {
    let state = initialLadderState('low', T0)
    state = stepCallLadder(state, 'bad', T0 + 2000)
    state = stepCallLadder(state, 'bad', T0 + 4000)
    expect(state.tier).toBe('audio-only')
    expect(state.parked).toBe(true)
  })
  it('a good sample resets the bad streak (and breaks the clean run — it restarts)', () => {
    let state = stepCallLadder(initialLadderState('medium', T0), 'bad', T0 + 2000)
    state = stepCallLadder(state, 'good', T0 + 4000)
    expect(state.badStreak).toBe(0)
    expect(state.lastGoodAt).toBe(T0 + 4000)
    state = stepCallLadder(state, 'bad', T0 + 6000)
    state = stepCallLadder(state, 'bad', T0 + 8000)
    expect(state.tier).toBe('low') // two fresh bads after the reset
  })
})

describe('stepCallLadder — unknown (omit rather than guess)', () => {
  it('unknown changes nothing and preserves the bad streak', () => {
    const state = stepCallLadder(initialLadderState('medium', T0), 'bad', T0 + 2000)
    expect(stepCallLadder(state, 'unknown', T0 + 4000)).toBe(state)
  })
  it('the streak counts across unknowns: bad, unknown, bad → drop', () => {
    let state = stepCallLadder(initialLadderState('medium', T0), 'bad', T0 + 2000)
    state = stepCallLadder(state, 'unknown', T0 + 4000)
    state = stepCallLadder(state, 'bad', T0 + 6000)
    expect(state.tier).toBe('low')
  })
  it('unknown at an eligible rise moment blocks the rise; the next good rises', () => {
    let state = goods(initialLadderState('medium', T0), 5, T0) // clean run since T0+2s
    expect(state.tier).toBe('medium')
    state = stepCallLadder(state, 'unknown', T0 + 12_000)
    expect(state.tier).toBe('medium') // blocked: no positive evidence at the moment
    state = stepCallLadder(state, 'good', T0 + 14_000)
    expect(state.tier).toBe('high') // medium's one step up
  })
})

describe('stepCallLadder — rising (10 s of clean evidence, gradual)', () => {
  it('does not rise before 10 s of clean evidence', () => {
    const state = goods(initialLadderState('medium', T0), 4, T0) // +2..+8 s
    expect(state.tier).toBe('medium')
    const at10 = stepCallLadder(state, 'good', T0 + 10_000)
    expect(at10.tier).toBe('medium') // dwell ok (10 s) but the clean run is only 8 s old
  })
  it('rises exactly one tier after 10 s of clean evidence', () => {
    let state = goods(initialLadderState('low', T0), 5, T0) // through +10 s
    expect(state.tier).toBe('low')
    state = stepCallLadder(state, 'good', T0 + 12_000) // clean run 10 s old
    expect(state.tier).toBe('medium')
    expect(state.lastChangeAt).toBe(T0 + 12_000)
    expect(state.parked).toBe(false)
  })
  it('the dwell window blocks a rise right after a drop (both windows matter)', () => {
    let state = stepCallLadder(initialLadderState('medium', T0), 'bad', T0 + 2000)
    state = stepCallLadder(state, 'bad', T0 + 4000) // drop to low at +4 s
    state = goods(state, 5, T0 + 4000) // clean from +6 s through +14 s
    expect(state.tier).toBe('low') // clean run 8 s old AND only 10 s since the drop at +14
    state = stepCallLadder(state, 'good', T0 + 16_000)
    expect(state.tier).toBe('medium') // dwell 12 s, clean run 10 s
  })
  it('never skips tiers on the way up', () => {
    let state = initialLadderState('audio-only', T0)
    state = stepCallLadder(state, 'good', T0 + 11_000) // first good starts the run
    expect(state.tier).toBe('audio-only')
    state = stepCallLadder(state, 'good', T0 + 21_000)
    expect(state.tier).toBe('low') // one step
    state = stepCallLadder(state, 'good', T0 + 31_000)
    expect(state.tier).toBe('medium') // one more, 10 s later — recovery is gradual
  })
  it('recovery clears parked', () => {
    let state = initialLadderState('low', T0)
    state = stepCallLadder(state, 'bad', T0 + 2000)
    state = stepCallLadder(state, 'bad', T0 + 4000) // parked at audio-only
    expect(state.parked).toBe(true)
    state = stepCallLadder(state, 'good', T0 + 6000) // clean run starts
    state = stepCallLadder(state, 'good', T0 + 16_000) // dwell 12 s, run 10 s
    expect(state.tier).toBe('low')
    expect(state.parked).toBe(false)
  })
  it('a malformed now is ignored', () => {
    const state = initialLadderState('medium', T0)
    expect(stepCallLadder(state, 'good', Number.NaN)).toBe(state)
  })
})

describe('effectiveTier (the manual preference clamp)', () => {
  it.each([
    { pref: 'auto', ladder: 'low', expected: 'low' },
    { pref: 'auto', ladder: 'audio-only', expected: 'audio-only' },
    { pref: 'high', ladder: 'audio-only', expected: 'high' },
    { pref: 'audio-only', ladder: 'high', expected: 'audio-only' },
    { pref: 'low', ladder: 'medium', expected: 'low' },
    { pref: 'medium', ladder: 'low', expected: 'medium' },
  ] as const)('pref $pref over ladder $ladder → $expected', ({ pref, ladder, expected }) => {
    expect(effectiveTier(pref, ladder)).toBe(expected)
  })
  it('a pref outside the vocabulary falls back to the ladder (never guesses)', () => {
    expect(effectiveTier('ultra' as 'high', 'medium')).toBe('medium')
  })
})
