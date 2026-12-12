import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { useT } from '../../i18n/index'
import type { CallEngineSnapshot } from '../../lib/p2p/roomManager'
import { CallDevicesPopover } from './CallDevicesPopover'

/**
 * Issue #320 (task 4) — the shared control row of the call surfaces: the
 * mic toggle, the camera toggle, the screen-share toggle and the hang-up,
 * composed once and reused by the compact CallBar AND the expanded
 * CallOverlay (one wiring, one wording — no duplicated button rows).
 *
 * State honesty: the labels read the SNAPSHOT's tri-state track flags —
 * `null` (no camera track: an audio-only call) renders the UPGRADE affordance
 * ("Turn camera on", the engine's mid-call capture) exactly like an
 * explicitly off camera, and the mic reads `micEnabled` directly. Every
 * control keeps its visible text AND its i18n'd accessible name (aria-label
 * names the ACTION, the visible text carries the state); the hang-up rides
 * the shared danger variant with the ≥40 px hit floor.
 *
 * The screen-share control (issue #395, task 3): ONE seam,
 * `onToggleScreenShare`, routes both states — the row reads the peer's
 * `media[peerId].screenSharing` and renders the start affordance ("Share
 * screen", secondary like the camera toggle) or, while the share is live,
 * the prominent Stop ("Stop sharing", the danger variant — the hang-up's
 * house styling, the row's one out-of-secondary voice) plus the honest
 * live indicator: a calm dot + the one-liner that states the share is LIVE
 * and OUTBOUND and that nothing is recorded (AC4 — the state is visible at
 * all times, in both surfaces, because the row is composed once). The click
 * IS the user gesture (the engine captures at that moment, R8 mold): a
 * denied capture resolves false and the control just returns to rest — no
 * error modal, the camera-upgrade precedent.
 *
 * The Devices affordance (issue #400, task 3): one `CallDevicesPopover`
 * mount after the camera toggle — both surfaces inherit it (one wiring,
 * no per-surface copies), and `onSwitchDevice` carries the calling
 * surface's own `useCall` wrapper to the engine seam.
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
  /** The screen-share toggle (issue #395): start while idle, the awaited
   * stop while sharing — the row's ONE seam for both states. */
  onToggleScreenShare: (peerId: string) => Promise<boolean>
  /** The live mid-call device switch (issue #400, task 3): the Devices
   * affordance's engine seam — the calling surface's own hook wrapper. The
   * TARGET device is the current settings preference (write-then-switch,
   * CallDevicesPopover's documented sequencing). */
  onSwitchDevice: (peerId: string, kind: 'audio' | 'video') => Promise<boolean>
  /** The hang-up. */
  onHangup: (peerId: string) => boolean
}

export function CallControls({
  peerId,
  snapshot,
  onToggleMicrophone,
  onToggleCamera,
  onToggleScreenShare,
  onSwitchDevice,
  onHangup,
}: CallControlsProps) {
  const t = useT()
  const micOn = snapshot.micEnabled === true
  const cameraEnabled = snapshot.cameraEnabled
  const sharing = snapshot.media[peerId]?.screenSharing === true

  return (
    <div className="flex flex-wrap items-center gap-2">
      {/* While the share is live the row LEADS with the honest state: a calm
          dot (the success-dot fill — danger stays the error/destructive
          vocabulary) + the one-liner stating LIVE, OUTBOUND and
          nothing-recorded. A live region: the state change announces
          itself. */}
      {sharing && (
        <span role="status" className="inline-flex items-center gap-1.5 text-xs text-muted">
          <span aria-hidden="true" className="inline-block h-2 w-2 shrink-0 rounded-full bg-success" />
          {t('call.screenShare.live')}
        </span>
      )}
      {/* The visible text IS the accessible name for these four: it carries
          the STATE ("Mute"/"Turn camera off"/"Stop sharing"), while the
          title names the ACTION (the i18n'd a11y hint — an aria-label here
          would override the state-bearing name, which is exactly
          backwards). */}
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
      {/* Issue #400 (task 3) — the Devices affordance: one mount HERE gives
          both surfaces the popover (the row's one-wiring contract). The
          ghost labeled trigger + the anchored two-select surface live in
          the component (write-then-switch, honest revert on failure). */}
      <CallDevicesPopover peerId={peerId} onSwitchDevice={onSwitchDevice} />
      <button
        type="button"
        onClick={() => void onToggleScreenShare(peerId)}
        title={sharing ? t('call.aria.screenShareStop') : t('call.aria.screenShare')}
        className={
          buttonStyle(
            sharing ? 'danger' : 'secondary',
            sharing ? 'px-3 py-1.5 text-xs font-semibold' : 'px-3 py-1.5 text-xs font-medium',
          ) + ` ${ACTION_AREA}`
        }
      >
        {sharing ? t('call.screenShare.stop') : t('call.screenShare.start')}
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
