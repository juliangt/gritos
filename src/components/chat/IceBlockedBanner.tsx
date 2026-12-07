import { useState } from 'react'
import { useAppStore, type AppState } from '../../stores/useAppStore'
import { SettingsModal } from '../settings/SettingsModal'
import { MOBILE_HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { CloseIcon } from '../common/icons'
import { useT } from '../../i18n/index'

/**
 * Issue #295 (task 4, R3/R5/R8) — the calm blocked-diagnostic banner, the
 * third sibling in the slot NetworkErrorBanner (the red one) and
 * DirectModeBanner own: rendered while ANY active room latches the
 * `iceBlocked` verdict (peers are being found but the WebRTC handshakes
 * keep failing over healthy relays — the CGNAT/corporate-firewall case).
 * `iceBlocked` is a latch, NOT a `RoomStatus`: `error` keeps meaning
 * "relays unreachable", so this banner never renders the red vocabulary —
 * neutral surface, muted text, no error StatusDot, no danger/warning token,
 * exactly the DirectModeBanner's calm slot classes (including the B2 phone
 * stacking, mirrored class for class).
 *
 * R8 — the sentence discriminates on the LIBRARY-computed `turnConfigured`
 * flag the latch carries (plumbed, not inferred): without a TURN server the
 * banner recommends adding one; with one configured it recommends verifying
 * its URLs and credentials instead.
 *
 * R5 — the banner always offers the two paths forward: the primary
 * "Add a TURN server" opens Settings → Network (the banner mounts its own
 * `SettingsModal` instance with `initialTab="network"`, the
 * NetworkErrorBanner's exact pattern — the shell's shared instance renders
 * only through useUiStore, and the two never fight), and the secondary
 * manual-connect shortcut reuses the NetworkErrorBanner's
 * `wizard.bannerShortcut` action (its caller-supplied `onOpenManualDm`
 * handler — the same "one wizard instance at ChatLayout level" seam).
 *
 * The per-room dismissal set follows the sibling pattern exactly: a
 * dismissal expires as soon as its room stops being latched, so a later
 * re-latch re-announces. Slot priority (R3): error > iceBlocked > peerless
 * — the selector skips `error` rooms (the red banner owns those, and a
 * later relay death over a latched room must surface red), ChatLayout
 * renders this between the red and the direct-mode banners, and a merely
 * peerless room renders no banner at all (the peerless hint rides the
 * status dot).
 */

/**
 * Audit B2 — the banner's text actions grow ≥40 px tall on phones and a
 * long label may wrap inside the button: the siblings' exact layout-only
 * relief, mirrored so all three banners in the slot behave identically
 * (the i18n strings stay pinned).
 */
const MOBILE_ACTION_AREA =
  'max-sm:inline-flex max-sm:min-h-10 max-sm:items-center max-sm:whitespace-normal'

/**
 * Fine selector: ice-blocked room ids as a primitive (comma-joined).
 * R3's priority rule lives here: a room sitting in `error` is skipped —
 * the red banner owns `error`, and the blocked latch stays meaningful only
 * over healthy relays (a relay death flips the room to `error` without
 * clearing the latch).
 */
function selectIceBlockedRoomIds(state: AppState): string {
  return Object.values(state.rooms)
    .filter((room) => room.iceBlocked === true && room.status !== 'error')
    .map((room) => room.id)
    .join(',')
}

/**
 * R8 — the first non-error latched room's `turnConfigured` flag, as the
 * primitive the text variant renders from. Rooms share one iceServers
 * setting, so the latches agree in practice; taking the first visible room
 * keeps the selector primitive and honest.
 */
function selectTurnConfigured(state: AppState): boolean {
  const first = Object.values(state.rooms).find(
    (room) => room.iceBlocked === true && room.status !== 'error',
  )
  return first?.iceTurnConfigured === true
}

interface BannerState {
  /** joinedBlockedIds snapshot the dismissal set was pruned against. */
  lastJoined: string
  /** Room ids this session has dismissed the banner for. */
  dismissed: string[]
}

export function IceBlockedBanner(props: { onOpenManualDm?: () => void }) {
  const t = useT()
  const joinedBlockedIds = useAppStore(selectIceBlockedRoomIds)
  const turnConfigured = useAppStore(selectTurnConfigured)
  const [state, setState] = useState<BannerState>({ lastJoined: joinedBlockedIds, dismissed: [] })
  const [settingsOpen, setSettingsOpen] = useState(false)

  const blockedIds = joinedBlockedIds === '' ? [] : joinedBlockedIds.split(',')

  // Same derived-state-during-render pattern as the sibling banners: a
  // dismissal expires as soon as its room stops being latched, so the
  // banner reappears if the same room (or any other) re-latches later.
  if (joinedBlockedIds !== state.lastJoined) {
    setState({
      lastJoined: joinedBlockedIds,
      dismissed: state.dismissed.filter((id) => blockedIds.includes(id)),
    })
  }

  const visibleIds = blockedIds.filter((id) => !state.dismissed.includes(id))
  if (visibleIds.length === 0 && !settingsOpen) return null

  const dismiss = () => {
    setState({ lastJoined: joinedBlockedIds, dismissed: [...visibleIds] })
  }

  return (
    // Calm by contract: the DirectModeBanner slot classes verbatim — the
    // neutral surface row with the B2 phone stacking (`max-sm:flex-wrap` +
    // the full-width message row) and none of the red banner's vocabulary.
    <div
      role="status"
      className="flex items-center gap-2 border-b border-border bg-surface px-3 py-2 text-xs max-sm:flex-wrap"
    >
      <p className="min-w-0 flex-1 text-muted max-sm:basis-full">
        {turnConfigured ? t('chat.iceBlockedBannerWithTurn') : t('chat.iceBlockedBannerNoTurn')}
      </p>
      {/* R5 — both paths forward always ride the banner: the primary
          "Add a TURN server" opens Settings → Network (the app's connectivity
          home, where the TURN rows live), the secondary manual-connect
          shortcut is the red banner's own action. */}
      <button
        type="button"
        onClick={() => setSettingsOpen(true)}
        className={buttonStyle('primary', 'shrink-0 px-2 py-1 font-medium') + ` ${MOBILE_ACTION_AREA}`}
      >
        {t('chat.iceBlockedAddTurn')}
      </button>
      {props.onOpenManualDm !== undefined && (
        <button
          type="button"
          onClick={props.onOpenManualDm}
          title={t('wizard.inviteEntryTitle')}
          className={buttonStyle('secondary', 'shrink-0 px-2 py-1 font-medium') + ` ${MOBILE_ACTION_AREA}`}
        >
          {t('wizard.bannerShortcut')}
        </button>
      )}
      <button
        type="button"
        onClick={dismiss}
        aria-label={t('common.dismissNotice')}
        title={t('common.dismissNotice')}
        className={buttonStyle('ghost', 'shrink-0 px-1 text-muted hover:text-text') + ` ${MOBILE_HIT_AREA}`}
      >
        <CloseIcon size={14} />
      </button>
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        initialTab="network"
      />
    </div>
  )
}
