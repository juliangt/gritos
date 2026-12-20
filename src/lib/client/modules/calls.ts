/**
 * Issue #435 — `withCalls(client, opts)`: the OPTIONAL 1:1 voice & video
 * call capability of the Gritos SDK (the intended `@gritos/core/calls`
 * subpath export — see `src/lib/client/capabilities`). A typed,
 * framework-free surface over the §12.8 call engine (the pure state
 * machine and quality ladder of `src/lib/p2p/call.ts` plus the media/
 * signaling wiring in `src/lib/p2p/roomManager.ts` the SPA's `useCall`
 * drives):
 *
 * - CALL LIFECYCLE: `place(peerId, media)` (the consent-first invite: the
 *   caller's gesture is the capture moment; a denied capture resolves the
 *   typed `'media-unavailable'` outcome, nothing was sent), `accept()`
 *   (the callee's gesture-time capture), `decline(peerId, reason)` (the
 *   anti-ring-spam cooldown latches), `hangup(peerId)` (idempotent local
 *   hang-up, any live phase). One live call per page (cross-swarm), the
 *   engine's honest refusals surface as the typed `PlaceCallOutcome`.
 * - MEDIA CONTROLS: `toggleCamera` (the mid-call capture upgrade on an
 *   audio-only call resolves its honest outcome), `toggleMicrophone`,
 *   `startScreenShare`/`stopScreenShare` (the fixed screen ceiling rides
 *   the attach; the ladder never touches it), `switchDevice`,
 *   `devices()`/`onDevicesChanged` (the engine's ONE
 *   `navigator.mediaDevices` surface, injected-seam testable),
 *   `setQualityPreference` / `setPreferredDevices` (the settings-backed
 *   preferences: the engine seam re-applies live tiers/devices mid-call
 *   AND the decision lands in the host settings record through the
 *   `settings:call_quality` / `settings:preferred_devices` commands).
 * - STATE & EVENTS: `snapshot()` returns the engine's plain-data read-out
 *   (`CallEngineSnapshot`: sessions, media refs for `srcObject`, track
 *   toggles, per-peer quality tiers, hints) and `onChange(handler)` is the
 *   typed notification seam (payload-free by engine design — re-read
 *   `snapshot()` in the handler, the `useCall` mold). These do NOT ride
 *   `client.on` because the call engine keeps its sessions/media OUTSIDE
 *   the CoreEvent sink by design (§12.8 memory-only maps, never a store
 *   row) — there is no engine event to map.
 * - TRACK TEARDOWN (the issue's hard requirement, pinned by tests): the
 *   wiring is the ENGINE's, unchanged and verified here end to end — every
 *   local/remote/screen `MediaStreamTrack` is stopped on local hang-up,
 *   peer hang-up, room leave (`teardownConnection` → the bound-call sweep),
 *   signal-swarm leave (`unregisterCallTransportHost` → the same sweep),
 *   `client.destroy()` (per-room sweeps + the swarm teardown) and
 *   `client.panic()` (`abortAllRooms` → `endAllCallsOnSweep`). The module
 *   holds no media of its own; the wrapper only unsubscribes its seams.
 *
 * LIFECYCLE: attach only to a live client (structured
 * `CoreError('client_destroyed')`; `module_already_attached` on a double
 * attach). Every capability call re-probes liveness and throws the
 * structured code after a teardown.
 */

import type {
  CallEngineSnapshot,
  PlaceCallOutcome,
} from '../../p2p/roomManager'
import {
  acceptCall,
  declineCall,
  getCallSnapshot,
  hangupCall,
  listMediaDevices,
  onCallChange,
  onMediaDevicesChanged,
  placeCall,
  setPreferredCaptureDevices,
  setQualityPref,
  startScreenShare,
  stopScreenShare,
  switchCallDevice,
  toggleCamera,
  toggleMicrophone,
} from '../../p2p/roomManager'
import type { CallDeclineReason, CallMedia, CallQualityPref } from '../../p2p/call'
import { settingsHost } from '../../core/host'
import type { GritosClient } from '../types'
import {
  assertClientLive,
  beginCapabilityAttach,
  createAttachmentRegistry,
  extendClientWith,
  type CapabilityClient,
} from '../capabilities'

/** The module's attachment registry (one attachment per client). */
const attachedClients = createAttachmentRegistry()

/** Options of `withCalls(client, opts)`. All optional; omitted fields leave the defaults. */
export interface CallsOptions {
  /**
   * Initial call-quality preference (issue #320): `'auto'` (the default)
   * follows the engine's adaptive ladder; a named tier pins the sending
   * tier exactly (the ladder is suspended). Applied at attach and
   * changeable any time with `calls.setQualityPreference()`.
   */
  readonly qualityPref?: CallQualityPref
  /**
   * Initial preferred capture devices (issue #400): `null` is the browser
   * default (a VALUE, not an absence). Applied as a pair at attach and
   * changeable any time with `calls.setPreferredDevices()`.
   */
  readonly preferredCameraId?: string | null
  readonly preferredMicId?: string | null
}

/**
 * The calls capability handle mounted at `client.calls` by
 * `withCalls(client, opts)`.
 */
export interface CallsCapability {
  /**
   * Places a 1:1 call. The typed refusal outcomes: `'in-call'` (one live
   * call per page, or a live same-peer session), `'cooldown'` (a latched
   * post-decline quiet window), `'no-peer'` (the peer shares no live
   * transport), `'media-unavailable'` (the capture was denied — nothing
   * was folded or sent). On success the 30 s ring timer arms; the session
   * appears in `snapshot().sessions`.
   */
  place(peerId: string, media: CallMedia): Promise<PlaceCallOutcome>
  /**
   * Callee consent — triggers the engine's gesture-time capture. `false`
   * when there is no ringing-in session with that peer (or the capture
   * failed and the call auto-declined `'unsupported'`).
   */
  accept(peerId: string): Promise<boolean>
  /** Callee refusal (ringing-in only); the reason rides the wire. */
  decline(peerId: string, reason: CallDeclineReason): boolean
  /** The idempotent local hang-up (any live phase, the outgoing ring too). */
  hangup(peerId: string): boolean
  /**
   * Camera flip — or the mid-call capture upgrade on an audio-only call.
   * The sync flip resolves immediately; the upgrade resolves with the
   * honest outcome (`false` on a rolled-back capture).
   */
  toggleCamera(peerId: string): Promise<boolean>
  /** The microphone flip twin. */
  toggleMicrophone(peerId: string): boolean
  /**
   * Starts the screen share (gesture-time display capture). `false` on a
   * denied/failed capture — nothing attached, nothing sent.
   */
  startScreenShare(peerId: string): Promise<boolean>
  /** Stops the screen share; `false` when nothing was shared (idempotent). */
  stopScreenShare(peerId: string): boolean
  /**
   * The live mid-call device switch. The TARGET device is the CURRENT
   * settings preference for the kind — write `setPreferredDevices` FIRST
   * and call this second (the engine re-reads the pair at switch time).
   * `false` on a refused/failed switch (the call continues on the old
   * device).
   */
  switchDevice(peerId: string, kind: 'audio' | 'video'): Promise<boolean>
  /** The live input devices (cameras + microphones), through the engine's enumeration seam. */
  devices(): Promise<{ cameras: MediaDeviceInfo[]; microphones: MediaDeviceInfo[] }>
  /** Subscribes device-plug events (the `devicechange` relay); returns the unsubscribe. */
  onDevicesChanged(handler: () => void): () => void
  /**
   * Sets the quality preference: the engine seam re-applies the effective
   * tier to every live ladder IMMEDIATELY (mid-call), and the decision
   * lands in the host settings record (`settings:call_quality`).
   */
  setQualityPreference(pref: CallQualityPref): void
  /**
   * Sets the preferred capture pair (write BEFORE `switchDevice`): the
   * engine seam re-reads it on the next capture/switch, and the decision
   * lands in the host settings record (`settings:preferred_devices`).
   */
  setPreferredDevices(cameraId: string | null, micId: string | null): void
  /**
   * The engine's plain-data read-out, rebuilt per call (no live
   * references): sessions by peerId (ended rows included), the media refs
   * the consumer renders via `srcObject`, the live call's track toggles,
   * the per-peer quality tiers and the honest hints.
   */
  snapshot(): CallEngineSnapshot
  /**
   * Subscribes engine change notifications (the calls capability's typed
   * event surface — payload-free by engine design: re-read `snapshot()`
   * in the handler). Returns the unsubscribe function; detached by
   * `destroy()`/`panic()`.
   */
  onChange(handler: () => void): () => void
}

/**
 * Attaches the calls capability to a live client (see the module docblock
 * for the full contract). Returns the client extended with the `calls`
 * namespace.
 *
 * Intended subpath mapping (#437): `@gritos/core/calls` → this module.
 */
export function withCalls(
  client: GritosClient,
  options: CallsOptions = {},
): CapabilityClient<'calls', CallsCapability> {
  const releaseAttach = beginCapabilityAttach(client, 'calls', attachedClients)

  if (options.qualityPref !== undefined) {
    // The same dual write as setQualityPreference (the engine seam carries
    // the live tier; the settings command keeps the host record truthful).
    setQualityPref(options.qualityPref)
    settingsHost.setSettings({ callQuality: options.qualityPref })
  }
  if (options.preferredCameraId !== undefined || options.preferredMicId !== undefined) {
    const cameraId = options.preferredCameraId ?? null
    const micId = options.preferredMicId ?? null
    setPreferredCaptureDevices(cameraId, micId)
    settingsHost.setSettings({ preferredCameraId: cameraId, preferredMicId: micId })
  }

  const engineUnsubscribers: (() => void)[] = []

  const capability: CallsCapability = {
    async place(peerId: string, media: CallMedia): Promise<PlaceCallOutcome> {
      assertClientLive(client)
      return placeCall(peerId, media)
    },

    async accept(peerId: string): Promise<boolean> {
      assertClientLive(client)
      return acceptCall(peerId)
    },

    decline(peerId: string, reason: CallDeclineReason): boolean {
      assertClientLive(client)
      return declineCall(peerId, reason)
    },

    hangup(peerId: string): boolean {
      assertClientLive(client)
      return hangupCall(peerId)
    },

    async toggleCamera(peerId: string): Promise<boolean> {
      assertClientLive(client)
      return Promise.resolve(toggleCamera(peerId))
    },

    toggleMicrophone(peerId: string): boolean {
      assertClientLive(client)
      return toggleMicrophone(peerId)
    },

    async startScreenShare(peerId: string): Promise<boolean> {
      assertClientLive(client)
      return startScreenShare(peerId)
    },

    stopScreenShare(peerId: string): boolean {
      assertClientLive(client)
      return stopScreenShare(peerId)
    },

    async switchDevice(peerId: string, kind: 'audio' | 'video'): Promise<boolean> {
      assertClientLive(client)
      return switchCallDevice(peerId, kind)
    },

    async devices() {
      assertClientLive(client)
      return listMediaDevices()
    },

    onDevicesChanged(handler: () => void): () => void {
      assertClientLive(client)
      const unsub = onMediaDevicesChanged(handler)
      engineUnsubscribers.push(unsub)
      return () => {
        const index = engineUnsubscribers.indexOf(unsub)
        if (index >= 0) engineUnsubscribers.splice(index, 1)
        unsub()
      }
    },

    setQualityPreference(pref: CallQualityPref): void {
      assertClientLive(client)
      // The engine seam re-applies the tier to every live ladder now; the
      // settings command keeps the host's record truthful (the SPA's
      // subscription performed exactly these two steps).
      setQualityPref(pref)
      settingsHost.setSettings({ callQuality: pref })
    },

    setPreferredDevices(cameraId: string | null, micId: string | null): void {
      assertClientLive(client)
      setPreferredCaptureDevices(cameraId, micId)
      settingsHost.setSettings({ preferredCameraId: cameraId, preferredMicId: micId })
    },

    snapshot: () => getCallSnapshot(),

    onChange(handler: () => void): () => void {
      assertClientLive(client)
      const unsub = onCallChange(handler)
      engineUnsubscribers.push(unsub)
      return () => {
        const index = engineUnsubscribers.indexOf(unsub)
        if (index >= 0) engineUnsubscribers.splice(index, 1)
        unsub()
      }
    },
  }

  return extendClientWith(client, 'calls', capability, () => {
    for (const unsub of engineUnsubscribers.splice(0)) unsub()
    releaseAttach()
  })
}
