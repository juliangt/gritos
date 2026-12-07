// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import {
  LIVE_STATUS_POLL_INTERVAL_MS,
  createLiveNetworkStatus,
  useLiveNetworkStatus,
  type LiveNetworkStatusDeps,
} from '../src/hooks/useLiveNetworkStatus'
import * as manager from '../src/lib/p2p/roomManager'
import { useAppStore, type Room } from '../src/stores/useAppStore'

/**
 * Issue #295 (task 5) — the Settings → Network live-status reader. The
 * engine tests pin the honest mapping over mockable deps (the
 * useTransportSample pattern): relay sockets → url/open rows, store rooms →
 * name/summary/count rows, deterministic order, and the R7 contract that a
 * poll is exactly the injected reads and nothing else. The hook tests pin
 * the real wiring: an immediate first read on mount, the light 5 s cadence,
 * unmount hygiene (no timer leaks, no reads afterwards) and the
 * no-re-sample rule — the room rows read the store's already-sampled
 * `linkSummary` (task 4's sampler owns `getRoomTransport`), never a fresh
 * transport sample of their own.
 */

vi.mock('../src/lib/p2p/roomManager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/p2p/roomManager')>()
  // The seam under test (`getRelaySocketStates`) stays REAL; only the
  // transport sampler's seam is stood in, to prove this hook never calls it.
  return { ...actual, getRoomTransport: vi.fn() }
})

const getRoomTransport = vi.mocked(manager.getRoomTransport)

function makeRoom(overrides: Partial<Room> = {}): Room {
  return {
    id: 'room-1',
    name: 'lobby',
    hasPassword: false,
    status: 'connected',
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

/** A relay-socket provider in the structural shape the seam consumes. */
function socketsProvider(
  sockets: Record<string, { readyState: number }>,
): () => Record<string, { readyState: number }> {
  return () => sockets
}

/** Advance fake timers inside act so the polled setState lands. */
function actAdvance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  useAppStore.setState(useAppStore.getInitialState())
  getRoomTransport.mockReset()
})

afterEach(() => {
  cleanup()
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  manager.setRelaySocketsProvider(null)
  vi.useRealTimers()
})

// ---------------------------------------------------------------------------
// Engine (pure, mockable deps)
// ---------------------------------------------------------------------------

describe('live-status engine (issue #295, R7)', () => {
  function makeDeps(
    overrides: Partial<LiveNetworkStatusDeps> = {},
  ): LiveNetworkStatusDeps & {
    relaySpy: ReturnType<typeof vi.fn>
    roomsSpy: ReturnType<typeof vi.fn>
  } {
    const relaySpy = vi.fn(() => ({}))
    const roomsSpy = vi.fn(() => ({}))
    return { readRelayStates: relaySpy, readRooms: roomsSpy, relaySpy, roomsSpy, ...overrides }
  }

  it('maps socket states to sorted relay rows (url + open flag)', () => {
    const deps = makeDeps({
      readRelayStates: () => ({
        'wss://zeta.example': { open: false },
        'wss://alpha.example': { open: true },
      }),
    })
    const reader = createLiveNetworkStatus(deps)
    expect(reader.read().relays).toEqual([
      { url: 'wss://alpha.example', open: true },
      { url: 'wss://zeta.example', open: false },
    ])
    expect(reader.read().rooms).toEqual([])
  })

  it('maps store rooms to rows: name, sampled summary, defaulted count', () => {
    const deps = makeDeps({
      readRooms: () => ({
        r2: makeRoom({ id: 'r2', name: 'dev', linkSummary: 'mixed', handshakeFailures: 2 }),
        r1: makeRoom({ id: 'r1', name: 'lobby' }),
      }),
    })
    const reader = createLiveNetworkStatus(deps)
    // Sorted by name: 'dev' before 'lobby'.
    expect(reader.read().rooms).toEqual([
      { roomId: 'r2', name: 'dev', linkSummary: 'mixed', handshakeFailures: 2 },
      { roomId: 'r1', name: 'lobby', linkSummary: undefined, handshakeFailures: 0 },
    ])
  })

  it('ties room order on equal names by roomId (deterministic rows)', () => {
    const deps = makeDeps({
      readRooms: () => ({
        b: makeRoom({ id: 'b', name: 'lobby' }),
        a: makeRoom({ id: 'a', name: 'lobby' }),
      }),
    })
    expect(createLiveNetworkStatus(deps).read().rooms.map((room) => room.roomId)).toEqual([
      'a',
      'b',
    ])
  })

  it('an empty pool and no rooms read as two empty lists', () => {
    const reader = createLiveNetworkStatus(makeDeps())
    expect(reader.read()).toEqual({ relays: [], rooms: [] })
  })

  it('one poll is exactly the injected reads — nothing else runs (R7)', () => {
    const deps = makeDeps()
    const reader = createLiveNetworkStatus(deps)
    reader.read()
    expect(deps.relaySpy).toHaveBeenCalledTimes(1)
    expect(deps.roomsSpy).toHaveBeenCalledTimes(1)
    // A second poll re-reads, still nothing beyond the reads.
    reader.read()
    expect(deps.relaySpy).toHaveBeenCalledTimes(2)
    expect(deps.roomsSpy).toHaveBeenCalledTimes(2)
  })
})

// ---------------------------------------------------------------------------
// Hook against the real seams (injectable provider + real store)
// ---------------------------------------------------------------------------

describe('useLiveNetworkStatus hook (issue #295)', () => {
  it('reads immediately on mount: pooled sockets and seeded rooms become rows', () => {
    manager.setRelaySocketsProvider(
      socketsProvider({
        'wss://open.example': { readyState: 1 },
        'wss://closed.example': { readyState: 3 },
      }),
    )
    useAppStore.setState({
      rooms: {
        r1: makeRoom({ id: 'r1', name: 'lobby', linkSummary: 'direct', handshakeFailures: 1 }),
      },
    })

    const { result } = renderHook(() => useLiveNetworkStatus())

    expect(result.current.relays).toEqual([
      { url: 'wss://closed.example', open: false },
      { url: 'wss://open.example', open: true },
    ])
    expect(result.current.rooms).toEqual([
      { roomId: 'r1', name: 'lobby', linkSummary: 'direct', handshakeFailures: 1 },
    ])
  })

  it('polls on the light cadence: one read per interval, rows flip within a tick', () => {
    let provider = socketsProvider({ 'wss://relay.example': { readyState: 1 } })
    manager.setRelaySocketsProvider(provider)

    const { result } = renderHook(() => useLiveNetworkStatus())
    expect(result.current.relays).toEqual([{ url: 'wss://relay.example', open: true }])

    // The relay dies (or #291 parks it): the next tick renders "offline".
    provider = socketsProvider({ 'wss://relay.example': { readyState: 3 } })
    manager.setRelaySocketsProvider(provider)
    expect(result.current.relays[0]?.open).toBe(true) // the snapshot holds between polls
    actAdvance(LIVE_STATUS_POLL_INTERVAL_MS)
    expect(result.current.relays).toEqual([{ url: 'wss://relay.example', open: false }])

    // Exactly one poll per cadence window (the light R7 read).
    actAdvance(LIVE_STATUS_POLL_INTERVAL_MS - 1)
    expect(vi.getTimerCount()).toBe(1)
    actAdvance(1)
    expect(result.current.relays[0]?.open).toBe(false)
  })

  it('reads the store at the cadence only — store writes never trigger a poll', () => {
    useAppStore.setState({ rooms: { r1: makeRoom({ id: 'r1', name: 'lobby' }) } })

    const { result } = renderHook(() => useLiveNetworkStatus())
    expect(result.current.rooms).toEqual([
      { roomId: 'r1', name: 'lobby', linkSummary: undefined, handshakeFailures: 0 },
    ])
    // Never re-samples: task 4's sampler owns the getRoomTransport seam.
    expect(getRoomTransport).not.toHaveBeenCalled()

    // A handshake failure and a fresh sample land between polls: no
    // immediate re-read, only the interval is scheduled…
    useAppStore.getState().bumpRoomHandshakeFailures('r1')
    useAppStore.getState().setRoomLinkSample('r1', { p1: 'relay' })
    expect(vi.getTimerCount()).toBe(1)
    expect(result.current.rooms[0]?.handshakeFailures).toBe(0)

    // …and the next tick surfaces both.
    actAdvance(LIVE_STATUS_POLL_INTERVAL_MS)
    expect(result.current.rooms).toEqual([
      { roomId: 'r1', name: 'lobby', linkSummary: 'relay', handshakeFailures: 1 },
    ])
    expect(getRoomTransport).not.toHaveBeenCalled()
  })

  it('clears the interval on unmount — no timer leaks, no reads afterwards', () => {
    const provider = vi.fn(() => ({ 'wss://relay.example': { readyState: 1 } }))
    manager.setRelaySocketsProvider(provider)

    const { unmount } = renderHook(() => useLiveNetworkStatus())
    expect(vi.getTimerCount()).toBe(1)
    const readsWhileMounted = provider.mock.calls.length
    expect(readsWhileMounted).toBeGreaterThanOrEqual(1)

    unmount()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(LIVE_STATUS_POLL_INTERVAL_MS * 3)
    expect(provider.mock.calls.length).toBe(readsWhileMounted)
  })
})
