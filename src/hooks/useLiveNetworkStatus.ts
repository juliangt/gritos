import { useEffect, useState } from 'react'
import { useAppStore, type Room } from '../stores/useAppStore'
import { getRelaySocketStates } from '../lib/p2p/roomManager'
import type { LinkSummary } from '../lib/p2p/transportStats'

/**
 * Issue #295 (task 5) — the Settings → Network live-status reader (R7):
 * feeds the per-relay rows (url + open flag) and the per-active-room rows
 * (name + transport summary + handshake-failure count) the tab renders.
 *
 * Two independent facts, one light cadence:
 *
 *  - The relay pool has NO events (issue fact 6: the library exposes
 *    `getRelaySockets()` and nothing else), so display must poll — the
 *    same read-only seam `trackersReachable` reads, through the
 *    roomManager's plain-data `getRelaySocketStates()` (R1: the UI never
 *    touches the library, and no socket is ever opened or probed — a
 *    parked (#291), connecting or closed socket simply reports
 *    `open: false`, rendering as "offline").
 *  - The room rows read what the store ALREADY holds: the sampled
 *    `linkSummary` written by Task 4's `useTransportSample` sampler and
 *    Task 2's memory-only `handshakeFailures` counter. This hook never
 *    re-samples (no `getRoomTransport` call — one sampler per concern).
 *
 * The engine is a plain factory over mockable deps (the useTransportSample/
 * useLatency pattern), so tests drive the mapping over injected reads; the
 * React hook only wires it to the roomManager seam and the store, with an
 * immediate first read on mount and the interval cleared on unmount.
 * Between polls the section holds its last snapshot — diagnostics, not a
 * live region: nothing here is time-critical, and store-driven rows
 * (peer joins, handshake failures) surface at the next tick.
 */

/**
 * The light cadence (issue Open question 3, left open by design): 5 s per
 * poll. Read-only mapping over data the app already holds — cheaper than
 * the transport sampler's `getStats()` walk, and only runs while the
 * Network tab is mounted.
 */
export const LIVE_STATUS_POLL_INTERVAL_MS = 5_000

/** One relay row: the pooled socket's url and its readyState-derived flag. */
export interface LiveRelayRow {
  url: string
  open: boolean
}

/** One active-room row, straight from the store's memory-only fields. */
export interface LiveRoomRow {
  roomId: string
  name: string
  /** The sampled aggregate; undefined (or 'unknown') renders nothing. */
  linkSummary?: LinkSummary
  /** Task 2's counter; renders only above 0. */
  handshakeFailures: number
}

export interface LiveNetworkStatus {
  relays: LiveRelayRow[]
  rooms: LiveRoomRow[]
}

/** What the engine needs (mockable seam — both are pure reads). */
export interface LiveNetworkStatusDeps {
  /** The roomManager's url → { open } diagnostic. */
  readRelayStates: () => Record<string, { readonly open: boolean }>
  /** The store's active room records (a leave/rejoin removes the record). */
  readRooms: () => Record<string, Pick<Room, 'id' | 'name' | 'linkSummary' | 'handshakeFailures'>>
}

export interface LiveNetworkStatusReader {
  /** One poll: read every seam once, return the plain snapshot. */
  read(): LiveNetworkStatus
}

/** Deterministic row order: relays by url, rooms by name (then id). */
function byUrl(a: LiveRelayRow, b: LiveRelayRow): number {
  return a.url < b.url ? -1 : a.url > b.url ? 1 : 0
}

function byRoomName(a: LiveRoomRow, b: LiveRoomRow): number {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1
  return a.roomId < b.roomId ? -1 : a.roomId > b.roomId ? 1 : 0
}

export function createLiveNetworkStatus(deps: LiveNetworkStatusDeps): LiveNetworkStatusReader {
  return {
    read() {
      const relays = Object.entries(deps.readRelayStates())
        .map(([url, state]) => ({ url, open: state.open === true }))
        .sort(byUrl)
      const rooms = Object.values(deps.readRooms())
        .map((room) => ({
          roomId: room.id,
          name: room.name,
          linkSummary: room.linkSummary,
          handshakeFailures: room.handshakeFailures ?? 0,
        }))
        .sort(byRoomName)
      return { relays, rooms }
    },
  }
}

/** The real seams, hoisted so the first read and the loop share them. */
const REAL_DEPS: LiveNetworkStatusDeps = {
  readRelayStates: getRelaySocketStates,
  readRooms: () => useAppStore.getState().rooms,
}

/**
 * Runs the reader against the real seams while the Network tab is mounted.
 * The FIRST read happens in the state initializer — immediate on mount,
 * no effect-body setState (the tab may open long after the sockets pooled
 * and the rooms connected) — and the effect owns exactly one interval,
 * cleared on unmount: no timers leak past the tab.
 */
export function useLiveNetworkStatus(): LiveNetworkStatus {
  const [status, setStatus] = useState<LiveNetworkStatus>(() =>
    createLiveNetworkStatus(REAL_DEPS).read(),
  )
  useEffect(() => {
    const reader = createLiveNetworkStatus(REAL_DEPS)
    const interval = setInterval(() => setStatus(reader.read()), LIVE_STATUS_POLL_INTERVAL_MS)
    return () => clearInterval(interval)
  }, [])
  return status
}
