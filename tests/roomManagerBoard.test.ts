import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as manager from '../src/lib/p2p/roomManager'
import { useAppStore } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { DRAW_RATE_CAP, MAX_STROKES, type Stroke } from '../src/lib/p2p/board'
import {
  fakePeerJoins,
  installFakeTrystero,
  makeFakeRemotePeer,
  type FakeRemotePeer,
  type FakeTrysteroRoom,
} from './fakeTrystero'

/**
 * Issue #300 (spec §12.7) — the room board ENGINE (task 2), driven through
 * the fakeTrystero harness: the five actions' receive paths (mute gate
 * before any parsing, strict drop-whole validation, per-peer rolling caps),
 * the live upsert flow, the catch-up replay (`draw-req` → `draw-log`
 * batches, seen-set dedup), the author-scoped undo/clear over the wire
 * (R4), the engine-side board seams (`getBoardSnapshot`, `onBoardChange`,
 * `sendDrawOp`, `sendDrawUndo`, `sendDrawClear`, `requestBoardSync`) and the
 * memory-only lifecycle (teardown, panic, identity regeneration). The board
 * never touches the store (R1/R2/R5) — asserted explicitly.
 *
 * Real timers throughout (the reactions-suite pattern): the mute test waits
 * out the keys → fingerprint WebCrypto tail, which fake timers do not pump,
 * and every other case here is synchronous fake-transport traffic.
 */

let fake: ReturnType<typeof installFakeTrystero>
let A: FakeRemotePeer
let B: FakeRemotePeer

beforeEach(async () => {
  fake = installFakeTrystero()
  A = await makeFakeRemotePeer('peer-a')
  B = await makeFakeRemotePeer('peer-b')
})

afterEach(() => {
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
})

/** Lets the keys handler's async computeFingerprint tail settle. */
function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 60))
}

async function join(name = 'lobby'): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
  const connection = await manager.joinRoom(name)
  return { roomId: connection.roomId, room: fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom }
}

async function joinWithPeer(
  peer: FakeRemotePeer,
  name = 'lobby',
): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
  const joined = await join(name)
  await fakePeerJoins(joined.room, peer)
  return joined
}

/** A valid wire stroke with a fresh id (overridable field by field). */
function stroke(overrides: Partial<Stroke> = {}): Stroke {
  return {
    id: crypto.randomUUID(),
    seq: 1,
    tool: 'pen',
    color: 0,
    size: 4,
    pts: [0, 0, 100, 100],
    done: true,
    ...overrides,
  }
}

/** The stroke object for one `draw {stroke}` wire payload. */
function drawPayload(s: Stroke): { stroke: Stroke } {
  return { stroke: s }
}

describe('issue #300 — live upsert flow (two fake peers)', () => {
  it('applies progressive upserts replace-by-id in place, arrival-ordered per author', async () => {
    const { roomId, room } = await joinWithPeer(A)
    const id = 'stroke-live-1'

    // First upsert: a stroke in progress (not done yet).
    room.receive('draw', drawPayload(stroke({ id, pts: [0, 0, 50, 50], done: false })), A.id)
    // Second upsert ~120 ms later: the same id, more points, still not done.
    room.receive(
      'draw',
      drawPayload(stroke({ id, seq: 2, pts: [0, 0, 50, 50, 120, 80], done: false })),
      A.id,
    )
    let snapshot = manager.getBoardSnapshot(roomId)
    expect(snapshot).not.toBeNull()
    expect(snapshot?.strokes).toHaveLength(1)
    expect(snapshot?.strokes[0]?.pts).toEqual([0, 0, 50, 50, 120, 80])

    // The final upsert (pointer up): same slot, `done` flips true.
    room.receive(
      'draw',
      drawPayload(stroke({ id, seq: 3, pts: [0, 0, 50, 50, 120, 80, 200, 200], done: true })),
      A.id,
    )
    snapshot = manager.getBoardSnapshot(roomId)
    expect(snapshot?.strokes).toHaveLength(1)
    expect(snapshot?.strokes[0]?.done).toBe(true)
    expect(snapshot?.strokes[0]?.author).toBe(A.id)

    // A second peer draws its own stroke: appended AFTER the first — the
    // first stroke keeps its original arrival position.
    room.receive('draw', drawPayload(stroke({ id: 'stroke-live-2', color: 5 })), B.id)
    snapshot = manager.getBoardSnapshot(roomId)
    expect(snapshot?.strokes.map((s) => s.id)).toEqual([id, 'stroke-live-2'])
    expect(snapshot?.strokes[1]?.author).toBe(B.id)
  })

  it('an exact replay falls on the seen-set; a NEWER version of the id re-applies in place', async () => {
    const { roomId, room } = await joinWithPeer(A)
    const s = stroke({ id: 'stroke-dedup' })
    room.receive('draw', drawPayload(s), A.id)
    const before = manager.getBoardSnapshot(roomId)

    // Byte-identical replay (a live resend): falls harmlessly, same state.
    room.receive('draw', drawPayload(s), A.id)
    expect(manager.getBoardSnapshot(roomId)).toBe(before)

    // An accumulated-point upsert (different content, same id): replaces in
    // place — still one stroke, same position, first-arrival authorship.
    room.receive(
      'draw',
      drawPayload(stroke({ id: 'stroke-dedup', seq: 2, pts: [5, 5, 6, 6] })),
      B.id,
    )
    const after = manager.getBoardSnapshot(roomId)
    expect(after?.strokes).toHaveLength(1)
    expect(after?.strokes[0]?.pts).toEqual([5, 5, 6, 6])
    expect(after?.strokes[0]?.author).toBe(A.id)
  })

  it('the local user flows through the same reducer (sendDrawOp with the own peer id)', async () => {
    const { roomId, room } = await joinWithPeer(A)
    const s = stroke({ id: 'stroke-local' })

    expect(manager.sendDrawOp(roomId, { kind: 'draw', stroke: s })).toBe(true)

    const snapshot = manager.getBoardSnapshot(roomId)
    expect(snapshot?.strokes).toHaveLength(1)
    expect(snapshot?.strokes[0]?.author).toBe(manager.getSelfPeerId())
    // The wire send is the bare `{stroke}` payload, broadcast (no target).
    const send = room.lastSend('draw')
    expect(send.data).toEqual({ stroke: s })
    expect(send.options).toBeUndefined()
  })

  it('sendDrawOp refuses invalid strokes, unknown rooms and protocol-internal ops', async () => {
    const { roomId, room } = await joinWithPeer(A)

    expect(
      manager.sendDrawOp(roomId, {
        kind: 'draw',
        stroke: stroke({ pts: [0, 0, 1.5, 1] }), // float coordinate — invalid
      }),
    ).toBe(false)
    expect(manager.sendDrawOp(roomId, { kind: 'draw-req' })).toBe(false)
    expect(manager.sendDrawOp(roomId, { kind: 'draw-log', batch: [stroke()] })).toBe(false)
    expect(manager.sendDrawOp('nope', { kind: 'draw', stroke: stroke() })).toBe(false)
    expect(room.action('draw').sends).toHaveLength(0)
    expect(manager.getBoardSnapshot(roomId)).toBeNull()
  })
})

describe('issue #300 — onBoardChange (the subscribe seam)', () => {
  it('fires on every effective op (remote and local) and never on a no-op', async () => {
    const { roomId, room } = await joinWithPeer(A)
    const changes: string[] = []
    const unsubscribe = manager.onBoardChange(roomId, (state) => {
      changes.push(`remote:${state?.strokes.length ?? 0}`)
    })

    room.receive('draw', drawPayload(stroke({ id: 's-1' })), A.id)
    manager.sendDrawOp(roomId, { kind: 'draw', stroke: stroke({ id: 's-2' }) })
    // A replay (a no-op) does NOT fire.
    room.receive('draw', drawPayload(stroke({ id: 's-1' })), A.id)
    expect(changes).toEqual(['remote:1', 'remote:2'])

    // A forged undo (a no-op for this sender) does not fire either.
    room.receive('draw-undo', { ids: ['s-1'] }, B.id)
    expect(changes).toEqual(['remote:1', 'remote:2'])

    unsubscribe()
    room.receive('draw', drawPayload(stroke({ id: 's-3' })), A.id)
    expect(changes).toEqual(['remote:1', 'remote:2'])
    expect(manager.getBoardSnapshot(roomId)?.strokes.map((s) => s.id)).toEqual(['s-1', 's-2', 's-3'])
  })

  it('a virgin board stays null until the first effective op', async () => {
    const { roomId, room } = await joinWithPeer(A)
    expect(manager.getBoardSnapshot(roomId)).toBeNull()

    // A forged undo against a nonexistent board is a no-op — and does not
    // materialize an empty board.
    room.receive('draw-undo', { ids: ['ghost'] }, A.id)
    room.receive('draw-clear', {}, A.id)
    expect(manager.getBoardSnapshot(roomId)).toBeNull()
  })
})

describe('issue #300 — catch-up (draw-req → draw-log, the hist mold)', () => {
  it('requestBoardSync parks the ask while searching and flushes it on the first peer join', async () => {
    const { roomId, room } = await join('lobby')
    expect(manager.getRoomConnection(roomId)?.status).toBe('searching')

    expect(manager.requestBoardSync(roomId)).toBe(true)
    // No DataChannel yet: the ask is parked, nothing on the wire.
    expect(room.action('draw-req').sends).toHaveLength(0)

    room.peerJoin('peer-1')
    expect(room.lastSend('draw-req').data).toEqual({})
    expect(room.action('draw-req').sends).toHaveLength(1)
  })

  it('requestBoardSync rides a 1/min per-room politeness budget (the hist-ask mold)', async () => {
    const { roomId, room } = await joinWithPeer(A)

    expect(manager.requestBoardSync(roomId)).toBe(true)
    expect(manager.requestBoardSync(roomId)).toBe(false)
    expect(room.action('draw-req').sends).toHaveLength(1)

    // An unknown room refuses without consuming anything.
    expect(manager.requestBoardSync('nope')).toBe(false)
  })

  it('a peer holding strokes answers a draw-req with takeLogBatches (broadcast, oldest→newest)', async () => {
    const { roomId, room } = await joinWithPeer(A)

    // The local board accumulates 30 strokes (26 live + 4 via sendDrawOp).
    for (let i = 0; i < 26; i++) {
      room.receive('draw', drawPayload(stroke({ id: `s-${i}`, seq: i })), A.id)
    }
    for (let i = 26; i < 30; i++) {
      manager.sendDrawOp(roomId, { kind: 'draw', stroke: stroke({ id: `s-${i}`, seq: i }) })
    }

    room.receive('draw-req', {}, B.id)

    const sends = room.action('draw-log').sends
    expect(sends).toHaveLength(2) // 30 strokes → a 24 batch + a 6 batch
    const answered = sends.flatMap((send) => (send.data as { batch: Stroke[] }).batch)
    expect(answered.map((s) => s.id)).toEqual(
      Array.from({ length: 30 }, (_, i) => `s-${i}`), // oldest → newest
    )
    // Each send is the bare `{batch}` payload, broadcast (no target).
    expect(sends[0]?.options).toBeUndefined()
    expect((sends[0]?.data as { batch: Stroke[] }).batch).toHaveLength(24)
  })

  it('a peer holding no strokes answers nothing', async () => {
    const { room } = await joinWithPeer(A)
    room.receive('draw-req', {}, B.id)
    expect(room.action('draw-log').sends).toHaveLength(0)

    // A forged undo on the virgin board does not materialize a board either.
    room.receive('draw-undo', { ids: ['ghost'] }, A.id)
    room.receive('draw-req', {}, B.id)
    expect(room.action('draw-log').sends).toHaveLength(0)
  })

  it('incoming draw-log batches apply through the seen-set: a replayed batch falls', async () => {
    const { roomId, room } = await joinWithPeer(A)
    const batch = [stroke({ id: 'r-1' }), stroke({ id: 'r-2' })]

    room.receive('draw-log', { batch }, A.id)
    expect(manager.getBoardSnapshot(roomId)?.strokes.map((s) => s.id)).toEqual(['r-1', 'r-2'])

    // The same batch replayed (a late duplicate answer): falls whole.
    room.receive('draw-log', { batch }, A.id)
    expect(manager.getBoardSnapshot(roomId)?.strokes).toHaveLength(2)

    // A batch mixing live ids and replayed ids applies only the new ones.
    room.receive('draw-log', { batch: [batch[0], stroke({ id: 'r-3' })] }, A.id)
    expect(manager.getBoardSnapshot(roomId)?.strokes.map((s) => s.id)).toEqual(['r-1', 'r-2', 'r-3'])
  })

  it('answer strokes re-key to the ANSWERER (the §9.5 residual, documented)', async () => {
    const { roomId, room } = await joinWithPeer(A)
    // A strokes live (author peer-a), then B replays them as a draw-log
    // answer. The dedup makes the replay fall for the LIVE copy, but a
    // stroke known ONLY through an answer keys to the answerer.
    room.receive('draw-log', { batch: [stroke({ id: 'only-via-log' })] }, B.id)
    expect(manager.getBoardSnapshot(roomId)?.strokes[0]?.author).toBe(B.id)
  })
})

describe('issue #300 — rate caps (per peer, rolling minute)', () => {
  it('accepts DRAW_RATE_CAP draws per peer and drops the excess silently', async () => {
    const { roomId, room } = await joinWithPeer(A)

    for (let i = 0; i < DRAW_RATE_CAP; i++) {
      room.receive('draw', drawPayload(stroke({ id: `s-${i}`, seq: i })), A.id)
    }
    // 600 accepted, but the board holds only the newest MAX_STROKES.
    let snapshot = manager.getBoardSnapshot(roomId)
    expect(snapshot?.strokes).toHaveLength(MAX_STROKES)
    expect(snapshot?.strokes[0]?.id).toBe(`s-${DRAW_RATE_CAP - MAX_STROKES}`)

    // The 601st draw of the window: dropped at the rate cap — it never
    // reaches the reducer (no eviction, no state change).
    room.receive('draw', drawPayload(stroke({ id: 's-over', seq: 999 })), A.id)
    snapshot = manager.getBoardSnapshot(roomId)
    expect(snapshot?.strokes).toHaveLength(MAX_STROKES)
    expect(snapshot?.strokes.some((s) => s.id === 's-over')).toBe(false)
  })

  it('caps per peer without touching other peers', async () => {
    const { roomId, room } = await joinWithPeer(A)

    for (let i = 0; i < DRAW_RATE_CAP; i++) {
      room.receive('draw', drawPayload(stroke({ id: `s-${i}`, seq: i })), A.id)
    }
    // B has its own fresh budget.
    room.receive('draw', drawPayload(stroke({ id: 's-other' })), B.id)
    const snapshot = manager.getBoardSnapshot(roomId)
    expect(snapshot?.strokes).toHaveLength(MAX_STROKES)
    expect(snapshot?.strokes[MAX_STROKES - 1]?.id).toBe('s-other')
  })

  it('evicts the oldest at MAX_STROKES, silently (the FIFO memory plan)', async () => {
    const { roomId, room } = await joinWithPeer(A)
    for (let i = 0; i < MAX_STROKES; i++) {
      room.receive('draw', drawPayload(stroke({ id: `s-${i}`, seq: i })), A.id)
    }
    expect(manager.getBoardSnapshot(roomId)?.strokes).toHaveLength(MAX_STROKES)

    room.receive('draw', drawPayload(stroke({ id: 's-newest' })), B.id)
    const snapshot = manager.getBoardSnapshot(roomId)
    expect(snapshot?.strokes).toHaveLength(MAX_STROKES)
    expect(snapshot?.strokes[0]?.id).toBe('s-1') // s-0 evicted
    expect(snapshot?.strokes[MAX_STROKES - 1]?.id).toBe('s-newest')
  })
})

describe('issue #300 — author-scoped mutation over the wire (R4)', () => {
  it('a forged draw-undo of another peer’s stroke is a no-op; the author’s own undo works', async () => {
    const { roomId, room } = await joinWithPeer(A)
    room.receive('draw', drawPayload(stroke({ id: 'a-1' })), A.id)
    room.receive('draw', drawPayload(stroke({ id: 'b-1' })), B.id)

    // B tries to undo A's stroke: per-id author check — no-op.
    room.receive('draw-undo', { ids: ['a-1'] }, B.id)
    expect(manager.getBoardSnapshot(roomId)?.strokes.map((s) => s.id)).toEqual(['a-1', 'b-1'])

    // A mixed batch: B's own id goes, the forged one stays.
    room.receive('draw-undo', { ids: ['a-1', 'b-1'] }, B.id)
    expect(manager.getBoardSnapshot(roomId)?.strokes.map((s) => s.id)).toEqual(['a-1'])

    // The author's own undo lands.
    room.receive('draw-undo', { ids: ['a-1'] }, A.id)
    expect(manager.getBoardSnapshot(roomId)?.strokes).toHaveLength(0)
  })

  it('draw-clear removes only the sender’s own strokes', async () => {
    const { roomId, room } = await joinWithPeer(A)
    room.receive('draw', drawPayload(stroke({ id: 'a-1' })), A.id)
    room.receive('draw', drawPayload(stroke({ id: 'b-1' })), B.id)
    manager.sendDrawOp(roomId, { kind: 'draw', stroke: stroke({ id: 'self-1' }) })

    // B clears: only B's stroke vanishes.
    room.receive('draw-clear', {}, B.id)
    expect(manager.getBoardSnapshot(roomId)?.strokes.map((s) => s.id)).toEqual(['a-1', 'self-1'])

    // A clears: A's stroke goes, the local user's and nobody else's.
    room.receive('draw-clear', {}, A.id)
    expect(manager.getBoardSnapshot(roomId)?.strokes.map((s) => s.id)).toEqual(['self-1'])
  })

  it('sendDrawUndo and sendDrawClear apply locally (own author) and broadcast', async () => {
    const { roomId, room } = await joinWithPeer(A)
    manager.sendDrawOp(roomId, { kind: 'draw', stroke: stroke({ id: 'self-1' }) })
    manager.sendDrawOp(roomId, { kind: 'draw', stroke: stroke({ id: 'self-2' }) })
    room.receive('draw', drawPayload(stroke({ id: 'a-1' })), A.id)

    expect(manager.sendDrawUndo(roomId, ['self-1'])).toBe(true)
    expect(manager.getBoardSnapshot(roomId)?.strokes.map((s) => s.id)).toEqual(['self-2', 'a-1'])
    expect(room.lastSend('draw-undo').data).toEqual({ ids: ['self-1'] })

    expect(manager.sendDrawClear(roomId)).toBe(true)
    expect(manager.getBoardSnapshot(roomId)?.strokes.map((s) => s.id)).toEqual(['a-1'])
    expect(room.lastSend('draw-clear').data).toEqual({})

    // Guard rails: invalid ids and unknown rooms refuse without sending.
    const sendsBefore = room.action('draw-undo').sends.length
    expect(manager.sendDrawUndo(roomId, [])).toBe(false)
    expect(manager.sendDrawUndo(roomId, ['x'.repeat(65)])).toBe(false)
    expect(manager.sendDrawUndo('nope', ['self-2'])).toBe(false)
    expect(room.action('draw-undo').sends).toHaveLength(sendsBefore)
    expect(manager.sendDrawClear('nope')).toBe(false)
  })
})

describe('issue #300 — the mute gate drops before any parsing (issue #95 parity)', () => {
  it('a muted sender’s valid AND malformed board payloads both drop, on every action', async () => {
    const { roomId, room } = await joinWithPeer(A)
    await flushMicrotasks() // keys → fingerprint tail must settle first
    expect(useSettingsStore.getState().muteFingerprint(A.fingerprint, 'zorro')).toBe(true)

    const malformed = [null, 42, 'junk', [], { stroke: 42 }, { stroke: { id: '' } }]
    for (const payload of malformed) {
      expect(() => room.receive('draw', payload, A.id)).not.toThrow()
    }
    // A perfectly VALID stroke from the muted peer drops too — the gate is
    // pre-parse, the payload never reaches the validator.
    room.receive('draw', drawPayload(stroke({ id: 'muted-stroke' })), A.id)
    room.receive('draw-req', {}, A.id)
    room.receive('draw-log', { batch: [stroke({ id: 'muted-log' })] }, A.id)
    room.receive('draw-undo', { ids: ['x'] }, A.id)
    room.receive('draw-clear', {}, A.id)

    expect(manager.getBoardSnapshot(roomId)).toBeNull()
    // No catch-up answer went out to the muted asker either.
    expect(room.action('draw-log').sends).toHaveLength(0)
  })
})

describe('issue #300 — drop-whole validation (silent, §7.3)', () => {
  it('junk payloads on every action drop without throwing and without state', async () => {
    const { roomId, room } = await joinWithPeer(A)
    room.receive('draw', drawPayload(stroke({ id: 'good' })), A.id)
    const before = manager.getBoardSnapshot(roomId)

    const junk = [null, 42, 'junk', [], { stroke: null }, { stroke: 42 }]
    for (const payload of junk) {
      expect(() => room.receive('draw', payload, B.id)).not.toThrow()
    }
    expect(() => room.receive('draw-req', 42, B.id)).not.toThrow()
    expect(() => room.receive('draw-clear', 'nope', B.id)).not.toThrow()
    expect(() => room.receive('draw-undo', { ids: [] }, B.id)).not.toThrow()
    expect(() => room.receive('draw-undo', { ids: ['x'.repeat(65)] }, B.id)).not.toThrow()
    expect(() =>
      room.receive('draw-undo', { ids: [42] }, B.id),
    ).not.toThrow()

    expect(manager.getBoardSnapshot(roomId)).toBe(before)
  })

  it('one invalid member drops the WHOLE draw-log batch (never a partial accept)', async () => {
    const { roomId, room } = await joinWithPeer(A)
    const good = stroke({ id: 'good-1' })
    const bad = stroke({ id: 'bad-1', pts: [-1, -1] }) // negative coordinate

    room.receive('draw-log', { batch: [good, bad] }, A.id)

    expect(
      manager.getBoardSnapshot(roomId)?.strokes.some((s) => s.id === 'good-1') ?? false,
    ).toBe(false)
    expect(manager.getBoardSnapshot(roomId)).toBeNull()
    // The rate budget was never consumed by a dropped batch: an honest
    // batch right after still processes.
    room.receive('draw-log', { batch: [good] }, A.id)
    expect(manager.getBoardSnapshot(roomId)?.strokes.map((s) => s.id)).toEqual(['good-1'])
  })
})

describe('issue #300 — zero chat effects (R5) and lifecycle (R2)', () => {
  it('board traffic never touches the feed, receipts, unread or typing', async () => {
    const { roomId, room } = await joinWithPeer(A)
    const systemLines = useAppStore
      .getState()
      .rooms[roomId]?.messages.filter((m) => m.kind === 'system').length
    expect(useAppStore.getState().rooms[roomId]?.unread).toBe(0)

    room.receive('draw', drawPayload(stroke({ id: 's-1' })), A.id)
    room.receive('draw-undo', { ids: ['s-1'] }, A.id)
    room.receive('draw-clear', {}, A.id)
    room.receive('draw-req', {}, A.id)

    const state = useAppStore.getState()
    expect(state.rooms[roomId]?.messages.filter((m) => m.kind === 'user')).toHaveLength(0)
    expect(state.rooms[roomId]?.messages.filter((m) => m.kind === 'system')).toHaveLength(
      systemLines,
    )
    expect(state.rooms[roomId]?.unread).toBe(0)
    expect(state.rooms[roomId]?.typing).toEqual({})
    expect(room.action('receipt').sends).toHaveLength(0)
  })

  it('leaving the room clears its board (teardown)', async () => {
    const { roomId, room } = await joinWithPeer(A)
    room.receive('draw', drawPayload(stroke({ id: 's-1' })), A.id)
    expect(manager.getBoardSnapshot(roomId)).not.toBeNull()

    await manager.leaveRoom(roomId)
    expect(manager.getBoardSnapshot(roomId)).toBeNull()
  })

  it('the panic wipe clears every board (RF-08)', async () => {
    const { roomId, room } = await joinWithPeer(A)
    room.receive('draw', drawPayload(stroke({ id: 's-1' })), A.id)
    expect(manager.getBoardSnapshot(roomId)).not.toBeNull()

    manager.abortAllRooms()
    expect(manager.getBoardSnapshot(roomId)).toBeNull()
  })

  it('identity regeneration clears every board (RF-07)', async () => {
    await manager.ensureSessionIdentity('tester')
    const { roomId, room } = await joinWithPeer(A)
    room.receive('draw', drawPayload(stroke({ id: 's-1' })), A.id)
    expect(manager.getBoardSnapshot(roomId)).not.toBeNull()

    await manager.regenerateSessionIdentity()
    expect(manager.getBoardSnapshot(roomId)).toBeNull()
  })
})
