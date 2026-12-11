import { describe, expect, it } from 'vitest'
import {
  aggregateStats,
  emptyStatsCounters,
  formatByteCount,
  parseWireBytes,
  reduceStats,
  sessionUptimeMs,
  summarizeCounters,
  summarizeWireBytes,
  type RoomStatsFold,
  type StatsCounters,
  type StatsEvent,
  type WireBytesSample,
  type WireBytesSummary,
} from '../src/lib/p2p/statsHud'
import type { StatsLike, StatsReportLike } from '../src/lib/p2p/transportStats'

/**
 * Issue #321 task 1 (spec §12.9 skeleton) — the pure Stats-HUD module,
 * driven over table-driven literals: the event-driven counter fold (totals
 * + DM split, the control aggregate, file endings with application bytes),
 * the wire-byte parser's selection discipline (the transportStats mold —
 * same selected pair, malformed/ambiguous → omitted), the reconnect reset
 * rule (smaller counters → `reset: true`, never summed across), the
 * per-room / per-peer aggregation, the uptime derivation and the byte
 * formatting boundaries. No transport, no store, no DOM — the module under
 * test is pure by contract and the suite never leaves plain data.
 */

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** Folds events from the zero basis — the helper every counter row builds on. */
function fold(...events: StatsEvent[]): StatsCounters {
  return events.reduce((counters, event) => reduceStats(counters, event), emptyStatsCounters())
}

/** A candidate entry as the standard report emits it (local or remote leg). */
function candidate(kind: 'local-candidate' | 'remote-candidate', candidateType: string, extras: StatsLike = {}): StatsLike {
  return { type: kind, candidateType, address: '10.0.0.1', port: 50000, ...extras }
}

/**
 * A one-pair report: the selected pair carries the default 1000/2000 byte
 * totals unless `entry` overrides shape or bytes, and references resolvable
 * host candidates (the resolvability the selection discipline requires).
 */
function bytesReport(entry: StatsLike = {}): StatsReportLike {
  return {
    'pair-1': {
      type: 'candidate-pair',
      state: 'succeeded',
      selected: true,
      currentRoundTripTime: 0.04,
      bytesSent: 1000,
      bytesReceived: 2000,
      localCandidateId: 'local-cand',
      remoteCandidateId: 'remote-cand',
      ...entry,
    },
    'local-cand': candidate('local-candidate', 'host'),
    'remote-cand': candidate('remote-candidate', 'host'),
  }
}

/** A second succeeded pair sharing the fixture candidates (ambiguity maker). */
function extraPair(entry: StatsLike): StatsLike {
  return {
    type: 'candidate-pair',
    state: 'succeeded',
    currentRoundTripTime: 0.9,
    bytesSent: 90_000,
    bytesReceived: 90_000,
    localCandidateId: 'local-cand',
    remoteCandidateId: 'remote-cand',
    ...entry,
  }
}

// ---------------------------------------------------------------------------
// reduceStats — the event-driven counter fold (totals + DM split, files)
// ---------------------------------------------------------------------------

const counterCases: { name: string; events: StatsEvent[]; expected: Partial<StatsCounters> }[] = [
  {
    name: 'room message-in → the total only',
    events: [{ kind: 'message-in', dm: false }],
    expected: { messagesIn: 1, dmMessagesIn: 0 },
  },
  {
    name: 'room message-out → the total only',
    events: [{ kind: 'message-out', dm: false }],
    expected: { messagesOut: 1, dmMessagesOut: 0 },
  },
  {
    name: 'DM message-in → total AND dm split (the split is a subset)',
    events: [{ kind: 'message-in', dm: true }],
    expected: { messagesIn: 1, dmMessagesIn: 1 },
  },
  {
    name: 'DM message-out → total AND dm split',
    events: [{ kind: 'message-out', dm: true }],
    expected: { messagesOut: 1, dmMessagesOut: 1 },
  },
  {
    name: 'mixed room+DM traffic keeps the split a subset of the totals',
    events: [
      { kind: 'message-in', dm: false },
      { kind: 'message-in', dm: true },
      { kind: 'message-in', dm: true },
      { kind: 'message-out', dm: false },
      { kind: 'message-out', dm: true },
    ],
    expected: { messagesIn: 3, dmMessagesIn: 2, messagesOut: 2, dmMessagesOut: 1 },
  },
  {
    name: 'control traffic is its own aggregate row, never a message count',
    events: [{ kind: 'control-in' }, { kind: 'control-in' }, { kind: 'control-out' }],
    expected: { controlIn: 2, controlOut: 1, messagesIn: 0, messagesOut: 0 },
  },
  {
    name: 'completed send counts the file and its application bytes',
    events: [{ kind: 'file-sent', bytes: 2048 }],
    expected: { filesSent: 1, fileBytesSent: 2048, filesReceived: 0, fileBytesReceived: 0 },
  },
  {
    name: 'completed receive counts the file and its application bytes',
    events: [{ kind: 'file-received', bytes: 512 }],
    expected: { filesReceived: 1, fileBytesReceived: 512, filesSent: 0, fileBytesSent: 0 },
  },
  {
    name: 'several completed transfers accumulate count and bytes',
    events: [
      { kind: 'file-sent', bytes: 100 },
      { kind: 'file-sent', bytes: 50 },
      { kind: 'file-received', bytes: 9 },
    ],
    expected: { filesSent: 2, fileBytesSent: 150, filesReceived: 1, fileBytesReceived: 9 },
  },
  {
    name: 'abort counts as an ending, not a completion',
    events: [{ kind: 'file-aborted' }],
    expected: { filesAborted: 1, filesSent: 0, filesReceived: 0, filesFailed: 0 },
  },
  {
    name: 'failure counts as an ending, not a completion',
    events: [{ kind: 'file-failed' }],
    expected: { filesFailed: 1, filesSent: 0, filesReceived: 0, filesAborted: 0 },
  },
  // Issue #342 (task 3) — every call transition class lands exactly ONE
  // counter, the others staying at zero (the outcome buckets are mutually
  // exclusive per call end).
  {
    name: 'a placed call counts the placed counter only',
    events: [{ kind: 'call-placed' }],
    expected: {
      callsPlaced: 1,
      callsAnswered: 0,
      callsDeclined: 0,
      callsMissed: 0,
      callsFailed: 0,
      callsTalkMs: 0,
    },
  },
  {
    name: 'an answered call counts the answered counter only',
    events: [{ kind: 'call-answered' }],
    expected: {
      callsPlaced: 0,
      callsAnswered: 1,
      callsDeclined: 0,
      callsMissed: 0,
      callsFailed: 0,
      callsTalkMs: 0,
    },
  },
  {
    name: 'a declined call counts the declined counter only',
    events: [{ kind: 'call-declined' }],
    expected: {
      callsPlaced: 0,
      callsAnswered: 0,
      callsDeclined: 1,
      callsMissed: 0,
      callsFailed: 0,
      callsTalkMs: 0,
    },
  },
  {
    name: 'a missed call counts the missed counter only',
    events: [{ kind: 'call-missed' }],
    expected: {
      callsPlaced: 0,
      callsAnswered: 0,
      callsDeclined: 0,
      callsMissed: 1,
      callsFailed: 0,
      callsTalkMs: 0,
    },
  },
  {
    name: 'a failed call counts the failed counter only',
    events: [{ kind: 'call-failed' }],
    expected: {
      callsPlaced: 0,
      callsAnswered: 0,
      callsDeclined: 0,
      callsMissed: 0,
      callsFailed: 1,
      callsTalkMs: 0,
    },
  },
  {
    name: 'a completed call adds exactly its measured talk time (and no outcome counter)',
    events: [{ kind: 'call-ended', talkMs: 30_000 }],
    expected: {
      callsPlaced: 0,
      callsAnswered: 0,
      callsDeclined: 0,
      callsMissed: 0,
      callsFailed: 0,
      callsTalkMs: 30_000,
    },
  },
  {
    name: 'several completed calls sum their talk time',
    events: [
      { kind: 'call-ended', talkMs: 1_500 },
      { kind: 'call-ended', talkMs: 500 },
    ],
    expected: { callsTalkMs: 2_000 },
  },
  {
    name: 'a zero talk time renders as the fact it is (the field exists at 0)',
    events: [{ kind: 'call-ended', talkMs: 0 }],
    expected: { callsTalkMs: 0 },
  },
  {
    name: 'call counters and message counters fold side by side without mixing',
    events: [{ kind: 'call-placed' }, { kind: 'message-in', dm: false }, { kind: 'call-ended', talkMs: 10 }],
    expected: { messagesIn: 1, callsPlaced: 1, callsTalkMs: 10 },
  },
  {
    name: 'malformed dm flag drops the whole event (no count, no split)',
    events: [{ kind: 'message-in', dm: 'yes' } as unknown as StatsEvent],
    expected: { messagesIn: 0, dmMessagesIn: 0 },
  },
  {
    name: 'missing dm flag drops the whole event',
    events: [{ kind: 'message-out' } as unknown as StatsEvent],
    expected: { messagesOut: 0, dmMessagesOut: 0 },
  },
  {
    name: 'NaN bytes drop the completion whole (never a count without its bytes)',
    events: [{ kind: 'file-sent', bytes: Number.NaN } as unknown as StatsEvent],
    expected: { filesSent: 0, fileBytesSent: 0 },
  },
  {
    name: 'negative bytes drop the completion whole',
    events: [{ kind: 'file-received', bytes: -5 } as unknown as StatsEvent],
    expected: { filesReceived: 0, fileBytesReceived: 0 },
  },
  {
    name: 'fractional bytes drop the completion whole',
    events: [{ kind: 'file-sent', bytes: 1.5 } as unknown as StatsEvent],
    expected: { filesSent: 0, fileBytesSent: 0 },
  },
  {
    name: 'string bytes drop the completion whole',
    events: [{ kind: 'file-received', bytes: '512' } as unknown as StatsEvent],
    expected: { filesReceived: 0, fileBytesReceived: 0 },
  },
  {
    name: 'missing bytes drop the completion whole',
    events: [{ kind: 'file-sent' } as unknown as StatsEvent],
    expected: { filesSent: 0, fileBytesSent: 0 },
  },
  {
    name: 'NaN talk time drops the call-ended event whole (no time, no count)',
    events: [{ kind: 'call-ended', talkMs: Number.NaN } as unknown as StatsEvent],
    expected: { callsTalkMs: 0 },
  },
  {
    name: 'negative talk time drops the call-ended event whole',
    events: [{ kind: 'call-ended', talkMs: -5 } as unknown as StatsEvent],
    expected: { callsTalkMs: 0 },
  },
  {
    name: 'fractional talk time drops the call-ended event whole',
    events: [{ kind: 'call-ended', talkMs: 1.5 } as unknown as StatsEvent],
    expected: { callsTalkMs: 0 },
  },
  {
    name: 'string talk time drops the call-ended event whole',
    events: [{ kind: 'call-ended', talkMs: '100' } as unknown as StatsEvent],
    expected: { callsTalkMs: 0 },
  },
  {
    name: 'missing talk time drops the call-ended event whole',
    events: [{ kind: 'call-ended' } as unknown as StatsEvent],
    expected: { callsTalkMs: 0 },
  },
  {
    name: 'unknown kind drops whole (the §7.3 discipline — never a partial accept)',
    events: [{ kind: 'mystery' } as unknown as StatsEvent],
    expected: { messagesIn: 0, controlIn: 0, filesSent: 0 },
  },
  {
    name: 'null event drops whole',
    events: [null as unknown as StatsEvent],
    expected: { messagesIn: 0 },
  },
]

describe('reduceStats (issue #321 task 1: event-driven counter fold)', () => {
  it.each(counterCases)('$name', ({ events, expected }) => {
    expect(fold(...events)).toMatchObject(expected)
  })

  it('starts from honest zeros (a session with no events measured none)', () => {
    expect(emptyStatsCounters()).toEqual({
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
    })
  })

  it('is a pure fold — the input snapshot is never mutated', () => {
    const start = emptyStatsCounters()
    const next = reduceStats(start, { kind: 'message-in', dm: true })
    expect(next.messagesIn).toBe(1)
    expect(next.dmMessagesIn).toBe(1)
    expect(start.messagesIn).toBe(0)
    expect(start.dmMessagesIn).toBe(0)
    expect(next).not.toBe(start)
  })
})

// ---------------------------------------------------------------------------
// parseWireBytes — the wire-byte parser (transportStats selection discipline)
// ---------------------------------------------------------------------------

const wireCases: {
  name: string
  report: StatsReportLike
  previous?: WireBytesSample | null
  expected: WireBytesSample | undefined
}[] = [
  {
    name: 'selected host pair with clean counters → both totals, no reset flag',
    report: bytesReport(),
    expected: { bytesSent: 1000, bytesReceived: 2000 },
  },
  {
    name: 'first sample (no previous) → the basis, never a reset',
    report: bytesReport(),
    previous: undefined,
    expected: { bytesSent: 1000, bytesReceived: 2000 },
  },
  {
    name: 'relay selected pair → bytes read the same way (the path is irrelevant to bytes)',
    report: {
      ...bytesReport(),
      'local-cand': candidate('local-candidate', 'relay'),
    },
    previous: undefined,
    expected: { bytesSent: 1000, bytesReceived: 2000 },
  },
  {
    name: 'previous smaller → continuity, totals only',
    report: bytesReport(),
    previous: { bytesSent: 500, bytesReceived: 1500 },
    expected: { bytesSent: 1000, bytesReceived: 2000 },
  },
  {
    name: 'previous equal → continuity (a zero delta is not a reset)',
    report: bytesReport(),
    previous: { bytesSent: 1000, bytesReceived: 2000 },
    expected: { bytesSent: 1000, bytesReceived: 2000 },
  },
  {
    name: 'bytesSent went backwards (peer connection re-established) → reset flag on the FRESH basis, never prev+new',
    report: bytesReport(),
    previous: { bytesSent: 5000, bytesReceived: 2500 },
    expected: { bytesSent: 1000, bytesReceived: 2000, reset: true },
  },
  {
    name: 'bytesReceived went backwards → reset too (either counter suffices)',
    report: bytesReport(),
    previous: { bytesSent: 900, bytesReceived: 9000 },
    expected: { bytesSent: 1000, bytesReceived: 2000, reset: true },
  },
  {
    name: 'a previous post-reset basis compares normally (the flag itself is not sticky at parse level)',
    report: bytesReport(),
    previous: { bytesSent: 500, bytesReceived: 1000, reset: true },
    expected: { bytesSent: 1000, bytesReceived: 2000 },
  },
  {
    name: 'garbage previous totals are no baseline (cannot manufacture a reset)',
    report: bytesReport(),
    previous: { bytesSent: Number.NaN, bytesReceived: 5000 } as unknown as WireBytesSample,
    expected: { bytesSent: 1000, bytesReceived: 2000 },
  },
  {
    name: 'null previous → same as no previous',
    report: bytesReport(),
    previous: null,
    expected: { bytesSent: 1000, bytesReceived: 2000 },
  },
  {
    name: 'missing bytesSent → omitted (half a reading is not a reading)',
    report: bytesReport({ bytesSent: undefined }),
    expected: undefined,
  },
  {
    name: 'missing bytesReceived → omitted',
    report: bytesReport({ bytesReceived: undefined }),
    expected: undefined,
  },
  {
    name: 'string byte totals → omitted',
    report: bytesReport({ bytesSent: '1000' }),
    expected: undefined,
  },
  {
    name: 'negative byte totals → omitted',
    report: bytesReport({ bytesSent: -1 }),
    expected: undefined,
  },
  {
    name: 'fractional byte totals → omitted',
    report: bytesReport({ bytesReceived: 2.5 }),
    expected: undefined,
  },
  {
    name: 'NaN byte totals → omitted',
    report: bytesReport({ bytesSent: Number.NaN }),
    expected: undefined,
  },
  {
    name: 'Infinity byte totals → omitted',
    report: bytesReport({ bytesReceived: Number.POSITIVE_INFINITY }),
    expected: undefined,
  },
  {
    name: 'bytes on a NON-selected pair are never read: selected pair without bytes → omitted',
    report: {
      ...bytesReport({ bytesSent: undefined, bytesReceived: undefined }),
      'pair-2': extraPair({}),
    },
    expected: undefined,
  },
  {
    name: 'fallback: no selected pair, unique succeeded pair with RTT → its bytes',
    report: bytesReport({ selected: false }),
    expected: { bytesSent: 1000, bytesReceived: 2000 },
  },
  {
    name: 'ambiguous fallback: two succeeded pairs with RTT, none selected → omitted',
    report: {
      ...bytesReport({ selected: false }),
      'pair-2': extraPair({}),
    },
    expected: undefined,
  },
  {
    name: 'fallback needs RTT: unique succeeded pair without currentRoundTripTime → omitted',
    report: bytesReport({ selected: false, currentRoundTripTime: undefined }),
    expected: undefined,
  },
  {
    name: 'nominated is not a selection marker (the #295 discipline) → omitted',
    report: bytesReport({ selected: undefined, nominated: true, currentRoundTripTime: undefined }),
    expected: undefined,
  },
  {
    name: 'selected pair whose candidate ids do not resolve → omitted (bytes shown ⟺ the path is classifiable)',
    report: {
      'pair-1': {
        type: 'candidate-pair',
        state: 'succeeded',
        selected: true,
        bytesSent: 1000,
        bytesReceived: 2000,
        localCandidateId: 'ghost-local',
        remoteCandidateId: 'ghost-remote',
      },
    },
    expected: undefined,
  },
  {
    name: 'half-resolving candidates (one ghost leg) → omitted',
    report: {
      ...bytesReport({}),
      'remote-cand': { type: 'data-channel' },
    },
    expected: undefined,
  },
  {
    name: 'empty report → omitted',
    report: {},
    expected: undefined,
  },
]

describe('parseWireBytes (issue #321 task 1: selected-pair byte parser)', () => {
  it.each(wireCases)('$name', ({ report, previous, expected }) => {
    expect(parseWireBytes(report, previous)).toStrictEqual(expected)
  })
})

// ---------------------------------------------------------------------------
// summarizeWireBytes — the aggregate over per-peer readings
// ---------------------------------------------------------------------------

describe('summarizeWireBytes (issue #321: sum over peers, or omit)', () => {
  it.each<[Array<WireBytesSample | undefined | null>, WireBytesSummary | undefined]>([
    [[], undefined],
    [[undefined], undefined],
    [[null, undefined], undefined],
    [
      [{ bytesSent: 10, bytesReceived: 20 }],
      { bytesSent: 10, bytesReceived: 20, reset: false },
    ],
    [
      [{ bytesSent: 10, bytesReceived: 20 }, { bytesSent: 100, bytesReceived: 50 }],
      { bytesSent: 110, bytesReceived: 70, reset: false },
    ],
    [
      [{ bytesSent: 10, bytesReceived: 20, reset: true }],
      { bytesSent: 10, bytesReceived: 20, reset: true },
    ],
    [
      [undefined, { bytesSent: 5, bytesReceived: 5 }],
      { bytesSent: 5, bytesReceived: 5, reset: false },
    ],
    [[{ bytesSent: 'x', bytesReceived: 1 } as unknown as WireBytesSample], undefined],
  ])('%j → %j', (samples, expected) => {
    expect(summarizeWireBytes(samples)).toStrictEqual(expected)
  })
})

// ---------------------------------------------------------------------------
// summarizeCounters — the aggregate over per-room folds
// ---------------------------------------------------------------------------

describe('summarizeCounters (issue #321: sum over rooms)', () => {
  it('sums every field across the folds', () => {
    expect(
      summarizeCounters([
        fold({ kind: 'message-in', dm: true }, { kind: 'message-in', dm: true }),
        fold({ kind: 'message-in', dm: false }, { kind: 'message-out', dm: false }),
        fold({ kind: 'control-out' }, { kind: 'file-sent', bytes: 300 }, { kind: 'file-aborted' }),
        fold({ kind: 'file-received', bytes: 700 }, { kind: 'file-failed' }),
        fold(
          { kind: 'call-placed' },
          { kind: 'call-answered' },
          { kind: 'call-ended', talkMs: 4_000 },
        ),
        fold({ kind: 'call-declined' }, { kind: 'call-missed' }, { kind: 'call-ended', talkMs: 1_000 }),
      ]),
    ).toEqual({
      messagesIn: 3,
      messagesOut: 1,
      dmMessagesIn: 2,
      dmMessagesOut: 0,
      controlIn: 0,
      controlOut: 1,
      filesSent: 1,
      filesReceived: 1,
      fileBytesSent: 300,
      fileBytesReceived: 700,
      filesAborted: 1,
      filesFailed: 1,
      callsPlaced: 1,
      callsAnswered: 1,
      callsDeclined: 1,
      callsMissed: 1,
      callsFailed: 0,
      callsTalkMs: 5_000,
    })
  })

  it('an empty session sums to the honest zeros (facts, not guesses)', () => {
    expect(summarizeCounters([])).toEqual(emptyStatsCounters())
  })
})

// ---------------------------------------------------------------------------
// aggregateStats — the HUD snapshot (per-room rows, peer sums, uptime)
// ---------------------------------------------------------------------------

const ROOM_A: RoomStatsFold = {
  counters: fold({ kind: 'message-in', dm: false }, { kind: 'message-in', dm: true }, { kind: 'message-out', dm: false }),
  peers: { 'peer-1': { bytesSent: 100, bytesReceived: 200 } },
}

const ROOM_B: RoomStatsFold = {
  counters: fold({ kind: 'file-sent', bytes: 2048 }, { kind: 'control-in' }),
  peers: {
    'peer-2': { bytesSent: 50, bytesReceived: 80 },
    'peer-3': { bytesSent: 10, bytesReceived: 20, reset: true },
  },
}

describe('aggregateStats (issue #321 task 1: the snapshot the HUD will read)', () => {
  it('sums counters over rooms and wire bytes over every determinable peer', () => {
    const snapshot = aggregateStats(1000, 3000, { 'room-a': ROOM_A, 'room-b': ROOM_B })
    expect(snapshot.counters).toEqual({
      messagesIn: 2,
      messagesOut: 1,
      dmMessagesIn: 1,
      dmMessagesOut: 0,
      controlIn: 1,
      controlOut: 0,
      filesSent: 1,
      filesReceived: 0,
      fileBytesSent: 2048,
      fileBytesReceived: 0,
      filesAborted: 0,
      filesFailed: 0,
      callsPlaced: 0,
      callsAnswered: 0,
      callsDeclined: 0,
      callsMissed: 0,
      callsFailed: 0,
      callsTalkMs: 0,
    })
    expect(snapshot.rooms).toStrictEqual({
      'room-a': {
        counters: ROOM_A.counters,
        peers: ROOM_A.peers,
        wireBytes: { bytesSent: 100, bytesReceived: 200, reset: false },
      },
      'room-b': {
        counters: ROOM_B.counters,
        peers: ROOM_B.peers,
        wireBytes: { bytesSent: 60, bytesReceived: 100, reset: true },
      },
    })
    expect(snapshot.wireBytes).toStrictEqual({ bytesSent: 160, bytesReceived: 300, reset: true })
    expect(snapshot.startedAt).toBe(1000)
    expect(snapshot.uptimeMs).toBe(2000)
  })

  it('a room without determinable peers omits its wireBytes key (no zeros-that-lie)', () => {
    const snapshot = aggregateStats(0, 10, { 'room-a': { counters: fold(), peers: {} } })
    expect(snapshot.rooms['room-a'].counters).toEqual(emptyStatsCounters())
    expect('wireBytes' in snapshot.rooms['room-a']).toBe(false)
  })

  it('no determinable peer anywhere omits the aggregate wireBytes key too', () => {
    const snapshot = aggregateStats(0, 10, { 'room-a': { counters: fold(), peers: {} } })
    expect('wireBytes' in snapshot).toBe(false)
  })

  it('no rooms at all → honest zero counters and no wire rows', () => {
    const snapshot = aggregateStats(0, 10, {})
    expect(snapshot.counters).toEqual(emptyStatsCounters())
    expect(snapshot.rooms).toStrictEqual({})
    expect('wireBytes' in snapshot).toBe(false)
    expect(snapshot.uptimeMs).toBe(10)
  })

  it('an apparently backwards clock clamps the uptime to 0, never negative', () => {
    expect(aggregateStats(1000, 500, {}).uptimeMs).toBe(0)
  })

  it('garbage timestamps omit uptimeMs entirely (omit, never guess)', () => {
    expect('uptimeMs' in aggregateStats(Number.NaN, 10, {})).toBe(false)
    expect('uptimeMs' in aggregateStats(0, Number.POSITIVE_INFINITY, {})).toBe(false)
  })

  it('malformed fold entries are skipped whole, the good rooms still aggregate', () => {
    const rooms = {
      broken: null,
      alsoBroken: undefined,
      'room-a': ROOM_A,
    } as unknown as Record<string, RoomStatsFold>
    const snapshot = aggregateStats(0, 10, rooms)
    expect(Object.keys(snapshot.rooms)).toEqual(['room-a'])
    expect(snapshot.counters).toEqual(ROOM_A.counters)
    expect(snapshot.wireBytes).toStrictEqual({ bytesSent: 100, bytesReceived: 200, reset: false })
  })
})

// ---------------------------------------------------------------------------
// sessionUptimeMs — the uptime derivation (R3: omit rather than guess)
// ---------------------------------------------------------------------------

describe('sessionUptimeMs (issue #321 task 1: uptime derivation)', () => {
  it.each<[number, number, number | undefined]>([
    [1000, 3000, 2000],
    [1000, 1000, 0],
    [0, 0, 0],
    [3000, 1000, 0],
    [Number.NaN, 1000, undefined],
    [Number.POSITIVE_INFINITY, 1000, undefined],
    [1000, Number.NEGATIVE_INFINITY, undefined],
  ])('uptime(%j, %j) → %j', (startedAt, now, expected) => {
    expect(sessionUptimeMs(startedAt, now)).toBe(expected)
  })
})

// ---------------------------------------------------------------------------
// formatByteCount — the formatting glue over formatFileSize (#103/#119)
// ---------------------------------------------------------------------------

describe('formatByteCount (issue #321 task 1: byte display boundaries)', () => {
  it.each<[unknown, string | undefined]>([
    [0, '0 B'],
    [1, '1 B'],
    [1023, '1023 B'],
    [1024, '1.0 KB'],
    [1536, '1.5 KB'],
    [1024 * 1024 - 1, '1024.0 KB'],
    [1024 * 1024, '1.0 MB'],
    [5 * 1024 * 1024, '5.0 MB'],
    [-1, undefined],
    [1.5, undefined],
    [Number.NaN, undefined],
    [Number.POSITIVE_INFINITY, undefined],
    ['1000', undefined],
    [null, undefined],
    [undefined, undefined],
  ])('formatByteCount(%j) → %j', (bytes, expected) => {
    expect(formatByteCount(bytes)).toBe(expected)
  })
})
