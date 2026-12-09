import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  acceptCall,
  declineCall,
  getCallSnapshot,
  hangupCall,
  onCallChange,
  placeCall,
  toggleCamera,
  toggleMicrophone,
  type CallEngineSnapshot,
  type PlaceCallOutcome,
} from '../lib/p2p/roomManager'
import type { CallDeclineReason, CallMedia } from '../lib/p2p/call'

/**
 * Issue #320 (task 4) — the React bridge to the call engine (spec §12.8),
 * on the useFileTransfers/useStatsHud mold: the hook subscribes the engine's
 * `onCallChange` seam at mount, re-renders from a fresh `getCallSnapshot()`
 * read per notification (plus one immediate read so the first paint already
 * carries facts — the liveNetworkStatus initializer precedent), and exposes
 * typed pass-through wrappers of the six action seams. The engine's module
 * state stays the ONLY owner of the sessions, the media handles and the
 * timers (R1/R2); this hook is a memory-only view — no store, no
 * persistence, nothing survives the tab.
 *
 * Every component that renders call state mounts its own instance (the
 * inbound card, the per-conversation bar, the overlay): the engine's
 * listener Set fans out to all of them, so they render the one shared call
 * state in lockstep. The wrappers exist so a caller never imports the
 * engine directly (the dmView seam mold) — `place` returns the engine's
 * typed `PlaceCallOutcome` refusal verbatim so entry points can surface it
 * honestly. `toggleCamera` normalizes the engine's `boolean |
 * Promise<boolean>` (the mid-call upgrade is async, the plain flip is not)
 * into one awaited boolean.
 *
 * No timers here on purpose: the only cadence the UI needs is the active
 * call's duration ticker, which lives in the CallBar (a 1 s interval armed
 * ONLY while a call is active — never a global clock).
 */

/** The snapshot plus the typed action wrappers (ONE hook, `useCall()`). */
export interface UseCallApi {
  /** The engine's plain-data read-out, refreshed on every engine change. */
  snapshot: CallEngineSnapshot
  /** Places a call; resolves to the typed refusal when the engine says no. */
  place(peerId: string, media: CallMedia): Promise<PlaceCallOutcome>
  /** Callee consent — triggers the engine's gesture-time capture (R8). */
  accept(peerId: string): Promise<boolean>
  /** Callee refusal (ringing-in only); sends the reason on the wire. */
  decline(peerId: string, reason: CallDeclineReason): boolean
  /** The idempotent local hang-up (any live phase, the outgoing ring too). */
  hangup(peerId: string): boolean
  /** Camera flip, or the mid-call capture upgrade on an audio-only call.
   * The engine's sync flip resolves immediately; the upgrade resolves with
   * the honest outcome (false on a rolled-back capture). */
  toggleCamera(peerId: string): Promise<boolean>
  /** The microphone flip twin. */
  toggleMicrophone(peerId: string): boolean
}

export function useCall(): UseCallApi {
  const [snapshot, setSnapshot] = useState<CallEngineSnapshot>(() => getCallSnapshot())

  useEffect(() => {
    const notify = () => setSnapshot(getCallSnapshot())
    return onCallChange(notify)
  }, [])

  const place = useCallback(
    (peerId: string, media: CallMedia) => placeCall(peerId, media),
    [],
  )
  const accept = useCallback((peerId: string) => acceptCall(peerId), [])
  const decline = useCallback(
    (peerId: string, reason: CallDeclineReason) => declineCall(peerId, reason),
    [],
  )
  const hangup = useCallback((peerId: string) => hangupCall(peerId), [])
  const camera = useCallback(
    (peerId: string) => Promise.resolve(toggleCamera(peerId)),
    [],
  )
  const mic = useCallback((peerId: string) => toggleMicrophone(peerId), [])

  // ONE api object per mount: consumers can safely put the wrappers in
  // effect deps without re-subscribing storms.
  return useMemo(
    () => ({
      snapshot,
      place,
      accept,
      decline,
      hangup,
      toggleCamera: camera,
      toggleMicrophone: mic,
    }),
    [snapshot, place, accept, decline, hangup, camera, mic],
  )
}

/**
 * Formats a call duration as mm:ss (the ended line and the active ticker).
 * Clamped at 0 — a clock skew between `activeAt` and now must not render a
 * negative time.
 */
export function formatCallDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}
