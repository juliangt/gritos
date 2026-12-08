/**
 * Canvas/PNG rendering of QR matrices (issue #100, Phase 2): draws the
 * `lib/qr.ts` matrix onto a `<canvas>` with the mandatory 4-module quiet
 * zone and exports it as a downloadable PNG. The only DOM-touching piece of
 * the QR stack (`qr.ts` stays pure so the node suite encodes directly).
 *
 * Theme/contrast decision — scannability trumps theme: the modules are
 * ALWAYS painted near-black (`QR_DARK_COLOR`) on a plain white quiet zone
 * (`QR_LIGHT_COLOR`), in light AND dark themes. Reasons:
 *  - Stock phone cameras (the primary scanner per the issue) are tuned for
 *    dark-on-light symbols and several struggle with inverted codes; the
 *    dark theme's `--gritos-text` is near-white, which would paint exactly
 *    such an inverted, hard-to-scan symbol.
 *  - The AA-audited tokens guarantee contrast for text on surfaces to human
 *    eyes, not to machine vision; #000-on-#fff is the maximum (21:1)
 *    luminance separation a decoder can ask for, in both themes.
 * The popover around the canvas keeps the normal theme (border/surface
 * tokens); only the QR surface itself is fixed.
 *
 * jsdom note: without the `canvas` npm package `getContext('2d')` returns
 * null — `paintQr` then no-ops (returns null) instead of throwing, so the
 * popover still renders its link fallback in DOM tests.
 */

import { buildQrMatrix, type QrMatrix } from './qr'

/**
 * The mandatory quiet zone around the symbol (QR spec: 4 modules on every
 * side), expressed in modules and added by this renderer, never by `qr.ts`.
 */
export const QR_QUIET_ZONE_MODULES = 4

/**
 * On-screen canvas: pixels per module for the contact flow's QR (issue #105),
 * the last consumer of the fixed-scale scheme. Audit G5 replaced the room QR
 * popover's fixed 4 px/module with the DPR-aware integer scaling below
 * (`qrOnscreenModulePx`/`qrOnscreenCssSize`/`qrDevicePixelRatio`); the
 * contact screen keeps the original constant until its own pass.
 */
export const QR_ONSCREEN_MODULE_PX = 4

/** PNG export: minimum pixels per module before the size floor kicks in. */
export const QR_EXPORT_MODULE_PX = 8

/** PNG export: the canvas side never goes below this many pixels. */
export const QR_EXPORT_MIN_PX = 512

/** Fixed module color in both themes — see the module docblock. */
export const QR_DARK_COLOR = '#000000'

/** Fixed quiet-zone/background color in both themes — see the docblock. */
export const QR_LIGHT_COLOR = '#ffffff'

/**
 * Full canvas side (quiet zone included) in pixels for a matrix of
 * `moduleCount` modules at `modulePx` pixels per module.
 */
export function qrPixelSize(moduleCount: number, modulePx: number): number {
  return (moduleCount + 2 * QR_QUIET_ZONE_MODULES) * modulePx
}

/**
 * Whole pixels-per-module for the PNG export: at least
 * `QR_EXPORT_MODULE_PX`, rounded up so the side never drops under
 * `QR_EXPORT_MIN_PX` even for the smallest (version-1) symbols.
 */
export function qrExportModulePx(moduleCount: number): number {
  const side = moduleCount + 2 * QR_QUIET_ZONE_MODULES
  return Math.max(QR_EXPORT_MODULE_PX, Math.ceil(QR_EXPORT_MIN_PX / side))
}

/**
 * Audit G5 (issue #270) — the room QR popover's on-screen floor: the canvas'
 * CSS side never renders under this many CSS px (176 px was too small to
 * scan comfortably from another phone; 224 px is the audit's minimum).
 */
export const QR_ONSCREEN_MIN_CSS_PX = 224

/**
 * Audit G5 — cap on `devicePixelRatio` when sizing the on-screen backing
 * store, so a 4× screen can never blow the canvas up into a huge bitmap
 * (3 covers every shipping phone; the headroom above it is not worth the
 * memory).
 */
export const QR_MAX_PIXEL_RATIO = 3

/**
 * Audit G5 — whole CSS px per module for the on-screen canvas: the smallest
 * integer that pushes the full side (quiet zone included) to at least
 * `QR_ONSCREEN_MIN_CSS_PX`. Integer AND per-module: the previous fixed
 * 4 px/module backing store was stretched to 176 CSS px (a non-integer
 * upscale that blurred module edges, and a downscale for longer links).
 */
export function qrOnscreenModulePx(moduleCount: number): number {
  const side = moduleCount + 2 * QR_QUIET_ZONE_MODULES
  return Math.max(1, Math.ceil(QR_ONSCREEN_MIN_CSS_PX / side))
}

/**
 * Audit G5 — the on-screen canvas' CSS side for a matrix: an exact integer
 * multiple of the module grid (`qrOnscreenModulePx` × the full side), so the
 * CSS box never resamples the symbol. The backing store must be this times
 * `qrDevicePixelRatio` (see the popover) to stay edge-crisp on screen.
 */
export function qrOnscreenCssSize(moduleCount: number): number {
  return qrPixelSize(moduleCount, qrOnscreenModulePx(moduleCount))
}

/**
 * Audit G5 — clamps a `devicePixelRatio` reading into the integer 1..
 * `QR_MAX_PIXEL_RATIO` range the on-screen painter supports: non-integer
 * ratios (1.5, 2.625…) round, 0/undefined/NaN fall back to 1, anything
 * above the cap truncates. Whole device px per module is what keeps the
 * symbol free of anti-aliased edges.
 */
export function qrDevicePixelRatio(ratio: number | undefined): number {
  const rounded = Math.round(ratio ?? 1)
  return Math.min(QR_MAX_PIXEL_RATIO, Math.max(1, Number.isNaN(rounded) ? 1 : rounded))
}

/**
 * Paints `matrix` onto `canvas`: sizes the backing store to the full pixel
 * size (quiet zone included), fills it with `QR_LIGHT_COLOR`, then draws one
 * rect per dark module. Returns the pixel size, or null when no 2D context
 * is available (jsdom) — the caller keeps working without the drawing.
 */
export function paintQr(
  canvas: HTMLCanvasElement,
  matrix: QrMatrix,
  modulePx: number,
): number | null {
  const context = canvas.getContext('2d')
  if (context === null) return null

  const pixelSize = qrPixelSize(matrix.moduleCount, modulePx)
  canvas.width = pixelSize
  canvas.height = pixelSize

  context.fillStyle = QR_LIGHT_COLOR
  context.fillRect(0, 0, pixelSize, pixelSize)
  context.fillStyle = QR_DARK_COLOR
  for (let row = 0; row < matrix.moduleCount; row++) {
    for (let col = 0; col < matrix.moduleCount; col++) {
      if (!matrix.isDark(row, col)) continue
      context.fillRect(
        (col + QR_QUIET_ZONE_MODULES) * modulePx,
        (row + QR_QUIET_ZONE_MODULES) * modulePx,
        modulePx,
        modulePx,
      )
    }
  }
  return pixelSize
}

/**
 * Download filename for a room's QR PNG. Room names are RF-02-normalized
 * ([a-z0-9_-]) before they ever reach a `Room`, so they are already
 * filesystem-safe without extra escaping.
 */
export function qrPngFilename(roomName: string): string {
  return `gritos-room-${roomName}.png`
}

/** Issue #105 phase 3 — the contact QR's PNG filename (no variable part). */
export function qrContactPngFilename(): string {
  return 'gritos-contact.png'
}

/**
 * Issue #279 — download filename for a setup QR PNG: `gritos-setup-<room>.png`
 * when a non-empty RF-02-normalized room name is bundled, or
 * `gritos-setup.png` for a config-only link.
 */
export function qrSetupPngFilename(roomName: string | null): string {
  return roomName !== null && roomName !== '' ? `gritos-setup-${roomName}.png` : 'gritos-setup.png'
}

/** Shared exporter: paints `link` offscreen and fires an `<a download>`. */
function exportQrPng(link: string, filename: string): void {
  const matrix = buildQrMatrix(link)
  const canvas = document.createElement('canvas')
  if (paintQr(canvas, matrix, qrExportModulePx(matrix.moduleCount)) === null) return

  canvas.toBlob((blob) => {
    if (blob === null) return
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = filename
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    URL.revokeObjectURL(url)
  }, 'image/png')
}

/**
 * Exports the QR of `link` as a PNG download (`gritos-room-<name>.png`):
 * paints an offscreen canvas at the export scale, `toBlob`s a PNG and fires
 * an `<a download>` click on an object URL. No-ops silently when the 2D
 * context is missing (jsdom) or the blob comes back null — same degrade-
 * quietly contract as the denied-clipboard share fallback.
 */
export function downloadQrPng(link: string, roomName: string): void {
  exportQrPng(link, qrPngFilename(roomName))
}

/**
 * Issue #105 phase 3 — exports the contact QR (`#contact=<fp>` link) as a
 * PNG download (`gritos-contact.png`). Same painting, same degrade-quietly
 * contract as the room export above.
 */
export function downloadContactQrPng(link: string): void {
  exportQrPng(link, qrContactPngFilename())
}

/**
 * Issue #279 — exports a setup QR (`#setup=…` or `#room=…&setup=…` link) as a
 * PNG download (`gritos-setup-<room>.png` or `gritos-setup.png`). Same
 * painting and degrade-quietly contract as the room and contact exports above.
 */
export function downloadSetupQrPng(link: string, roomName: string | null): void {
  exportQrPng(link, qrSetupPngFilename(roomName))
}
