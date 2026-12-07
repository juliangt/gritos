// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'
import {
  TRANSPORT_SAMPLE_INTERVAL_MS,
  createTransportSampler,
  useTransportSample,
} from '../src/hooks/useTransportSample'
import * as manager from '../src/lib/p2p/roomManager'
import { useAppStore } from '../src/stores/useAppStore'
import { installFakeTrystero, type FakeTrysteroRoom } from './fakeTrystero'

/**
 * Issue #295 (task 4) — the read-only transport sampler. The engine tests
 * pin the trigger discipline over mockable deps (the useLatency pattern):
 * the R7 read-only cadence, the R6 connected gates (at fire AND at arrival
 * — no stale fact survives a drop back to `searching`), the join/leave
 * trigger, and dispose. The hook tests pin the real wiring: the
 * roomManager seam feeds the guarded store action (R6/R9) on mount, on the
 * light cadence and on peer joins, and nothing runs for a non-connected
 * room. getRoomTransport is the mocked seam — the fake Trystero rooms have
 * no getPeers, so the mock is also what makes the samples deterministic.
 */

vi.mock('../src/lib/p2p/roomManager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/p2p/roomManager')>()
  return { ...actual, getRoomTransport: vi.fn() }
})

const getRoomTransport = vi.mocked(manager.getRoomTransport)

let fake: ReturnType<typeof installFakeTrystero>

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  useAppStore.setState(useAppStore.getInitialState())
  getRoomTransport.mockReset()
  fake = installFakeTrystero()
})

afterEach(() => {
  cleanup()
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  vi.useRealTimers()
})

/** The FakeTrysteroRoom of the most recent manager.joinRoom call. */
function lastFakeRoom(): FakeTrysteroRoom {
  const room = fake.rooms[fake.rooms.length - 1]
  if (room === undefined) throw new Error('no fake room for the last join')
  return room
}

// ---------------------------------------------------------------------------
// Engine (pure, mockable deps)
// ---------------------------------------------------------------------------

interface EngineHarness {
  writes: Record<string, 'direct' | 'relay' | 'unknown'>[]
  deps: Parameters<typeof createTransportSampler>[0]
  setConnected(on: boolean): void
  setPeers(ids: string[]): void
  releaseSample(paths: Record<string, 'direct' | 'relay' | 'unknown'>): void
}

function makeHarness(): EngineHarness {
  const writes: Record<string, 'direct' | 'relay' | 'unknown'>[] = []
  let connected = true
  let peers = ['a']
  let pending: Promise<Record<string, 'direct' | 'relay' | 'unknown'>> = Promise.resolve({})
  let release: (paths: Record<string, 'direct' | 'relay' | 'unknown'>) => void = () => {}
  pending = new Promise((resolve) => {
    release = resolve
  })
  return {
    writes,
    deps: {
      sample: () => pending,
      write: (paths) => {
        writes.push(paths)
      },
      isConnected: () => connected,
      peerIds: () => [...peers],
    },
    setConnected(on: boolean) {
      connected = on
    },
    setPeers(ids: string[]) {
      peers = ids
    },
    releaseSample(paths) {
      release(paths)
      // The next sample resolves on its own (the common case).
      pending = Promise.resolve(paths)
    },
  }
}

describe('transport sampler engine (issue #295, R6/R7)', () => {
  it('samples and writes while connected', async () => {
    const harness = makeHarness()
    harness.releaseSample({ a: 'direct' })
    const sampler = createTransportSampler(harness.deps)
    sampler.tick()
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.writes).toEqual([{ a: 'direct' }])
    sampler.dispose()
  })

  it('never samples a room that is not connected (R6)', async () => {
    const harness = makeHarness()
    harness.setConnected(false)
    const sampler = createTransportSampler(harness.deps)
    sampler.tick()
    sampler.syncPeers() // same set as construction: no-op anyway
    harness.setPeers(['a', 'b'])
    sampler.syncPeers() // a join while disconnected: still gated
    await vi.advanceTimersByTimeAsync(TRANSPORT_SAMPLE_INTERVAL_MS)
    expect(harness.writes).toEqual([])
    sampler.dispose()
  })

  it('discards a sample that lands after the room dropped back to searching', async () => {
    const harness = makeHarness()
    const sampler = createTransportSampler(harness.deps)
    sampler.tick() // getStats pending…
    // …the peer left / the room dropped while the sample was in flight.
    harness.setConnected(false)
    harness.releaseSample({ a: 'direct' })
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.writes).toEqual([])
    sampler.dispose()
  })

  it('discards samples landing after dispose (unmount hygiene)', async () => {
    const harness = makeHarness()
    const sampler = createTransportSampler(harness.deps)
    sampler.tick()
    sampler.dispose()
    harness.releaseSample({ a: 'relay' })
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.writes).toEqual([])
  })

  it('resamples exactly when the peer set changes (join/leave trigger)', async () => {
    const harness = makeHarness()
    const sampler = createTransportSampler(harness.deps)
    sampler.syncPeers() // same set as construction: no-op
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.writes).toEqual([])

    harness.setPeers(['a', 'b'])
    harness.releaseSample({ a: 'direct', b: 'relay' })
    sampler.syncPeers() // peer joined
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.writes).toEqual([{ a: 'direct', b: 'relay' }])

    // Unrelated churn (same set again) never resamples.
    sampler.syncPeers()
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.writes).toHaveLength(1)
    sampler.dispose()
  })
})

// ---------------------------------------------------------------------------
// Hook against the real store (fake Trystero joins + mocked seam)
// ---------------------------------------------------------------------------

describe('useTransportSample hook (issue #295)', () => {
  it('samples on mount and writes the summary through the store action', async () => {
    const connection = await manager.joinRoom('lobby')
    const roomId = connection.roomId
    lastFakeRoom().peerJoin('peer-1') // room flips to `connected`
    getRoomTransport.mockResolvedValue({ 'peer-1': 'direct' })

    renderHook(() => useTransportSample(roomId))
    await vi.advanceTimersByTimeAsync(0)

    expect(getRoomTransport).toHaveBeenCalledWith(roomId)
    const room = useAppStore.getState().rooms[roomId]
    expect(room?.linkPaths).toEqual({ 'peer-1': 'direct' })
    expect(room?.linkSummary).toBe('direct')
  })

  it('refreshes on the light cadence and on peer joins, then stops at unmount', async () => {
    const connection = await manager.joinRoom('lobby')
    const roomId = connection.roomId
    lastFakeRoom().peerJoin('peer-1')
    getRoomTransport.mockResolvedValue({ 'peer-1': 'direct' })

    const { unmount } = renderHook(() => useTransportSample(roomId))
    await vi.advanceTimersByTimeAsync(0)
    expect(useAppStore.getState().rooms[roomId]?.linkSummary).toBe('direct')
    const callsAfterMount = getRoomTransport.mock.calls.length

    // The light cadence (R7): one read-only poll per interval, no traffic.
    getRoomTransport.mockResolvedValue({ 'peer-1': 'relay' })
    await vi.advanceTimersByTimeAsync(TRANSPORT_SAMPLE_INTERVAL_MS)
    expect(getRoomTransport.mock.calls.length).toBe(callsAfterMount + 1)
    expect(useAppStore.getState().rooms[roomId]?.linkSummary).toBe('relay')

    // A peer join resamples immediately (the store subscription trigger).
    getRoomTransport.mockResolvedValue({ 'peer-1': 'direct', 'peer-2': 'direct' })
    lastFakeRoom().peerJoin('peer-2')
    await vi.advanceTimersByTimeAsync(0)
    expect(getRoomTransport.mock.calls.length).toBe(callsAfterMount + 2)
    expect(useAppStore.getState().rooms[roomId]?.linkSummary).toBe('direct')
    expect(useAppStore.getState().rooms[roomId]?.linkPaths).toEqual({
      'peer-1': 'direct',
      'peer-2': 'direct',
    })

    // Unmount stops the loop: no further polling.
    unmount()
    const callsAfterUnmount = getRoomTransport.mock.calls.length
    await vi.advanceTimersByTimeAsync(TRANSPORT_SAMPLE_INTERVAL_MS * 3)
    expect(getRoomTransport.mock.calls.length).toBe(callsAfterUnmount)
  })

  it('does not sample a searching room (R6: the fact only exists while connected)', async () => {
    const connection = await manager.joinRoom('lobby')
    const roomId = connection.roomId
    // No peer join: the room stays `searching`.
    getRoomTransport.mockResolvedValue({})
    renderHook(() => useTransportSample(roomId))
    await vi.advanceTimersByTimeAsync(TRANSPORT_SAMPLE_INTERVAL_MS * 2)
    expect(getRoomTransport).not.toHaveBeenCalled()
    expect(useAppStore.getState().rooms[roomId]?.linkSummary).toBeUndefined()
  })

  it('an all-unknown sample stores the honest unknown summary', async () => {
    const connection = await manager.joinRoom('lobby')
    const roomId = connection.roomId
    lastFakeRoom().peerJoin('peer-1')
    getRoomTransport.mockResolvedValue({ 'peer-1': 'unknown' })

    renderHook(() => useTransportSample(roomId))
    await vi.advanceTimersByTimeAsync(0)

    const room = useAppStore.getState().rooms[roomId]
    expect(room?.linkPaths).toEqual({ 'peer-1': 'unknown' })
    expect(room?.linkSummary).toBe('unknown')
  })
})
