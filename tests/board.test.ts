import { describe, expect, it } from 'vitest'
import {
  BOARD_COLORS,
  BOARD_HEIGHT,
  BOARD_PALETTE_TOKENS,
  BOARD_PICKER_COLORS,
  BOARD_SEEN_CAP,
  BOARD_SIZES,
  BOARD_WIDTH,
  DRAW_LOG_BATCH_BYTES,
  DRAW_LOG_BATCH_STROKES,
  DRAW_LOG_MAX_BATCHES,
  DRAW_MAX_POINTS,
  DRAW_PAYLOAD_MAX_BYTES,
  DRAW_RATE_CAP,
  DRAW_RATE_WINDOW_MS,
  DRAW_REQ_MIN_INTERVAL_MS,
  DRAW_UNDO_MAX_IDS,
  MAX_STROKES,
  STROKE_ID_MAX_LENGTH,
  applyDrawOp,
  boardColorToken,
  decodeBoardPoint,
  emptyBoard,
  encodeBoardPoint,
  fitBoardSize,
  isDrawControlPayload,
  isValidBoardCoord,
  parseDrawBatch,
  parseDrawOp,
  parseDrawUndo,
  parseStroke,
  takeLogBatches,
  type BoardState,
  type BoardStroke,
  type DrawOp,
  type Stroke,
} from '../src/lib/p2p/board'

/**
 * Issue #300 task 1 (spec §12.7 skeleton) — the pure board module, driven
 * over table-driven literals: the validator's every cap boundary, the
 * fixed-point codec, the stroke-log reducer (upsert/replace, dedup,
 * FIFO eviction, author-scoped undo/clear, seen-set behavior) and the
 * draw-log batching helpers. No transport, no store — the module under
 * test is pure by contract and the suite never leaves plain data.
 */

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** One valid stroke (the wire form — no author field). */
function stroke(overrides: Partial<Stroke> = {}): Stroke {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    seq: 1,
    tool: 'pen',
    color: 0,
    size: 4,
    pts: [0, 0, 100, 100],
    done: true,
    ...overrides,
  }
}

/** Deterministic distinct strokes for loops (id and seq both move). */
function makeStrokes(count: number, prefix = 's'): Stroke[] {
  return Array.from({ length: count }, (_, i) =>
    stroke({ id: `${prefix}-${String(i + 1).padStart(4, '0')}`, seq: i + 1 }),
  )
}

function drawOp(s: Stroke): DrawOp {
  return { kind: 'draw', stroke: s }
}

/** Folds every stroke as a live `draw` of one author. */
function applyAll(state: BoardState, strokes: Stroke[], author = 'peer-a'): BoardState {
  let next = state
  for (const s of strokes) next = applyDrawOp(next, drawOp(s), author)
  return next
}

function idsOf(state: BoardState): string[] {
  return state.strokes.map((s) => s.id)
}

/** The measured encoded size of one draw-log batch (the sender's discipline). */
function batchBytes(batch: Stroke[]): number {
  return new TextEncoder().encode(JSON.stringify({ batch })).byteLength
}

/** A hand-built stored stroke (state fixtures carry the arrival author). */
function stored(s: Stroke, author: string): BoardStroke {
  return { ...s, author }
}

// ---------------------------------------------------------------------------
// Constants — the numbers §12.7 pins (task 2's engine and the docs read these)
// ---------------------------------------------------------------------------

describe('constants (spec §12.7 skeleton, issue #300)', () => {
  it('pins the caps the engine and the docs consume', () => {
    expect(DRAW_RATE_CAP).toBe(600)
    expect(DRAW_RATE_WINDOW_MS).toBe(60_000)
    expect(DRAW_PAYLOAD_MAX_BYTES).toBe(4096)
    expect(DRAW_MAX_POINTS).toBe(512)
    expect(MAX_STROKES).toBe(400)
    expect(DRAW_LOG_BATCH_STROKES).toBe(24)
    expect(DRAW_LOG_BATCH_BYTES).toBe(48 * 1024)
    expect(DRAW_LOG_MAX_BATCHES).toBe(6)
    expect(DRAW_REQ_MIN_INTERVAL_MS).toBe(60_000)
    expect(DRAW_UNDO_MAX_IDS).toBe(20)
    expect(BOARD_SEEN_CAP).toBe(2048)
    expect(STROKE_ID_MAX_LENGTH).toBe(64)
  })

  it('pins the fixed logical space and the palette/size maps', () => {
    expect(BOARD_WIDTH).toBe(10_000)
    expect(BOARD_HEIGHT).toBe(7000)
    expect(BOARD_COLORS).toBe(12)
    expect(BOARD_SIZES).toEqual([2, 4, 8, 16])
    expect(BOARD_PALETTE_TOKENS).toHaveLength(12)
    expect(BOARD_PALETTE_TOKENS[0]).toBe('--gritos-author-0')
    expect(BOARD_PALETTE_TOKENS[11]).toBe('--gritos-author-11')
  })

  it('maps color indexes to palette var() references in one place, null outside', () => {
    expect(boardColorToken(0)).toBe('var(--gritos-author-0)')
    expect(boardColorToken(7)).toBe('var(--gritos-author-7)')
    expect(boardColorToken(11)).toBe('var(--gritos-author-11)')
    expect(boardColorToken(12)).toBeNull()
    expect(boardColorToken(-1)).toBeNull()
    expect(boardColorToken(1.5)).toBeNull()
    expect(boardColorToken('3' as unknown as number)).toBeNull()
  })

  it('pins BOARD_PICKER_COLORS as a curated 6-color subset of BOARD_PALETTE_TOKENS (issue #318)', () => {
    expect(BOARD_PICKER_COLORS).toEqual([0, 1, 4, 7, 9, 11])
    expect(BOARD_PICKER_COLORS).toHaveLength(BOARD_COLORS / 2)
    expect(new Set(BOARD_PICKER_COLORS).size).toBe(BOARD_PICKER_COLORS.length)
    for (let i = 0; i < BOARD_PICKER_COLORS.length; i += 1) {
      const color = BOARD_PICKER_COLORS[i]!
      expect(Number.isInteger(color)).toBe(true)
      if (i > 0) expect(color).toBeGreaterThan(BOARD_PICKER_COLORS[i - 1]!)
      expect(boardColorToken(color)).toBe(`var(--gritos-author-${color})`)
      expect(parseStroke(stroke({ color }))).not.toBeNull()
    }
  })
})

// ---------------------------------------------------------------------------
// parseStroke — the validator (drop-whole, §7.3)
// ---------------------------------------------------------------------------

describe('parseStroke (issue #300: strict stroke validation)', () => {
  it('accepts a valid stroke and returns a normalized copy with known fields only', () => {
    const raw = { ...stroke(), unexpected: 'ignored per §7.3' }
    const parsed = parseStroke(raw)
    expect(parsed).toEqual(stroke())
    expect(Object.keys(parsed as object).sort()).toEqual(
      ['color', 'done', 'id', 'pts', 'seq', 'size', 'tool'].sort(),
    )
    // The pts array is copied: mutating the raw afterwards cannot reach the
    // parsed stroke.
    raw.pts[0] = 9999
    expect(parsed?.pts[0]).toBe(0)
  })

  it.each<{ name: string; raw: unknown }>([
    { name: 'null', raw: null },
    { name: 'undefined', raw: undefined },
    { name: 'a number', raw: 17 },
    { name: 'a string', raw: 'x' },
    { name: 'true', raw: true },
    { name: 'an array', raw: [] },
    { name: 'an empty object', raw: {} },
    { name: 'empty id', raw: stroke({ id: '' }) },
    { name: 'non-string id', raw: stroke({ id: 42 as unknown as string }) },
    { name: 'over-length id', raw: stroke({ id: 'x'.repeat(STROKE_ID_MAX_LENGTH + 1) }) },
    { name: 'negative seq', raw: stroke({ seq: -1 }) },
    { name: 'fractional seq', raw: stroke({ seq: 1.5 }) },
    { name: 'NaN seq', raw: stroke({ seq: Number.NaN }) },
    { name: 'string seq', raw: stroke({ seq: '1' as unknown as number }) },
    { name: 'unsafe seq', raw: stroke({ seq: Number.MAX_SAFE_INTEGER + 1 }) },
    { name: 'unknown tool', raw: stroke({ tool: 'brush' as unknown as Stroke['tool'] }) },
    { name: 'case-sensitive tool', raw: stroke({ tool: 'PEN' as unknown as Stroke['tool'] }) },
    { name: 'non-string tool', raw: stroke({ tool: 3 as unknown as Stroke['tool'] }) },
    { name: 'color 12', raw: stroke({ color: 12 }) },
    { name: 'color -1', raw: stroke({ color: -1 }) },
    { name: 'fractional color', raw: stroke({ color: 1.5 }) },
    { name: 'string color', raw: stroke({ color: '3' as unknown as number }) },
    { name: 'size 1', raw: stroke({ size: 1 as Stroke['size'] }) },
    { name: 'size 3', raw: stroke({ size: 3 as Stroke['size'] }) },
    { name: 'size 32', raw: stroke({ size: 32 as Stroke['size'] }) },
    { name: 'string size', raw: stroke({ size: '4' as unknown as Stroke['size'] }) },
    { name: 'pts not an array', raw: stroke({ pts: '0,0' as unknown as number[] }) },
    { name: 'pts a typed array', raw: stroke({ pts: new Uint16Array([0, 0]) as unknown as number[] }) },
    { name: 'pts empty', raw: stroke({ pts: [] }) },
    { name: 'pts odd (one int)', raw: stroke({ pts: [0] }) },
    { name: 'pts odd (three ints)', raw: stroke({ pts: [0, 0, 100] }) },
    { name: 'pts float', raw: stroke({ pts: [0.5, 0] }) },
    { name: 'pts negative', raw: stroke({ pts: [-1, 0] }) },
    { name: 'pts over 10000', raw: stroke({ pts: [10001, 0] }) },
    { name: 'pts NaN', raw: stroke({ pts: [Number.NaN, 0] }) },
    { name: 'pts Infinity', raw: stroke({ pts: [Number.POSITIVE_INFINITY, 0] }) },
    { name: 'pts string digit', raw: stroke({ pts: ['0' as unknown as number, 0] }) },
    { name: 'pts null', raw: stroke({ pts: null as unknown as number[] }) },
    { name: 'done missing', raw: { ...stroke(), done: undefined } },
    { name: 'done string', raw: stroke({ done: 'true' as unknown as boolean }) },
    { name: 'done number', raw: stroke({ done: 1 as unknown as boolean }) },
    { name: 'done null', raw: stroke({ done: null as unknown as boolean }) },
  ])('drops $name whole (null, never a partial accept)', ({ raw }) => {
    expect(parseStroke(raw)).toBeNull()
  })

  it('accepts the exact boundary values: 512 points, coords 0..10000, color 0/11, all four sizes, seq 0', () => {
    // 512 points with single-digit coords stays under the 4 KiB payload cap.
    const full = stroke({ pts: Array.from({ length: DRAW_MAX_POINTS * 2 }, (_, i) => i % 10) })
    expect(full.pts).toHaveLength(1024)
    expect(parseStroke(full)).toEqual(full)
    // The extremes of every bounded field.
    expect(parseStroke(stroke({ pts: [0, 0, 10000, 10000] }))).not.toBeNull()
    expect(parseStroke(stroke({ color: 0 }))).not.toBeNull()
    expect(parseStroke(stroke({ color: 11 }))).not.toBeNull()
    expect(parseStroke(stroke({ seq: 0 }))).not.toBeNull()
    expect(parseStroke(stroke({ done: false }))).not.toBeNull()
    for (const size of BOARD_SIZES) {
      expect(parseStroke(stroke({ size }))).not.toBeNull()
    }
  })

  it('rejects 513 points at the count cap before any element work', () => {
    const over = stroke({ pts: Array.from({ length: DRAW_MAX_POINTS * 2 + 2 }, (_, i) => i % 10) })
    expect(over.pts).toHaveLength(1026)
    expect(parseStroke(over)).toBeNull()
  })

  it('enforces the 4 KiB payload cap on the encoded form, independently of the point cap', () => {
    // 400 points (under the 512 cap) of five-digit coordinates encode to
    // ~4.9 KiB → dropped by size alone; the same point count with small
    // coordinates encodes to ~1.7 KiB → accepted.
    const wide = stroke({ pts: Array.from({ length: 800 }, () => 10000) })
    expect(parseStroke(wide)).toBeNull()
    const narrow = stroke({ pts: Array.from({ length: 800 }, (_, i) => i % 10) })
    expect(parseStroke(narrow)).not.toBeNull()
    // And a 512-point stroke whose coordinates are all five digits dies at
    // the size cap too (the caps interact; the count cap is not the only one).
    expect(parseStroke(stroke({ pts: Array.from({ length: 1024 }, () => 10000) }))).toBeNull()
  })

  it('accepts every wire color 0..11 including indices omitted from BOARD_PICKER_COLORS (mixed-build R6)', () => {
    const pickerSet = new Set<number>(BOARD_PICKER_COLORS)
    const nonPickerColors: number[] = []
    for (let color = 0; color < BOARD_COLORS; color += 1) {
      const parsed = parseStroke(stroke({ color }))
      expect(parsed?.color).toBe(color)
      expect(boardColorToken(color)).toBe(`var(--gritos-author-${color})`)
      if (!pickerSet.has(color)) nonPickerColors.push(color)
    }
    expect(nonPickerColors).toEqual([2, 3, 5, 6, 8, 10])
  })
})

// ---------------------------------------------------------------------------
// Fixed-point codec (R7)
// ---------------------------------------------------------------------------

describe('fixed-point codec (issue #300: the 10000 × 7000 logical space)', () => {
  it('isValidBoardCoord accepts exactly integers 0..10000', () => {
    expect(isValidBoardCoord(0)).toBe(true)
    expect(isValidBoardCoord(10000)).toBe(true)
    expect(isValidBoardCoord(0.5)).toBe(false)
    expect(isValidBoardCoord(-1)).toBe(false)
    expect(isValidBoardCoord(10001)).toBe(false)
    expect(isValidBoardCoord(Number.NaN)).toBe(false)
    expect(isValidBoardCoord('0')).toBe(false)
    expect(isValidBoardCoord(undefined)).toBe(false)
  })

  it('encodeBoardPoint scales a rendered element into the fixed space', () => {
    expect(encodeBoardPoint(0, 0, 500, 350)).toEqual({ x: 0, y: 0 })
    expect(encodeBoardPoint(500, 350, 500, 350)).toEqual({ x: 10000, y: 7000 })
    expect(encodeBoardPoint(250, 175, 500, 350)).toEqual({ x: 5000, y: 3500 })
    expect(encodeBoardPoint(123, 321, 500, 350)).toEqual({ x: 2460, y: 6420 })
  })

  it('encodeBoardPoint clamps pointer slop to the canvas edges instead of rejecting', () => {
    expect(encodeBoardPoint(-10, 175, 500, 350)).toEqual({ x: 0, y: 3500 })
    expect(encodeBoardPoint(250, 400, 500, 350)).toEqual({ x: 5000, y: 7000 })
  })

  it('encodeBoardPoint refuses non-finite inputs and degenerate element sizes', () => {
    expect(encodeBoardPoint(Number.NaN, 0, 500, 350)).toBeNull()
    expect(encodeBoardPoint(0, Number.POSITIVE_INFINITY, 500, 350)).toBeNull()
    expect(encodeBoardPoint(0, 0, 0, 350)).toBeNull()
    expect(encodeBoardPoint(0, 0, 500, -1)).toBeNull()
    expect(encodeBoardPoint(0, 0, Number.NaN, 350)).toBeNull()
  })

  it('decodeBoardPoint maps the fixed space back onto a rendered element', () => {
    expect(decodeBoardPoint(0, 0, 500, 350)).toEqual({ x: 0, y: 0 })
    expect(decodeBoardPoint(10000, 7000, 500, 350)).toEqual({ x: 500, y: 350 })
    expect(decodeBoardPoint(2460, 6420, 500, 350)).toEqual({ x: 123, y: 321 })
  })

  it('decodeBoardPoint rejects floats, negatives, out-of-range and junk sizes', () => {
    expect(decodeBoardPoint(0.5, 0, 500, 350)).toBeNull()
    expect(decodeBoardPoint(-1, 0, 500, 350)).toBeNull()
    expect(decodeBoardPoint(10001, 0, 500, 350)).toBeNull()
    expect(decodeBoardPoint(0, '0' as unknown as number, 500, 350)).toBeNull()
    expect(decodeBoardPoint(0, 0, 0, 350)).toBeNull()
    expect(decodeBoardPoint(0, 0, Number.NaN, 350)).toBeNull()
  })

  it('round-trips encode → decode within one rendered pixel', () => {
    for (const [x, y] of [
      [7, 3],
      [123, 321],
      [499, 349],
    ]) {
      const fixed = encodeBoardPoint(x, y, 500, 350)
      expect(fixed).not.toBeNull()
      const local = decodeBoardPoint(fixed!.x, fixed!.y, 500, 350)
      expect(local!.x).toBeGreaterThanOrEqual(x - 1)
      expect(local!.x).toBeLessThanOrEqual(x + 1)
      expect(local!.y).toBeGreaterThanOrEqual(y - 1)
      expect(local!.y).toBeLessThanOrEqual(y + 1)
    }
  })
})

describe('fitBoardSize (issue #318: 10:7 aspect-preserving canvas fit)', () => {
  it.each<{ name: string; availW: number; availH: number; expected: { width: number; height: number } }>([
    { name: 'portrait mobile', availW: 350, availH: 520, expected: { width: 350, height: 245 } },
    { name: 'landscape mobile', availW: 800, availH: 300, expected: { width: 429, height: 300 } },
    { name: 'wide desktop strip', availW: 1100, availH: 320, expected: { width: 457, height: 320 } },
    { name: 'exact 10:7', availW: 700, availH: 490, expected: { width: 700, height: 490 } },
    {
      name: 'fractional width-constrained',
      availW: 375.9,
      availH: 600.8,
      expected: { width: 375, height: 263 },
    },
    {
      name: 'fractional height-constrained',
      availW: 800.9,
      availH: 300.7,
      expected: { width: 429, height: 300 },
    },
    { name: 'small 1×1', availW: 1, availH: 1, expected: { width: 1, height: 1 } },
    { name: 'small 2×1', availW: 2, availH: 1, expected: { width: 1, height: 1 } },
    { name: 'small 1×2', availW: 1, availH: 2, expected: { width: 1, height: 1 } },
  ])('fits $name ($availW × $availH) inside floored bounds', ({ availW, availH, expected }) => {
    const fitted = fitBoardSize(availW, availH)
    expect(fitted).toEqual(expected)
    expect(Number.isInteger(fitted.width)).toBe(true)
    expect(Number.isInteger(fitted.height)).toBe(true)
    expect(fitted.width).toBeGreaterThanOrEqual(1)
    expect(fitted.height).toBeGreaterThanOrEqual(1)
    expect(fitted.width).toBeLessThanOrEqual(Math.floor(availW))
    expect(fitted.height).toBeLessThanOrEqual(Math.floor(availH))
  })

  it.each<{ name: string; availW: number; availH: number }>([
    { name: 'zero width', availW: 0, availH: 500 },
    { name: 'zero height', availW: 500, availH: 0 },
    { name: 'both zero', availW: 0, availH: 0 },
    { name: 'negative width', availW: -10, availH: 500 },
    { name: 'negative height', availW: 500, availH: -10 },
    { name: 'sub-pixel width flooring below 1', availW: 0.9, availH: 500 },
    { name: 'sub-pixel height flooring below 1', availW: 500, availH: 0.5 },
    { name: 'NaN width', availW: Number.NaN, availH: 500 },
    { name: 'NaN height', availW: 500, availH: Number.NaN },
    { name: 'Infinity width', availW: Number.POSITIVE_INFINITY, availH: 500 },
    { name: 'Infinity height', availW: 500, availH: Number.POSITIVE_INFINITY },
    { name: '-Infinity width', availW: Number.NEGATIVE_INFINITY, availH: 500 },
  ])('collapses $name ($availW × $availH) to 1×1', ({ availW, availH }) => {
    expect(fitBoardSize(availW, availH)).toEqual({ width: 1, height: 1 })
  })
})

// ---------------------------------------------------------------------------
// draw-log / draw-undo / control payload validators
// ---------------------------------------------------------------------------

describe('parseDrawBatch (issue #300: the hist batch discipline for strokes)', () => {
  it('accepts 1..24 parseStroke-clean strokes and normalizes each', () => {
    const one = parseDrawBatch({ batch: [stroke()] })
    expect(one).toEqual([stroke()])
    const full = parseDrawBatch({ batch: makeStrokes(DRAW_LOG_BATCH_STROKES) })
    expect(full).toHaveLength(DRAW_LOG_BATCH_STROKES)
  })

  it.each<{ name: string; raw: unknown }>([
    { name: 'an empty batch', raw: { batch: [] } },
    { name: '25 strokes', raw: { batch: makeStrokes(DRAW_LOG_BATCH_STROKES + 1) } },
    { name: 'one invalid stroke among valid ones (drop-whole)', raw: { batch: [...makeStrokes(3), stroke({ pts: [0.5, 0] })] } },
    { name: 'a missing batch field', raw: {} },
    { name: 'a non-array batch', raw: { batch: 'x' } },
    { name: 'a non-object payload', raw: 17 },
    { name: 'an array payload', raw: [stroke()] },
  ])('drops $name whole', ({ raw }) => {
    expect(parseDrawBatch(raw)).toBeNull()
  })
})

describe('parseDrawUndo (issue #300: {ids ≤ 20})', () => {
  it('accepts 1..20 non-empty ids and dedups them (first occurrence kept)', () => {
    expect(parseDrawUndo({ ids: ['a', 'b'] })).toEqual(['a', 'b'])
    expect(parseDrawUndo({ ids: ['a', 'a', 'b'] })).toEqual(['a', 'b'])
    const full = Array.from({ length: DRAW_UNDO_MAX_IDS }, (_, i) => `id-${i}`)
    expect(parseDrawUndo({ ids: full })).toEqual(full)
  })

  it.each<{ name: string; raw: unknown }>([
    { name: 'empty ids', raw: { ids: [] } },
    { name: '21 ids', raw: { ids: Array.from({ length: DRAW_UNDO_MAX_IDS + 1 }, (_, i) => `id-${i}`) } },
    { name: 'an empty-string id', raw: { ids: [''] } },
    { name: 'a non-string id', raw: { ids: [7] } },
    { name: 'an over-length id', raw: { ids: ['x'.repeat(STROKE_ID_MAX_LENGTH + 1)] } },
    { name: 'a missing ids field', raw: {} },
    { name: 'a non-array ids', raw: { ids: 'a' } },
    { name: 'a non-object payload', raw: null },
  ])('drops $name whole', ({ raw }) => {
    expect(parseDrawUndo(raw)).toBeNull()
  })
})

describe('isDrawControlPayload (issue #300: the {} actions)', () => {
  it('accepts a plain object, additive extras included', () => {
    expect(isDrawControlPayload({})).toBe(true)
    expect(isDrawControlPayload({ futureField: 1 })).toBe(true)
  })

  it.each([null, undefined, 17, 'x', true, [1, 2]])('drops %p junk', (raw) => {
    expect(isDrawControlPayload(raw)).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// applyDrawOp — the stroke-log reducer
// ---------------------------------------------------------------------------

describe('applyDrawOp — upsert (issue #300: live drawing folds by stroke id)', () => {
  it('appends a new stroke at the end, stamps the arrival author and raises the seq high-water', () => {
    const board = applyAll(emptyBoard(), [stroke({ id: 'a', seq: 5 }), stroke({ id: 'b', seq: 2 })])
    expect(idsOf(board)).toEqual(['a', 'b'])
    expect(board.strokes[0]).toEqual(stored(stroke({ id: 'a', seq: 5 }), 'peer-a'))
    expect(board.seqByAuthor).toEqual({ 'peer-a': 5 })
  })

  it('replaces by id in place — the arrival position and the FIRST-arrival authorship stand', () => {
    const v1 = stroke({ id: 'a', pts: [0, 0, 1, 1] })
    const s2 = stroke({ id: 'b', seq: 2 })
    const board = applyAll(emptyBoard(), [v1, s2])
    const v2 = stroke({ id: 'a', seq: 3, pts: [0, 0, 1, 1, 2, 2] })
    const next = applyDrawOp(board, drawOp(v2), 'peer-a')
    expect(idsOf(next)).toEqual(['a', 'b']) // position unchanged, no duplicate
    expect(next.strokes[0]?.pts).toEqual(v2.pts)
    // A different peer replaying the id cannot re-attribute the slot…
    const v3 = stroke({ id: 'a', seq: 4, pts: [9, 9] })
    const afterForeign = applyDrawOp(next, drawOp(v3), 'peer-b')
    expect(afterForeign.strokes[0]?.author).toBe('peer-a')
    expect(afterForeign.strokes[0]?.pts).toEqual(v3.pts)
    // …so the FIRST author's undo still removes it, and the foreign peer's
    // forged undo of it is a no-op.
    expect(applyDrawOp(afterForeign, { kind: 'draw-undo', ids: ['a'] }, 'peer-b')).toBe(
      afterForeign,
    )
    expect(idsOf(applyDrawOp(afterForeign, { kind: 'draw-undo', ids: ['a'] }, 'peer-a'))).toEqual([
      'b',
    ])
  })

  it('keeps seqByAuthor as a monotonic per-author high-water (undo bookkeeping only)', () => {
    const board = applyAll(emptyBoard(), [stroke({ seq: 5 }), stroke({ seq: 2 })])
    expect(board.seqByAuthor).toEqual({ 'peer-a': 5 })
    // Undo/eviction never lower the marks.
    const undone = applyDrawOp(board, { kind: 'draw-undo', ids: ['11111111-1111-4111-8111-111111111111'] }, 'peer-a')
    expect(undone.seqByAuthor).toEqual({ 'peer-a': 5 })
  })

  it('orders eraser strokes exactly like pen strokes — arrival order is the only order', () => {
    const board = applyAll(emptyBoard(), [
      stroke({ id: 'p1', tool: 'pen' }),
      stroke({ id: 'e1', seq: 2, tool: 'eraser', pts: [50, 50, 60, 60] }),
      stroke({ id: 'p2', seq: 3 }),
    ])
    expect(idsOf(board)).toEqual(['p1', 'e1', 'p2'])
    expect(board.strokes[1]?.tool).toBe('eraser')
  })
})

describe('applyDrawOp — dedup (issue #300: content-keyed, the reactSeenKey mold)', () => {
  it('an exact replay falls harmlessly: same reference, zero mutation', () => {
    const s = stroke()
    const board = applyAll(emptyBoard(), [s])
    expect(applyDrawOp(board, drawOp(s), 'peer-a')).toBe(board)
    expect(applyDrawOp(board, drawOp({ ...s }), 'peer-a')).toBe(board)
  })

  it('a live upsert of the same id with accumulated points re-applies (new content keys differently)', () => {
    const v1 = stroke({ id: 'a', pts: [0, 0] })
    const board = applyAll(emptyBoard(), [v1])
    const v2 = stroke({ id: 'a', seq: 1, pts: [0, 0, 5, 5] })
    const next = applyDrawOp(board, drawOp(v2), 'peer-a')
    expect(next).not.toBe(board)
    expect(next.strokes).toHaveLength(1)
    expect(next.strokes[0]?.pts).toEqual(v2.pts)
  })

  it('a stale replay of an OLDER version of the same id falls while the newer version stands', () => {
    const v1 = stroke({ id: 'a', pts: [0, 0] })
    const v2 = stroke({ id: 'a', seq: 1, pts: [0, 0, 5, 5] })
    const board = applyAll(emptyBoard(), [v1, v2])
    expect(applyDrawOp(board, drawOp(v1), 'peer-a')).toBe(board)
  })

  it('a draw-log batch folds in wire order and an all-replay batch is a same-reference no-op', () => {
    const batch = makeStrokes(3)
    const board = applyDrawOp(emptyBoard(), { kind: 'draw-log', batch }, 'peer-b')
    expect(idsOf(board)).toEqual(batch.map((s) => s.id))
    // Replayed strokes carry the ANSWERER as author (the wire stroke has no
    // author field — the documented §9.5 residual of §12.7).
    expect(board.strokes.every((s) => s.author === 'peer-b')).toBe(true)
    expect(applyDrawOp(board, { kind: 'draw-log', batch }, 'peer-b')).toBe(board)
  })

  it('a replayed op after eviction of its seen entry re-applies sanely (coherent state, no duplicate)', () => {
    // 2050 distinct strokes: the seen window (2048) has evicted the earliest
    // keys AND the strokes list (400) has evicted the earliest strokes.
    const many = makeStrokes(BOARD_SEEN_CAP + 2)
    let board = emptyBoard()
    for (const s of many) board = applyDrawOp(board, drawOp(s), 'peer-a')
    expect(board.strokes).toHaveLength(MAX_STROKES)
    expect(board.seen.size).toBe(BOARD_SEEN_CAP)
    // Push the LAST stroke's original content key out of the seen window
    // while the stroke itself stays in the list: 2048 in-place replaces,
    // each adding a fresh key, evicting from the front. (Under plain
    // appends the seen window is always wider than the strokes window, so
    // a replace chain is the only way a listed stroke's key can expire.)
    const last = many[many.length - 1]!
    for (let i = 0; i < BOARD_SEEN_CAP; i += 1) {
      board = applyDrawOp(board, drawOp({ ...last, pts: [i, i] }), 'peer-a')
    }
    expect(board.seen.size).toBe(BOARD_SEEN_CAP)
    // The original content's replay now applies: replace in place, exactly
    // once, with identical content.
    const next = applyDrawOp(board, drawOp(last), 'peer-a')
    expect(next).not.toBe(board)
    expect(next.strokes.filter((s) => s.id === last.id)).toHaveLength(1)
    expect(next.strokes.find((s) => s.id === last.id)?.pts).toEqual(last.pts)
    expect(next.strokes).toHaveLength(MAX_STROKES)
    // A stroke evicted from BOTH windows (the very first) re-enters as the
    // newest entry — the accepted bounded degradation, still a coherent
    // 400-stroke board.
    const first = many[0]!
    const reentered = applyDrawOp(next, drawOp(first), 'peer-a')
    expect(idsOf(reentered)[reentered.strokes.length - 1]).toBe(first.id)
    expect(reentered.strokes.filter((s) => s.id === first.id)).toHaveLength(1)
    expect(reentered.strokes).toHaveLength(MAX_STROKES)
  })
})

describe('applyDrawOp — FIFO eviction (issue #300: MAX_STROKES, evict oldest silently)', () => {
  it('keeps the newest MAX_STROKES strokes in arrival order', () => {
    const many = makeStrokes(MAX_STROKES + 1)
    let board = emptyBoard()
    for (const s of many) board = applyDrawOp(board, drawOp(s), 'peer-a')
    expect(board.strokes).toHaveLength(MAX_STROKES)
    // The OLDEST stroke is gone; the second-oldest now leads; the newest is kept.
    expect(board.strokes.some((s) => s.id === many[0]!.id)).toBe(false)
    expect(board.strokes[0]?.id).toBe(many[1]!.id)
    expect(board.strokes[board.strokes.length - 1]?.id).toBe(many[MAX_STROKES]!.id)
  })
})

describe('applyDrawOp — draw-undo (issue #300 R4: author-scoped)', () => {
  it('drops only the sender’s own ids, per id, from a mixed batch', () => {
    const ownA = stroke({ id: 'own-a' })
    const ownB = stroke({ id: 'own-b', seq: 2 })
    const foreign = stroke({ id: 'foreign', seq: 3 })
    const board = applyAll(applyAll(emptyBoard(), [ownA, ownB]), [foreign], 'peer-b')
    const undone = applyDrawOp(board, { kind: 'draw-undo', ids: ['own-a', 'foreign'] }, 'peer-a')
    expect(idsOf(undone)).toEqual(['own-b', 'foreign'])
  })

  it('a forged undo of another author’s stroke is a same-reference no-op', () => {
    const foreign = stroke({ id: 'foreign' })
    const board = applyAll(emptyBoard(), [foreign], 'peer-b')
    expect(applyDrawOp(board, { kind: 'draw-undo', ids: ['foreign'] }, 'peer-a')).toBe(board)
  })

  it.each<{ name: string; op: DrawOp }>([
    { name: 'empty ids', op: { kind: 'draw-undo', ids: [] } },
    { name: 'unknown ids', op: { kind: 'draw-undo', ids: ['nope'] } },
  ])('$name → same reference', ({ op }) => {
    const board = applyAll(emptyBoard(), [stroke()])
    expect(applyDrawOp(board, op, 'peer-a')).toBe(board)
  })
})

describe('applyDrawOp — draw-clear (issue #300 R4: author-scoped)', () => {
  it('clears only the sender’s own strokes', () => {
    const own = makeStrokes(2)
    const foreign = stroke({ id: 'foreign', seq: 9 })
    const board = applyAll(applyAll(emptyBoard(), own), [foreign], 'peer-b')
    const cleared = applyDrawOp(board, { kind: 'draw-clear' }, 'peer-a')
    expect(idsOf(cleared)).toEqual(['foreign'])
  })

  it('a sender with none of their own strokes on the board is a same-reference no-op', () => {
    const board = applyAll(emptyBoard(), [stroke()], 'peer-b')
    expect(applyDrawOp(board, { kind: 'draw-clear' }, 'peer-a')).toBe(board)
    // And a second clear after the first is a no-op too (self-idempotent).
    const cleared = applyDrawOp(board, { kind: 'draw-clear' }, 'peer-b')
    expect(applyDrawOp(cleared, { kind: 'draw-clear' }, 'peer-b')).toBe(cleared)
  })
})

describe('applyDrawOp — no-ops and purity (issue #300: the same-reference idiom)', () => {
  it('draw-req mutates nothing', () => {
    const board = applyAll(emptyBoard(), [stroke()])
    expect(applyDrawOp(board, { kind: 'draw-req' }, 'peer-a')).toBe(board)
  })

  it('an empty author id refuses the op (the author key is load-bearing)', () => {
    const board = emptyBoard()
    expect(applyDrawOp(board, drawOp(stroke()), '')).toBe(board)
    expect(applyDrawOp(board, { kind: 'draw-clear' }, '')).toBe(board)
  })

  it('an effective op never mutates the previous state (copy-on-write outside the seen accumulator)', () => {
    const before = applyAll(emptyBoard(), [stroke({ id: 'a' }), stroke({ id: 'b', seq: 2 })])
    const snapshot = [...before.strokes]
    const next = applyDrawOp(before, drawOp(stroke({ id: 'c', seq: 3 })), 'peer-a')
    expect(before.strokes).toEqual(snapshot)
    expect(next).not.toBe(before)
    expect(next.strokes).toHaveLength(3)
  })
})

// ---------------------------------------------------------------------------
// takeLogBatches — the send side of the catch-up (task 2 wires the sends)
// ---------------------------------------------------------------------------

describe('takeLogBatches (issue #300: ≤ 24 strokes, ≤ 48 KiB measured, ≤ 6 batches, oldest→newest)', () => {
  it('splits by the count cap and preserves order across batches', () => {
    const strokes = makeStrokes(50)
    const board = applyAll(emptyBoard(), strokes)
    const batches = takeLogBatches(board)
    expect(batches.map((b) => b.length)).toEqual([24, 24, 2])
    expect(batches.flatMap((b) => b.map((s) => s.id))).toEqual(strokes.map((s) => s.id))
    for (const batch of batches) {
      expect(batch.length).toBeLessThanOrEqual(DRAW_LOG_BATCH_STROKES)
      expect(batchBytes(batch)).toBeLessThanOrEqual(DRAW_LOG_BATCH_BYTES)
    }
  })

  it('cuts by MEASURED size before the count cap bites', () => {
    // ~250 five-digit points ≈ 3 KiB per stroke: a 24-stroke batch would
    // measure ~74 KiB, so the byte cap must split first.
    const fat = makeStrokes(40).map((s) => ({
      ...s,
      pts: Array.from({ length: 500 }, () => 10000),
    }))
    const board = applyAll(emptyBoard(), fat)
    const batches = takeLogBatches(board)
    expect(batches.length).toBeGreaterThan(2)
    for (const batch of batches) {
      expect(batch.length).toBeLessThanOrEqual(DRAW_LOG_BATCH_STROKES)
      expect(batchBytes(batch)).toBeLessThanOrEqual(DRAW_LOG_BATCH_BYTES)
    }
    expect(batches[0]!.length).toBeLessThan(DRAW_LOG_BATCH_STROKES)
    expect(batches.flatMap((b) => b.map((s) => s.id))).toEqual(fat.map((s) => s.id))
  })

  it('answers with the NEWEST slice within ≤ 6 batches, packaged oldest→newest', () => {
    const strokes = makeStrokes(MAX_STROKES)
    const board = applyAll(emptyBoard(), strokes)
    const batches = takeLogBatches(board)
    expect(batches).toHaveLength(DRAW_LOG_MAX_BATCHES)
    const flat = batches.flatMap((b) => b.map((s) => s.id))
    expect(flat).toHaveLength(DRAW_LOG_MAX_BATCHES * DRAW_LOG_BATCH_STROKES)
    // The newest 144 strokes, in their original (oldest→newest) order.
    expect(flat[0]).toBe(strokes[MAX_STROKES - DRAW_LOG_MAX_BATCHES * DRAW_LOG_BATCH_STROKES]!.id)
    expect(flat[flat.length - 1]).toBe(strokes[MAX_STROKES - 1]!.id)
  })

  it('honors a smaller maxBatches budget', () => {
    const strokes = makeStrokes(100)
    const board = applyAll(emptyBoard(), strokes)
    const batches = takeLogBatches(board, { maxBatches: 2 })
    expect(batches.map((b) => b.length)).toEqual([24, 24])
    expect(batches[0]![0]!.id).toBe(strokes[52]!.id)
  })

  it('returns no batches for an empty board or a nonsensical budget', () => {
    expect(takeLogBatches(emptyBoard())).toEqual([])
    const board = applyAll(emptyBoard(), [stroke()])
    expect(takeLogBatches(board, { maxBatches: 0 })).toEqual([])
    expect(takeLogBatches(board, { maxBatches: -1 })).toEqual([])
    expect(takeLogBatches(board, { maxBatches: 1.5 })).toEqual([])
  })

  it('drops a single stroke whose own encoding exceeds the batch margin (cap-drift defense)', () => {
    // Hand-built state — parseStroke can never produce such a stroke
    // (512 points × 4 KiB), the mold's defense against future cap drift.
    const huge: Stroke = {
      ...stroke(),
      id: 'huge',
      pts: Array.from({ length: 30000 }, (_, i) => i % 2),
    }
    const normal = stroke({ id: 'normal', seq: 2 })
    const board: BoardState = {
      ...emptyBoard(),
      strokes: [stored(huge, 'peer-a'), stored(normal, 'peer-a')],
    }
    const batches = takeLogBatches(board)
    expect(batches).toHaveLength(1)
    expect(batches[0]!.map((s) => s.id)).toEqual(['normal'])
  })
})

describe('parseDrawOp (issue #300 task 3: the manual draw frame validator)', () => {
  it('validates every discriminant with the SAME room parsers', () => {
    const s = stroke()
    expect(parseDrawOp({ kind: 'draw', stroke: s })).toEqual({ kind: 'draw', stroke: s })
    expect(parseDrawOp({ kind: 'draw-req' })).toEqual({ kind: 'draw-req' })
    expect(parseDrawOp({ kind: 'draw-clear' })).toEqual({ kind: 'draw-clear' })
    expect(parseDrawOp({ kind: 'draw-log', batch: [s] })).toEqual({ kind: 'draw-log', batch: [s] })
    expect(parseDrawOp({ kind: 'draw-undo', ids: ['a', 'b', 'a'] })).toEqual({
      kind: 'draw-undo',
      ids: ['a', 'b'], // dedup'd through parseDrawUndo, first occurrence kept
    })
  })

  it('drops whole on any violation (§7.3) — never a partial member', () => {
    const junk: unknown[] = [
      null,
      42,
      'draw',
      [],
      {},
      { kind: 'other' }, // unknown discriminant
      { kind: 'draw' }, // missing stroke
      { kind: 'draw', stroke: { id: '' } }, // invalid stroke
      { kind: 'draw-log' }, // missing batch
      { kind: 'draw-log', batch: [] }, // empty batch
      { kind: 'draw-log', batch: [stroke(), stroke({ pts: [1.5, 2] })] }, // one bad member → WHOLE batch drops
      { kind: 'draw-undo' }, // missing ids
      { kind: 'draw-undo', ids: [] }, // empty ids
    ]
    for (const raw of junk) {
      expect(parseDrawOp(raw)).toBeNull()
    }
    // The §7.3 additive convention holds: unknown extra fields are ignored,
    // so a draw-clear carrying junk alongside passes.
    expect(parseDrawOp({ kind: 'draw-clear', extra: 'field' })).toEqual({ kind: 'draw-clear' })
  })
})
