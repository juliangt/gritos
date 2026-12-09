import { useEffect, useRef } from 'react'
import { useT } from '../../i18n/index'
import { useCall } from '../../hooks/useCall'
import { useFocusTrap } from '../../hooks/useFocusTrap'
import { useUiStore } from '../../stores/useUiStore'
import { buttonStyle } from '../common/buttonStyles'
import { HIT_AREA } from '../common/hitArea'
import { CloseIcon } from '../common/icons'
import { CallControls } from './CallControls'
import { resolveCallPeerIdentity } from './callPeer'

/**
 * Issue #320 (task 4) — the expanded call view: the full remote video, the
 * local PiP preview and the shared control row, rendered ONCE by ChatLayout
 * at the layout root (it reads the snapshot itself), visible only while the
 * session-only `useUiStore.callOverlayOpen` flag is on. Collapsing — the
 * button or Esc — hides the dialog and returns the focus to the expand
 * trigger; the call itself NEVER depends on this flag (the engine keeps
 * running underneath).
 *
 * Media honesty (R1/R7): the remote `<video>` element renders only when the
 * remote stream HAS video tracks (`getVideoTracks().length > 0` — an
 * audio-only remote renders no empty player box); the remote `<audio>`
 * element is ALWAYS rendered for the remote stream with `autoPlay` and NOT
 * muted (post-accept autoplay is allowed — R8 autoplay-safe by
 * construction: the stream exists only after the peer's accept gesture
 * chain). Streams bind through ref callbacks (`el.srcObject = stream`) —
 * the engine's media refs never enter React state. The local PiP is a
 * muted preview of the local capture. The components never call play()/
 * pause() themselves (autoplay + user gestures drive real browsers; the
 * jsdom tests stub the prototypes where needed).
 *
 * A11y: `role="dialog"` + the shared `useFocusTrap` (initial focus on the
 * first control, Tab cycling, Esc collapse with focus return — the trap's
 * opener handoff; the expand button focuses itself before opening, so the
 * return is deterministic). The dialog's accessible name carries the
 * active-call state ("Call with @nick, active").
 */
export function CallOverlay() {
  const t = useT()
  const { snapshot, toggleMicrophone, toggleCamera, hangup } = useCall()
  const open = useUiStore((state) => state.callOverlayOpen)
  const closeOverlay = useUiStore((state) => state.closeCallOverlay)

  const peerId = snapshot.livePeerId
  const session = peerId !== null ? snapshot.sessions[peerId] : undefined
  const media = peerId !== null ? snapshot.media[peerId] : undefined
  const identity = peerId !== null ? resolveCallPeerIdentity(peerId) : null
  const nick = identity?.nick ?? ''

  const panelRef = useRef<HTMLDivElement>(null)

  // Esc collapses through the shared trap (which also owns the initial
  // focus, the Tab cycling and the focus return to the expand trigger).
  useFocusTrap({ open: open && peerId !== null, panelRef, onEscape: closeOverlay })

  // A call that ends (or disappears) while expanded closes the flag with it:
  // a stale open flag must not auto-expand the NEXT call — the expanded view
  // follows exactly one live call, and the collapse path (focus return to a
  // trigger that may already be unmounted) stays the trap's business.
  useEffect(() => {
    if (!open) return
    if (peerId === null || session === undefined || session.phase === 'ended') closeOverlay()
  }, [open, peerId, session, closeOverlay])

  // The remote video renders only when the remote stream truly carries
  // video — an honest omission, never an empty player.
  const remoteStream = media?.remote ?? null
  const remoteHasVideo =
    peerId !== null &&
    remoteStream !== null &&
    typeof remoteStream.getVideoTracks === 'function' &&
    remoteStream.getVideoTracks().length > 0

  // srcObject binding through the ref callbacks (never React state — the
  // stream refs are engine-held, R1).
  const bindRemoteVideo = (el: HTMLVideoElement | null) => {
    if (el !== null) el.srcObject = remoteHasVideo ? remoteStream : null
  }
  const bindRemoteAudio = (el: HTMLAudioElement | null) => {
    if (el !== null) el.srcObject = remoteStream
  }
  const bindLocalVideo = (el: HTMLVideoElement | null) => {
    if (el !== null) el.srcObject = media?.local ?? null
  }

  if (!open || peerId === null || session === undefined || session.phase === 'ended') return null

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('call.state.active', { nick })}
      className="fixed inset-0 z-40 flex flex-col bg-black/90 p-3 pt-safe-3"
    >
      <div ref={panelRef} className="flex min-h-0 flex-1 flex-col gap-3">
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium text-white">{nick}</p>
          <button
            type="button"
            onClick={closeOverlay}
            aria-label={t('call.collapse')}
            title={t('call.collapse')}
            className={buttonStyle('ghost', 'text-white hover:bg-white/10') + ` ${HIT_AREA}`}
          >
            <CloseIcon size={16} />
          </button>
        </div>
        <div className="relative min-h-0 flex-1">
          {/* The remote leg: video only when the remote stream has video
              tracks; the audio element always renders (autoplay, not muted
              — R8's post-accept safety). Decorative: the state is the
              dialog's accessible name, the streams are the content. */}
          {remoteHasVideo ? (
            <video
              ref={bindRemoteVideo}
              autoPlay
              playsInline
              className="h-full w-full rounded-lg object-contain"
              aria-hidden="true"
            />
          ) : null}
          <audio ref={bindRemoteAudio} autoPlay aria-hidden="true" />
          {/* The local PiP preview (muted — never echo). */}
          <video
            ref={bindLocalVideo}
            autoPlay
            playsInline
            muted
            className="absolute right-2 top-2 h-24 w-32 rounded-md border border-white/20 bg-black object-cover"
            aria-hidden="true"
          />
        </div>
        <div className="flex justify-center">
          <CallControls
            peerId={peerId}
            snapshot={snapshot}
            onToggleMicrophone={toggleMicrophone}
            onToggleCamera={toggleCamera}
            onHangup={hangup}
          />
        </div>
      </div>
    </div>
  )
}
