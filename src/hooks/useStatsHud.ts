import { useEffect, useState } from 'react'
import {
  getCallSnapshot,
  getStatsSnapshot,
  onCallChange,
  onStatsChange,
  sampleStatsWireBytes,
  setStatsHudEnabled,
  type CallEngineSnapshot,
} from '../lib/p2p/roomManager'
import type { StatsHudSnapshot } from '../lib/p2p/statsHud'
import { TRANSPORT_SAMPLE_INTERVAL_MS } from './useTransportSample'

/**
 * Issue #321 (task 4) — the stats HUD's seam hook (R1/R4/R6): the ONE
 * bridge between the settings toggle's conditional mount in App and the
 * roomManager engine, on the useTransportSample mold (a plain factory over
 * mockable deps plus a thin React wrapper, so tests drive the engine
 * without React and the hook tests only pin the real wiring).
 *
 * The reader owns the HUD's whole engine footprint and nothing else:
 *
 *  - Bridge (R4): `start()` flips `setStatsHudEnabled(true)`, `stop()`
 *    flips it back — HUD off means the shims see one boolean read, no
 *    counters, no fold writes, no sampling. The settings toggle itself
 *    only persists the flag (task 3); THIS hook is the gate's only
 *    writer, and it runs exactly while the widget is mounted (App
 *    renders the component — and therefore this hook — only when
 *    `settings.statsHud` is true).
 *  - Sampling: `sampleStatsWireBytes()` once on mount and then on the
 *    SAME light cadence as the #295 transport sampler (10 s — reusing
 *    `TRANSPORT_SAMPLE_INTERVAL_MS`, never a faster stats timer, R6).
 *    Each pass notifies the engine listeners, which the throttle folds
 *    into at most one read per window.
 *  - Read (R6 — the ≤ 1 Hz budget): engine notifications are COALESCED
 *    behind a single trailing-edge timer — a burst of per-message
 *    notifications lands as exactly one read (and therefore one React
 *    re-render) per `STATS_READ_THROTTLE_MS` window, never per message.
 *    The first read is immediate on start, so the widget never mounts
 *    empty.
 *
 * Issue #342 (task 4) extends the same bridge with the call engine's
 * plain-data read-out (`getCallSnapshot`/`onCallChange` — the §12.9 R1
 * parity holds: still no RTC surface for the component): the call seam's
 * notifications funnel into the SAME coalescing read as the stats seam's
 * (one throttle, one re-render budget), so the live-call section refreshes
 * on the panel's existing cadence — the engine's ~2 s quality loop and the
 * call folds notify it; no new timer anywhere. Each read is stamped with
 * its `readAt` instant, so the UI derives durations as plain state math
 * (`readAt − activeAt`) and never calls `Date.now()` mid-render.
 *
 * `stop()` is total: intervals cleared, the pending throttled read
 * cancelled (a read landing after unmount would be a leaked render), the
 * listener subscription dropped and the engine gate closed. A
 * `stop()`-then-`start()` on the same reader is rejected — App mounts one
 * hook instance per widget lifetime; a second start is a wiring bug and
 * throws instead of silently stacking cadences.
 */

/** The wire-byte sampling cadence: the #295 light cadence, reused (R6). */
export const STATS_SAMPLE_INTERVAL_MS = TRANSPORT_SAMPLE_INTERVAL_MS

/** The read throttle: the ≤ 1 Hz re-render budget (R6). */
export const STATS_READ_THROTTLE_MS = 1_000

/**
 * What one read delivers (issue #342 task 4): the stats snapshot, the call
 * engine's plain snapshot beside it, and the read instant — the clock for
 * the UI's derived durations (never a mid-render `Date.now()`).
 */
export interface StatsHudState {
  readonly stats: StatsHudSnapshot
  readonly call: CallEngineSnapshot
  /** Epoch ms when this state was read (timer context, not render context). */
  readonly readAt: number
}

/** What the reader needs from the roomManager seam (mockable — the mold). */
export interface StatsHudDeps {
  /** The engine gate (R4): the only two writers are start/stop below. */
  setEnabled(enabled: boolean): void
  /** One wire-byte sampling pass (async; notifies the listeners on landing). */
  sample(): Promise<void>
  /** One plain-data snapshot read (cheap — folds + store facts, no RTC). */
  read(): StatsHudSnapshot
  /** One plain-data call-snapshot read (issue #342 task 4; still no RTC). */
  readCall(): CallEngineSnapshot
  /** Subscribes to engine change notifications; returns the unsubscribe. */
  onStatsChange(listener: () => void): () => void
  /** Subscribes to call-engine change notifications (same funnel, R6). */
  onCallChange(listener: () => void): () => void
}

export interface StatsHudReader {
  /**
   * Enables the engine, performs the immediate first read, subscribes BOTH
   * notification seams (stats + call — one throttled funnel) and starts the
   * 10 s sampling cadence. The delivered states land through `onSnapshot`
   * (the React wrapper passes its state setter).
   */
  start(onSnapshot: (state: StatsHudState) => void): void
  /** Stops everything and closes the engine gate (R4 — HUD off = zero work). */
  stop(): void
}

export function createStatsHudReader(deps: StatsHudDeps): StatsHudReader {
  let started = false
  let deliver: ((state: StatsHudState) => void) | null = null
  let unsubscribeStats: (() => void) | null = null
  let unsubscribeCalls: (() => void) | null = null
  let sampleInterval: ReturnType<typeof setInterval> | null = null
  let readTimer: ReturnType<typeof setTimeout> | null = null

  // One read = both plain snapshots + the read instant (timer context — the
  // only place a clock is touched, never mid-render).
  const readState = (): StatsHudState => ({
    stats: deps.read(),
    call: deps.readCall(),
    readAt: Date.now(),
  })

  // The coalescing throttle: one pending timer at most — every notification
  // inside a window (stats seam OR call seam) folds into the same trailing
  // read (R6).
  const scheduleRead = (): void => {
    if (!started || readTimer !== null || deliver === null) return
    readTimer = setTimeout(() => {
      readTimer = null
      if (started && deliver !== null) deliver(readState())
    }, STATS_READ_THROTTLE_MS)
  }

  return {
    start(onSnapshot) {
      if (started) throw new Error('StatsHud reader started twice')
      started = true
      deliver = onSnapshot
      // Bridge up (R4): the shims start counting exactly now.
      deps.setEnabled(true)
      // Immediate first read: the widget may mount long after the session
      // began (the liveNetworkStatus initializer precedent — no effect-body
      // setState, no empty first paint).
      onSnapshot(readState())
      unsubscribeStats = deps.onStatsChange(scheduleRead)
      // The call seam rides the SAME funnel (issue #342 task 4): call folds
      // and the active call's ~2 s quality loop land in the throttle, so
      // the live-call section refreshes at the panel's cadence — no timer.
      unsubscribeCalls = deps.onCallChange(scheduleRead)
      // Sampling rides the #295 cadence — once on mount (the hook may mount
      // long after traffic began), then on the interval; each pass's
      // notification lands in the throttle, so the reads stay ≤ 1 Hz however
      // many peers sampled.
      void deps.sample()
      sampleInterval = setInterval(() => {
        void deps.sample()
      }, STATS_SAMPLE_INTERVAL_MS)
    },

    stop() {
      if (!started) return
      started = false
      deliver = null
      if (sampleInterval !== null) clearInterval(sampleInterval)
      sampleInterval = null
      if (readTimer !== null) clearTimeout(readTimer)
      readTimer = null
      unsubscribeStats?.()
      unsubscribeStats = null
      unsubscribeCalls?.()
      unsubscribeCalls = null
      // Bridge down (R4): zero engine work from here on.
      deps.setEnabled(false)
    },
  }
}

/** The real seams, hoisted so the factory wiring stays one literal. */
const REAL_DEPS: StatsHudDeps = {
  setEnabled: setStatsHudEnabled,
  sample: () => sampleStatsWireBytes(),
  read: getStatsSnapshot,
  readCall: getCallSnapshot,
  onStatsChange,
  onCallChange,
}

/**
 * The React read-out (the useTransportSample wrapper mold): one reader per
 * mount, the state in React state. Mounted ONLY while the settings flag
 * is on (App's conditional render is the gate — an unmounted hook holds no
 * timer and holds no subscription, R4). The initializer reads once so the
 * very first paint already carries facts.
 */
export function useStatsHud(): StatsHudState {
  const [state, setState] = useState<StatsHudState>(() => ({
    stats: getStatsSnapshot(),
    call: getCallSnapshot(),
    readAt: Date.now(),
  }))
  useEffect(() => {
    const reader = createStatsHudReader(REAL_DEPS)
    reader.start(setState)
    return () => reader.stop()
  }, [])
  return state
}
