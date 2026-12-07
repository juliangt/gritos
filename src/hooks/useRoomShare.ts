import { useCallback, useState } from 'react'
import { buildRoomLink } from '../lib/shareLinks'
import { useT } from '../i18n/index'
import { showToast } from '../components/common/toastStore'
import type { Room } from '../stores/useAppStore'

/**
 * The room-share seam (audit D11): the share action (issue #41) and the QR
 * invite popover's open state (issue #100) extracted from ChatHeader so a
 * second call site — the empty room's call-to-action block in MessageFeed —
 * drives the SAME handlers instead of growing its own copies.
 *
 * Ownership: ONE component instantiates the hook and renders the popover
 * (ChatHeader keeps that role; its tests pin the popover there), and hands
 * the actions down. In the app shell ChatLayout owns the instance and passes
 * it to both ChatHeader and MessageFeed; ChatHeader rendered standalone
 * (its suites) falls back to its own instance through the same hook, so the
 * behavior is byte-identical either way.
 */
export interface RoomShare {
  /**
   * Issue #41 — share the current room: the Web Share sheet when available,
   * the clipboard otherwise, with feedback on the shared toast (audit H2).
   * The URL never carries the password. No-op without an active room.
   */
  shareRoom: () => void
  /** Issue #100 — whether the QR invite popover is open. */
  qrOpen: boolean
  /** Opens the QR popover (ChatHeader's button and the D11 feed CTA). */
  openQr: () => void
  /** Closes the QR popover (Esc, backdrop, selection — via Modal's onClose). */
  closeQr: () => void
}

export function useRoomShare(room: Room | null): RoomShare {
  const t = useT()
  const [qrOpen, setQrOpen] = useState(false)

  const shareRoom = useCallback(() => {
    if (room === null) return
    // Issue #294 (task 6) — a sealed room's link carries the `s=1` MODE
    // MARKER (the recipient is prompted for the passphrase at join); the
    // passphrase itself has no channel here (RF-05).
    const url = buildRoomLink(room.name, { sealed: room.sealed === true })
    if (typeof navigator.share === 'function') {
      void navigator.share({ title: t('chat.shareTitle', { name: room.name }), url }).catch(() => {
        // Share sheet dismissed — nothing to report.
      })
      return
    }
    void navigator.clipboard
      ?.writeText(url)
      .then(() => {
        showToast({ kind: 'success', message: t('chat.linkCopied') })
      })
      .catch(() => {
        // Audit H2 — clipboard denied is no longer silent: the warning
        // toast says so honestly; the room name remains visible here.
        showToast({ kind: 'warning', message: t('common.copyFailed') })
      })
  }, [room, t])

  const openQr = useCallback(() => setQrOpen(true), [])
  const closeQr = useCallback(() => setQrOpen(false), [])

  return { shareRoom, qrOpen, openQr, closeQr }
}
