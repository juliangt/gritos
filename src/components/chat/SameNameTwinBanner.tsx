import { useT } from '../../i18n/index'
import { ACTION_AREA, MOBILE_HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { CloseIcon } from '../common/icons'

/**
 * Issue #396 (task 2) — the same-name coexistence banner: a KEYED join
 * (password or sealed) through the shared `joinRoomFocused` seam resolved
 * while an ACTIVE PUBLIC room of the same name stayed joined (the sidebar
 * rows read identically — both '#lobby' — so the overlap is invisible in
 * the list). The banner states the fact honestly and offers the way out:
 * the leave button exits the PUBLIC twin through the same manager path the
 * sidebar's room ✕ uses — never automatically; the click is the explicit
 * user action (no confirmation dialog, one press, one leave).
 *
 * Presentational by contract, the LinkedPublicJoinBanner mold verbatim
 * (the #386 banner, itself the RoomModeMismatchBanner mold): ChatLayout
 * owns the visibility gate (the `sameNamePublicTwin` seam matching the
 * active room's name, the active room being keyed, and the twin record
 * still existing — derived each render) and both actions, so this
 * component renders exactly when told and reports the [Leave]/✕ presses
 * through `onLeave`/`onDismiss`. The {mode} word reuses the header badge's
 * own `chat.modeBadge*` vocabulary (one concept, one word — the banner and
 * the badge it sits under can never disagree).
 */

export function SameNameTwinBanner(props: {
  /** The normalized room name both records share (the banner's {name}). */
  name: string
  /** The ACTIVE room's keyed mode — the banner's {mode} word. */
  mode: 'private' | 'sealed'
  /** Leaves the PUBLIC twin room (the seam's `publicRoomId` target). */
  onLeave: () => void
  /** Clears the `sameNamePublicTwin` seam (one-shot per overlap). */
  onDismiss: () => void
}) {
  const t = useT()
  return (
    // Calm by contract: the LinkedPublicJoinBanner slot classes verbatim —
    // the neutral surface row with the B2 phone stacking (`max-sm:flex-wrap`
    // + the full-width message row). A security fact, not a network error.
    <div
      role="status"
      className="flex items-center gap-2 border-b border-border bg-surface px-3 py-2 text-xs max-sm:flex-wrap"
    >
      <p className="min-w-0 flex-1 text-muted max-sm:basis-full">
        {t('chat.sameNameTwinBanner', {
          name: props.name,
          mode: props.mode === 'private' ? t('chat.modeBadgePrivate') : t('chat.modeBadgeSealed'),
        })}
      </p>
      <button
        type="button"
        onClick={props.onLeave}
        aria-label={t('chat.sameNameTwinLeaveAria', { name: props.name })}
        className={buttonStyle('secondary', 'shrink-0 px-2.5 py-1') + ` ${ACTION_AREA}`}
      >
        {t('chat.sameNameTwinLeave', { name: props.name })}
      </button>
      <button
        type="button"
        onClick={props.onDismiss}
        aria-label={t('chat.sameNameTwinDismiss')}
        title={t('chat.sameNameTwinDismiss')}
        className={buttonStyle('ghost', 'shrink-0 px-1 text-muted hover:text-text') + ` ${MOBILE_HIT_AREA}`}
      >
        <CloseIcon size={14} />
      </button>
    </div>
  )
}
