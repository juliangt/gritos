import { useEffect } from 'react'
import { useAppStore } from '../stores/useAppStore'
import { onPong, sendPing } from '../lib/p2p/roomManager'
// Issue #434 — the pure engine moved to the neutral p2p module so the SDK
// headless client can run the same loop without importing React; everything
// is re-exported here unchanged, so every existing consumer keeps importing
// these names from this hook file (a pure code move).
import {
  createLatencyEngine,
  MAX_PLAUSIBLE_RTT_MS,
  MISSES_BEFORE_DEGRADED,
  PING_INTERVAL_MS,
  type LatencyEngine,
  type LatencyEngineDeps,
  type LatencySink,
  type LatencyTransport,
} from '../lib/p2p/latency'

export {
  createLatencyEngine,
  MAX_PLAUSIBLE_RTT_MS,
  MISSES_BEFORE_DEGRADED,
  PING_INTERVAL_MS,
}
export type { LatencyEngine, LatencyEngineDeps, LatencySink, LatencyTransport }

/**
 * Latency indicator — spec RF-06. A per-room ping/pong loop: every 5 s each
 * peer of the active room receives a directed `ping {t}` (§7.1); the peer
 * echoes `pong {t}` and the RTT lands in `peer.latencyMs`. A ping that gets
 * no pong before the next tick counts as a miss; 3 consecutive misses mark
 * the peer `degraded` (the hollow no-data latency mark, latencyMs cleared)
 * — never disconnected. The next
 * pong recovers it.
 *
 * The engine is a plain object (createLatencyEngine) so tests drive it with
 * fake timers and a mocked room connection; the React hook only wires it to
 * the store and the room manager. The pure engine now lives in
 * `src/lib/p2p/latency` (issue #434) and is re-exported above.
 */

/**
 * Runs the latency loop against a room of the manager. Mounted once by the
 * debug panel for the active room; M2 mounts it for the app's active view.
 */
export function useLatency(roomId: string | null): void {
  useEffect(() => {
    if (roomId === null) return

    const transport: LatencyTransport = {
      getPeerIds: () =>
        (useAppStore.getState().rooms[roomId]?.peers ?? []).map((peer) => peer.id),
      sendPing: (peerId, t) => {
        sendPing(roomId, peerId, t)
      },
    }
    const sink: LatencySink = {
      recordRtt: (peerId, rttMs) => {
        useAppStore
          .getState()
          .updatePeer(roomId, peerId, { latencyMs: rttMs, degraded: false })
      },
      markDegraded: (peerId) => {
        useAppStore
          .getState()
          .updatePeer(roomId, peerId, { latencyMs: null, degraded: true })
      },
    }

    const engine = createLatencyEngine(transport, sink)
    const unsubscribe = onPong((pongRoomId, peerId, t) => {
      if (pongRoomId === roomId) engine.notePong(peerId, t)
    })
    const interval = setInterval(() => engine.tick(), PING_INTERVAL_MS)

    return () => {
      clearInterval(interval)
      unsubscribe()
      engine.stop()
    }
  }, [roomId])
}
