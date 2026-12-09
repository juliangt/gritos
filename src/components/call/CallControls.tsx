import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { useT } from '../../i18n/index'
import type { CallEngineSnapshot } from '../../lib/p2p/roomManager'

/**
 * Issue #320 (task 4) — the shared control row of the call surfaces: the
 * mic toggle, the camera toggle and the hang-up, composed once and reused
 * by the compact CallBar AND the expanded CallOverlay (one wiring, one
 * wording — no duplicated button rows).
 *
 * State honesty: the labels read the SNAPSHOT's tri-state track flags —
 * `null` (no camera track: an audio-only call) renders the UPGRADE affordance
 * ("Turn camera on", the engine's mid-call capture) exactly like an
 * explicitly off camera, and the mic reads `micEnabled` directly. Every
 * control keeps its visible text AND its i18n'd accessible name (aria-label
 * names the ACTION, the visible text carries the state); the hang-up rides
 * the shared danger variant with the ≥40 px hit floor.
 */

export interface CallControlsProps {
  /** The live call's transport peerId — every wrapper targets it. */
  peerId: string
  /** The engine snapshot the state labels read from. */
  snapshot: CallEngineSnapshot
  /** The mic toggle (the calling surface's own hook wrapper). */
  onToggleMicrophone: (peerId: string) => boolean
  /** The camera toggle (flip or the awaited mid-call upgrade). */
  onToggleCamera: (peerId: string) => Promise<boolean>
  /** The hang-up. */
  onHangup: (peerId: string) => boolean
}

export function CallControls({
  peerId,
  snapshot,
  onToggleMicrophone,
  onToggleCamera,
  onHangup,
}: CallControlsProps) {
  const t = useT()
  const micOn = snapshot.micEnabled === true
  const cameraEnabled = snapshot.cameraEnabled

  return (
    <div className="flex flex-wrap items-center gap-2">
      {/* The visible text IS the accessible name for these three: it carries
          the STATE ("Mute"/"Turn camera off"), while the title names the
          ACTION (the i18n'd a11y hint — an aria-label here would override
          the state-bearing name, which is exactly backwards). */}
      <button
        type="button"
        onClick={() => onToggleMicrophone(peerId)}
        title={t('call.aria.mic')}
        className={
          buttonStyle('secondary', 'px-3 py-1.5 text-xs font-medium') + ` ${ACTION_AREA}`
        }
      >
        {micOn ? t('call.muteMic') : t('call.unmuteMic')}
      </button>
      <button
        type="button"
        onClick={() => void onToggleCamera(peerId)}
        title={t('call.aria.camera')}
        className={
          buttonStyle('secondary', 'px-3 py-1.5 text-xs font-medium') + ` ${ACTION_AREA}`
        }
      >
        {cameraEnabled === true ? t('call.cameraOff') : t('call.cameraOn')}
      </button>
      <button
        type="button"
        onClick={() => onHangup(peerId)}
        title={t('call.hangup')}
        className={buttonStyle('danger', 'px-3 py-1.5 text-xs font-semibold') + ` ${ACTION_AREA}`}
      >
        {t('call.hangup')}
      </button>
    </div>
  )
}

/**
 * The compact bar's expand affordance (the overlay twin renders a text
 * Collapse instead) — issue #333 (task 2) made it a VISIBLE labeled sibling
 * of the control row (the old icon-only muted ghost was the
 * discoverability bug): the row's secondary variant and hit floor, the
 * visible text IS the accessible name — a call granted video reads "Show
 * video" (the honest wording; the generic "Expand call" before a grant
 * lands), the title names the ACTION per the row's documented pattern and
 * NO aria-label overrides the text. The click focuses the trigger FIRST so
 * the overlay's focus trap hands the focus back here on collapse (the
 * drawer's deterministic-focus precedent — a plain click may leave the
 * button unfocused on Safari).
 */
export function CallExpandButton(props: { grantedVideo: boolean; onExpand: () => void }) {
  const t = useT()
  return (
    <button
      type="button"
      onClick={(event) => {
        event.currentTarget.focus()
        props.onExpand()
      }}
      title={t('call.expand')}
      aria-haspopup="dialog"
      className={buttonStyle('secondary', 'px-3 py-1.5 text-xs font-medium') + ` ${ACTION_AREA}`}
    >
      {props.grantedVideo ? t('call.expandVideo') : t('call.expand')}
    </button>
  )
}
