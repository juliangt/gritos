import { Badge } from '../common/Badge'
import { StatusDot } from '../common/StatusDot'
import { HIT_AREA } from '../common/hitArea'
import { CloseIcon, LockIcon } from '../common/icons'
import { useT } from '../../i18n/index'
import type { Room } from '../../stores/useAppStore'
import { SUGGESTED_ROOMS } from '../../lib/rooms'

/*
 * Audit A4 — visible selected state for sidebar rows: a 3px accent bar on
 * the leading edge, inset inside the rounded row (absolute, so layout is
 * unchanged) on top of the existing bold label. The accent clears 3:1
 * (WCAG 1.4.11) against the sidebar surface in both themes (~5.2:1 light,
 * ~7.7:1 dark), unlike the old `bg-surface` fill, which was the exact color
 * of the sidebar. Hover uses the page-background token instead for the
 * same reason (see the row classes below).
 */
const SELECTED_ROW_CLASSES =
  'before:absolute before:inset-y-1 before:left-0 before:w-[3px] before:rounded-full before:bg-accent before:content-[""]'

/**
 * Audit A5 — the per-row leave ✕ was measured at 18.7×20 px. `HIT_AREA`
 * grows it to a 40×40 px box; `-my-1.5` gives back the row's own height
 * (40 − 12 = 28 px) so the compact §10.1 rows don't grow — the extra hit
 * box spreads over the 4 px inter-row gap instead, the slight-overlap
 * override WCAG 2.5.8 target-size allows. Audit C1 — the ✕ glyph itself
 * is the shared 14 px CloseIcon (the hit box is unaffected).
 */
const LEAVE_BUTTON_CLASSES = `${HIT_AREA} -my-1.5 rounded-md px-1 text-muted opacity-0 hover:text-accent group-hover:opacity-100 focus-visible:opacity-100`

/**
 * Room sections of the sidebar (RF-02, §10.1): *Activas* (unread badge,
 * status dot, 🔒 placeholder, leave button), *Sugeridas* (hidden when
 * already active) and *Recientes* (only when rememberRooms, hidden when
 * active; shows an empty state while nothing has been remembered yet).
 * Rendering is driven entirely by props so tests can mount it
 * with a prepared store.
 */
export function RoomList(props: {
  rooms: Room[]
  recentRooms: readonly string[]
  showRecents: boolean
  activeRoomId: string | null
  onOpenRoom: (roomId: string) => void
  onLeaveRoom: (roomId: string) => void
  onJoinByName: (name: string) => void
}) {
  const t = useT()
  const activeNames = new Set(props.rooms.map((room) => room.name))
  const suggested = SUGGESTED_ROOMS.filter((name) => !activeNames.has(name))
  const recents = props.showRecents
    ? props.recentRooms.filter((name) => !activeNames.has(name))
    : []

  return (
    <div className="flex flex-col gap-4">
      <section aria-label={t('sidebar.activeRoomsLabel')} className="flex flex-col gap-1">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">
          {t('sidebar.activeHeading')}
        </h2>
        {props.rooms.length === 0 && (
          <p className="text-xs text-muted">{t('sidebar.emptyActive')}</p>
        )}
        <ul className="flex flex-col">
          {props.rooms.map((room) => (
            <li key={room.id} className="group flex items-center gap-1">
              <button
                type="button"
                onClick={() => props.onOpenRoom(room.id)}
                aria-current={room.id === props.activeRoomId ? 'true' : undefined}
                className={`relative flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left hover:bg-bg ${
                  room.id === props.activeRoomId ? `font-semibold ${SELECTED_ROW_CLASSES}` : ''
                }`}
              >
                <StatusDot status={room.status} />
                <span className="truncate">#{room.name}</span>
                {room.hasPassword && (
                  <span
                    role="img"
                    aria-label={t('common.encryptedRoomAria')}
                    title={t('common.encryptedRoomTitle')}
                  >
                    <LockIcon size={14} className="inline-block align-[-2px]" />
                  </span>
                )}
                <Badge count={room.unread} />
              </button>
              <button
                type="button"
                onClick={() => props.onLeaveRoom(room.id)}
                aria-label={t('sidebar.leaveRoom', { name: room.name })}
                title={t('sidebar.leaveRoom', { name: room.name })}
                className={LEAVE_BUTTON_CLASSES}
              >
                <CloseIcon size={14} />
              </button>
            </li>
          ))}
        </ul>
      </section>

      {suggested.length > 0 && (
        <section aria-label={t('sidebar.suggestedRoomsLabel')} className="flex flex-col gap-1">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">
            {t('sidebar.suggestedHeading')}
          </h2>
          <ul className="flex flex-col">
            {suggested.map((name) => (
              <li key={name}>
                <button
                  type="button"
                  onClick={() => props.onJoinByName(name)}
                  className="w-full truncate rounded-md px-1.5 py-1 text-left text-muted hover:bg-bg hover:text-text"
                >
                  #{name}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {props.showRecents && props.recentRooms.length === 0 && (
        <section aria-label={t('sidebar.recentRoomsLabel')} className="flex flex-col gap-1">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">
            {t('sidebar.recentHeading')}
          </h2>
          <p className="text-xs text-muted">{t('feed.emptyRecents')}</p>
        </section>
      )}

      {recents.length > 0 && (
        <section aria-label={t('sidebar.recentRoomsLabel')} className="flex flex-col gap-1">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">
            {t('sidebar.recentHeading')}
          </h2>
          <ul className="flex flex-col">
            {recents.map((name) => (
              <li key={name}>
                <button
                  type="button"
                  onClick={() => props.onJoinByName(name)}
                  className="w-full truncate rounded-md px-1.5 py-1 text-left text-muted hover:bg-bg hover:text-text"
                >
                  #{name}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
