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
 * Auto-expand (issue #333, task 1): the expanded view also opens ITSELF —
 * exactly once per call, the moment the live session turns `phase: 'active'`
 * with a granted `'av'` (media is truly up both ways). The once-per-call
 * memory is a ref stamped with the session's `callId` at the open, so later
 * engine notifies for the SAME call stay silent — a mid-call collapse
 * (button/Esc) sticks for the rest of that call — while a NEW call to the
 * same peer (a new `callId`) auto-opens again. Honest media (R7): an
 * `'audio'` grant never auto-expands (there is no video to show) and
 * neither do the pre-active phases (ringing/connecting — nothing is live
 * yet). This composes with the stale-flag effect below: that one closes a
 * leftover open flag when the call ends, this one opens for a fresh active
 * callId — never a stale auto-expand of the NEXT call.
 *
 * A11y: `role="dialog"` + the shared `useFocusTrap` (initial focus on the
 * first control, Tab cycling, Esc collapse with focus return — the trap's
 * opener handoff; the expand button focuses itself before opening, so the
 * return is deterministic). The dialog's accessible name carries the
 * active-call state ("Call with @nick, active").
 *
 * Screen-forward layout (issue #395, task 3): while the peer's screen is
 * live the MAIN video binds the screen stream — that is the thing being
 * looked at — and the peer's camera steps down to a corner thumbnail (the
 * local PiP's mold, the opposite corner). When the LOCAL side is sharing,
 * the local PiP binds the local screen stream instead of the camera (the
 * honest "this is what they see"; the share state itself is the control
 * row's indicator). With neither stream live the layout is exactly the
 * pre-share one. The videos stay decorative: the viewer-side state renders
 * as an sr-only live region ("{nick} is sharing their screen").
 */
export function CallOverlay() {
  const t = useT()
  const {
    snapshot,
    toggleMicrophone,
    toggleCamera,
    hangup,
    startScreenShare,
    stopScreenShare,
    switchCallDevice,
  } = useCall()
  const open = useUiStore((state) => state.callOverlayOpen)
  const openOverlay = useUiStore((state) => state.openCallOverlay)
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

  // The once-per-call AUTO-EXPAND (issue #333, task 1): media live both ways
  // with a granted 'av' opens the expanded view itself. The ref stamps the
  // callId at the moment of the open, so later notifies for the SAME call
  // stay silent (a mid-call collapse sticks) while a NEW call — a new
  // callId — auto-opens again; an 'audio' grant and the pre-active phases
  // (ringing/connecting) never qualify. Reads only the snapshot useCall
  // already refreshed (no clock in render — purity). Composes with the
  // stale-flag effect above: it closes at call end, this opens for a fresh
  // active callId.
  const autoOpenedCallId = useRef<string | null>(null)
  useEffect(() => {
    if (session === undefined || session.phase !== 'active' || session.grantedMedia !== 'av') return
    if (autoOpenedCallId.current === session.callId) return
    autoOpenedCallId.current = session.callId
    openOverlay()
  }, [session, openOverlay])

  // The remote video renders only when the remote stream truly carries
  // video — an honest omission, never an empty player. Issue #395: the
  // peer's screen stream, when live, takes the MAIN slot and the camera
  // steps down to the corner thumbnail; with no screen the main slot is
  // the camera, exactly as before.
  const remoteStream = media?.remote ?? null
  const screenStream = media?.remoteScreen ?? null
  const remoteHasVideo =
    peerId !== null &&
    remoteStream !== null &&
    typeof remoteStream.getVideoTracks === 'function' &&
    remoteStream.getVideoTracks().length > 0
  const mainStream = screenStream ?? (remoteHasVideo ? remoteStream : null)
  // The local PiP shows the LOCAL screen while this side shares (the honest
  // "this is what they see"), the camera otherwise.
  const localPipStream =
    media === undefined ? null : media.screenSharing === true ? media.localScreen : media.local

  // srcObject binding through the ref callbacks (never React state — the
  // stream refs are engine-held, R1).
  const bindMainVideo = (el: HTMLVideoElement | null) => {
    if (el !== null) el.srcObject = mainStream
  }
  const bindPeerCameraThumbnail = (el: HTMLVideoElement | null) => {
    if (el !== null) el.srcObject = remoteHasVideo ? remoteStream : null
  }
  const bindRemoteAudio = (el: HTMLAudioElement | null) => {
    if (el !== null) el.srcObject = remoteStream
  }
  const bindLocalVideo = (el: HTMLVideoElement | null) => {
    if (el !== null) el.srcObject = localPipStream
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
          {/* The remote leg: the MAIN video binds the peer's screen while it
              is live (issue #395), the camera otherwise — video only when
              there is a stream to show (an honest omission, never an empty
              player); the audio element always renders (autoplay, not
              muted — R8's post-accept safety). Decorative: the state is
              the dialog's accessible name plus the sr-only share marker,
              the streams are the content. */}
          {mainStream !== null ? (
            <video
              ref={bindMainVideo}
              autoPlay
              playsInline
              className="h-full w-full rounded-lg object-contain"
              aria-hidden="true"
            />
          ) : null}
          <audio ref={bindRemoteAudio} autoPlay aria-hidden="true" />
          {/* The peer's camera thumbnail while their screen holds the main
              slot (the local PiP's mold, the opposite corner); only when
              the camera truly has video. */}
          {screenStream !== null && remoteHasVideo ? (
            <video
              ref={bindPeerCameraThumbnail}
              autoPlay
              playsInline
              muted
              className="absolute left-2 top-2 h-24 w-32 rounded-md border border-white/20 bg-black object-cover"
              aria-hidden="true"
            />
          ) : null}
          {/* The local PiP preview (muted — never echo); binds the local
              screen while this side shares. */}
          <video
            ref={bindLocalVideo}
            autoPlay
            playsInline
            muted
            className="absolute right-2 top-2 h-24 w-32 rounded-md border border-white/20 bg-black object-cover"
            aria-hidden="true"
          />
          {/* The viewer-side share state as a live region (the videos are
              decorative): announced once when the peer's screen arrives. */}
          {screenStream !== null && (
            <p role="status" className="sr-only">
              {t('call.screenShare.peerLive', { nick })}
            </p>
          )}
        </div>
        <div className="flex justify-center">
          <CallControls
            peerId={peerId}
            snapshot={snapshot}
            onToggleMicrophone={toggleMicrophone}
            onToggleCamera={toggleCamera}
            onToggleScreenShare={(target) =>
              snapshot.media[target]?.screenSharing === true
                ? Promise.resolve(stopScreenShare(target))
                : startScreenShare(target)
            }
            onSwitchDevice={switchCallDevice}
            onHangup={hangup}
          />
        </div>
      </div>
    </div>
  )
}
