import { useEffect, useMemo, useRef } from 'react'
import { Modal } from '../common/Modal'
import { ACTION_AREA, HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { CloseIcon } from '../common/icons'
import { buildQrMatrix } from '../../lib/qr'
import {
  downloadQrPng,
  paintQr,
  qrDevicePixelRatio,
  qrOnscreenCssSize,
  qrOnscreenModulePx,
} from '../../lib/qrCanvas'
import { buildRoomLink } from '../../lib/shareLinks'
import { useT } from '../../i18n/index'
import { QR_CLOSE_ARIA, qrCanvasLabel, qrTitleText } from '../settings/messages'
import type { Room } from '../../stores/useAppStore'

/**
 * Issue #100 (Phase 2) — the QR invite popover behind the header's 'QR'
 * button: the exact share link (`buildRoomLink`, room name only — RF-05)
 * rendered as a canvas QR plus the link text below as a selectable fallback
 * and a 'Descargar PNG' export. Issue #294 (task 6) — the link carries the
 * sealed `s=1` mode marker for sealed rooms (the QR encodes exactly that
 * copied string, byte-identical), and the popover appends the
 * `sidebar.sealedShareCaveat` note line so the sharer knows the recipient
 * is asked for the room password.
 *
 * It reuses the `Modal` primitive (not the inline JoinRoomPopover shape):
 * the QR is a modal read-only surface, and Modal already provides the
 * role="dialog" naming, the Tab focus trap, Esc/backdrop close and the
 * focus return to the opener. The canvas colors are theme-independent on
 * purpose — see `lib/qrCanvas.ts` (scannability trumps theme).
 *
 * Audit G5 (issue #270) — the modal gained the visible title ('Scan to join
 * #<room>', mirroring the G3 wizard pattern) and a ✕ close button (Esc is
 * unreachable on a phone's keyboard-less scanner flow), both sharing the
 * Settings header row layout; the ✕ carries the A5 40×40 hit area. The
 * canvas dropped its fixed 4 px/module backing store (148 px stretched to
 * 176 CSS px — a blurring non-integer upscale, a downscale for longer
 * links) for integer scaling at every level: `qrOnscreenModulePx` CSS px per
 * module (side ≥ 224 CSS px) and the backing store at that times the
 * clamped `devicePixelRatio`, so no level ever resamples the symbol.
 */
export function QrSharePopover(props: { room: Room; open: boolean; onClose: () => void }) {
  const t = useT()
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  // Exactly the string the share button copies — never any password. Issue
  // #294 (task 6) — a sealed room's link carries the `s=1` mode marker, and
  // the QR below encodes THIS string byte-identical (no re-encoding).
  const link = useMemo(
    () => buildRoomLink(props.room.name, { sealed: props.room.sealed === true }),
    [props.room.name, props.room.sealed],
  )
  const matrix = useMemo(() => buildQrMatrix(link), [link])
  // Audit G5 — the CSS display side (an exact multiple of the module grid,
  // ≥ 224 px) and the whole device px per module the backing store paints
  // with; the ✕-to-module ratio stays integer on every screen density.
  const cssSize = qrOnscreenCssSize(matrix.moduleCount)
  const deviceModulePx = qrOnscreenModulePx(matrix.moduleCount) * qrDevicePixelRatio(window.devicePixelRatio)

  // Paint once the dialog is mounted (the canvas only exists while open).
  // Without a 2D context (jsdom) paintQr no-ops and the link fallback below
  // stays the usable surface.
  useEffect(() => {
    if (!props.open) return
    const canvas = canvasRef.current
    if (canvas === null) return
    paintQr(canvas, matrix, deviceModulePx)
  }, [props.open, matrix, deviceModulePx])

  return (
    <Modal open={props.open} onClose={props.onClose} label={t('qr.dialogLabel')}>
      <div className="flex flex-col items-center gap-3">
        {/* Audit G5 — visible title + ✕ close, the SettingsModal header row
            (the title mirrors the dialog's accessible name). ✕ is a ghost
            control with the A5 40×40 hit area around the same glyph. */}
        <div className="flex items-center justify-between self-stretch">
          <h2 className="text-base font-semibold leading-tight">{qrTitleText(props.room.name)}</h2>
          <button
            type="button"
            aria-label={QR_CLOSE_ARIA}
            onClick={props.onClose}
            className={buttonStyle('ghost', 'px-1.5 py-1 text-muted hover:text-text') + ` ${HIT_AREA}`}
          >
            <CloseIcon size={16} />
          </button>
        </div>
        {/* Audit G5 — the CSS box is set exactly (no stretching classes): the
            integer backing store maps 1:1 onto device pixels. The fixed
            dark-on-white palette inside stays the scannability decision. */}
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={qrCanvasLabel(props.room.name)}
          style={{ width: cssSize, height: cssSize }}
          className="rounded-lg border border-border bg-surface"
        />
        <p className="select-all break-all text-center font-mono text-xs text-muted">{link}</p>
        {/* Audit G5 — plain instruction + the same-install disclosure. */}
        <p className="text-center text-xs text-muted">{t('qr.scanNote')}</p>
        {/* Issue #294 (task 6) — the sealed-room caveat, in the same note
            stack and presentation as the scan note (the popover's caveat
            row for password rooms is this stack itself — a password-room
            link needs no extra line, its link is bare): sealed links tell
            the sharer that the recipient is asked for the room password. */}
        {props.room.sealed === true && (
          <p className="text-center text-xs text-muted">{t('sidebar.sealedShareCaveat')}</p>
        )}
        {/* Audit A5 — the popover's only control grows a ≥40 px hit area
            (`ACTION_AREA`); the link above stays the selectable fallback.
            Audit C4 — the audit's hoverless primary (accent fill, no hover
            at all) now comes from the variant with the full state set. */}
        <button
          type="button"
          onClick={() => downloadQrPng(link, props.room.name)}
          className={buttonStyle('primary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`}
        >
          {t('qr.downloadButton')}
        </button>
      </div>
    </Modal>
  )
}
