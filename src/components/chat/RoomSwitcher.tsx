import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import {
  useAppStore,
  type ActiveView,
  type DmChannel,
  type Room,
} from '../../stores/useAppStore'
import { totalUnread } from '../../hooks/useUnreadCues'
import { switcherEntries } from '../../lib/rooms'
import { tPlural, useT } from '../../i18n/index'
import { Badge } from '../common/Badge'
import { LatencyMark } from '../common/LatencyMark'
import { StatusDot } from '../common/StatusDot'
import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { HashIcon, LockIcon } from '../common/icons'

/**
 * Compact room switcher for the collapsed sidebar (audit E2, P1): with the
 * persistent desktop aside hidden there is no room switcher and no unread
 * visibility outside the sidebar, so the header grows a '#'-motif trigger
 * carrying the aggregated unread badge (H3's exported `totalUnread`
 * selector) and opening a menu of active rooms + DM channels with per-row
 * unread badges.
 *
 * Scope is decided by the caller: ChatLayout passes `showSwitcher` only on
 * desktop with the sidebar collapsed (`!isMobile && sidebarCollapsed`), so
 * the mobile drawer shell and the B1 phone header rows are untouched, and
 * the trigger never competes with the visible sidebar. Rows fire the SAME
 * store action the sidebar rows use (`setActiveView`, which clears the
 * target's unread badge, RF-02/RF-04) and close the menu.
 *
 * Menu pattern is PeerList's precedent (audit D1's row menu uses it too):
 * a `role="menu"` popover with `role="menuitem"` buttons, Esc and
 * outside-pointer-down dismissal, closed after every action — extended
 * with ArrowDown/ArrowUp focus movement over the items (focus starts on
 * the trigger, the first ArrowDown walks into the menu). The listing
 * itself comes from the pure `switcherEntries` seam (lib/rooms), which
 * audit E3's quick switcher can reuse.
 */

/** Menu item rows for one conversation, shared by the room and DM lists. */
function SwitcherRow(props: {
  label: string
  active: boolean
  unread: number
  onSelect: () => void
  leading?: React.ReactNode
  markers?: React.ReactNode
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={props.onSelect}
      aria-current={props.active ? 'true' : undefined}
      className={`flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left hover:bg-bg ${ACTION_AREA} ${
        props.active ? 'font-semibold' : ''
      }`}
    >
      {props.leading}
      <span className="truncate">{props.label}</span>
      {props.markers}
      {/* Audit A5 vocabulary — the pill is the sidebar row's own Badge
          (ml-auto right-aligns it; renders nothing at 0 unread). */}
      <Badge count={props.unread} />
    </button>
  )
}

export function RoomSwitcher() {
  const t = useT()
  const [open, setOpen] = useState(false)
  // Anchor for the PeerList-style dismissal: the wrapper owns trigger AND
  // menu, so a pointer-down outside both closes (inside the menu it must
  // not — the item's click handler runs first on mouseup).
  const containerRef = useRef<HTMLDivElement>(null)
  const rooms = useAppStore((state) => state.rooms)
  const dms = useAppStore((state) => state.dms)
  const manualDms = useAppStore((state) => state.manualDms)
  const activeView = useAppStore((state) => state.activeView)
  // Audit H3's exported selector: the same aggregated count the title and
  // favicon cues show, now visible in-window while the sidebar is hidden.
  const unreadTotal = useAppStore((state) => totalUnread(state))
  const { rooms: roomRows, dms: dmRows } = switcherEntries({ rooms, dms, manualDms })

  // Menu closes on Esc and on any click outside the container (§10.1),
  // exactly the PeerList menu effect.
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current !== null && !containerRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onPointerDown)
    }
  }, [open])

  const menuItems = (): HTMLButtonElement[] =>
    Array.from(
      containerRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]') ?? [],
    )

  // Menu arrows: focus walks the items cyclically; from the trigger (not
  // yet inside the menu) ArrowDown enters at the first item, ArrowUp at
  // the last. The wrapper div receives the event bubbled from whichever
  // child holds the focus.
  const onContainerKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const items = menuItems()
    if (items.length === 0) return
    event.preventDefault()
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement)
    const nextIndex =
      currentIndex === -1
        ? event.key === 'ArrowDown'
          ? 0
          : items.length - 1
        : event.key === 'ArrowDown'
          ? (currentIndex + 1) % items.length
          : (currentIndex - 1 + items.length) % items.length
    items[nextIndex]?.focus()
  }

  // The same store actions the sidebar rows fire (Sidebar.openRoom/openDm):
  // setActiveView switches AND clears the target's unread badge (RF-02/04).
  const openRoom = (roomId: string) => {
    useAppStore.getState().setActiveView({ kind: 'room', id: roomId })
    setOpen(false)
  }
  const openDm = (peerId: string) => {
    useAppStore.getState().setActiveView({ kind: 'dm', peerId })
    setOpen(false)
  }

  const isActiveRoom = (room: Room, view: ActiveView): boolean =>
    view.kind === 'room' && view.id === room.id
  const isActiveDm = (channel: DmChannel, view: ActiveView): boolean =>
    view.kind === 'dm' && view.peerId === channel.peerId

  // The visible pill is decoration: the trigger's accessible name carries
  // the total through the shared plural pair (the sidebar Badge's own
  // wording), so the aggregated unread is announced, not just shown.
  const triggerLabel =
    unreadTotal > 0
      ? `${t('chat.switcherTriggerAria')} (${tPlural('common.unreadCount', unreadTotal)})`
      : t('chat.switcherTriggerAria')

  return (
    <div ref={containerRef} className="relative" onKeyDown={onContainerKeyDown}>
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={triggerLabel}
        title={triggerLabel}
        className={buttonStyle('ghost', 'px-1.5 py-1')}
      >
        <span className="flex items-center gap-1">
          <HashIcon size={16} />
          {unreadTotal > 0 && (
            // aria-hidden: the count already rides the accessible name.
            <span
              aria-hidden="true"
              className="min-w-5 rounded-full bg-accent px-1 text-center text-xs font-semibold leading-5 text-accent-text"
            >
              {unreadTotal}
            </span>
          )}
        </span>
      </button>

      {open && (
        <div
          role="menu"
          aria-label={t('chat.switcherMenuLabel')}
          className="absolute left-0 top-full z-20 mt-1 flex max-h-72 w-64 flex-col overflow-y-auto rounded-lg border border-border-strong bg-surface p-1 shadow-elevated-md"
        >
          {roomRows.length === 0 && dmRows.length === 0 && (
            <p className="px-2 py-1 text-sm text-muted">{t('chat.switcherEmpty')}</p>
          )}

          {roomRows.length > 0 && (
            <>
              <p className="px-2 pb-1 pt-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
                {t('sidebar.activeHeading')}
              </p>
              {roomRows.map((room) => (
                <SwitcherRow
                  key={room.id}
                  label={`#${room.name}`}
                  active={activeView !== null && isActiveRoom(room, activeView)}
                  unread={room.unread}
                  onSelect={() => openRoom(room.id)}
                  leading={<StatusDot status={room.status} />}
                  markers={
                    room.hasPassword && (
                      <span
                        role="img"
                        aria-label={t('common.encryptedRoomAria')}
                        title={t('common.encryptedRoomTitle')}
                      >
                        <LockIcon size={14} className="inline-block align-[-2px]" />
                      </span>
                    )
                  }
                />
              ))}
            </>
          )}

          {dmRows.length > 0 && (
            <>
              <p className="px-2 pb-1 pt-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
                {t('sidebar.dmSectionLabel')}
              </p>
              {dmRows.map((channel) => (
                <SwitcherRow
                  key={channel.peerId}
                  label={channel.peerNick}
                  active={activeView !== null && isActiveDm(channel, activeView)}
                  unread={channel.unread}
                  onSelect={() => openDm(channel.peerId)}
                  // The DmList row markers, so a manual/global/disconnected
                  // channel reads the same here as in the sidebar.
                  markers={
                    <>
                      {channel.manual === true && (
                        <span className="shrink-0 text-sm text-muted" title={t('wizard.noRoomTitle')}>
                          {t('wizard.noRoomMarker')}
                        </span>
                      )}
                      {channel.global === true && (
                        <span className="shrink-0 text-sm text-muted" title={t('contact.globalMarkerTitle')}>
                          {t('contact.globalMarker')}
                        </span>
                      )}
                      {!channel.available && (
                        <LatencyMark
                          latencyMs={null}
                          label={t('sidebar.peerDisconnectedAria')}
                          title={t('dm.peerDisconnected')}
                        />
                      )}
                    </>
                  }
                />
              ))}
            </>
          )}
        </div>
      )}
    </div>
  )
}
