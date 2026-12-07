import { useState } from 'react'
import { useAppStore, type AppState } from '../../stores/useAppStore'
import { MOBILE_HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { CloseIcon } from '../common/icons'
import { useT } from '../../i18n/index'

/**
 * Issue #291 (task 4) — the two direct-mode view pieces, one module:
 *
 * `DirectModeChip` (R6) — the display-only header pill shown while the
 * session's direct mode keeps the relays parked. It rides the header status
 * group of EVERY room and DM surface (ChatHeader and DmHeader mount it next
 * to the connection status), because the user must always be able to tell
 * why no new peer can arrive. Shape (the bordered pill) and visible text
 * carry the state — never color alone (WCAG 1.4.1) — and the styling stays
 * deliberately calm: muted border, muted text, no status-token colors.
 * Display-only in v1 (issue Open question 1): it is a span, not a button,
 * so the hit-area rules do not apply.
 *
 * `DirectModeBanner` (R5) — the calm per-room "peer lost" banner for the
 * slot NetworkErrorBanner owns. A parked relay pool is a state the user
 * CHOSE, so this never renders the red banner's vocabulary: no error
 * StatusDot, no danger/warning token — neutral surface, muted text — with
 * one primary action (`chat.directPeerLostReenable`) in the shared accent
 * CTA style (Join/Send's own, never red) that turns the mode off through
 * the store's `setDirectMode` (the single UI entry, the same path
 * Settings → Network will use in task 5) and a dismiss control.
 *
 * The banner renders while ANY active room latches `directPeerLost` — the
 * same "any room" window the sibling NetworkErrorBanner opens — and the
 * Task 2 lifecycle guarantees a set latch exists only while the mode holds
 * (a peer join, the re-enable pass or leaving the room clears it), so no
 * separate `directMode` gate is needed. The per-room dismissal set follows
 * the NetworkErrorBanner pattern exactly: a dismissal expires as soon as
 * its room stops being latched, so a later re-latch re-announces.
 *
 * R5 ordering: ChatLayout renders the red banner first and this second —
 * `selectErrorRoomIds` skips latched rooms, so the two are mutually
 * exclusive per room; the fixed order keeps the shared slot deterministic.
 */

/**
 * Audit B2 — the banner's text action grows ≥40 px tall on phones and a
 * long label may wrap inside the button: the NetworkErrorBanner's exact
 * layout-only relief, mirrored so both banners in the slot behave
 * identically (the i18n strings stay pinned).
 */
const MOBILE_ACTION_AREA =
  'max-sm:inline-flex max-sm:min-h-10 max-sm:items-center max-sm:whitespace-normal'

/** Fine selector: direct-latched room ids as a primitive (comma-joined). */
function selectDirectLostRoomIds(state: AppState): string {
  return Object.values(state.rooms)
    .filter((room) => room.directPeerLost === true)
    .map((room) => room.id)
    .join(',')
}

interface BannerState {
  /** joinedLostIds snapshot the dismissal set was pruned against. */
  lastJoined: string
  /** Room ids this session has dismissed the banner for. */
  dismissed: string[]
}

export function DirectModeChip() {
  const t = useT()
  const directMode = useAppStore((state) => state.directMode)
  if (!directMode) return null
  return (
    // The lock-marker pattern (role="img" + aria-label/title): the long
    // honest sentence is the chip's accessible name and tooltip, the small
    // visible label stays the calm one-word text.
    <span
      role="img"
      aria-label={t('chat.directChipAria')}
      title={t('chat.directChipAria')}
      className="inline-flex shrink-0 items-center rounded-full border border-border px-2 py-0.5 text-xs text-muted"
    >
      {t('chat.directChip')}
    </span>
  )
}

export function DirectModeBanner() {
  const t = useT()
  const setDirectMode = useAppStore((state) => state.setDirectMode)
  const joinedLostIds = useAppStore(selectDirectLostRoomIds)
  const [state, setState] = useState<BannerState>({ lastJoined: joinedLostIds, dismissed: [] })

  const lostIds = joinedLostIds === '' ? [] : joinedLostIds.split(',')

  // Same derived-state-during-render pattern as the sibling banner: a
  // dismissal expires as soon as its room stops being latched, so the
  // banner reappears if the same room (or any other) re-latches later.
  if (joinedLostIds !== state.lastJoined) {
    setState({
      lastJoined: joinedLostIds,
      dismissed: state.dismissed.filter((id) => lostIds.includes(id)),
    })
  }

  const visibleIds = lostIds.filter((id) => !state.dismissed.includes(id))
  if (visibleIds.length === 0) return null

  const dismiss = () => {
    setState({ lastJoined: joinedLostIds, dismissed: [...visibleIds] })
  }

  return (
    // Calm by contract: the exact NetworkErrorBanner slot classes MINUS the
    // error vocabulary — neutral surface, muted text, no status dot. The
    // B2 phone stacking (`max-sm:flex-wrap` + the full-width message row)
    // is mirrored class for class.
    <div
      role="status"
      className="flex items-center gap-2 border-b border-border bg-surface px-3 py-2 text-xs max-sm:flex-wrap"
    >
      <p className="min-w-0 flex-1 text-muted max-sm:basis-full">
        {t('chat.directPeerLostBanner')}
      </p>
      <button
        type="button"
        onClick={() => setDirectMode(false)}
        className={
          buttonStyle('primary', 'shrink-0 px-2 py-1 font-medium') + ` ${MOBILE_ACTION_AREA}`
        }
      >
        {t('chat.directPeerLostReenable')}
      </button>
      <button
        type="button"
        onClick={dismiss}
        aria-label={t('common.dismissNotice')}
        title={t('common.dismissNotice')}
        className={
          buttonStyle('ghost', 'shrink-0 px-1 text-muted hover:text-text') + ` ${MOBILE_HIT_AREA}`
        }
      >
        <CloseIcon size={14} />
      </button>
    </div>
  )
}
