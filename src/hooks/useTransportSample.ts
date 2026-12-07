import { useEffect } from 'react'
import { useAppStore } from '../stores/useAppStore'
import { getRoomTransport } from '../lib/p2p/roomManager'
import type { LinkPath } from '../lib/p2p/transportStats'

/**
 * Issue #295 (task 4) — the read-only transport sampler (R6/R7): feeds the
 * per-room `linkSummary`/`linkPaths` store fields the header's transport
 * suffix and the status dot's per-peer detail render from.
 *
 * The status text is a store selector, and the store cannot call the async
 * `getRoomTransport` seam inside a selector — so the sampling lives in THIS
 * hook (the same split the RF-06 latency loop uses): ChatLayout mounts one
 * instance per active room, and the sampler
 *
 *  - samples once on mount and then on a LIGHT cadence while the room is
 *    `connected` (10 s — `getStats()` over connections the app already
 *    owns, never traffic, R7),
 *  - resamples immediately when the room's peer set changes (the store
 *    subscription is the join/leave trigger; a cheap peer-id string
 *    compare keeps every unrelated store write — messages, typing — at a
 *    no-op),
 *  - gates on `connected` both when firing and when the sample lands (R6:
 *    the fact renders only for connected rooms, so a stale in-flight
 *    sample of a room that dropped back to `searching` is discarded),
 *  - writes through the guarded `setRoomLinkSample` store action (R9:
 *    memory-only; an identical re-sample does not churn the store).
 *
 * The engine is a plain factory over mockable deps (the useLatency
 * pattern), so tests drive the triggers and the store writes without the
 * RTC surface; the React hook only wires it to the roomManager seam and
 * the store. R1 holds: the hook calls the roomManager function, it never
 * touches Trystero (or any RTC global) itself.
 */

/** The light cadence (issue Open question 3, task-4 scope): 10 s per room. */
export const TRANSPORT_SAMPLE_INTERVAL_MS = 10_000

/** What the sampler needs from the room (mockable seam). */
export interface TransportSampleDeps {
  /** Reads one per-peer sample through the roomManager seam (async). */
  sample: () => Promise<Record<string, LinkPath>>
  /** Persists one sample (backed by the store action in the hook). */
  write: (paths: Record<string, LinkPath>) => void
  /** Whether the room is currently `connected` (the R6 gate). */
  isConnected: () => boolean
  /** Current peer ids (the join/leave trigger's comparison key). */
  peerIds: () => string[]
}

export interface TransportSampler {
  /** One cadence step: sample while connected (no-op otherwise). */
  tick(): void
  /**
   * One store-notification step: resample when the peer set changed since
   * the last call (peer join/leave). Every other store write is a no-op.
   */
  syncPeers(): void
  /** Stops the sampler: samples landing after this are discarded. */
  dispose(): void
}

export function createTransportSampler(deps: TransportSampleDeps): TransportSampler {
  let disposed = false
  let peerKey = deps.peerIds().join(',')

  // The one run primitive: gate on `connected` at fire time; the arrival
  // gate re-checks so a room that dropped while `getStats()` was pending
  // never writes a stale fact (R6).
  const run = () => {
    if (disposed || !deps.isConnected()) return
    void deps.sample().then((paths) => {
      if (disposed || !deps.isConnected()) return
      deps.write(paths)
    })
  }

  return {
    tick: run,
    syncPeers() {
      const key = deps.peerIds().join(',')
      if (key === peerKey) return
      peerKey = key
      run()
    },
    dispose() {
      disposed = true
    },
  }
}

/**
 * Runs the sampler against one joined room. Mounted once per active room by
 * ChatLayout (the RoomLatencyLoop precedent — every room samples, not only
 * the focused one).
 */
export function useTransportSample(roomId: string): void {
  useEffect(() => {
    const sampler = createTransportSampler({
      sample: () => getRoomTransport(roomId),
      write: (paths) => {
        useAppStore.getState().setRoomLinkSample(roomId, paths)
      },
      isConnected: () => useAppStore.getState().rooms[roomId]?.status === 'connected',
      peerIds: () => (useAppStore.getState().rooms[roomId]?.peers ?? []).map((peer) => peer.id),
    })
    // Initial sample: the hook may mount long after the peers joined.
    sampler.tick()
    const interval = setInterval(() => sampler.tick(), TRANSPORT_SAMPLE_INTERVAL_MS)
    const unsubscribe = useAppStore.subscribe(() => sampler.syncPeers())
    return () => {
      clearInterval(interval)
      unsubscribe()
      sampler.dispose()
    }
  }, [roomId])
}
