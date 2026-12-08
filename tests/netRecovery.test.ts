import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as manager from '../src/lib/p2p/roomManager'
import { useAppStore, type Room } from '../src/stores/useAppStore'
import { installFakeTrystero } from './fakeTrystero'

/**
 * Issue #301 (task 2) — the recovery ENGINE: the session-wide watcher wiring
 * in roomManager over a fake navigator seam (the injectable NetWatchNavigator)
 * and a fake swarm surface (registerSwarmNetWatchSurface), driving the pure
 * policy of task 1 against real connections, the real heuristic timer (fake
 * timers) and the real store latches. The suite pins:
 *
 *  - `offline` latches `netRecovering` per active room and the swarm, and
 *    DISARMS the 15 s heuristic — a bounded outage fires NO 'error', even
 *    when peer churn mid-outage re-arms a window (the in-heuristic guard);
 *  - `online` clears the latch, re-arms the heuristic FRESH, and re-judges
 *    a stale 'error' back to 'searching' only over healthy relay sockets;
 *  - a peer join still clears everything (the #295 invariants);
 *  - direct mode parked latches nothing (R6, the typed refusal);
 *  - `visibility-visible` re-judges after a backgrounded outage (R9) and a
 *    hidden document dispatches nothing;
 *  - the identity-regeneration sweep (RF-07) clears the latches and re-arms
 *    (the panic sweep's per-room half lives in tests/panic.test.ts, and the
 *    swarm's own latch lifecycle — teardown, panic, RF-07 — in
 *    tests/signalChannelManager.test.ts, where the swarm is actually joined).
 */

let fake: ReturnType<typeof installFakeTrystero>

/** The current navigator seam double (re-installed fresh for every test). */
let nav: ReturnType<typeof installFakeNavigator>

/** The injectable navigator seam's test double: records handlers, fires. */
function installFakeNavigator() {
  const listeners = new Map<string, Set<() => void>>()
  const nav = {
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
      return nav.visible
    },
    fire(type: 'online' | 'offline' | 'visibilitychange'): void {
      for (const handler of [...(listeners.get(type) ?? [])]) handler()
    },
  }
  manager.setNetWatchNavigator(nav)
  return nav
}

/** The swarm surface's test double: records the decision writes it executes. */
function installFakeSwarmSurface() {
  const surface = {
    joined: false,
    latched: false,
    writes: [] as boolean[],
  }
  manager.registerSwarmNetWatchSurface({
    isActive: () => surface.joined,
    readNetRecovering: () => surface.latched,
    writeNetRecovering: (recovering) => {
      surface.writes.push(recovering)
      surface.latched = recovering
    },
  })
  return surface
}

beforeEach(() => {
  vi.useFakeTimers()
  fake = installFakeTrystero()
  nav = installFakeNavigator()
})

afterEach(() => {
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  manager.setRelaySocketsProvider(null)
  manager.registerSwarmNetWatchSurface(null)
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

/** Dead relay pool (the provider truth the §10.3 heuristic re-judges by). */
const deadSockets = () => ({ 'wss://tracker.example': { readyState: 3 } })
/** Healthy relay pool: one OPEN socket. */
const healthySockets = () => ({ 'wss://tracker.example': { readyState: 1 } })

// ---------------------------------------------------------------------------
// offline — latch + disarm (the bounded outage fires no 'error')
// ---------------------------------------------------------------------------

describe('offline latches and disarms the heuristic (issue #301)', () => {
  it('an outage latches the room and the swarm, and no 15 s expiry writes error', async () => {
    const { roomId } = await join('lobby')
    const swarm = installFakeSwarmSurface()
    swarm.joined = true
    // Sockets read healthy at the event instant: the latch is unconditional.
    manager.setRelaySocketsProvider(healthySockets)

    nav.fire('offline')

    expect(storedRoom(roomId).netRecovering).toBe(true)
    expect(swarm.latched).toBe(true)
    expect(swarm.writes).toEqual([true])

    // A FULL bounded outage: far past the 15 s window, no 'error' anywhere —
    // the disarm killed the join-time window and nothing re-armed it.
    await vi.advanceTimersByTimeAsync(15_000)
    expect(storedRoom(roomId).status).toBe('searching')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(storedRoom(roomId).status).toBe('searching')
  })

  it('peer churn mid-outage re-arms a window the latch keeps silent (the guard)', async () => {
    const { room, roomId } = await join('lobby')
    manager.setRelaySocketsProvider(deadSockets)
    room.peerJoin('peer-1')
    expect(storedRoom(roomId).status).toBe('connected')

    nav.fire('offline')
    expect(storedRoom(roomId).netRecovering).toBe(true)

    // The outage kills the peer: the leave path flips the room back to
    // 'searching' and arms a FRESH window — mid-outage.
    room.peerLeave('peer-1')
    expect(storedRoom(roomId).status).toBe('searching')

    // The fresh window expires INSIDE the latched outage: the recovering
    // branch writes nothing — no 'error', no re-arm, no peerless hint.
    await vi.advanceTimersByTimeAsync(15_000)
    expect(storedRoom(roomId).status).toBe('searching')
    expect(storedRoom(roomId).netRecovering).toBe(true)
    expect(storedRoom(roomId).peerlessHint).toBeFalsy()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(storedRoom(roomId).status).toBe('searching')
  })

  it('a peer join during the outage clears the latch (the #295 invariants)', async () => {
    const { room, roomId } = await join('lobby')
    nav.fire('offline')
    expect(storedRoom(roomId).netRecovering).toBe(true)

    room.peerJoin('peer-1')
    expect(storedRoom(roomId).status).toBe('connected')
    expect(storedRoom(roomId).netRecovering).toBe(false)
    expect(storedRoom(roomId).peerlessHint).toBeFalsy()
    expect(storedRoom(roomId).iceBlocked).toBeFalsy()
  })

  it('an error room latches too (the stale error waits for the re-judge)', async () => {
    const { roomId } = await join('lobby')
    manager.setRelaySocketsProvider(deadSockets)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(storedRoom(roomId).status).toBe('error')

    nav.fire('offline')
    expect(storedRoom(roomId).netRecovering).toBe(true)
    expect(storedRoom(roomId).status).toBe('error') // latched, not re-statused (R2)
  })
})

// ---------------------------------------------------------------------------
// online — clear, re-arm fresh, re-judge once
// ---------------------------------------------------------------------------

describe('online clears the latch and re-judges (issue #301)', () => {
  it('healthy sockets + a stale error → flips back to searching, latch cleared', async () => {
    const { roomId } = await join('lobby')
    manager.setRelaySocketsProvider(deadSockets)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(storedRoom(roomId).status).toBe('error')

    nav.fire('offline')
    manager.setRelaySocketsProvider(healthySockets)
    nav.fire('online')

    expect(storedRoom(roomId).netRecovering).toBe(false)
    expect(storedRoom(roomId).status).toBe('searching')
  })

  it('unhealthy sockets → the honest error stands, but the latch still clears', async () => {
    const { roomId } = await join('lobby')
    manager.setRelaySocketsProvider(deadSockets)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(storedRoom(roomId).status).toBe('error')

    nav.fire('offline')
    manager.setRelaySocketsProvider(deadSockets)
    nav.fire('online')

    expect(storedRoom(roomId).netRecovering).toBe(false)
    expect(storedRoom(roomId).status).toBe('error')
  })

  it('re-arms the heuristic FRESH on online (a full window, judged normally)', async () => {
    const { roomId } = await join('lobby')
    const sockets: Record<string, { readyState: number }> = {
      'wss://tracker.example': { readyState: 3 },
    }
    manager.setRelaySocketsProvider(() => sockets)

    nav.fire('offline') // latched; the join-time window dies disarmed
    nav.fire('online') // unhealthy → no re-judge; a FRESH window arms here

    // 14_999 ms past the online: the fresh window has NOT expired (a stale
    // join-time window would have).
    await vi.advanceTimersByTimeAsync(14_999)
    expect(storedRoom(roomId).status).toBe('searching')

    // The sockets recover within the window; at its expiry the reachable
    // branch judges normally — the peerless hint latches, never an error.
    sockets['wss://tracker.example'] = { readyState: 1 }
    await vi.advanceTimersByTimeAsync(1)
    expect(storedRoom(roomId).status).toBe('searching')
    expect(storedRoom(roomId).peerlessHint).toBe(true)
  })

  it('the swarm latch clears with the rooms (the swarm decision is executed)', async () => {
    await join('lobby')
    const swarm = installFakeSwarmSurface()
    swarm.joined = true

    nav.fire('offline')
    expect(swarm.latched).toBe(true)
    nav.fire('online')
    expect(swarm.latched).toBe(false)
    expect(swarm.writes).toEqual([true, false])
  })

  it('an unjoined swarm keeps its latch fact through every transition', async () => {
    await join('lobby')
    const swarm = installFakeSwarmSurface() // never joined
    swarm.latched = true

    nav.fire('offline')
    expect(swarm.latched).toBe(true) // inactive → untouched
    nav.fire('online')
    expect(swarm.latched).toBe(true)
    expect(swarm.writes).toEqual([true, true]) // post-state passthrough
  })
})

// ---------------------------------------------------------------------------
// Direct mode — the parked refusal (R6)
// ---------------------------------------------------------------------------

describe('direct mode parked latches nothing (issue #301 × #291)', () => {
  it('offline/online over a parked pool move no latch and re-judge nothing', async () => {
    const { room, roomId } = await join('lobby')
    room.peerJoin('peer-1')
    manager.setRelaySocketsProvider(deadSockets)
    manager.setDirectMode(true) // the relays park
    const swarm = installFakeSwarmSurface()
    swarm.joined = true

    nav.fire('offline')
    expect(storedRoom(roomId).netRecovering).toBeFalsy()
    expect(swarm.latched).toBe(false)
    // The refusal passes the post-state through (a no-op false write); what
    // must never happen is a latch.
    expect(swarm.writes).not.toContain(true)

    nav.fire('online')
    expect(storedRoom(roomId).netRecovering).toBeFalsy()
    // The established channel kept flowing through the whole exchange.
    expect(storedRoom(roomId).status).toBe('connected')
    expect(swarm.latched).toBe(false)
    expect(swarm.writes).not.toContain(true)
  })
})

// ---------------------------------------------------------------------------
// visibility-visible — a backgrounded recovery lands on focus (R9)
// ---------------------------------------------------------------------------

describe('visibility-visible re-judges (issue #301 R9)', () => {
  it('a stale error re-judges on focus over healthy sockets, latch untouched', async () => {
    const { roomId } = await join('lobby')
    manager.setRelaySocketsProvider(deadSockets)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(storedRoom(roomId).status).toBe('error')

    nav.fire('offline')
    manager.setRelaySocketsProvider(healthySockets)
    nav.fire('visibilitychange') // the document is visible (the fake default)

    expect(storedRoom(roomId).status).toBe('searching')
    // Clearing the latch is onOnline's job alone — visibility only re-judges.
    expect(storedRoom(roomId).netRecovering).toBe(true)
  })

  it('a hidden document dispatches nothing (the handler-side guard)', async () => {
    const { roomId } = await join('lobby')
    manager.setRelaySocketsProvider(deadSockets)
    await vi.advanceTimersByTimeAsync(15_000)
    nav.fire('offline')

    nav.visible = false
    nav.fire('visibilitychange')

    expect(storedRoom(roomId).status).toBe('error')
    expect(storedRoom(roomId).netRecovering).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// RF-07 — the identity-regeneration sweep clears the latch and re-arms
// ---------------------------------------------------------------------------

describe('identity regeneration clears the recovering latches (issue #301 × RF-07)', () => {
  it('a latched room leaves the sweep unlatched, with a fresh heuristic window', async () => {
    const { roomId } = await join('lobby')
    const sockets: Record<string, { readyState: number }> = {
      'wss://tracker.example': { readyState: 1 },
    }
    manager.setRelaySocketsProvider(() => sockets)
    nav.fire('offline')
    expect(storedRoom(roomId).netRecovering).toBe(true)

    await manager.regenerateSessionIdentity()

    expect(storedRoom(roomId).netRecovering).toBe(false)
    // The re-arm pass armed a fresh NORMAL window: at its expiry the
    // reachable branch judges (peerless hint latches over healthy sockets).
    await vi.advanceTimersByTimeAsync(15_000)
    expect(storedRoom(roomId).status).toBe('searching')
    expect(storedRoom(roomId).peerlessHint).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// The store latch — guarded writes (the #295 discipline)
// ---------------------------------------------------------------------------

describe('setRoomNetRecovering (issue #301 — the guarded store write)', () => {
  beforeEach(() => {
    useAppStore.setState({ rooms: { 'room-1': makeRoom() } })
  })

  it('latches and clears; unknown roomId no-ops', () => {
    const store = useAppStore.getState()
    store.setRoomNetRecovering('room-1', true)
    expect(useAppStore.getState().rooms['room-1']?.netRecovering).toBe(true)
    store.setRoomNetRecovering('room-1', false)
    expect(useAppStore.getState().rooms['room-1']?.netRecovering).toBe(false)
    store.setRoomNetRecovering('ghost', true)
    expect(useAppStore.getState().rooms['room-1']?.netRecovering).toBe(false)
    expect(Object.keys(useAppStore.getState().rooms)).toEqual(['room-1'])
  })

  it('latching clears the mutually exclusive peerless hint (recovering ⟂ peerless)', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom({ peerlessHint: true }))
    store.setRoomNetRecovering('room-1', true)
    expect(useAppStore.getState().rooms['room-1']?.netRecovering).toBe(true)
    expect(useAppStore.getState().rooms['room-1']?.peerlessHint).toBe(false)
  })

  it('latching the iceBlocked verdict clears a drifted recovering latch (both directions)', () => {
    const store = useAppStore.getState()
    store.upsertRoom(makeRoom({ netRecovering: true }))
    store.setRoomIceBlocked('room-1', true, false)
    expect(useAppStore.getState().rooms['room-1']?.iceBlocked).toBe(true)
    expect(useAppStore.getState().rooms['room-1']?.netRecovering).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeRoom(overrides: Partial<Room> = {}): Room {
  return {
    id: 'room-1',
    name: 'lobby',
    hasPassword: false,
    status: 'searching',
    peers: [],
    messages: [],
    typing: {},
    unread: 0,
    fifoTrimmed: false,
    expiredCount: 0,
    recoveredCount: 0,
    historyAskDismissed: false,
    ...overrides,
  }
}
