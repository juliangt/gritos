/**
 * Issue #434 — the pure RF-06 latency engine (ping/pong RTT loop), moved
 * out of the SPA's `useLatency` hook so the SDK headless client can run the
 * same loop without importing React. This is a PURE code move — the
 * constants, shapes and formulas are byte-identical, and the hook
 * re-exports everything, so every existing consumer keeps importing these
 * names from `src/hooks/useLatency` unchanged.
 *
 * The engine is a plain object (injectable clock) driven by one interval:
 * every tick each current peer receives a directed `ping {t}` (§7.1); the
 * peer echoes `pong {t}` and the RTT lands in the sink (the SPA store, or
 * the SDK client's event stream). A ping that gets no pong before the next
 * tick counts as a miss; 3 consecutive misses mark the peer `degraded`
 * (RF-06) — never disconnected. The next pong recovers it.
 */

/** Cadence: one directed ping per peer every 5 s. */
export const PING_INTERVAL_MS = 5_000

/** RF-06 — 3 consecutive pings without response → degraded. */
export const MISSES_BEFORE_DEGRADED = 3

/**
 * Issue #36 — RTTs above this ceiling are clamped before they reach the
 * latency dots. The pong `t` is attacker-controlled (the control plane is
 * unauthenticated, spec §9.5): the dots are cosmetic, so a forged echo
 * timestamped in the future (negative RTT) is discarded outright and an
 * implausibly old one displays this bound instead of an absurd number.
 */
export const MAX_PLAUSIBLE_RTT_MS = 30_000

/** What the engine needs from the room connection (mockable seam). */
export interface LatencyTransport {
  /** Current peer ids of the room (drives pruning of departed peers). */
  getPeerIds(): string[]
  /** Sends a directed `ping {t}` to the peer. */
  sendPing(peerId: string, t: number): void
}

/** What the engine reports back (backed by the app store in the hook). */
export interface LatencySink {
  recordRtt(peerId: string, rttMs: number): void
  markDegraded(peerId: string): void
}

export interface LatencyEngineDeps {
  now?: () => number
}

interface PeerLatencyState {
  /** Echoed back on pong; null before the first ping. */
  lastPingT: number | null
  pongPending: boolean
  misses: number
}

export interface LatencyEngine {
  /** One cadence step: count misses, then ping every current peer. */
  tick(): void
  /** Feeds an echoed pong timestamp back into the engine. */
  notePong(peerId: string, t: number): void
  /** Drops all per-peer state (used when leaving a room). */
  stop(): void
}

export function createLatencyEngine(
  transport: LatencyTransport,
  sink: LatencySink,
  deps: LatencyEngineDeps = {},
): LatencyEngine {
  const now = deps.now ?? Date.now
  const peers = new Map<string, PeerLatencyState>()

  return {
    tick() {
      const current = new Set(transport.getPeerIds())

      for (const [peerId, state] of [...peers]) {
        if (!current.has(peerId)) {
          peers.delete(peerId)
          continue
        }
        if (state.lastPingT !== null && state.pongPending) {
          state.misses += 1
          if (state.misses >= MISSES_BEFORE_DEGRADED) {
            sink.markDegraded(peerId)
          }
        }
        const t = now()
        state.lastPingT = t
        state.pongPending = true
        transport.sendPing(peerId, t)
      }

      for (const peerId of current) {
        if (peers.has(peerId)) continue
        const t = now()
        peers.set(peerId, { lastPingT: t, pongPending: true, misses: 0 })
        transport.sendPing(peerId, t)
      }
    },

    notePong(peerId, t) {
      const state = peers.get(peerId)
      if (state === undefined || state.lastPingT === null || !state.pongPending) {
        return
      }
      // Issue #36 — `t` is attacker-controlled (any peer can forge a pong,
      // spec §9.5): a "future" echo (negative RTT) is discarded without
      // touching the pending state, so miss counting continues, and an RTT
      // beyond MAX_PLAUSIBLE_RTT_MS is clamped to it — cosmetic dots only.
      const rtt = now() - t
      if (rtt < 0) return
      state.pongPending = false
      state.misses = 0
      sink.recordRtt(peerId, Math.min(rtt, MAX_PLAUSIBLE_RTT_MS))
    },

    stop() {
      peers.clear()
    },
  }
}
