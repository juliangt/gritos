import { useT } from '../../i18n/index'
import { ACTION_AREA, MOBILE_HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { CloseIcon } from '../common/icons'

/**
 * Issue #386 (task 4, GAP B) — the public-branch disclosure banner: a
 * NAME-ONLY '#room' deep link can never carry the password (RF-05), so the
 * join landed in the public derivation branch even when the sender meant a
 * private room — and a POPULATED public namesake looks exactly like the
 * private room that was expected. The banner states that fact and the way
 * out: the button mounts the password-recovery section (JoinRoomPopover,
 * prefilled) for this room regardless of its status, so the recovery no
 * longer depends on the not-found heuristic exhausting (an empty swarm).
 * The RoomModeMismatchBanner mold verbatim (task 3): the calm
 * neutral-surface slot row (border-b, bg-surface, text-xs, the B2 phone
 * stacking) and none of the red banner's vocabulary — a security fact, not
 * a network error.
 *
 * Presentational by contract: ChatLayout owns the visibility gate (the
 * `linkedPublicJoin` seam matching the active room's name) and both actions,
 * so this component renders exactly when told and reports the button/✕
 * presses through `onOpenForm`/`onDismiss`. Dismissing clears the store seam
 * itself — the disclosure is one-shot per linked join.
 */

export function LinkedPublicJoinBanner(props: {
  /** The RF-02-normalized linked room name (the banner's {name}). */
  name: string
  /** Mounts the password-recovery section for this room. */
  onOpenForm: () => void
  /** Clears the `linkedPublicJoin` seam and the form-open state. */
  onDismiss: () => void
}) {
  const t = useT()
  return (
    // Calm by contract: the RoomModeMismatchBanner slot classes verbatim —
    // the neutral surface row with the B2 phone stacking (`max-sm:flex-wrap`
    // + the full-width message row). Its own row is the only layout shift.
    <div
      role="status"
      className="flex items-center gap-2 border-b border-border bg-surface px-3 py-2 text-xs max-sm:flex-wrap"
    >
      <p className="min-w-0 flex-1 text-muted max-sm:basis-full">
        {t('chat.linkedPublicJoinBanner', { name: props.name })}
      </p>
      <button
        type="button"
        onClick={props.onOpenForm}
        className={buttonStyle('secondary', 'shrink-0 px-2.5 py-1') + ` ${ACTION_AREA}`}
      >
        {t('chat.linkedPublicJoinOpenForm')}
      </button>
      <button
        type="button"
        onClick={props.onDismiss}
        aria-label={t('chat.linkedPublicJoinDismiss')}
        title={t('chat.linkedPublicJoinDismiss')}
        className={buttonStyle('ghost', 'shrink-0 px-1 text-muted hover:text-text') + ` ${MOBILE_HIT_AREA}`}
      >
        <CloseIcon size={14} />
      </button>
    </div>
  )
}
