import { useT } from '../../i18n/index'
import { MOBILE_HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { CloseIcon } from '../common/icons'

/**
 * Issue #386 (task 3, GAP A) — the one-shot room-mode convergence banner:
 * rendered while the ACTIVE room latches the `modeMismatch` flag (a peer of
 * a DIFFERENT room mode announced itself into this swarm and was ignored at
 * the app layer — see the manager's convergence gate). The IceBlockedBanner
 * mold verbatim: the calm neutral-surface slot row (border-b, bg-surface,
 * text-xs, the B2 phone stacking) and none of the red banner's vocabulary —
 * this is a security fact, not a network error.
 *
 * Presentational by contract: ChatLayout owns the visibility gate
 * (`activeRoom.modeMismatch === true`) and the per-room dismissal set, so
 * this component renders exactly when told and reports the ✕ press through
 * `onDismiss`. One sentence, one way out; no protocol details (the
 * iceBlocked copy's register).
 */

export function RoomModeMismatchBanner(props: { onDismiss: () => void }) {
  const t = useT()
  return (
    // Calm by contract: the IceBlockedBanner slot classes verbatim — the
    // neutral surface row with the B2 phone stacking (`max-sm:flex-wrap` +
    // the full-width message row). Its own row is the only layout shift.
    <div
      role="status"
      className="flex items-center gap-2 border-b border-border bg-surface px-3 py-2 text-xs max-sm:flex-wrap"
    >
      <p className="min-w-0 flex-1 text-muted max-sm:basis-full">
        {t('chat.modeMismatchBanner')}
      </p>
      <button
        type="button"
        onClick={props.onDismiss}
        aria-label={t('chat.modeMismatchDismiss')}
        title={t('chat.modeMismatchDismiss')}
        className={buttonStyle('ghost', 'shrink-0 px-1 text-muted hover:text-text') + ` ${MOBILE_HIT_AREA}`}
      >
        <CloseIcon size={14} />
      </button>
    </div>
  )
}
