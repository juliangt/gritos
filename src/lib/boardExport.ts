/**
 * Canvas/PNG export of a shared drawing board (issue #345, task 1) — the
 * `qrCanvas.ts` mold applied to the board: the only DOM-touching piece of
 * the export path (the stroke data model stays pure in `p2p/board.ts`, the
 * live painting stays in `BoardCanvas`).
 *
 * One painter, zero duplicated replay: `paintBoardStroke` is THE per-stroke
 * painting routine — the exact sequence `BoardPanel.render()` uses on screen
 * (composite op per tool, `boardPaintColor` theme resolution, the uniform
 * `width/1000` stroke scale, round caps/joins, fixed-space points through
 * `decodeBoardPoint`) — and the exporter replays the committed strokes
 * through that very function, so the PNG matches the live canvas at any
 * window size and the two can never drift apart.
 *
 * Export geometry: a FIXED 2000 × 1400 px sheet (the logical space's exact
 * 10:7 aspect) instead of the live window — a download is a sheet of paper,
 * not a screenshot. The stroke width rides the same scale formula, so it
 * lands at `size × 2` on the 2000-px-wide sheet.
 *
 * Compositing order matters: the strokes replay onto a TRANSPARENT offscreen
 * canvas FIRST — the eraser is an ordinary order-sensitive `destination-out`
 * stroke, so it must punch holes in an otherwise empty canvas exactly as it
 * does on the cleared live canvas — and that replay is then composited over
 * a solid fill of the live theme background (`--gritos-bg`, resolved at
 * export time via getComputedStyle; a fixed light-theme fallback covers
 * jsdom/no-CSS contexts). Painting the background first and the strokes over
 * it would make every eraser stroke paint the background color back in.
 *
 * The exporter takes only COMMITTED strokes — the `board.snapshot.strokes`
 * array (its elements, `BoardStroke`, are `Stroke`s plus the arrival author).
 * The panel's in-progress local stroke never reaches here: the signature
 * accepts nothing but an array of committed strokes.
 *
 * jsdom note (the qrCanvas degrade-quietly contract): without the `canvas`
 * npm package `getContext('2d')` returns null and a `toBlob` may come back
 * null — every entry point no-ops silently instead of throwing, so callers
 * keep working without the download.
 */

import { decodeBoardPoint, type Stroke } from './p2p/board'

/** PNG export: the fixed sheet's width — the logical space's width / 5. */
export const BOARD_EXPORT_WIDTH_PX = 2000

/** PNG export: the fixed sheet's height — 10:7 with the width above. */
export const BOARD_EXPORT_HEIGHT_PX = 1400

/**
 * The export background when `--gritos-bg` cannot be resolved (jsdom, no
 * CSS): the light theme's token value from `styles/index.css` (the same
 * FALLBACK_PALETTE discipline as the on-screen painter).
 */
export const BOARD_EXPORT_BG_FALLBACK = '#fafaf9'

/** The palette resolved for CANVAS paint (real colors, not var() tokens).
 * `getComputedStyle` resolves the live theme (light/dark); the fallbacks
 * mirror the §10.4 token values for jsdom/no-CSS contexts. */
const FALLBACK_PALETTE = [
  '#c92b2b', '#975c20', '#6d6d17', '#477619', '#1a7a1a', '#1a7949',
  '#197575', '#266cb2', '#5757db', '#8c42d7', '#b426b4', '#c22975',
]

/** Resolves a palette index to a paint-ready CSS color (theme-aware). */
export function boardPaintColor(color: number): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return FALLBACK_PALETTE[color] ?? FALLBACK_PALETTE[0]
  }
  const scope = document.querySelector('.dark') ?? document.documentElement
  const raw = getComputedStyle(scope).getPropertyValue(`--gritos-author-${color}`).trim()
  return raw !== '' ? raw : (FALLBACK_PALETTE[color] ?? FALLBACK_PALETTE[0])
}

/**
 * The ONE per-stroke painting routine, shared by the live canvas
 * (`BoardPanel.render()`) and the PNG exporter: sizes nothing, clears
 * nothing — paints one stroke onto `ctx` at the given sheet size. The
 * composite op is order-sensitive (`destination-out` for the eraser, reset
 * to `source-over` after), the color resolves through `boardPaintColor`,
 * the width scales uniformly with the sheet (`size × width/1000` — equal to
 * `size × height/700` on the 10:7 sheet; rendering scale is local, the
 * geometry of the stroke centers is what the fixed space pins), floored at
 * 1 px, with round caps/joins, and the fixed-space points decode through
 * `decodeBoardPoint`. Strokes with fewer than two points are skipped (the
 * live renderer's rule — nothing to draw).
 */
export function paintBoardStroke(
  ctx: CanvasRenderingContext2D,
  stroke: Stroke,
  width: number,
  height: number,
): void {
  const pts = stroke.pts
  if (pts.length < 4) return
  ctx.globalCompositeOperation = stroke.tool === 'eraser' ? 'destination-out' : 'source-over'
  ctx.strokeStyle = boardPaintColor(stroke.color)
  // One uniform stroke scale on the 10:7 sheet (width/1000 == height/700).
  ctx.lineWidth = Math.max(1, stroke.size * (width / 1000))
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  let started = false
  for (let i = 0; i + 1 < pts.length; i += 2) {
    const point = decodeBoardPoint(pts[i] ?? 0, pts[i + 1] ?? 0, width, height)
    if (point === null) continue
    if (!started) {
      ctx.moveTo(point.x, point.y)
      started = true
    } else {
      ctx.lineTo(point.x, point.y)
    }
  }
  ctx.stroke()
  ctx.globalCompositeOperation = 'source-over'
}

/**
 * The export background: the live theme's `--gritos-bg` resolved at export
 * time from the document root (the `dark` class lives there, so one scope
 * covers both themes), falling back to the fixed light-theme value when the
 * token cannot be resolved (jsdom/no-CSS) or DOM is absent.
 */
function boardExportBackground(): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return BOARD_EXPORT_BG_FALLBACK
  }
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--gritos-bg').trim()
  return raw !== '' ? raw : BOARD_EXPORT_BG_FALLBACK
}

/**
 * Export rendering (issue #345): paints `strokes` — the committed
 * `board.snapshot.strokes` — onto a fresh canvas at `width × height` and
 * returns it, or null when no 2D context is available (jsdom). The strokes
 * replay onto a TRANSPARENT offscreen canvas first (so `destination-out`
 * erasers punch holes exactly as on screen), which is then composited over
 * a solid fill of the live theme background — the replay-before-fill order
 * is what keeps erased areas showing the background instead of the fill
 * color painted back in.
 */
export function drawBoardPng(
  strokes: readonly Stroke[],
  width: number,
  height: number,
): HTMLCanvasElement | null {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (ctx === null) return null
  // The transparent replay canvas: erasers punch holes HERE, exactly as on
  // the cleared live canvas; the holes must never leak a fill color.
  const replay = document.createElement('canvas')
  const replayCtx = replay.getContext('2d')
  if (replayCtx === null) return null
  canvas.width = width
  canvas.height = height
  replay.width = width
  replay.height = height
  for (const stroke of strokes) paintBoardStroke(replayCtx, stroke, width, height)
  ctx.fillStyle = boardExportBackground()
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(replay, 0, 0)
  return canvas
}

/**
 * The board conversation kinds (the `useBoard` key space). Only the room
 * kind's id is a human-meaningful, filesystem-safe name; the rest are
 * opaque identifiers.
 */
export type BoardPngKind = 'room' | 'dm' | 'global' | 'manual'

/**
 * Download filename for a board PNG. Room boards ride the RF-02 room id —
 * normalized to [a-z0-9_-] before it ever reaches a room, so it is already
 * filesystem-safe without extra escaping (the `qrPngFilename` reasoning).
 * DM/global/manual ids are opaque peer fingerprints and store keys — they
 * carry no name a user chose, so they stay out of the filename. An empty
 * room id degrades to the plain name (the `qrSetupPngFilename` rule).
 */
export function boardPngFilename(kind: BoardPngKind, id: string): string {
  return kind === 'room' && id !== '' ? `gritos-board-${id}.png` : 'gritos-board.png'
}

/**
 * Exports the committed board strokes as a PNG download
 * (`gritos-board-<roomId>.png` for rooms, `gritos-board.png` for the other
 * kinds): paints the fixed export sheet offscreen (`drawBoardPng`),
 * `toBlob`s a PNG and fires an `<a download>` click on an object URL. No-ops
 * silently when the 2D context is missing (jsdom) or the blob comes back
 * null — the same degrade-quietly contract as the QR exporters. `strokes`
 * is the COMMITTED `board.snapshot.strokes`: an in-progress stroke (the
 * panel's local accumulator) never reaches the exporter.
 */
export function downloadBoardPng(strokes: readonly Stroke[], kind: BoardPngKind, id: string): void {
  const canvas = drawBoardPng(strokes, BOARD_EXPORT_WIDTH_PX, BOARD_EXPORT_HEIGHT_PX)
  if (canvas === null) return

  canvas.toBlob((blob) => {
    if (blob === null) return
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = boardPngFilename(kind, id)
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    URL.revokeObjectURL(url)
  }, 'image/png')
}
