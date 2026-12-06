import { useState } from 'react'
import { Badge } from '../common/Badge'
import { StatusDot } from '../common/StatusDot'
import { ConfirmDialog } from '../common/ConfirmDialog'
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

/*
 * Audit E6 (P2, umbrella #166) — read vs unread rows differed only by the
 * count pill, a ~20px target easy to scan past. Unread rows now also render
 * bold, full-contrast text: `font-semibold` plus the `text-text` token
 * (never `text-muted` — muted is the Suggested/Recents vocabulary). No new
 * colors: `--gritos-text` is the body default (≈16:1 on the light surface,
 * ≈13:1 dark), so the emphasis clears AA with wide headroom while the read
 * rows keep the inherited 400 weight. The A4 selected treatment layers on
 * top instead of clashing: the active row is bold either way, and the 3px
 * accent bar stays the selection's alone. The emphasis is DERIVED state —
 * it keys off the same `unread` the Badge pill and the H3 cues read, so
 * clearing the badge is the same store write that un-bolds the row. A
 * distinct marker for conversations that mentioned the own nickname is
 * planned, NOT shipped: mention detection lives behind the manager's
 * notification seam (RF-09/§10.5) and the store carries no per-room
 * mention flag, so there is nothing honest to render yet.
 */
const UNREAD_ROW_CLASSES = 'font-semibold text-text'

/**
 * Audit A5 — the per-row leave ✕ was measured at 18.7×20 px. `HIT_AREA`
 * grows it to a 40×40 px box; `-my-1.5` gives back the row's own height
 * (40 − 12 = 28 px) so the compact §10.1 rows don't grow — the extra hit
 * box spreads over the 4 px inter-row gap instead, the slight-overlap
 * override WCAG 2.5.8 target-size allows. Audit C1 — the ✕ glyph itself
 * is the shared 14 px CloseIcon (the hit box is unaffected).
 *
 * Audit B7 — the hover-reveal (`opacity-0` until `group-hover`/focus)
 * hides a still-tappable destructive control on touch devices, where
 * there is no hover: `pointer-coarse:opacity-100` pins the ✕ visible on
 * coarse pointers (v4 media-query variant → `@media (pointer: coarse)`)
 * while fine pointers keep the hover-reveal.
 */
const LEAVE_BUTTON_CLASSES = `${HIT_AREA} -my-1.5 rounded-md px-1 text-muted opacity-0 hover:text-accent group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100`

/**
 * Room sections of the sidebar (RF-02, §10.1): *Activas* (unread badge,
 * status dot, 🔒 placeholder, leave button), *Sugeridas* (hidden when
 * already active) and *Recientes* (only when rememberRooms, hidden when
 * active; shows an empty state while nothing has been remembered yet).
 * Rendering is driven entirely by props so tests can mount it
 * with a prepared store.
 *
 * Audit B7 — leaving is destructive (a leave destroys the room's
 * in-memory history with no undo), so a room that still holds messages
 * asks for confirmation through the shared ConfirmDialog before
 * `onLeaveRoom` fires; an empty room leaves immediately (nothing to
 * disclose). The guard is local: `pendingLeave` holds the id whose ✕ was
 * tapped until the dialog resolves.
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
  // Audit B7 — id of the room awaiting leave confirmation (its ✕ was
  // tapped and it still holds messages); null = no dialog.
  const [pendingLeave, setPendingLeave] = useState<string | null>(null)
  const activeNames = new Set(props.rooms.map((room) => room.name))
  const suggested = SUGGESTED_ROOMS.filter((name) => !activeNames.has(name))
  const recents = props.showRecents
    ? props.recentRooms.filter((name) => !activeNames.has(name))
    : []

  const requestLeave = (roomId: string) => {
    const room = props.rooms.find((roomEntry) => roomEntry.id === roomId)
    // Empty feed → nothing is lost, skip the dialog (no pointless friction).
    if (room === undefined || room.messages.length === 0) {
      props.onLeaveRoom(roomId)
      return
    }
    setPendingLeave(roomId)
  }
  const pendingRoom = pendingLeave !== null ? props.rooms.find((room) => room.id === pendingLeave) : undefined

  return (
    <div className="flex flex-col gap-4">
      <section aria-label={t('sidebar.activeRoomsLabel')} className="flex flex-col gap-1">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">
          {t('sidebar.activeHeading')}
        </h2>
        {props.rooms.length === 0 && (
          // Audit C7 — empty-state helpers share the sidebar's 14px body
          // tier (the DM section's helper is the C7 flag; all four stay one
          // coherent tier), while the 12px labels remain the section
          // headings' job.
          <p className="text-sm text-muted">{t('sidebar.emptyActive')}</p>
        )}
        <ul className="flex flex-col">
          {props.rooms.map((room) => (
            <li key={room.id} className="group flex items-center gap-1">
              <button
                type="button"
                onClick={() => props.onOpenRoom(room.id)}
                aria-current={room.id === props.activeRoomId ? 'true' : undefined}
                className={`relative flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1 text-left hover:bg-bg ${
                  room.id === props.activeRoomId
                    ? `font-semibold ${SELECTED_ROW_CLASSES}`
                    : room.unread > 0
                      ? UNREAD_ROW_CLASSES
                      : ''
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
                onClick={() => requestLeave(room.id)}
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
          {/* Audit C7 — the same 14px helper tier as the other empty states. */}
          <p className="text-sm text-muted">{t('feed.emptyRecents')}</p>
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

      {/* Audit B7 — consent before the history loss (the room still holds
          messages). Confirm reuses the ✕'s own label; danger marks the
          destructive side. If the pending room vanished from `rooms` while
          the dialog was open there is nothing left to leave — it stays
          closed. */}
      {pendingRoom !== undefined && (
        <ConfirmDialog
          open
          title={t('sidebar.leaveConfirmTitle', { name: pendingRoom.name })}
          body={t('sidebar.leaveConfirmBody')}
          confirmLabel={t('sidebar.leaveRoom', { name: pendingRoom.name })}
          danger
          onConfirm={() => {
            props.onLeaveRoom(pendingRoom.id)
            setPendingLeave(null)
          }}
          onCancel={() => setPendingLeave(null)}
        />
      )}
    </div>
  )
}
