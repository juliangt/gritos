// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { ChatHeader } from '../src/components/chat/ChatHeader'
import { buildQrMatrix, type QrMatrix } from '../src/lib/qr'
import {
  QR_DARK_COLOR,
  QR_EXPORT_MIN_PX,
  QR_LIGHT_COLOR,
  QR_MAX_PIXEL_RATIO,
  QR_ONSCREEN_MIN_CSS_PX,
  qrDevicePixelRatio,
  qrExportModulePx,
  qrOnscreenCssSize,
  qrOnscreenModulePx,
  qrPngFilename,
  qrPixelSize,
} from '../src/lib/qrCanvas'
import { buildRoomLink } from '../src/lib/shareLinks'
import { t } from '../src/i18n/index'
import type { Room } from '../src/stores/useAppStore'
import {
  QR_BACK_TO_QR,
  QR_BUTTON_LABEL,
  QR_CLOSE_ARIA,
  QR_CONFIGURE_BUTTON,
  QR_DIALOG_LABEL,
  QR_DOWNLOAD_BUTTON,
  QR_SCAN_NOTE,
  qrCanvasLabel,
  qrTitleText,
} from '../src/components/settings/messages'
import { installFakeTrystero } from './fakeTrystero'

/**
 * Issue #100 (Phase 2) — the QR invite popover behind the header's 'QR'
 * button: it renders the exact share link (buildRoomLink output, never the
 * password — RF-05) as a canvas QR plus the link fallback, the plain scan
 * note and the PNG download. Audit G5 (issue #270) added the visible title
 * and ✕ close control and replaced the fixed 4 px/module backing store with
 * integer, DPR-aware scaling (asserted through the same recorder). jsdom
 * ships no real canvas, so the 2D context is stubbed with a minimal
 * fillRect/fillStyle recorder: that keeps the painting assertions
 * non-visual but exact (module count, colors, geometry), and the download
 * path is exercised by stubbing toBlob + the object URL (same spirit as the
 * navigator.share/clipboard stubs in shareButton.test). jsdom's
 * devicePixelRatio is 1, so the non-DPR tests read the CSS scale directly;
 * the DPR variants stub the ratio and restore it.
 *
 * Issue #294 (task 6) — sealed rooms: the popover's link (and the QR with
 * it) carries the `s=1` mode marker byte-identically, and the
 * `sidebar.sealedShareCaveat` note line renders for sealed rooms only.
 *
 * Issue #341 (task 1) — a secondary «Configure QR» entry next to the
 * download button switches the SAME dialog (never a nested modal) to the
 * Setup QR generator (`SetupQrSection` mounted as a step): the dialog is
 * renamed to `setupQr.heading`, a visible «Back to QR» control returns to
 * the standard view, focus stays inside the dialog across the toggle, the
 * Esc/✕/backdrop close discipline holds from the step too, and reopening
 * the dialog lands on the standard view again (the popover component stays
 * mounted behind ChatHeader, so the step resets on close).
 *
 * Issue #341 (task 3) — the dialog panel (the role="dialog" element)
 * reserves a scroll gutter for Safari's overlay scrollbars, since the setup
 * form step can scroll the panel on short viewports.
 */

beforeEach(() => {
  localStorage.clear()
  installFakeTrystero()
  installCanvasStub()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  restoreUrlStubs()
})

function room(overrides: Partial<Room> = {}): Room {
  return {
    id: 'room-x',
    name: 'lobby',
    hasPassword: false,
    status: 'connected',
    peers: [],
    messages: [],
    typing: {},
    unread: 0,
    fifoTrimmed: false,
    expiredCount: 0,
    recoveredCount: 0,
    historyAskDismissed: false,
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Canvas stubs
// ---------------------------------------------------------------------------

/** Minimal 2D context recorder: fillStyle history + every fillRect. */
class RecordingContext {
  readonly fillStyles: string[] = []
  readonly rects: Array<{ x: number; y: number; w: number; h: number }> = []
  private current = ''

  get fillStyle(): string {
    return this.current
  }

  set fillStyle(value: string) {
    this.current = value
    this.fillStyles.push(value)
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    this.rects.push({ x, y, w, h })
  }
}

const contexts = new WeakMap<HTMLCanvasElement, RecordingContext>()

/** Every canvas (in-popover and export) records its paints instead. */
function installCanvasStub(): void {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    let context = contexts.get(this)
    if (context === undefined) {
      context = new RecordingContext()
      contexts.set(this, context)
    }
    return context as unknown as CanvasRenderingContext2D
  })
}

// jsdom has no URL.createObjectURL/revokeObjectURL; capture the original
// descriptors so the afterEach restore works either way.
const originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
const originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')

function restoreUrlStubs(): void {
  for (const [name, descriptor] of [
    ['createObjectURL', originalCreateObjectURL],
    ['revokeObjectURL', originalRevokeObjectURL],
  ] as const) {
    if (descriptor === undefined) {
      Reflect.deleteProperty(URL, name)
    } else {
      Object.defineProperty(URL, name, descriptor)
    }
  }
}

/** Counts dark modules row-major over the full N x N grid (qr.test helper). */
function countDark(matrix: QrMatrix): number {
  let count = 0
  for (let row = 0; row < matrix.moduleCount; row++) {
    for (let col = 0; col < matrix.moduleCount; col++) {
      if (matrix.isDark(row, col)) count++
    }
  }
  return count
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** Full module-by-module comparison: true when the two symbols differ anywhere. */
function matricesDiffer(a: QrMatrix, b: QrMatrix): boolean {
  if (a.moduleCount !== b.moduleCount) return true
  for (let row = 0; row < a.moduleCount; row++) {
    for (let col = 0; col < a.moduleCount; col++) {
      if (a.isDark(row, col) !== b.isDark(row, col)) return true
    }
  }
  return false
}

function openQrPopover(roomOverrides: Partial<Room> = {}): HTMLElement {
  render(<ChatHeader room={room(roomOverrides)} onToggleSidebar={vi.fn()} />)
  const opener = screen.getByRole('button', { name: QR_BUTTON_LABEL })
  opener.focus()
  fireEvent.click(opener)
  return screen.getByRole('dialog', { name: QR_DIALOG_LABEL })
}

describe('ChatHeader QR popover (issue #100, Phase 2)', () => {
  it('opens titled, with the named canvas, the share link and the plain scan note', () => {
    const dialog = openQrPopover({ name: 'lobby' })

    // Audit G5 — a visible title mirroring the dialog's accessible name.
    expect(within(dialog).getByRole('heading', { name: qrTitleText('lobby') })).toBeInTheDocument()
    expect(within(dialog).getByRole('img', { name: qrCanvasLabel('lobby') })).toBeInTheDocument()
    expect(within(dialog).getByText(buildRoomLink('lobby'))).toBeInTheDocument()
    expect(within(dialog).getByText(QR_SCAN_NOTE)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: QR_DOWNLOAD_BUTTON })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: QR_CLOSE_ARIA })).toBeInTheDocument()
  })

  it('offers no QR affordance without an active room', () => {
    render(<ChatHeader room={null} onToggleSidebar={vi.fn()} />)
    expect(screen.queryByRole('button', { name: QR_BUTTON_LABEL })).not.toBeInTheDocument()
  })

  it('paints exactly the buildQrMatrix dark modules over a white quiet zone', () => {
    const dialog = openQrPopover({ name: 'lobby' })
    const canvas = within(dialog).getByRole('img', {
      name: qrCanvasLabel('lobby'),
    }) as HTMLCanvasElement

    // Audit G5 — the CSS box is the exact integer multiple of the module
    // grid (side ≥ QR_ONSCREEN_MIN_CSS_PX) and, at jsdom's ratio of 1, the
    // backing store side equals it. No stretch, no resample.
    const matrix = buildQrMatrix(buildRoomLink('lobby'))
    const cssModule = qrOnscreenModulePx(matrix.moduleCount)
    const cssSize = qrOnscreenCssSize(matrix.moduleCount)
    expect(canvas.width).toBe(cssSize)
    expect(canvas.width).toBeGreaterThanOrEqual(QR_ONSCREEN_MIN_CSS_PX)
    expect(cssSize % (matrix.moduleCount + 2 * 4)).toBe(0)
    expect(canvas.style.width).toBe(`${cssSize}px`)
    expect(canvas.style.height).toBe(`${cssSize}px`)

    const context = contexts.get(canvas)
    expect(context).toBeDefined()
    // White background first, then the fixed dark color: exactly two
    // fillStyle assignments in both themes (see lib/qrCanvas docblock).
    expect(context?.fillStyles).toEqual([QR_LIGHT_COLOR, QR_DARK_COLOR])
    // One background rect + one rect per dark module — the recorded paint
    // count matches the encoder's dark count (non-visual fidelity check).
    expect(context?.rects).toHaveLength(1 + countDark(matrix))
    const [background, ...modules] = context?.rects ?? []
    expect(background).toEqual({ x: 0, y: 0, w: canvas.width, h: canvas.height })
    for (const rect of modules) {
      expect(rect.w).toBe(cssModule)
      expect(rect.h).toBe(cssModule)
    }
  })

  it('scales the canvas with long room names (integer multiple, still ≥ 224 CSS px)', () => {
    const longName = 'x'.repeat(32)
    const dialog = openQrPopover({ name: longName })
    const canvas = within(dialog).getByRole('img', {
      name: qrCanvasLabel(longName),
    }) as HTMLCanvasElement

    const matrix = buildQrMatrix(buildRoomLink(longName))
    expect(matrix.moduleCount).toBeGreaterThan(buildQrMatrix(buildRoomLink('lobby')).moduleCount)
    const cssModule = qrOnscreenModulePx(matrix.moduleCount)
    const cssSize = qrOnscreenCssSize(matrix.moduleCount)
    expect(canvas.width).toBe(cssSize)
    expect(canvas.width).toBeGreaterThanOrEqual(QR_ONSCREEN_MIN_CSS_PX)
    expect(canvas.style.width).toBe(`${cssSize}px`)
    expect(contexts.get(canvas)?.rects).toHaveLength(1 + countDark(matrix))
    const [, ...modules] = contexts.get(canvas)?.rects ?? []
    for (const rect of modules) {
      expect(rect.w).toBe(cssModule)
    }
  })

  it('paints a DPR-aware integer backing store, clamped by qrDevicePixelRatio', () => {
    const matrix = buildQrMatrix(buildRoomLink('lobby'))
    const cssModule = qrOnscreenModulePx(matrix.moduleCount)
    const cssSize = qrOnscreenCssSize(matrix.moduleCount)
    const originalRatio = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio')
    const setRatio = (value: number): void => {
      Object.defineProperty(window, 'devicePixelRatio', { value, configurable: true })
    }

    try {
      // A 2× phone: the backing store doubles (whole device px per module =
      // cssModule × 2) while the CSS box — and the multiples it guarantees —
      // stay untouched.
      setRatio(2)
      const dialog = openQrPopover({ name: 'lobby' })
      const canvas = within(dialog).getByRole('img', {
        name: qrCanvasLabel('lobby'),
      }) as HTMLCanvasElement
      expect(canvas.width).toBe(cssSize * 2)
      expect(canvas.style.width).toBe(`${cssSize}px`)
      const [, ...moduleRects] = contexts.get(canvas)?.rects ?? []
      for (const rect of moduleRects) {
        expect(rect.w).toBe(cssModule * 2)
        expect(rect.h).toBe(cssModule * 2)
      }
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByRole('dialog', { name: QR_DIALOG_LABEL })).not.toBeInTheDocument()
      // Fresh mount for the second ratio (openQrPopover renders its own
      // ChatHeader; afterEach's cleanup does not run mid-test).
      cleanup()

      // A 5× reading clamps to QR_MAX_PIXEL_RATIO: the canvas never blows up.
      setRatio(5)
      const capped = openQrPopover({ name: 'lobby' })
      const cappedCanvas = within(capped).getByRole('img', {
        name: qrCanvasLabel('lobby'),
      }) as HTMLCanvasElement
      expect(cappedCanvas.width).toBe(cssSize * QR_MAX_PIXEL_RATIO)
      expect(qrDevicePixelRatio(1.5)).toBe(2)
      expect(qrDevicePixelRatio(undefined)).toBe(1)
    } finally {
      if (originalRatio === undefined) {
        Reflect.deleteProperty(window, 'devicePixelRatio')
      } else {
        Object.defineProperty(window, 'devicePixelRatio', originalRatio)
      }
    }
  })

  it('never encodes a password-room secret: the link text and the painted matrix carry only the room name', () => {
    // The Room model has no password field at all — only the hasPassword
    // flag — so a leak could only ride the link string. Assert the exact
    // buildRoomLink output is shown and that the painted matrix is the one
    // for exactly that text (size + dark-module count).
    const dialog = openQrPopover({ name: 'secreta', hasPassword: true })

    const link = buildRoomLink('secreta')
    expect(link).toContain('#room=secreta')
    expect(within(dialog).getByText(link)).toBeInTheDocument()
    expect(dialog.textContent).not.toContain('password')

    const canvas = within(dialog).getByRole('img', {
      name: qrCanvasLabel('secreta'),
    }) as HTMLCanvasElement
    const matrix = buildQrMatrix(link)
    expect(canvas.width).toBe(qrOnscreenCssSize(matrix.moduleCount))
    expect(contexts.get(canvas)?.rects).toHaveLength(1 + countDark(matrix))
  })

  it('downloads a PNG named gritos-room-<name> with the export size floor', () => {
    const toBlobCanvases: HTMLCanvasElement[] = []
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
      this: HTMLCanvasElement,
      callback: BlobCallback,
    ) {
      toBlobCanvases.push(this)
      callback(new Blob(['png-bytes'], { type: 'image/png' }))
    })
    const createdUrl = 'blob:qr-png-test'
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', {
      value: () => createdUrl,
      configurable: true,
      writable: true,
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      value: revokeObjectURL,
      configurable: true,
      writable: true,
    })
    const clicked: HTMLAnchorElement[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push(this)
    })

    const dialog = openQrPopover({ name: 'lobby' })
    fireEvent.click(within(dialog).getByRole('button', { name: QR_DOWNLOAD_BUTTON }))

    // The exported canvas is scaled from the matrix moduleCount: >= 8 px per
    // module and floored at QR_EXPORT_MIN_PX.
    const matrix = buildQrMatrix(buildRoomLink('lobby'))
    const exportCanvas = toBlobCanvases[0]
    expect(exportCanvas).toBeDefined()
    const expectedSize = qrPixelSize(matrix.moduleCount, qrExportModulePx(matrix.moduleCount))
    expect(exportCanvas?.width).toBe(expectedSize)
    expect(expectedSize).toBeGreaterThanOrEqual(QR_EXPORT_MIN_PX)
    expect(exportCanvas?.height).toBe(exportCanvas?.width)

    expect(clicked).toHaveLength(1)
    expect(clicked[0]?.download).toBe(qrPngFilename('lobby'))
    expect(clicked[0]?.href).toBe(createdUrl)
    expect(revokeObjectURL).toHaveBeenCalledWith(createdUrl)
  })

  it('export sizing grows with the matrix and never drops below 512px', () => {
    const short = buildQrMatrix(buildRoomLink('lobby'))
    const long = buildQrMatrix(buildRoomLink('x'.repeat(32)))
    expect(long.moduleCount).toBeGreaterThan(short.moduleCount)

    for (const matrix of [short, long]) {
      const modulePx = qrExportModulePx(matrix.moduleCount)
      expect(modulePx).toBeGreaterThanOrEqual(8)
      expect(qrPixelSize(matrix.moduleCount, modulePx)).toBeGreaterThanOrEqual(QR_EXPORT_MIN_PX)
    }
  })

  it('moves the initial focus inside and traps Tab within the dialog', () => {
    const dialog = openQrPopover({ name: 'lobby' })
    const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    expect(focusables.length).toBeGreaterThan(0)
    expect(dialog.contains(document.activeElement)).toBe(true)

    // Tab on the last focusable wraps to the first.
    focusables[focusables.length - 1].focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(focusables[0])

    // Shift+Tab on the first focusable wraps to the last.
    focusables[0].focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(focusables[focusables.length - 1])
  })

  it('closes on Esc and returns focus to the QR button', () => {
    render(<ChatHeader room={room({ name: 'lobby' })} onToggleSidebar={vi.fn()} />)
    const opener = screen.getByRole('button', { name: QR_BUTTON_LABEL })
    opener.focus()
    fireEvent.click(opener)
    expect(screen.getByRole('dialog', { name: QR_DIALOG_LABEL })).toBeInTheDocument()

    // Modal's shared focus trap listens on document (capture) — same target
    // as modal.test.tsx.
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: QR_DIALOG_LABEL })).not.toBeInTheDocument()
    expect(document.activeElement).toBe(opener)
  })

  it('closes on the ✕ button and returns focus to the QR button (audit G5)', () => {
    // Esc is unreachable on a keyboard-less phone — the ✕ is the pointer/tap
    // close, with the A5 40×40 hit area around the glyph.
    render(<ChatHeader room={room({ name: 'lobby' })} onToggleSidebar={vi.fn()} />)
    const opener = screen.getByRole('button', { name: QR_BUTTON_LABEL })
    opener.focus()
    fireEvent.click(opener)
    const dialog = screen.getByRole('dialog', { name: QR_DIALOG_LABEL })

    const closeButton = within(dialog).getByRole('button', { name: QR_CLOSE_ARIA })
    expect(closeButton).toHaveClass('min-h-10', 'min-w-10')
    fireEvent.click(closeButton)
    expect(screen.queryByRole('dialog', { name: QR_DIALOG_LABEL })).not.toBeInTheDocument()
    expect(document.activeElement).toBe(opener)
  })

  it('closes on an outside (backdrop) click', () => {
    const dialog = openQrPopover({ name: 'lobby' })

    // The backdrop is the overlay wrapping the dialog panel (Modal).
    const backdrop = dialog.parentElement as HTMLElement
    fireEvent.mouseDown(backdrop, { target: backdrop })
    expect(screen.queryByRole('dialog', { name: QR_DIALOG_LABEL })).not.toBeInTheDocument()
  })
})

describe('QrSharePopover — sealed rooms (issue #294 task 6)', () => {
  it('shows the flagged link and paints exactly its matrix (byte-identical to the copied string)', () => {
    const dialog = openQrPopover({ name: 'lobby', sealed: true })

    // The selectable fallback text is the sealed link itself — the exact
    // string the share button copies (buildRoomLink's flagged output).
    const link = buildRoomLink('lobby', { sealed: true })
    expect(link).toContain('#room=lobby&s=1')
    expect(within(dialog).getByText(link)).toBeInTheDocument()

    // The painted matrix is the one for EXACTLY that flagged string — the
    // QR never re-encodes a rebuilt variant. The flagged symbol differs
    // from the unflagged one at the byte level (full-matrix comparison),
    // and the painted rect count matches the FLAGGED matrix's dark count:
    // a rebuilt unflagged encoding could not produce this symbol.
    const matrix = buildQrMatrix(link)
    expect(matricesDiffer(matrix, buildQrMatrix(buildRoomLink('lobby')))).toBe(true)
    const canvas = within(dialog).getByRole('img', {
      name: qrCanvasLabel('lobby'),
    }) as HTMLCanvasElement
    expect(canvas.width).toBe(qrOnscreenCssSize(matrix.moduleCount))
    expect(contexts.get(canvas)?.rects).toHaveLength(1 + countDark(matrix))
  })

  it('renders the sealed share caveat for a sealed room only', () => {
    const caveat = t('sidebar.sealedShareCaveat')

    const sealedDialog = openQrPopover({ name: 'lobby', sealed: true })
    expect(within(sealedDialog).getByText(caveat)).toBeInTheDocument()
    cleanup()

    // Public rooms (and password rooms, whose flag is hasPassword — not
    // this marker) keep the popover without the sealed line: their links
    // are bare, so there is nothing to disclose. One mount per assertion —
    // openQrPopover renders a fresh ChatHeader each call.
    const publicDialog = openQrPopover({ name: 'lobby' })
    expect(within(publicDialog).queryByText(caveat)).not.toBeInTheDocument()
    cleanup()

    const passwordDialog = openQrPopover({ name: 'lobby', hasPassword: true })
    expect(within(passwordDialog).queryByText(caveat)).not.toBeInTheDocument()
  })

  it('a sealed room never leaks a passphrase: the popover text carries only the flagged name (RF-05)', () => {
    // The Room model has no passphrase field — only the sealed boolean — so
    // a leak could only ride the link string; assert the exact flagged
    // buildRoomLink output is shown and no extra text rides along.
    const dialog = openQrPopover({ name: 'secreta', sealed: true })

    const link = buildRoomLink('secreta', { sealed: true })
    expect(within(dialog).getByText(link)).toBeInTheDocument()
    expect(within(dialog).getByText(t('sidebar.sealedShareCaveat'))).toBeInTheDocument()
    expect(within(dialog).getByText(QR_SCAN_NOTE)).toBeInTheDocument()
    // The whole popover surface spells the name exactly twice: the title
    // and the link's name slot (the canvas label is an attribute, not text).
    expect(dialog.textContent?.split('secreta').length - 1).toBe(2)
  })
})

describe('QrSharePopover — Configure QR step (issue #341 task 1)', () => {
  it('offers a secondary Configure QR entry in the same action row as Download PNG', () => {
    const dialog = openQrPopover({ name: 'lobby' })

    const configure = within(dialog).getByRole('button', { name: QR_CONFIGURE_BUTTON })
    // Secondary identity (the outlined-surface variant classes) + the A5
    // ACTION_AREA ≥40 px hit floor, mirroring the download button's area.
    expect(configure).toHaveClass('border', 'border-border-strong', 'bg-surface', 'min-h-10')
    // Same action row as the download primary, immediately next to it.
    const actionRow = configure.parentElement as HTMLElement
    expect(within(actionRow).getByRole('button', { name: QR_DOWNLOAD_BUTTON })).toBeInTheDocument()
    // The setup form stays out of the standard view.
    expect(within(dialog).queryByLabelText(t('setupQr.roomLabel'))).not.toBeInTheDocument()
  })

  it('switches the SAME dialog to the Setup QR form (one dialog, renamed, form mounted)', () => {
    const setupHeading = t('setupQr.heading')
    const dialog = openQrPopover({ name: 'lobby' })
    fireEvent.click(within(dialog).getByRole('button', { name: QR_CONFIGURE_BUTTON }))

    // Still exactly one dialog — and it is the SAME DOM node, renamed to
    // the generator's heading (visible title + accessible name).
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: setupHeading })).toBe(dialog)
    // Two headings share the wording: the dialog's title row (h2) and the
    // section's own heading (h3) — SetupQrSection mounts unchanged.
    expect(within(dialog).getAllByRole('heading', { name: setupHeading })).toHaveLength(2)
    // The ✕ close stays reachable from the step.
    expect(within(dialog).getByRole('button', { name: QR_CLOSE_ARIA })).toBeInTheDocument()

    // The generator form is present (its room-name input); the standard QR
    // view (canvas, link fallback) is gone.
    expect(within(dialog).getByLabelText(t('setupQr.roomLabel'))).toBeInTheDocument()
    expect(within(dialog).queryByRole('img', { name: qrCanvasLabel('lobby') })).not.toBeInTheDocument()
    expect(within(dialog).queryByText(buildRoomLink('lobby'))).not.toBeInTheDocument()
  })

  it('the back control returns to the standard QR view (canvas + download back, form gone)', () => {
    const dialog = openQrPopover({ name: 'lobby' })
    fireEvent.click(within(dialog).getByRole('button', { name: QR_CONFIGURE_BUTTON }))
    fireEvent.click(within(dialog).getByRole('button', { name: QR_BACK_TO_QR }))

    // Renamed back and fully restored: title, canvas (re-painted on
    // remount), the download primary and the configure entry, with the
    // generator form unmounted.
    expect(within(dialog).getByRole('heading', { name: qrTitleText('lobby') })).toBeInTheDocument()
    expect(within(dialog).getByRole('img', { name: qrCanvasLabel('lobby') })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: QR_DOWNLOAD_BUTTON })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: QR_CONFIGURE_BUTTON })).toBeInTheDocument()
    expect(within(dialog).queryByLabelText(t('setupQr.roomLabel'))).not.toBeInTheDocument()
  })

  it('keeps the focus inside the dialog across the step toggle (and back)', () => {
    const dialog = openQrPopover({ name: 'lobby' })
    expect(dialog.contains(document.activeElement)).toBe(true)

    // Entering the step: the clicked button unmounts with its view — focus
    // hands off to the back control instead of falling to <body>.
    fireEvent.click(within(dialog).getByRole('button', { name: QR_CONFIGURE_BUTTON }))
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: QR_BACK_TO_QR }))

    // Returning: focus hands back to the configure entry.
    fireEvent.click(within(dialog).getByRole('button', { name: QR_BACK_TO_QR }))
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: QR_CONFIGURE_BUTTON }),
    )
  })

  it('Esc, the ✕ and the backdrop all close the dialog from the setup step', () => {
    const setupHeading = t('setupQr.heading')

    // Esc from the step (the shared document-level trap owns it — the one
    // dialog closes, with neither name left in the document).
    const escDialog = openQrPopover({ name: 'lobby' })
    fireEvent.click(within(escDialog).getByRole('button', { name: QR_CONFIGURE_BUTTON }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: QR_DIALOG_LABEL })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: setupHeading })).not.toBeInTheDocument()
    cleanup()

    // ✕ from the step (the control stays visible in both steps).
    const closeDialog = openQrPopover({ name: 'lobby' })
    fireEvent.click(within(closeDialog).getByRole('button', { name: QR_CONFIGURE_BUTTON }))
    fireEvent.click(
      within(screen.getByRole('dialog', { name: setupHeading })).getByRole('button', {
        name: QR_CLOSE_ARIA,
      }),
    )
    expect(screen.queryByRole('dialog', { name: setupHeading })).not.toBeInTheDocument()
    cleanup()

    // Backdrop click from the step (the overlay is the dialog's parent).
    const backdropDialog = openQrPopover({ name: 'lobby' })
    fireEvent.click(within(backdropDialog).getByRole('button', { name: QR_CONFIGURE_BUTTON }))
    const stepDialog = screen.getByRole('dialog', { name: setupHeading })
    const backdrop = stepDialog.parentElement as HTMLElement
    fireEvent.mouseDown(backdrop, { target: backdrop })
    expect(screen.queryByRole('dialog', { name: setupHeading })).not.toBeInTheDocument()
  })

  it('reopening after closing from the setup step lands on the standard QR view', () => {
    // One ChatHeader for the whole test: closing the dialog (✕ from the
    // step) does NOT unmount it, so the popover component survives — the
    // step reset must happen on close, not rely on a fresh mount.
    render(<ChatHeader room={room({ name: 'lobby' })} onToggleSidebar={vi.fn()} />)
    const opener = screen.getByRole('button', { name: QR_BUTTON_LABEL })
    opener.focus()
    fireEvent.click(opener)
    const dialog = screen.getByRole('dialog', { name: QR_DIALOG_LABEL })
    fireEvent.click(within(dialog).getByRole('button', { name: QR_CONFIGURE_BUTTON }))
    fireEvent.click(
      within(screen.getByRole('dialog', { name: t('setupQr.heading') })).getByRole('button', {
        name: QR_CLOSE_ARIA,
      }),
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // Same opener button (same ChatHeader mount): the dialog reopens with
    // the standard view — configure entry present, setup form gone.
    fireEvent.click(opener)
    const reopened = screen.getByRole('dialog', { name: QR_DIALOG_LABEL })
    expect(within(reopened).getByRole('button', { name: QR_CONFIGURE_BUTTON })).toBeInTheDocument()
    expect(within(reopened).getByRole('img', { name: qrCanvasLabel('lobby') })).toBeInTheDocument()
    expect(within(reopened).queryByLabelText(t('setupQr.roomLabel'))).not.toBeInTheDocument()
  })
})

describe('QrSharePopover — scroll gutter (issue #341 task 3)', () => {
  it('the dialog panel itself carries the scroll-gutter classes (standard view)', () => {
    // The panel IS the role="dialog" element (Modal puts the role on the
    // panel div). The setup form step can scroll this panel on short
    // viewports through the Modal panel's own overflow, so it reserves the
    // same gutter as the settings tabpanel: the default `p-4` already
    // clears the ~10-15 px overlay-scrollbar hit region (the older-Safari
    // padding fallback) and the literal `[scrollbar-gutter:stable]` class
    // is the durable fix.
    const dialog = openQrPopover({ name: 'lobby' })
    expect(dialog).toHaveClass('p-4', '[scrollbar-gutter:stable]')

    // Passing className makes Modal DROP its default panel styling, so the
    // string must replicate the default look verbatim; the entrance class,
    // the 90dvh cap, the internal scroll and the elevation shadow still
    // come from Modal's shared prefix.
    expect(dialog).toHaveClass(
      'w-full',
      'max-w-sm',
      'rounded-lg',
      'border',
      'border-border-strong',
      'bg-surface',
      'outline-none',
    )
    expect(dialog).toHaveClass(
      'gritos-modal-in',
      'max-h-[90dvh]',
      'overflow-y-auto',
      'shadow-elevated-lg',
    )
  })

  it('the gutter survives the setup step (the view that can scroll)', () => {
    // Same dialog node, same panel classes — the step toggle only swaps the
    // content, and the setup form is the tall content that motivated the
    // gutter.
    const dialog = openQrPopover({ name: 'lobby' })
    fireEvent.click(within(dialog).getByRole('button', { name: QR_CONFIGURE_BUTTON }))

    expect(screen.getByRole('dialog', { name: t('setupQr.heading') })).toBe(dialog)
    expect(dialog).toHaveClass('p-4', '[scrollbar-gutter:stable]')
  })
})
