import { useEffect, useMemo, useRef, useState } from 'react'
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
import { SetupQrSection } from './SetupQrSection'
import type { Room } from '../../stores/useAppStore'

/** The dialog's two views: the standard scan-to-join QR and the Setup QR form. */
type QrDialogStep = 'qr' | 'setup'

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
 *
 * Issue #341 (task 1) — a secondary «Configure QR» button next to
 * «Download PNG» switches this SAME dialog to the Setup QR generator
 * (the existing `SetupQrSection`, mounted as a step — never a nested
 * modal): the visible title and the dialog's accessible name become
 * `setupQr.heading`, a «Back to QR» control returns to the standard view,
 * and Esc/✕/backdrop keep closing the one dialog. Toggling steps unmounts
 * the button that was clicked, so the focus would otherwise fall to
 * `<body>` outside the trap; a small handoff moves it to the counterpart
 * affordance (entering setup focuses «Back to QR», returning focuses
 * «Configure QR») and the Modal's own trap keeps owning the initial focus
 * and every open/close. The component (not just Modal's content) stays
 * mounted behind ChatHeader, so the step resets explicitly on close —
 * reopening always shows the standard QR view.
 */
export function QrSharePopover(props: { room: Room; open: boolean; onClose: () => void }) {
  const t = useT()
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  // Issue #341 (task 1) — the in-dialog step (standard QR ↔ Setup QR form).
  // Component-local, never persisted.
  const [step, setStep] = useState<QrDialogStep>('qr')
  // The two step-switch affordances: the handoff effect below focuses the
  // counterpart after each toggle.
  const backButtonRef = useRef<HTMLButtonElement | null>(null)
  const configureButtonRef = useRef<HTMLButtonElement | null>(null)
  // Pending focus handoff ('back' | 'configure'); null = none — a plain
  // open/close must not fight the Modal trap's initial focus.
  const focusHandoffRef = useRef<'back' | 'configure' | null>(null)

  // Every close path funnels through this wrapper — Esc and the backdrop
  // call Modal's onClose, the ✕ calls it directly — and it is the only way
  // `open` ever flips false (useRoomShare.closeQr), so resetting the step
  // here covers every close: reopening always lands on the standard QR
  // view. (The popover component stays mounted behind ChatHeader — only
  // Modal's content unmounts — so there is no fresh-mount reset to lean on.)
  const closeFromDialog = (): void => {
    setStep('qr')
    focusHandoffRef.current = null
    props.onClose()
  }

  // Issue #341 (task 1) — after a step toggle, move focus to the
  // counterpart affordance so it never rests on <body> (the clicked button
  // left the DOM). Skipped when nothing was toggled: the Modal focus trap
  // already owns the initial focus on open.
  useEffect(() => {
    const target = focusHandoffRef.current
    if (target === null) return
    focusHandoffRef.current = null
    if (target === 'back') backButtonRef.current?.focus()
    else configureButtonRef.current?.focus()
  }, [step])

  const openSetupStep = (): void => {
    focusHandoffRef.current = 'back'
    setStep('setup')
  }

  const backToQrStep = (): void => {
    focusHandoffRef.current = 'configure'
    setStep('qr')
  }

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
  // stays the usable surface. Also re-paints when the setup step returns to
  // the standard view: the canvas remounts blank (the matrix and the ratio
  // never change, so they alone would not retrigger this).
  useEffect(() => {
    if (!props.open || step !== 'qr') return
    const canvas = canvasRef.current
    if (canvas === null) return
    paintQr(canvas, matrix, deviceModulePx)
  }, [props.open, step, matrix, deviceModulePx])

  // Issue #341 (task 1) — the setup step renames the SAME dialog (visible
  // title and accessible name) to the generator's heading.
  const setupHeading = t('setupQr.heading')

  return (
    <Modal
      open={props.open}
      onClose={closeFromDialog}
      label={step === 'setup' ? setupHeading : t('qr.dialogLabel')}
      // Issue #341 (task 3) — the setup form step can run taller than the
      // viewport on short screens and scrolls through the Modal panel's own
      // `overflow-y-auto`, so this panel reserves the same scroll gutter as
      // the settings tabpanel. Passing a className makes Modal DROP its
      // default panel styling, so this string replicates the default look
      // verbatim (`w-full max-w-sm rounded-lg border border-border-strong
      // bg-surface p-4 outline-none` — the entrance class, the 90dvh cap,
      // the internal scroll and the elevation shadow come from Modal's
      // shared prefix; same pattern as SettingsModal) and adds the gutter:
      // the default `p-4` already clears the ~10-15 px overlay-scrollbar
      // hit region (the older-Safari padding fallback), and the literal
      // `[scrollbar-gutter:stable]` class is the durable fix.
      className="w-full max-w-sm rounded-lg border border-border-strong bg-surface p-4 outline-none [scrollbar-gutter:stable]"
    >
      <div className="flex flex-col items-center gap-3">
        {/* Audit G5 — visible title + ✕ close, the SettingsModal header row
            (the title mirrors the dialog's accessible name). ✕ is a ghost
            control with the A5 40×40 hit area around the same glyph.
            Issue #341 (task 1) — the setup step swaps the title for the
            generator's heading and puts the visible «Back to QR» control to
            its left; the ✕ stays in both steps. */}
        <div className="flex items-center justify-between self-stretch">
          <div className="flex items-center gap-2">
            {step === 'setup' && (
              <button
                ref={backButtonRef}
                type="button"
                onClick={backToQrStep}
                className={buttonStyle('secondary', 'px-2 py-1 text-xs') + ` ${ACTION_AREA}`}
              >
                {t('qr.backToQr')}
              </button>
            )}
            <h2 className="text-base font-semibold leading-tight">
              {step === 'setup' ? setupHeading : qrTitleText(props.room.name)}
            </h2>
          </div>
          <button
            type="button"
            aria-label={QR_CLOSE_ARIA}
            onClick={closeFromDialog}
            className={buttonStyle('ghost', 'px-1.5 py-1 text-muted hover:text-text') + ` ${HIT_AREA}`}
          >
            <CloseIcon size={16} />
          </button>
        </div>
        {step === 'qr' ? (
          <>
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
            {/* Audit A5 — both controls grow a ≥40 px hit area
                (`ACTION_AREA`); the link above stays the selectable fallback.
                Audit C4 — the download primary (accent fill, full state set)
                and, issue #341 (task 1), the outlined-secondary «Configure
                QR» entry to the setup step share one action row. */}
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => downloadQrPng(link, props.room.name)}
                className={buttonStyle('primary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`}
              >
                {t('qr.downloadButton')}
              </button>
              <button
                ref={configureButtonRef}
                type="button"
                onClick={openSetupStep}
                className={buttonStyle('secondary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`}
              >
                {t('qr.configureButton')}
              </button>
            </div>
          </>
        ) : (
          /* Issue #341 (task 1) — the Setup QR generator mounted as a step
             of this dialog, unchanged (it renders its own section, heading,
             toggles, room input and preview with Download PNG + Share). */
          <SetupQrSection />
        )}
      </div>
    </Modal>
  )
}
