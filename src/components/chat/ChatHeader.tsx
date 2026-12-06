import { useState } from 'react'
import type { Room } from '../../stores/useAppStore'
import { roomStatusText } from '../../lib/rooms'
import { buildRoomLink } from '../../lib/shareLinks'
import { tPlural, useT } from '../../i18n/index'
import { GearIcon, LockIcon, MenuIcon, ShareIcon } from '../common/icons'
import { StatusDot } from '../common/StatusDot'
import { MOBILE_HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { SettingsModal } from '../settings/SettingsModal'
import { QrSharePopover } from './QrSharePopover'

/** Issue #41 — how long the 'Link copied' feedback stays visible. */
const COPIED_FEEDBACK_MS = 2_000

/**
 * Main-area header (spec §10.1/§10.3): '#name' with the 🔒 marker, the
 * exact connection status text (RF-05: a password room that exhausts the
 * heuristic without peers shows the single not-found message), peer count,
 * the issue #125 peerless hint line when the room latched it (still
 * `searching`, so the status text stays untouched), the sidebar toggle, the
 * share affordance (issue #41: navigator.share with a clipboard fallback;
 * the link carries only the room name) with the QR invite popover next to it
 * (issue #100: same link, scannable) and the settings entry (RF-07 modal).
 *
 * Audit B1 — under 640 px the single non-wrapping row truncated the room
 * title to a couple of characters, so the header wraps into two rows: row 1
 * keeps ☰ + the room title + the action buttons; row 2 is the status group
 * (`order-last basis-full`), where the status text wraps instead of
 * truncating and the duplicate peer count disappears (the §10.3 status text
 * already carries it). At ≥640 px (`sm:`) the single §10.1 row comes back
 * with the exact same element order as before.
 */
export function ChatHeader(props: { room: Room | null; onToggleSidebar: () => void }) {
  const t = useT()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [qrOpen, setQrOpen] = useState(false)
  const [copied, setCopied] = useState(false)

  // Issue #41 — share the current room: the Web Share sheet when available,
  // the clipboard otherwise, with brief feedback (same transient pattern as
  // the 'Fingerprint copied' line). The URL never carries the password.
  const shareRoom = () => {
    const room = props.room
    if (room === null) return
    const url = buildRoomLink(room.name)
    if (typeof navigator.share === 'function') {
      void navigator.share({ title: t('chat.shareTitle', { name: room.name }), url }).catch(() => {
        // Share sheet dismissed — nothing to report.
      })
      return
    }
    void navigator.clipboard
      ?.writeText(url)
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS)
      })
      .catch(() => {
        // Clipboard denied — the room name remains visible in the header.
      })
  }

  return (
    // Audit B1 — `flex-wrap` lets the status group take its own full-width
    // row under 640 px; row-gap keeps the two rows separated. Audit B5 —
    // the old `py-2` splits so the top keeps its 0.5rem floor but grows to
    // the notch inset in standalone mode (`pt-safe-*`, index.css; 0
    // elsewhere, so browser/desktop layouts are unchanged).
    <header className="flex flex-wrap items-center gap-2 border-b border-border bg-surface px-3 pt-safe-2 pb-2">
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

      {props.room === null ? (
        <h1 className="text-sm font-semibold">gritos</h1>
      ) : (
        <>
          {/* Audit B1 — the title shares row 1 only with fixed-size buttons,
              so `min-w-0 truncate` under real width pressure still leaves a
              readable name: the status text is the element that yields. */}
          <h1 className="min-w-0 truncate text-sm font-semibold">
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
          {/* Audit B1 — the status group is one full-width row on phones
              (after the action row via `order-last basis-full`): the §10.3
              text wraps there (`sm:truncate` keeps the desktop ellipsis) so
              the error/searching wording stays readable, and the peerless
              hint (issue #125) rides the same row. */}
          <div className="order-last flex min-w-0 basis-full items-center gap-2 max-sm:flex-wrap sm:order-none sm:basis-auto">
            <StatusDot status={props.room.status} />
            <span className="min-w-0 text-xs text-muted sm:truncate">
              {roomStatusText(props.room)}
            </span>
            {/* Issue #125 — a peerless room over healthy trackers stays
                `searching`: this subordinate line says the room may simply be
                empty (never the error wording; the §10.3 texts stay pinned). */}
            {props.room.peerlessHint === true && (
              <span className="min-w-0 text-xs text-muted sm:truncate">
                {t('chat.peerlessHint')}
              </span>
            )}
          </div>
          {/* Audit B1 — mobile drops this duplicate count: the §10.3 status
              text already carries it ('P2P channel established · N peers'). */}
          <span className="ml-auto hidden shrink-0 text-xs text-muted sm:inline">
            {tPlural('common.peerCount', props.room.peers.length)}
          </span>
          <button
            type="button"
            onClick={shareRoom}
            aria-label={t('chat.shareRoomAria')}
            title={t('chat.shareRoomAria')}
            className={buttonStyle('ghost', 'px-1.5 py-1') + ` ${MOBILE_HIT_AREA}`}
          >
            <ShareIcon />
          </button>
          <button
            type="button"
            onClick={() => setQrOpen(true)}
            aria-label={t('qr.buttonLabel')}
            title={t('qr.buttonLabel')}
            className={buttonStyle('ghost', 'px-1.5 py-1 text-xs font-semibold leading-none') + ` ${MOBILE_HIT_AREA}`}
          >
            QR
          </button>
        </>
      )}

      {copied && (
        // Audit B1 — the transient feedback also steps below the action row
        // on phones (`order-last`; the basis-full status row pushes it to
        // its own line) instead of squeezing the room title.
        <span aria-live="polite" className="order-last shrink-0 text-xs text-muted sm:order-none">
          {t('chat.linkCopied')}
        </span>
      )}

      <button
        type="button"
        onClick={() => setSettingsOpen(true)}
        aria-label={t('common.settings')}
        title={t('common.settings')}
        className={buttonStyle('ghost', 'px-1.5 py-1') + ` ${MOBILE_HIT_AREA}`}
      >
        <GearIcon />
      </button>

      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />

      {props.room !== null && (
        <QrSharePopover room={props.room} open={qrOpen} onClose={() => setQrOpen(false)} />
      )}
    </header>
  )
}
