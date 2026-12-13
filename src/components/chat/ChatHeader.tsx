import { useCallback, useRef, useState } from 'react'
import type { Room } from '../../stores/useAppStore'
import { roomLinkDetail, roomModeBadge, roomStatusText } from '../../lib/rooms'
import { useT, type TranslationKey } from '../../i18n/index'
import { useUiStore } from '../../stores/useUiStore'
import {
  GearIcon,
  GlobeIcon,
  LockIcon,
  MenuIcon,
  QrCodeIcon,
  ShareIcon,
  ShieldIcon,
  UsersIcon,
} from '../common/icons'
import { StatusDot } from '../common/StatusDot'
import { MOBILE_HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { DirectModeChip } from './DirectModeBanner'
import { QrSharePopover } from './QrSharePopover'
import { RoomSwitcher } from './RoomSwitcher'
import { TranscriptExportButton } from './TranscriptExportButton'
import { useRoomShare, type RoomShare } from '../../hooks/useRoomShare'
import { renderInPortal, useAnchoredPopover } from '../../hooks/useAnchoredPopover'

/**
 * Issue #386 (task 6) — the mode badge's i18n seams, keyed by the
 * `roomModeBadge` result: the words repeat the join popover's segments
 * verbatim (Public/Private ride the onboarding labels, Sealed rides
 * `sidebar.sealedRoomLabel`) and the titles are the modes' honest one-line
 * contracts (title AND accessible name). Typed records, so a key rename is
 * a compile error.
 */
const MODE_BADGE_WORD_KEYS: Record<'public' | 'private' | 'sealed', TranslationKey> = {
  public: 'chat.modeBadgePublic',
  private: 'chat.modeBadgePrivate',
  sealed: 'chat.modeBadgeSealed',
}

const MODE_BADGE_TITLE_KEYS: Record<'public' | 'private' | 'sealed', TranslationKey> = {
  public: 'chat.modeBadgePublicTitle',
  private: 'chat.modeBadgePrivateTitle',
  sealed: 'chat.modeBadgeSealedTitle',
}

/**
 * Issue #396 (task 3) — the badge's per-mode glyph: globe (public — findable
 * by anyone with the name), lock (private — the password marker the h1
 * already uses) and shield (sealed — findable by name, contents sealed; NOT
 * an eye-off, a sealed room is not hidden per `sidebar.sealedMetadataNote`).
 * Decoration only (IconBase is aria-hidden): the badge span keeps the honest
 * contract as its accessible name. Typed record, like the key records — all
 * three icons share the exact `IconProps` signature.
 */
const MODE_BADGE_ICONS: Record<'public' | 'private' | 'sealed', typeof GlobeIcon> = {
  public: GlobeIcon,
  private: LockIcon,
  sealed: ShieldIcon,
}

/**
 * Issue #396 (task 3) — the persistent legend's i18n seams, one key per
 * `roomModeBadge` result: each sentence states the mode AND its honest
 * meaning (the same contracts the `*Title` tooltips carry, spelled out), so
 * the mode is impossible to miss. Typed record, so a key rename is a
 * compile error.
 */
const MODE_LEGEND_KEYS: Record<'public' | 'private' | 'sealed', TranslationKey> = {
  public: 'chat.modeLegendPublic',
  private: 'chat.modeLegendPrivate',
  sealed: 'chat.modeLegendSealed',
}

/** Width + 8px right margin for clamping the mode info popover inside narrow viewports. */
const INFO_POPOVER_MAX_RIGHT_PX = 296

/**
 * Main-area header (spec §10.1/§10.3): '#name' with the 🔒 marker, the
 * connection status text (RF-05: a password room that exhausts the
 * heuristic without peers shows the single not-found message), the sidebar
 * toggle, the share affordance (issue #41: navigator.share with a
 * clipboard fallback; the link carries only the room name) with the QR
 * invite popover next to it (issue #100: same link, scannable) and the
 * settings entry (RF-07 modal).
 *
 * Audit E1 — the header states each fact once. The peer count is not a
 * separate element (the old desktop-only `· N peers` span duplicated the
 * count the §10.3 status text already carries: 'Connected · N people with
 * you', audit H4 wording); and in the tracker-error state the header shows the short
 * `chat.statusErrorShort` label instead of repeating the NetworkErrorBanner
 * sentence — the banner owns the detail, and the status dot's
 * tooltip/accessible name carries the full §10.3 sentence (`errorDetail`)
 * so nothing is lost, even with the banner dismissed. The share button
 * takes over the `ml-auto` that pushed the trailing action cluster to the
 * right edge (`sm:` only, so the B1 phone rows stay left-packed).
 *
 * Audit H1 — the status dot carries the issue #125 peerless nuance: when
 * the room latched `peerlessHint` (still `searching`, so the pinned status
 * text stays untouched) the "may be empty" information rides the dot's
 * accessible name/title instead of stacking a second alarm line under the
 * status text — the default empty room reads as ONE calm status line.
 *
 * Audit H2 — the clipboard fallback's «Link copied» feedback left the
 * header for the shared feedback toast (success kind); the old transient
 * span also shifted the header rows every time it appeared. A denied
 * clipboard — previously swallowed silently — shows the honest warning
 * toast instead (`common.copyFailed`). The navigator.share path keeps its
 * catch: a dismissed share sheet is the user's choice, nothing to report.
 *
 * Audit B1 — under 640 px the single non-wrapping row truncated the room
 * title to a couple of characters, so the header wraps into two rows: row 1
 * keeps ☰ + the room title + the action buttons; row 2 is the status group
 * (`order-last basis-full`), where the status text wraps instead of
 * truncating. At ≥640 px (`sm:`) the single §10.1 row comes back with the
 * exact same element order as before.
 *
 * Audit D11 — the share action and the QR-open state moved into the
 * `useRoomShare` hook (the reusable seam the empty room's feed CTAs drive
 * too). This header stays the QR POPOVER'S OWNER (its suites pin it here):
 * when the caller supplies a `share` instance (ChatLayout's, shared with
 * MessageFeed) the header's buttons drive it; standalone renders fall back
 * to the header's own hook instance — identical behavior either way, the
 * share/toast logic itself exists only in the hook.
 *
 * Audit E2 — with the desktop sidebar collapsed there is no room switcher
 * and no unread visibility outside the sidebar, so the header renders the
 * compact `RoomSwitcher` right after the ☰ toggle. The caller owns the
 * scope (ChatLayout passes `!isMobile && sidebarCollapsed`), so on mobile
 * — where the ☰ opens the drawer and B1's two-row layout rules — the
 * switcher never renders at all.
 *
 * Audit E4 — the ⚙ entry no longer owns a local settings state + modal
 * instance: it flips the shared `useUiStore.settingsOpen` seam and ChatLayout
 * renders THE one `<SettingsModal>` for the shell (the sidebar identity
 * footer's menu opens the same instance).
 *
 * Issue #386 (task 6) — the room-mode badge rides the title row right after
 * the '#name': one always-on Public/Private/Sealed word (plus the mode's
 * honest tooltip/accessible name) so a silent public-branch downgrade — a
 * `#room=` link — or any same-name mode confusion is visible at a glance,
 * in every session. The word derives from the room record (`roomModeBadge`:
 * sealed beats private defensively) and follows THAT record, so it flips on
 * leave→rejoin in another mode.
 *
 * Issue #396 (task 3) — the badge alone was reported as too small to be
 * noticed, so the mode is now stated twice, both times ALWAYS: the badge is
 * enlarged (mode glyph + word, semibold, still the untruncatable `shrink-0
 * whitespace-nowrap` pill) and a persistent one-line legend renders as the
 * header's last full-width row — desktop and mobile — stating the mode and
 * its honest meaning (chat.modeLegend*). A status line, not a banner: no
 * dismissal, no alert styling. Both derive from the SAME `mode` value, so
 * the sealed-beats-private precedence holds for the pair.
 *
 * Issue #390 (task 2) — the transcript export entry joins the trailing
 * action cluster (after the QR trigger, before the always-on ⚙): the shared
 * `TranscriptExportButton` opened for the active room with its '#name'
 * label, room name and feed — read-only over memory (AC4); the component
 * owns the contract, this header only passes the room's facts.
 *
 * Issue #389 (task 2) — the session topic rides under the header rows as
 * one truncated full-width line (after the #396 legend, the header's last
 * child): set → visible with the full text in title + accessible name,
 * cleared → gone. Room-only (DmHeader untouched — topics are a room
 * concept); the value is read fresh from the room record, so a live
 * `topic` update re-renders without local state.
 */
export function ChatHeader(props: {
  room: Room | null
  onToggleSidebar: () => void
  /** Audit D11 — the shared seam; omitted → the header's own instance. */
  share?: RoomShare
  /** Audit E2 — desktop + collapsed sidebar only; omitted → never rendered. */
  showSwitcher?: boolean
  /** Issue #425 — omit the header ⚙ when the open desktop sidebar exposes Settings. */
  hideSettings?: boolean
  /** Issue #425 (task 5) — whether the contextual Participants panel/drawer is open. */
  participantsOpen?: boolean
  /** Issue #425 (task 5) — toggles the contextual Participants panel/drawer. */
  onToggleParticipants?: () => void
}) {
  const t = useT()
  // Audit E4 — the ⚙ flips the SHARED settings seam (useUiStore.settingsOpen):
  // ChatLayout renders the one `<SettingsModal>` for the whole shell, so the
  // header and the sidebar identity footer open the same instance without
  // ever double-mounting it.
  const openSettings = useUiStore((state) => state.openSettings)
  // Audit D11 — the local instance backs standalone renders (tests); when
  // the caller passes the shared one, this one simply stays dormant.
  const localShare = useRoomShare(props.room)
  const share = props.share ?? localShare
  // Issue #386 (task 6) — the badge's mode, derived once from the room
  // record (pure, i18n-free); null tracks the no-room branch, where no
  // badge renders.
  const mode = props.room === null ? null : roomModeBadge(props.room)
  // Issue #396 (task 3) — the badge's per-mode glyph, resolved from the SAME
  // `mode` (so the legend and the icon can never disagree with the word).
  const BadgeIcon = mode === null ? null : MODE_BADGE_ICONS[mode]
  // Issue #389 (task 2) — the session topic, read fresh from the room record
  // (ChatLayout derives `activeRoom` from `rooms[activeView.id]` on every
  // render, and the task-1 fold replaces the record, so a live `topic` update
  // re-renders this header without any local state). Defensive re-check of
  // the task-1 normalization: `null`/`undefined` AND an empty string all mean
  // "no topic" → the line stays hidden; anything else renders verbatim.
  // Room-only by construction: topics are a room concept (the /topic command
  // refuses in DMs), so DmHeader never sees this.
  const topic =
    props.room === null ||
    typeof props.room.topic !== 'string' ||
    props.room.topic.length === 0
      ? null
      : props.room.topic
  const linkDetail = props.room === null ? null : roomLinkDetail(props.room)

  // Issue #425 (task 2) — interactive mode/info popover anchored to the
  // mode badge pill. Scoped to the active room id so switching rooms closes
  // any open popover automatically without an effect.
  const badgeRef = useRef<HTMLButtonElement>(null)
  const [infoState, setInfoState] = useState<{ roomId: string | null; open: boolean }>({
    roomId: null,
    open: false,
  })
  const infoOpen = props.room !== null && infoState.open && infoState.roomId === props.room.id
  const closeInfo = useCallback(() => {
    setInfoState({ roomId: null, open: false })
  }, [])
  const {
    popoverRef: infoPopoverRef,
    pos: infoPos,
    openAt: openInfoAt,
  } = useAnchoredPopover({
    open: infoOpen,
    onClose: closeInfo,
    insideRefs: [badgeRef],
    returnFocusRef: badgeRef,
  })
  const toggleInfo = () => {
    if (props.room === null) return
    if (badgeRef.current !== null) openInfoAt(badgeRef.current)
    const roomId = props.room.id
    setInfoState((prev) => ({
      roomId,
      open: !(prev.open && prev.roomId === roomId),
    }))
  }

  return (
    // Audit B1 — `flex-wrap` lets the status group take its own full-width
    // row under 640 px; row-gap keeps the two rows separated. Audit B5 —
    // the old `py-2` splits so the top keeps its 0.5rem floor but grows to
    // the notch inset in standalone mode (`pt-safe-*`, index.css; 0
    // elsewhere, so browser/desktop layouts are unchanged).
    <header className="flex flex-wrap items-center gap-2 border-b border-border bg-surface-glass px-3 pt-safe-2 pb-2">
      {/* Audit C4 — the header's quiet icon controls are the ghost variant,
          composed with the B1/B2 phone hit area (the compact desktop control
          is unchanged). */}
      <button
        type="button"
        onClick={props.onToggleSidebar}
        aria-label={t('chat.toggleSidebarAria')}
        title={t('chat.toggleSidebarTitle')}
        className={buttonStyle('ghost', 'px-1.5 py-1') + ` ${MOBILE_HIT_AREA}`}
      >
        <MenuIcon />
      </button>

      {/* Audit E2 — the collapsed-sidebar room switcher sits directly after
          the ☰ toggle; the caller scopes it to desktop + collapsed, so the
          B1 phone rows and the mobile drawer never see it. */}
      {props.showSwitcher === true && <RoomSwitcher />}

      {props.room === null ? (
        <h1 className="text-base font-semibold">gritos</h1>
      ) : (
        <>
          {/* Audit B1 — the title shares row 1 only with fixed-size elements
              (the buttons and the mode badge), so `min-w-0 truncate` under
              real width pressure still leaves a readable name: the status
              text is the element that yields.
              Audit C7 — the title sits at the top of the type scale
              (16px/600) instead of sharing the 14px body size. */}
          <h1 className="min-w-0 truncate text-base font-semibold">
            #{props.room.name}
            {props.room.hasPassword && (
              <span
                role="img"
                aria-label={t('common.encryptedRoomAria')}
                title={t('common.encryptedRoomTitle')}
              >
                {' '}
                <LockIcon size={14} className="inline-block align-[-2px]" />
              </span>
            )}
          </h1>
          {/* Issue #386 (task 6) — the persistent room-mode badge, row 1
              immediately after the '#name' (on phones it rides the B1 title
              row): every active room states its mode at the very top, ALWAYS,
              so a silent public-branch downgrade (a `#room=` link) or any
              same-name mode confusion is visible at a glance. The visible
              word follows the join popover's segments (the MODE_BADGE_*
              records); the honest one-line tooltip is the accessible name
              too (role="img", the DirectModeChip/lock-marker pattern — NOT
              aria-hidden: the mode is real information, metadata the popover
              already announces). `shrink-0 whitespace-nowrap` keeps the mode
              readable under width pressure — the TITLE yields, never the
              badge. The 🔒 marker inside the h1 stays untouched: the badge
              is additive and coexists with it (a malformed sealed+password
              record still reads sealed, never leaks 'private').
              Issue #396 (task 3) — the #386 word-only pill was reported as
              too small to be noticed, so the badge now leads with the mode's
              glyph (MODE_BADGE_ICONS: globe/lock/shield) and the word renders
              semibold: still a calm pill, but a glance can no longer miss it.
              The a11y contract is untouched (role="img" + title/aria-label). */}
          {mode !== null && BadgeIcon !== null && (
            <button
              ref={badgeRef}
              type="button"
              onClick={toggleInfo}
              aria-label={t(MODE_BADGE_TITLE_KEYS[mode])}
              title={t(MODE_BADGE_TITLE_KEYS[mode])}
              aria-expanded={infoOpen}
              aria-haspopup="dialog"
              className={`inline-flex min-h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-border bg-bg/60 px-2.5 py-0.5 text-xs font-semibold text-muted hover:border-border-strong hover:text-text ${MOBILE_HIT_AREA}`}
            >
              <BadgeIcon size={12} />
              {t(MODE_BADGE_WORD_KEYS[mode])}
            </button>
          )}
          {/* Audit B1 — the status group is one full-width row on phones
              (after the action row via `order-last basis-full`): the §10.3
              text wraps there (`sm:truncate` keeps the desktop ellipsis) so
              the searching/not-found wording stays readable. Audit H1 — ONE
              status line: the issue #125 peerless nuance rides the dot's
              accessible name/title (StatusDot), never a stacked span. Audit
              E1 — in the tracker-error state the visible text is the short
              `chat.statusErrorShort` label (roomStatusText), and the dot's
              tooltip/accessible name carries the full §10.3 sentence so the
              banner stays the only place repeating it. Issue #295 (R6) — a
              connected room appends the transport fact to the same line
              (roomStatusText → the sampled `linkSummary`), and the dot's
              tooltip/accessible name gains the per-peer detail
              (roomLinkDetail); the blocked latch (R3) swaps the dot's
              name/tooltip for the blocked fragments while the spinner
              shape stays, and the recovering latch (issue #301) swaps them
              for the "Reconnecting…" fragments the same way — the banner
              slot's priority order, one dot. */}
          <div className="order-last flex min-w-0 basis-full items-center gap-2 max-sm:flex-wrap sm:order-none sm:basis-auto">
            <StatusDot
              status={props.room.status}
              peerless={props.room.peerlessHint === true}
              iceBlocked={props.room.iceBlocked === true}
              netRecovering={props.room.netRecovering === true}
              linkDetail={roomLinkDetail(props.room) ?? undefined}
              errorDetail={
                props.room.status === 'error' && !props.room.hasPassword
                  ? t('chat.networkErrorBanner')
                  : undefined
              }
            />
            <span className="min-w-0 text-xs text-muted sm:truncate">
              {roomStatusText(props.room)}
            </span>
            {/* Issue #291 (R6) — the direct-mode chip rides the status group
                of every room surface, next to the connection status, for as
                long as the mode parks the relays: one element in the group,
                so it renders in the §10.1 desktop row AND in B1's full-width
                phone status row (the group keeps its order-last/basis-full
                classes; the chip may wrap to its own line under real width
                pressure, `max-sm:flex-wrap` already allows it). Display-only
                v1 — see DirectModeChip. */}
            <DirectModeChip />
          </div>
        </>
      )}

      {(props.room !== null || props.hideSettings !== true) && (
        <div className="flex shrink-0 items-center gap-0.5 sm:ml-auto">
          {props.room !== null && (
            <>
              {props.onToggleParticipants !== undefined && (
                <button
                  type="button"
                  onClick={props.onToggleParticipants}
                  aria-label={t('chat.participantsToggleAria', { count: props.room.peers.length })}
                  title={t('chat.participantsToggleAria', { count: props.room.peers.length })}
                  aria-expanded={props.participantsOpen === true}
                  className={
                    buttonStyle(
                      props.participantsOpen ? 'secondary' : 'ghost',
                      'inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium text-muted hover:text-text',
                    ) + ` ${MOBILE_HIT_AREA}`
                  }
                >
                  <UsersIcon size={16} />
                  <span>{props.room.peers.length}</span>
                </button>
              )}
              <button
                type="button"
                onClick={share.shareRoom}
                aria-label={t('chat.shareRoomAria')}
                title={t('chat.shareRoomAria')}
                className={buttonStyle('ghost', 'px-1.5 py-1') + ` ${MOBILE_HIT_AREA}`}
              >
                <ShareIcon />
              </button>
              <button
                type="button"
                onClick={share.openQr}
                aria-label={t('qr.buttonLabel')}
                title={t('qr.buttonLabel')}
                className={buttonStyle('ghost', 'px-1.5 py-1') + ` ${MOBILE_HIT_AREA}`}
              >
                <QrCodeIcon size={16} />
              </button>
              {/* Issue #390 (task 2) — the transcript export entry rides the
                  share/QR cluster, after the QR trigger and before the ⚙
                  (when visible): the export is a conversation-scoped action, so
                  it lives in the room branch and hands the room's facts over. */}
              <TranscriptExportButton
                kind="room"
                label={`#${props.room.name}`}
                roomName={props.room.name}
                messages={props.room.messages}
                className={MOBILE_HIT_AREA}
              />
            </>
          )}

          {props.hideSettings !== true && (
            <button
              type="button"
              onClick={openSettings}
              aria-label={t('common.settings')}
              title={t('common.settings')}
              className={buttonStyle('ghost', 'px-1.5 py-1') + ` ${MOBILE_HIT_AREA}`}
            >
              <GearIcon />
            </button>
          )}
        </div>
      )}

      {props.room !== null && (
        <QrSharePopover room={props.room} open={share.qrOpen} onClose={share.closeQr} />
      )}

      {infoOpen &&
        mode !== null &&
        BadgeIcon !== null &&
        renderInPortal(
          <div
            ref={infoPopoverRef}
            style={{
              position: 'fixed',
              top: infoPos.top,
              left: Math.max(
                8,
                Math.min(
                  infoPos.left,
                  (typeof window === 'undefined' ? 0 : window.innerWidth) - INFO_POPOVER_MAX_RIGHT_PX,
                ),
              ),
            }}
            className="z-20 w-72 max-w-[calc(100vw-1rem)]"
          >
            <div
              role="dialog"
              aria-label={t(MODE_BADGE_WORD_KEYS[mode])}
              className="gritos-popover-in flex flex-col gap-2 rounded-xl border border-border-strong bg-surface p-3 text-xs shadow-elevated-md"
            >
              <div className="flex flex-col gap-1">
                <div className="flex items-center gap-1.5 font-semibold text-text">
                  <BadgeIcon size={14} />
                  <span>{t(MODE_BADGE_WORD_KEYS[mode])}</span>
                </div>
                <p className="leading-relaxed text-muted">{t(MODE_LEGEND_KEYS[mode])}</p>
              </div>
              {topic !== null && (
                <div className="flex flex-col gap-0.5 border-t border-border pt-2">
                  <span className="font-semibold text-text">{t('chat.topicLabel')}</span>
                  <p className="break-words text-muted">{topic}</p>
                </div>
              )}
              {linkDetail !== null && (
                <div className="border-t border-border pt-2 text-muted">{linkDetail}</div>
              )}
            </div>
          </div>,
        )}

      {/* Issue #389 (task 2) — the session topic line: a single TRUNCATED
          line under the header rows, rendered only while the room carries a
          non-empty topic (cleared → `null` → the row disappears entirely —
          no empty shell). PLACEMENT (decided by mobile health): a full-width
          row in the flex-wrap header, following the #396 legend's placement
          discipline — grafting the topic directly under the title would make
          it a member of the B1 phone TITLE row (title + mode badge + four
          action buttons already compete there), squeezing the room name
          further under 640 px; `order-last basis-full` instead guarantees
          the topic its own flex-wrap line at EVERY viewport width, so the
          B1 sub-640px wrap stays: row 1 title/actions, row 2 status, then
          the legend, then this row (both rows share `order-last`, and DOM
          order — this element is the header's LAST child — breaks the tie,
          so the visual order is title → status → legend → topic at both
          bands). A status line like the legend: same muted `text-xs`
          vocabulary, no dismissal, no banner styling. The visible value
          truncates on one line (`min-w-0 truncate` — the row is full-width,
          so the line yields to nothing), and NOTHING is lost to truncation:
          the full text rides the value span's `title` AND its accessible
          name (role="img", the DirectModeChip/lock-marker pattern — the
          localized `chat.topicLabel` prefix stays real text in front of it).
          The topic TEXT itself is peer content, rendered verbatim, never
          localized. */}
      {topic !== null && (
        <p className="order-last mt-1 flex min-w-0 basis-full items-center gap-1 text-xs text-muted">
          <span className="shrink-0 whitespace-nowrap">{t('chat.topicLabel')}</span>
          <span role="img" aria-label={topic} title={topic} className="min-w-0 truncate">
            {topic}
          </span>
        </p>
      )}
    </header>
  )
}
