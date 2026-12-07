import { useState } from 'react'
import { useAppStore, type AppState } from '../../stores/useAppStore'
import { SettingsModal } from '../settings/SettingsModal'
import { StatusDot } from '../common/StatusDot'
import { MOBILE_HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { CloseIcon } from '../common/icons'
import { useT } from '../../i18n/index'

/**
 * Audit B2 — the two text actions on the error banner grow ≥40 px tall on
 * phones, and a long label (the secondary 'Or connect without relays'
 * shortcut) may wrap inside the button — a layout-only relief, the i18n
 * strings stay pinned.
 */
const MOBILE_ACTION_AREA =
  'max-sm:inline-flex max-sm:min-h-10 max-sm:items-center max-sm:whitespace-normal'

/**
 * Network error banner (RNF-07 — never an indistinguishable silence):
 * rendered at the top of the chat area while ANY active room sits in the
 * `error` state (tracker heuristic exhausted, §10.3). Non-blocking: it
 * offers the exact §10.3 text, an 'Open settings' shortcut to Settings →
 * Network (RF-07) and a dismiss control. A dismissal only hides the CURRENT set of
 * erroring rooms — a different room erroring (or the same room again after
 * recovering) brings the banner back.
 *
 * The same spot also surfaces the insecure-context notice (issue #43):
 * outside a secure context (plain HTTP on a LAN IP) Web Crypto and WebRTC
 * are unavailable, ChatLayout skips the #lobby auto-join up front instead
 * of letting it reject silently, and this banner explains why.
 *
 * Audit B2 — under 640 px the single non-wrapping row squeezed the pinned
 * §10.3 text into a sliver between the `shrink-0` buttons (a 17 px column
 * over 11 lines on a 375 px phone), so the banner stacks: the message group
 * (dot + text) takes a full-width row (`max-sm:basis-full`) and the actions
 * wrap to their own row below it, the ✕ dismiss trailing with a ≥40 px hit
 * area. Every new behavior is scoped to `max-sm:`, so at ≥640 px the single
 * row renders with the exact pre-B2 class list.
 */

/**
 * Fine selector: erroring room ids as a primitive (comma-joined).
 *
 * Issue #291 (R5) — a room latching `directPeerLost` is a disconnection the
 * user chose (the relays are parked), so it must never render as a network
 * error: the red banner skips exactly (and only) the latched rooms. Any
 * `error` from a non-direct cause still renders red — including one that
 * predates the toggle (the latch only arms over `searching` rooms), which
 * is why the filter keys on the latch, not on the mode.
 */
function selectErrorRoomIds(state: AppState): string {
  return Object.values(state.rooms)
    .filter((room) => room.status === 'error' && room.directPeerLost !== true)
    .map((room) => room.id)
    .join(',')
}

interface BannerState {
  /** joinedErrorIds snapshot the dismissal set was pruned against. */
  lastJoined: string
  /** Room ids this session has dismissed the banner for. */
  dismissed: string[]
}

export function NetworkErrorBanner(props: { onOpenManualDm?: () => void }) {
  const t = useT()
  const joinedErrorIds = useAppStore(selectErrorRoomIds)
  const [state, setState] = useState<BannerState>({ lastJoined: joinedErrorIds, dismissed: [] })
  const [settingsOpen, setSettingsOpen] = useState(false)
  // `isSecureContext` cannot flip without a reload, so a plain flag keeps
  // the insecure-context notice dismissed for the whole session.
  const [contextNoticeDismissed, setContextNoticeDismissed] = useState(false)
  const contextNoticeVisible = !window.isSecureContext && !contextNoticeDismissed

  const errorIds = joinedErrorIds === '' ? [] : joinedErrorIds.split(',')

  // A dismissal expires as soon as its room stops erroring, so the banner
  // reappears if the same room (or any other) errors again later. Derived
  // state is adjusted DURING render against the input snapshot (documented
  // React pattern) — no effect, no cascading render.
  if (joinedErrorIds !== state.lastJoined) {
    setState({
      lastJoined: joinedErrorIds,
      dismissed: state.dismissed.filter((id) => errorIds.includes(id)),
    })
  }

  const visibleIds = errorIds.filter((id) => !state.dismissed.includes(id))
  if (visibleIds.length === 0 && !settingsOpen && !contextNoticeVisible) return null

  const dismiss = () => {
    setState({ lastJoined: joinedErrorIds, dismissed: [...visibleIds] })
  }

  return (
    <>
      {contextNoticeVisible && (
        <div
          role="status"
          aria-label={t('chat.networkStatusAria')}
          className="flex items-center gap-2 border-b border-border bg-surface px-3 py-2 text-xs"
        >
          <StatusDot status="error" />
          <p className="min-w-0 flex-1 text-muted">{t('chat.insecureContextBanner')}</p>
          {/* Audit C4 — the dismissals are the ghost variant, the shortcut
              actions the secondary one; the B2 phone hit-area constants
              compose unchanged. */}
          <button
            type="button"
            onClick={() => setContextNoticeDismissed(true)}
            aria-label={t('common.dismissNotice')}
            title={t('common.dismissNotice')}
            className={buttonStyle('ghost', 'shrink-0 px-1 text-muted hover:text-text') + ` ${MOBILE_HIT_AREA}`}
          >
            <CloseIcon size={14} />
          </button>
        </div>
      )}
      {visibleIds.length > 0 && (
        <div
          role="status"
          aria-label={t('chat.networkStatusAria')}
          className="flex items-center gap-2 border-b border-border bg-surface px-3 py-2 text-xs max-sm:flex-wrap"
        >
          {/* Audit B2 — the message group owns a full row on phones
              (`max-sm:basis-full`), so the pinned §10.3 text keeps a
              readable width while the actions wrap to their own row below.
              At ≥640 px the group behaves exactly like the old direct
              flex-1 message (`flex min-w-0 flex-1 items-center gap-2`). */}
          <div className="flex min-w-0 flex-1 items-center gap-2 max-sm:basis-full">
            <StatusDot status="error" />
            <p className="min-w-0 flex-1 text-muted">{t('chat.networkErrorBanner')}</p>
          </div>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className={buttonStyle('secondary', 'shrink-0 px-2 py-1 font-medium') + ` ${MOBILE_ACTION_AREA}`}
          >
            {t('chat.openSettings')}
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
        </div>
      )}
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        initialTab="network"
      />
    </>
  )
}
