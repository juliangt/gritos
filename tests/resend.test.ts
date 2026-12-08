import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as manager from '../src/lib/p2p/roomManager'
import { sendManualDm } from '../src/lib/p2p/manualDmManager'
import { useAppStore, type Room } from '../src/stores/useAppStore'
import { installFakeTrystero, type FakeTrysteroRoom } from './fakeTrystero'

/**
 * Issue #301 (task 3) — the bounded resend engine, ROOM-CHAT scope (public
 * rooms: the broadcast path needs no crypto, so fake timers can drive the
 * freshness/margin bounds directly). The DM flavors live in
 * roomManagerDm.test.ts, the signal-swarm parity in
 * signalChannelManager.test.ts, the watcher-latch wiring in
 * netRecovery.test.ts. This suite pins:
 *
 *  - unacked tracking on send, receipt-driven removal (R5 — no new wire
 *    action, the receipt IS the ACK);
 *  - the peer-join trigger (a): verbatim re-broadcast (R4 — same envelope
 *    OBJECT, so same id), ≤ 3 attempts then silent drop, burst cap 20;
 *  - the freshness bound with the 15 s safety margin, author-side against
 *    the envelope's own ts; the TTL bound at the envelope's own shorter life;
 *  - the duplicate-delivery proof: a resent id never produces a second row
 *    on a receiver (dedup asserted — R4);
 *  - the netRecovering latch clearing on `online` (trigger (b)): one more
 *    shot for the survivors, once per latch clear;
 *  - teardown/panic/identity-regeneration clear the maps (R7);
 *  - the manual DM path stays terminal and feeds nothing into the engine
 *    (R6 — unchanged by construction, asserted at the boundary).
 */

let fake: ReturnType<typeof installFakeTrystero>

/** The current navigator seam double (only the trigger-(b) tests need it). */
let nav: {
  visible: boolean
  fire(type: 'online' | 'offline' | 'visibilitychange'): void
} | null = null

function installFakeNavigator(): void {
  const listeners = new Map<string, Set<() => void>>()
  const seam = {
    visible: true,
    addListener(type: 'online' | 'offline' | 'visibilitychange', handler: () => void): void {
      const set = listeners.get(type) ?? new Set()
      set.add(handler)
      listeners.set(type, set)
    },
    removeListener(type: 'online' | 'offline' | 'visibilitychange', handler: () => void): void {
      listeners.get(type)?.delete(handler)
    },
    isDocumentVisible(): boolean {
      return seam.visible
    },
    fire(type: 'online' | 'offline' | 'visibilitychange'): void {
      for (const handler of [...(listeners.get(type) ?? [])]) handler()
    },
  }
  manager.setNetWatchNavigator(seam)
  nav = seam
}

/** Healthy relay pool: the `online` re-judge reads sockets, not latches. */
const healthySockets = () => ({ 'wss://tracker.example': { readyState: 1 } })

beforeEach(() => {
  vi.useFakeTimers()
  fake = installFakeTrystero()
})

afterEach(() => {
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  manager.setRelaySocketsProvider(null)
  nav = null
  vi.useRealTimers()
})

async function join(name: string) {
  const connection = await manager.joinRoom(name)
  return { connection, room: fake.rooms[fake.rooms.length - 1], roomId: connection.roomId }
}

function storedRoom(roomId: string): Room {
  const room = useAppStore.getState().rooms[roomId]
  if (room === undefined) throw new Error(`room ${roomId} not in store`)
  return room
}

/** Every `chat` broadcast the fake room recorded, in wire order. */
function chatSends(room: FakeTrysteroRoom): { data: unknown }[] {
  return room.action('chat').sends
}

function unacked(): { chats: number; dms: number } {
  return manager.unackedCountsForTests()
}

// ---------------------------------------------------------------------------
// Unacked tracking (R5: the receipt is the ACK)
// ---------------------------------------------------------------------------

describe('unacked tracking on send and receipt removal', () => {
  it('a sent chat enters unacked; the covering receipt removes it and flips the row to ✓✓', async () => {
    const { room, roomId } = await join('lobby')
    room.peerJoin('peer-1')

    const envelope = manager.sendChat(roomId, 'hola')
    expect(envelope).not.toBeNull()
    expect(chatSends(room)).toHaveLength(1)
    expect(unacked().chats).toBe(1)
    expect(storedRoom(roomId).messages[0]).toMatchObject({ id: envelope?.id, status: 'sent' })

    // The same receive pass that flips ✓✓ drops the entry (R5).
    room.receive('receipt', { ids: [envelope?.id] }, 'peer-1')
    expect(unacked().chats).toBe(0)
    expect(storedRoom(roomId).messages[0]?.status).toBe('delivered')

    // And a receipted message never resends: the peer join finds nothing.
    room.peerLeave('peer-1')
    room.peerJoin('peer-1')
    expect(chatSends(room)).toHaveLength(1)
  })

  it('isAction rows never resend — neither on direct dispatch nor via a pendingChats flush', async () => {
    const { room, roomId } = await join('lobby')
    room.peerJoin('peer-1')

    manager.sendChat(roomId, 'se retira', undefined, { isAction: true })
    expect(chatSends(room)).toHaveLength(1)
    expect(unacked().chats).toBe(0)

    // Parked while searching, flushed by the join: still not tracked (the
    // wire form is plain text — a replay would render the prose twice).
    room.peerLeave('peer-1')
    manager.sendChat(roomId, 'vuelve', undefined, { isAction: true })
    room.peerJoin('peer-1')
    expect(chatSends(room)).toHaveLength(2) // the flush dispatched it…
    expect(unacked().chats).toBe(0) // …but nothing is tracked for resends
  })
})

// ---------------------------------------------------------------------------
// Peer-join trigger (a) — verbatim, bounded
// ---------------------------------------------------------------------------

describe('peer-join trigger (a)', () => {
  it('resends the unacked chats VERBATIM, ≤ 3 wire attempts, then drops silently', async () => {
    const { room, roomId } = await join('lobby')
    room.peerJoin('peer-1')

    const envelope = manager.sendChat(roomId, 'hola')
    expect(chatSends(room)).toHaveLength(1) // attempt 1: the initial send

    // The joiner that left never saw it: each rejoin re-broadcasts the SAME
    // envelope object (same id — dedup makes it safe, R4).
    room.peerLeave('peer-1')
    room.peerJoin('peer-1')
    expect(chatSends(room)).toHaveLength(2)
    expect(chatSends(room)[1]?.data).toBe(envelope)

    room.peerLeave('peer-1')
    room.peerJoin('peer-1')
    expect(chatSends(room)).toHaveLength(3) // attempt 3

    // Exhausted: dropped from unacked silently, no further resends, the row
    // keeps its honest ✓ 'sent' (no new UI states).
    room.peerLeave('peer-1')
    room.peerJoin('peer-1')
    room.peerLeave('peer-1')
    room.peerJoin('peer-1')
    expect(chatSends(room)).toHaveLength(3)
    expect(unacked().chats).toBe(0)
    expect(storedRoom(roomId).messages[0]?.status).toBe('sent')
  })

  it('a rejoin with more than 20 unacked resends at most 20 (the #102 hist batch scale)', async () => {
    const { room, roomId } = await join('lobby')
    room.peerJoin('peer-1')

    for (let i = 0; i < 25; i += 1) manager.sendChat(roomId, `m${i}`)
    expect(chatSends(room)).toHaveLength(25)
    expect(unacked().chats).toBe(25)

    room.peerLeave('peer-1')
    room.peerJoin('peer-1')
    // Oldest-first, capped: m0…m19 went out again, m20…m24 wait for the
    // next trigger. The resent 20 stay unacked (no receipt has covered
    // them yet) — the cap bounds the BURST, not the tracking.
    expect(chatSends(room)).toHaveLength(45)
    expect(chatSends(room)[25]?.data).toMatchObject({ body: 'm0' })
    expect(chatSends(room)[44]?.data).toMatchObject({ body: 'm19' })
    expect(unacked().chats).toBe(25)

    // The five over the cap wait: the next trigger still spends its budget
    // oldest-first on m0…m19 (their second resend, attempt 3). The cap
    // bounds every trigger; the receipts that follow real resends drain the
    // head so the tail progresses.
    room.peerLeave('peer-1')
    room.peerJoin('peer-1')
    expect(chatSends(room)).toHaveLength(65)
    expect(chatSends(room)[45]?.data).toMatchObject({ body: 'm0' })

    // Third trigger: the exhausted head is swept silently, and m20…m24
    // finally take their (first) resend within the fresh budget.
    room.peerLeave('peer-1')
    room.peerJoin('peer-1')
    expect(chatSends(room)).toHaveLength(70)
    expect(chatSends(room)[65]?.data).toMatchObject({ body: 'm20' })
    expect(chatSends(room)[69]?.data).toMatchObject({ body: 'm24' })
    expect(unacked().chats).toBe(5)
  })
})

// ---------------------------------------------------------------------------
// Freshness + TTL bounds (author-side, with the 15 s safety margin)
// ---------------------------------------------------------------------------

describe('freshness and ttl bounds', () => {
  it('an envelope inside the window resends; past the 15 s safety margin it never does', async () => {
    const { room, roomId } = await join('lobby')
    room.peerJoin('peer-1')

    const envelope = manager.sendChat(roomId, 'hola')
    // The author-side wall: ts + 300 s (issue #19) − 15 s margin. One
    // millisecond before it the resend still fires — the margin is what
    // stops the shot, not the wall itself.
    vi.advanceTimersByTime(300_000 - 15_000 - 1)
    room.peerLeave('peer-1')
    room.peerJoin('peer-1')
    expect(chatSends(room)).toHaveLength(2)
    expect(chatSends(room)[1]?.data).toBe(envelope)

    // Past the deadline (this envelope AND a fresh one sent now both die:
    // the new one's whole life fits inside the expired span), the trigger
    // fires but the sweep drops everything silently.
    manager.sendChat(roomId, 'tarde')
    expect(unacked().chats).toBe(2)
    vi.advanceTimersByTime(300_000)
    room.peerLeave('peer-1')
    room.peerJoin('peer-1')
    expect(chatSends(room)).toHaveLength(3) // only the 'tarde' initial send
    expect(unacked().chats).toBe(0)
  })

  it('a ttl envelope stops resending at its own shorter life (same margin)', async () => {
    const { room, roomId } = await join('lobby')
    room.peerJoin('peer-1')

    manager.sendChat(roomId, 'efimero', 30) // ttl 30 s → own wall at +15 s
    vi.advanceTimersByTime(15_000 - 1)
    room.peerLeave('peer-1')
    room.peerJoin('peer-1')
    expect(chatSends(room)).toHaveLength(2) // still inside the ttl life

    vi.advanceTimersByTime(20_000)
    room.peerLeave('peer-1')
    room.peerJoin('peer-1')
    expect(chatSends(room)).toHaveLength(2) // ttl-expired: no third send
    expect(unacked().chats).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Duplicate-delivery proof (R4)
// ---------------------------------------------------------------------------

describe('duplicate-delivery proof (R4)', () => {
  it('a resent id never produces a second row on a receiver', async () => {
    const { room, roomId } = await join('lobby')
    room.peerJoin('peer-1')

    const envelope = manager.sendChat(roomId, 'hola')
    // Receiver side (the fake receive path runs the manager's real receive
    // handlers). The feed also holds the author's own echo under the same
    // id, so the proof counts only RECEIVED rows.
    const receivedRows = () =>
      storedRoom(roomId).messages.filter((m) => m.id === envelope?.id && m.authorId !== 'self')
    room.receive('chat', envelope, 'peer-x')
    expect(receivedRows()).toHaveLength(1)
    // A full-mesh duplicate of the same envelope: deduped, still one row.
    room.receive('chat', envelope, 'peer-x')
    expect(receivedRows()).toHaveLength(1)

    // And the RESENT copy (trigger (a)) is the same id: still one row.
    room.peerLeave('peer-1')
    room.peerJoin('peer-1')
    const resent = chatSends(room)[1]?.data
    expect(resent).toBe(envelope)
    room.receive('chat', resent, 'peer-y')
    expect(receivedRows()).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Trigger (b): the latch clearing on `online`
// ---------------------------------------------------------------------------

describe('netRecovering latch clear trigger (b)', () => {
  it('the latch clearing on online gives the survivors one more shot — once per clear', async () => {
    installFakeNavigator()
    manager.setRelaySocketsProvider(healthySockets)
    const { room, roomId } = await join('lobby')
    room.peerJoin('peer-1')

    manager.sendChat(roomId, 'hola')
    expect(chatSends(room)).toHaveLength(1)

    nav?.fire('offline')
    nav?.fire('online') // latch cleared, room still connected: one more shot
    expect(chatSends(room)).toHaveLength(2)

    // A second `online` without a latch to clear resends nothing.
    nav?.fire('online')
    expect(chatSends(room)).toHaveLength(2)

    // One shot PER latch clear: the next survived switch takes the last
    // attempt; a third finds the entry exhausted and stays silent.
    nav?.fire('offline')
    nav?.fire('online')
    expect(chatSends(room)).toHaveLength(3)
    nav?.fire('offline')
    nav?.fire('online')
    expect(chatSends(room)).toHaveLength(3)
    expect(unacked().chats).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Lifecycle clears (R7) + the manual boundary (R6)
// ---------------------------------------------------------------------------

describe('lifecycle clears and the manual boundary', () => {
  it('teardown (leave) clears the room unacked map', async () => {
    const { room, roomId } = await join('lobby')
    room.peerJoin('peer-1')
    manager.sendChat(roomId, 'hola')
    expect(unacked().chats).toBe(1)

    await manager.leaveRoom(roomId)
    expect(unacked().chats).toBe(0)
  })

  it('the panic wipe clears every map', async () => {
    const { room, roomId } = await join('lobby')
    room.peerJoin('peer-1')
    manager.sendChat(roomId, 'hola')
    const other = await join('otra')
    other.room.peerJoin('peer-2')
    manager.sendChat(other.roomId, 'alla')
    expect(unacked().chats).toBe(2)

    manager.abortAllRooms()
    expect(unacked()).toEqual({ chats: 0, dms: 0 })
  })

  it('identity regeneration clears the maps (RF-07 sweep)', async () => {
    await manager.ensureSessionIdentity()
    const { room, roomId } = await join('lobby')
    room.peerJoin('peer-1')
    manager.sendChat(roomId, 'hola')
    expect(unacked().chats).toBe(1)

    await manager.regenerateSessionIdentity()
    expect(unacked().chats).toBe(0)
  })

  it('the manual DM path stays terminal and feeds nothing into the engine (R6)', async () => {
    // The manual channel refuses before connected (the single-use blob
    // exchange has no §10.3 queue to hide behind) and the manager maps the
    // refusal to false — unchanged, and NOTHING lands in the resend
    // engine's maps nor echoes into any feed.
    expect(await sendManualDm('manual:nope', 'hola')).toBe(false)
    expect(unacked()).toEqual({ chats: 0, dms: 0 })
    expect(useAppStore.getState().manualDms['manual:nope']).toBeUndefined()
  })
})
