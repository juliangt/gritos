// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import {
  BOARD_EXPORT_BG_FALLBACK,
  BOARD_EXPORT_HEIGHT_PX,
  BOARD_EXPORT_WIDTH_PX,
  boardPngFilename,
  drawBoardPng,
  downloadBoardPng,
  paintBoardStroke,
} from '../src/lib/boardExport'
import { BOARD_HEIGHT, BOARD_WIDTH, type BoardStroke, type Stroke } from '../src/lib/p2p/board'

/**
 * Issue #345 (task 1) — the board PNG exporter, the `setupQrGenerator` mold
 * over canvas work: a recording 2D context (jsdom ships no canvas
 * implementation) plus toBlob/createObjectURL/anchor-click stubs. Covers
 * the filename table, the replay sequence through the ONE shared painter
 * (composite ops incl. `destination-out` for erasers, resolved palette
 * colors, `size × width/1000` widths, fixed-space points through
 * `decodeBoardPoint`), the transparent-replay-then-background compositing
 * order across the two canvases, the committed-snapshot-only contract, the
 * silent no-op without a 2D context and the full download plumbing. jsdom
 * resolves no CSS custom properties, so every resolved color below
 * exercises the module's fixed fallback constants.
 */

/** One recorded 2D op with the context state snapshot at call time. */
interface OpRecord {
  readonly op: string
  readonly x?: number
  readonly y?: number
  readonly w?: number
  readonly h?: number
  readonly source?: unknown
  readonly composite: string
  readonly strokeStyle: string
  readonly fillStyle: string
  readonly lineWidth: number
}

/** One chronological entry across ALL recording contexts (canvas + op). */
interface TimelineEntry {
  readonly ctx: RecordingContext
  readonly op: OpRecord
}

class RecordingContext {
  readonly ops: OpRecord[] = []
  globalCompositeOperation = 'source-over'
  strokeStyle = ''
  fillStyle = ''
  lineWidth = 0
  lineCap = ''
  lineJoin = ''

  private record(op: string, extra: Partial<OpRecord> = {}): void {
    const entry: OpRecord = {
      op,
      composite: this.globalCompositeOperation,
      strokeStyle: this.strokeStyle,
      fillStyle: this.fillStyle,
      lineWidth: this.lineWidth,
      ...extra,
    }
    this.ops.push(entry)
    timeline.push({ ctx: this, op: entry })
  }

  setTransform(): void {}
  clearRect(): void {}
  beginPath(): void {
    this.record('beginPath')
  }
  moveTo(x: number, y: number): void {
    this.record('moveTo', { x, y })
  }
  lineTo(x: number, y: number): void {
    this.record('lineTo', { x, y })
  }
  stroke(): void {
    this.record('stroke')
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.record('fillRect', { x, y, w, h })
  }
  drawImage(source: unknown): void {
    this.record('drawImage', { source })
  }
}

/** Per-element recording contexts (each canvas gets exactly one). */
let contexts: WeakMap<HTMLCanvasElement, RecordingContext>
/** Canvases in document.createElement order (export sheet, replay, …). */
let createdCanvases: HTMLCanvasElement[]
/** Chronological op log across every recording context. */
let timeline: TimelineEntry[]

function installCanvasStubs(): void {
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
  const originalCreate = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
    const element = originalCreate(tagName)
    if (element instanceof HTMLCanvasElement) createdCanvases.push(element)
    return element
  }) as typeof document.createElement)
}

/** The recording context of a canvas under the stubs, creating it through
 * the (stubbed) getContext when the canvas has not painted yet. */
function ctxOf(canvas: HTMLCanvasElement): RecordingContext {
  if (!contexts.has(canvas)) canvas.getContext('2d')
  const context = contexts.get(canvas)
  if (context === undefined) throw new Error('canvas was never given a recording context')
  return context
}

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

/** Installs the download plumbing stubs (the setupQrGenerator mold) and
 * returns what was recorded: the clicked anchors, the toBlob mime types and
 * the URL-store mocks. */
function installDownloadStubs(blob: Blob | null): {
  clicked: HTMLAnchorElement[]
  mimeTypes: unknown[]
  createObjectURL: Mock
  revokeObjectURL: Mock
} {
  const mimeTypes: unknown[] = []
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    this: HTMLCanvasElement,
    callback: BlobCallback,
    type?: string,
  ) {
    mimeTypes.push(type)
    callback(blob)
  })
  const createdUrl = 'blob:board-png'
  const createObjectURL = vi.fn(() => createdUrl)
  const revokeObjectURL = vi.fn()
  Object.defineProperty(URL, 'createObjectURL', {
    value: createObjectURL,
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
  return { clicked, mimeTypes, createObjectURL, revokeObjectURL }
}

/** One valid stroke (the wire form — no author field). */
function stroke(overrides: Partial<Stroke> = {}): Stroke {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    seq: 1,
    tool: 'pen',
    color: 0,
    size: 4,
    pts: [0, 0, 10000, 7000],
    done: true,
    ...overrides,
  }
}

/** One committed snapshot stroke (the wire form plus the arrival author —
 * the element type of `BoardState.strokes`, what the exporter consumes). */
function snapshotStroke(author: string, overrides: Partial<Stroke> = {}): BoardStroke {
  return { ...stroke(overrides), author }
}

beforeEach(() => {
  contexts = new WeakMap()
  createdCanvases = []
  timeline = []
})

afterEach(() => {
  vi.restoreAllMocks()
  restoreUrlStubs()
})

describe('export sheet constants (issue #345)', () => {
  it('exports onto a fixed 2000 × 1400 sheet — the logical space’s exact 10:7', () => {
    expect(BOARD_EXPORT_WIDTH_PX).toBe(2000)
    expect(BOARD_EXPORT_HEIGHT_PX).toBe(1400)
    // Same aspect as the fixed logical space (BOARD_WIDTH × BOARD_HEIGHT).
    expect(BOARD_EXPORT_WIDTH_PX * BOARD_HEIGHT).toBe(BOARD_EXPORT_HEIGHT_PX * BOARD_WIDTH)
  })
})

describe('boardPngFilename (src/lib/boardExport.ts)', () => {
  it('names room boards after the RF-02 room id (filesystem-safe)', () => {
    expect(boardPngFilename('room', 'lobby')).toBe('gritos-board-lobby.png')
    expect(boardPngFilename('room', 'team_alpha-1')).toBe('gritos-board-team_alpha-1.png')
  })

  it('keeps opaque dm/global/manual ids out of the filename', () => {
    // Peer fingerprints, canonical fingerprints and store keys are not
    // names a user chose — none of them belongs in a filename.
    expect(boardPngFilename('dm', 'a1b2c3-fingerprint')).toBe('gritos-board.png')
    expect(boardPngFilename('global', 'canonical-fp')).toBe('gritos-board.png')
    expect(boardPngFilename('manual', 'store-key-123')).toBe('gritos-board.png')
    // The qrSetupPngFilename rule: a missing room id degrades to the plain name.
    expect(boardPngFilename('room', '')).toBe('gritos-board.png')
  })
})

describe('paintBoardStroke — the ONE painter shared by render() and the exporter', () => {
  it('replays a pen stroke with the resolved palette color, round caps and the uniform width scale', () => {
    installCanvasStubs()
    const canvas = document.createElement('canvas')
    const ctx = ctxOf(canvas)

    // Color 7 (the picker's 4th swatch) at size 4 on the 2000-px sheet: the
    // jsdom fallback palette value and width = 4 × 2000/1000 = 8.
    paintBoardStroke(
      ctx as unknown as CanvasRenderingContext2D,
      stroke({ color: 7, size: 4, pts: [0, 0, 10000, 7000] }),
      2000,
      1400,
    )

    expect(ctx.ops.map((op) => op.op)).toEqual(['beginPath', 'moveTo', 'lineTo', 'stroke'])
    // Fixed-space points decode through decodeBoardPoint: /5 at 2000 × 1400.
    expect(ctx.ops[1]).toMatchObject({ x: 0, y: 0 })
    expect(ctx.ops[2]).toMatchObject({ x: 2000, y: 1400 })
    const paint = ctx.ops[3]
    expect(paint?.composite).toBe('source-over')
    expect(paint?.strokeStyle).toBe('#266cb2')
    expect(paint?.lineWidth).toBe(8)
    expect(ctx.lineCap).toBe('round')
    expect(ctx.lineJoin).toBe('round')
  })

  it('composites eraser strokes destination-out and resets the op afterwards', () => {
    installCanvasStubs()
    const canvas = document.createElement('canvas')
    const ctx = ctxOf(canvas)

    paintBoardStroke(
      ctx as unknown as CanvasRenderingContext2D,
      stroke({ tool: 'eraser', size: 8, pts: [5000, 3500, 2500, 1750] }),
      2000,
      1400,
    )
    // A pen stroke right after: its beginPath must see the composite RESET.
    paintBoardStroke(
      ctx as unknown as CanvasRenderingContext2D,
      stroke({ pts: [1000, 1000, 2000, 2000] }),
      2000,
      1400,
    )

    const ops = ctx.ops.map((op) => op.op)
    expect(ops).toEqual([
      'beginPath', 'moveTo', 'lineTo', 'stroke',
      'beginPath', 'moveTo', 'lineTo', 'stroke',
    ])
    const eraserStroke = ctx.ops[3]
    expect(eraserStroke?.composite).toBe('destination-out')
    expect(eraserStroke?.lineWidth).toBe(16)
    expect(ctx.ops[4]?.composite).toBe('source-over')
    // Erasers punch holes — the stroke color is resolved all the same.
    expect(eraserStroke?.strokeStyle).toBe('#c92b2b')
    expect(ctx.globalCompositeOperation).toBe('source-over')
  })

  it('rides the same scale formula as the live canvas (the boardCanvas pinned 1.4 case)', () => {
    installCanvasStubs()
    const canvas = document.createElement('canvas')
    const ctx = ctxOf(canvas)

    // The exact sheet geometry boardCanvas.test.tsx pins: 350 × 245 CSS px.
    paintBoardStroke(
      ctx as unknown as CanvasRenderingContext2D,
      stroke({ size: 4, pts: [5000, 3500, 5000, 3500] }),
      350,
      245,
    )
    expect(ctx.lineWidth).toBe(1.4)
    expect(ctx.ops[1]).toMatchObject({ x: 175, y: 122.5 })
  })

  it('skips strokes with fewer than two points and points the codec rejects', () => {
    installCanvasStubs()
    const canvas = document.createElement('canvas')
    const ctx = ctxOf(canvas)

    // A single-point stroke never reaches beginPath (the live renderer's rule).
    paintBoardStroke(
      ctx as unknown as CanvasRenderingContext2D,
      stroke({ pts: [5000, 3500] }),
      2000,
      1400,
    )
    expect(ctx.ops).toHaveLength(0)

    // Out-of-fixed-space coordinates decode to null and are skipped: the
    // stroke starts at the first VALID point (100, 200 → 20, 40 at /5).
    paintBoardStroke(
      ctx as unknown as CanvasRenderingContext2D,
      stroke({ pts: [10001, 0, 100, 200] }),
      2000,
      1400,
    )
    expect(ctx.ops.map((op) => op.op)).toEqual(['beginPath', 'moveTo', 'stroke'])
    expect(ctx.ops[1]).toMatchObject({ x: 20, y: 40 })
  })
})

describe('drawBoardPng — transparent replay, then background composite', () => {
  it('paints the replay canvas first and composites it over the solid background on the export canvas', () => {
    installCanvasStubs()
    const strokes: BoardStroke[] = [
      snapshotStroke('peer-a', { pts: [0, 0, 10000, 7000] }),
      snapshotStroke('peer-b', { tool: 'eraser', pts: [5000, 3500, 2500, 1750] }),
    ]

    const canvas = drawBoardPng(strokes, BOARD_EXPORT_WIDTH_PX, BOARD_EXPORT_HEIGHT_PX)
    expect(canvas).toBeInstanceOf(HTMLCanvasElement)
    if (canvas === null) return

    // Two canvases, created in order: the export sheet, then the replay.
    expect(createdCanvases).toHaveLength(2)
    const [exportCanvas, replayCanvas] = createdCanvases
    expect(exportCanvas).toBe(canvas)
    expect(exportCanvas?.width).toBe(2000)
    expect(exportCanvas?.height).toBe(1400)
    expect(replayCanvas?.width).toBe(2000)
    expect(replayCanvas?.height).toBe(1400)
    const exportCtx = ctxOf(exportCanvas as HTMLCanvasElement)
    const replayCtx = ctxOf(replayCanvas as HTMLCanvasElement)

    // The replay canvas starts TRANSPARENT: no fill, no clear — the eraser
    // holes are punched into emptiness exactly as on the cleared live canvas.
    expect(replayCtx.ops.filter((op) => op.op === 'fillRect')).toHaveLength(0)
    expect(replayCtx.ops.filter((op) => op.op === 'clearRect')).toHaveLength(0)

    // Chronological order across BOTH contexts: every replay op precedes the
    // background fill on the export canvas, and the composite lands last.
    const fillIndex = timeline.findIndex(
      (entry) => entry.ctx === exportCtx && entry.op.op === 'fillRect',
    )
    const drawIndex = timeline.findIndex(
      (entry) => entry.ctx === exportCtx && entry.op.op === 'drawImage',
    )
    expect(fillIndex).toBeGreaterThan(0)
    const replayIndices = timeline
      .map((entry, index) => (entry.ctx === replayCtx ? index : -1))
      .filter((index) => index >= 0)
    expect(replayIndices.length).toBe(8)
    for (const index of replayIndices) expect(index).toBeLessThan(fillIndex)
    expect(drawIndex).toBeGreaterThan(fillIndex)
    expect(timeline[timeline.length - 1]?.op.op).toBe('drawImage')

    // The solid background fill covers the whole sheet, resolved to the
    // light-theme fallback (jsdom resolves no --gritos-bg), and the replay
    // canvas is what gets drawn over it.
    const fill = exportCtx.ops.find((op) => op.op === 'fillRect')
    expect(fill).toMatchObject({ x: 0, y: 0, w: 2000, h: 1400 })
    expect(fill?.fillStyle).toBe(BOARD_EXPORT_BG_FALLBACK)
    const composite = exportCtx.ops.find((op) => op.op === 'drawImage')
    expect(composite?.source).toBe(replayCanvas)
  })

  it('resolves the background from the live theme at export time', () => {
    installCanvasStubs()
    vi.spyOn(window, 'getComputedStyle').mockImplementation(
      () =>
        ({
          getPropertyValue: (name: string) => (name === '--gritos-bg' ? '#0c0a09' : ''),
        }) as unknown as CSSStyleDeclaration,
    )

    const canvas = drawBoardPng([], BOARD_EXPORT_WIDTH_PX, BOARD_EXPORT_HEIGHT_PX)
    expect(canvas).toBeInstanceOf(HTMLCanvasElement)
    if (canvas === null) return

    const exportCtx = ctxOf(createdCanvases[0] as HTMLCanvasElement)
    // The bg token wins over the fixed fallback when it resolves; the fill
    // and the (empty-board) composite are the only two ops.
    const fill = exportCtx.ops.find((op) => op.op === 'fillRect')
    expect(fill?.fillStyle).toBe('#0c0a09')
    expect(exportCtx.ops).toHaveLength(2)
  })
})

describe('drawBoardPng replays exactly the committed snapshot strokes', () => {
  it('replays a snapshot strokes array op-for-op — an in-progress stroke never appears', () => {
    installCanvasStubs()
    // The element type of board.snapshot.strokes: committed strokes with
    // their arrival authors, `done` upserts included. The exporter's
    // parameter accepts exactly this array — there is no channel for the
    // panel's local in-progress accumulator, which lives outside any
    // snapshot.
    const snapshotStrokes: BoardStroke[] = [
      snapshotStroke('peer-a', { color: 7, size: 4, pts: [0, 0, 10000, 7000] }),
      snapshotStroke('peer-b', {
        id: '22222222-2222-4222-8222-222222222222',
        seq: 2,
        tool: 'eraser',
        size: 8,
        pts: [5000, 3500, 2500, 1750],
      }),
    ]

    const canvas = drawBoardPng(snapshotStrokes, BOARD_EXPORT_WIDTH_PX, BOARD_EXPORT_HEIGHT_PX)
    expect(canvas).toBeInstanceOf(HTMLCanvasElement)
    if (canvas === null) return

    const replayCtx = ctxOf(createdCanvases[1] as HTMLCanvasElement)
    // Op-for-op replay of BOTH snapshot strokes, nothing else.
    expect(replayCtx.ops.map((op) => op.op)).toEqual([
      'beginPath', 'moveTo', 'lineTo', 'stroke',
      'beginPath', 'moveTo', 'lineTo', 'stroke',
    ])
    expect(replayCtx.ops[1]).toMatchObject({ x: 0, y: 0 })
    expect(replayCtx.ops[2]).toMatchObject({ x: 2000, y: 1400 })
    expect(replayCtx.ops[3]).toMatchObject({
      composite: 'source-over',
      strokeStyle: '#266cb2',
      lineWidth: 8,
    })
    expect(replayCtx.ops[5]).toMatchObject({ x: 1000, y: 700 })
    expect(replayCtx.ops[6]).toMatchObject({ x: 500, y: 350 })
    expect(replayCtx.ops[7]).toMatchObject({ composite: 'destination-out', lineWidth: 16 })
  })
})

describe('silent no-op without a 2D context (the qrCanvas contract)', () => {
  it('never touches toBlob, the URL store or the anchor path when getContext returns null', () => {
    // jsdom's native getContext returns null — no canvas stub installed.
    const { clicked, createObjectURL, revokeObjectURL } = installDownloadStubs(
      new Blob(['png-bytes'], { type: 'image/png' }),
    )

    expect(drawBoardPng([stroke()], BOARD_EXPORT_WIDTH_PX, BOARD_EXPORT_HEIGHT_PX)).toBeNull()
    downloadBoardPng([stroke()], 'room', 'lobby')

    expect(clicked).toHaveLength(0)
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(revokeObjectURL).not.toHaveBeenCalled()
    expect(document.querySelectorAll('a')).toHaveLength(0)
  })
})

describe('downloadBoardPng plumbing', () => {
  it('paints the fixed sheet, toBlobs a PNG and fires the <a download> with a revoked object URL', () => {
    installCanvasStubs()
    const { clicked, mimeTypes, revokeObjectURL } = installDownloadStubs(
      new Blob(['png-bytes'], { type: 'image/png' }),
    )

    downloadBoardPng([snapshotStroke('peer-a')], 'room', 'lobby')

    // The export canvas is the FIXED 2000 × 1400 sheet, not the live window.
    expect(createdCanvases[0]?.width).toBe(2000)
    expect(createdCanvases[0]?.height).toBe(1400)
    expect(mimeTypes).toEqual(['image/png'])
    expect(clicked).toHaveLength(1)
    const anchor = clicked[0]
    expect(anchor?.download).toBe('gritos-board-lobby.png')
    expect(anchor?.href).toBe('blob:board-png')
    // The anchor is appended for the click and removed right after.
    expect(anchor?.parentElement).toBeNull()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:board-png')
  })

  it('names dm boards plainly under the same plumbing', () => {
    installCanvasStubs()
    const { clicked } = installDownloadStubs(new Blob(['png-bytes'], { type: 'image/png' }))

    downloadBoardPng([snapshotStroke('peer-a')], 'dm', 'opaque-fingerprint')
    expect(clicked).toHaveLength(1)
    expect(clicked[0]?.download).toBe('gritos-board.png')
    expect(clicked[0]?.href).toBe('blob:board-png')
  })

  it('stops before the URL store and anchor when the blob comes back null', () => {
    installCanvasStubs()
    const { clicked, createObjectURL, revokeObjectURL } = installDownloadStubs(null)

    downloadBoardPng([snapshotStroke('peer-a')], 'room', 'lobby')

    expect(clicked).toHaveLength(0)
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(revokeObjectURL).not.toHaveBeenCalled()
    expect(document.querySelectorAll('a')).toHaveLength(0)
  })
})
