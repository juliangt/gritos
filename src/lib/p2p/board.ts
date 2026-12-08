import { BoundedSeenIds } from './protocol'

/**
 * Shared drawing board — protocol + pure state (issue #300, task 1, spec
 * §12.7's skeleton). The headless half of the board feature: the stroke data
 * model, the fixed-point geometry codec, the strict wire validators (the
 * §9.5 cosmetic-class drop-whole discipline) and the stroke-log reducer the
 * board engine (task 2's wiring in `roomManager`, then the DM transports in
 * task 3) drives. Strictly pure and transport-free — no Trystero, no React,
 * no store, no module state, no timers: every input arrives as an explicit
 * argument and every output leaves as a value. The engine owns WHERE boards
 * live (per-conversation, memory-only, the `fileOffers` precedent); this
 * module owns WHAT a board is and HOW ops fold into it.
 *
 * The five actions (§7.1 rows land with task 2) fold into state through
 * `applyDrawOp`:
 *
 * - `draw {stroke}` / `draw-log {batch}` — upsert by stroke id: an exact
 *   replay falls harmlessly (content-keyed dedup, the `reactSeenKey` mold);
 *   a NEWER version of the same id replaces in place at its original
 *   arrival position (live drawing upserts the same id every ~120 ms with
 *   the accumulated points). The list stays arrival-ordered, capped at
 *   MAX_STROKES with silent FIFO eviction of the oldest.
 * - `draw-undo {ids ≤ 20}` — author-scoped (R4): only strokes whose AUTHOR
 *   (the transport peer id recorded at arrival) matches the sender drop; a
 *   forged undo of another peer's stroke is a no-op.
 * - `draw-clear {}` — author-scoped the same way: only the sender's own
 *   strokes vanish, never other people's work.
 * - `draw-req {}` — mutates nothing (the engine answers it with `draw-log`
 *   batches and rate-caps the asks); it sits in the union for completeness.
 *
 * Authorship is stamped at ARRIVAL from the transport peer id — uniformly
 * for live `draw`s and for `draw-log` batches (whose strokes carry no author
 * field on the wire, so a replayed stroke re-keys to the ANSWERER). That is
 * the documented §9.5 residual: the original author's undo may not reach
 * peers fed exclusively by replay. `seq` never orders the list — it is a
 * per-author high-water mark kept for undo bookkeeping only.
 *
 * Geometry (R7): points live in a FIXED logical space of 10000 × 7000 as
 * integers, so every peer renders identical geometry at any window size —
 * the codec maps between the fixed space and a rendered element, and the
 * validators reject anything float, negative or out of range. The eraser is
 * an ordinary stroke (`tool: 'eraser'`) — order-sensitive like everything
 * else, composited `destination-out` at render time, never destructive to
 * history.
 *
 * Testability: table-driven literals only (tests/board.test.ts) — the module
 * never imports the transport layer and never touches the clock.
 */

// ---------------------------------------------------------------------------
// Constants (§12.7 — the binding numbers; do not tune without the spec)
// ---------------------------------------------------------------------------

/** §12.7 — the fixed logical space's width (and the uniform coordinate bound). */
export const BOARD_WIDTH = 10_000

/** §12.7 — the fixed logical space's height (the canvas aspect; y ≤ 7000 by encoding). */
export const BOARD_HEIGHT = 7000

/**
 * §12.7 — the uniform validation bound for BOTH axes of a wire coordinate:
 * every coordinate is an integer 0..BOARD_COORD_MAX, float-free JSON. The
 * x axis fills the space exactly; y beyond BOARD_HEIGHT (encoders never
 * produce it) simply falls outside the rendered canvas.
 */
export const BOARD_COORD_MAX = 10_000

/**
 * §12.7 — payloads per peer per minute across the five board actions (the
 * consumeRollingBudget discipline of every cosmetic-class cap). Live upserts
 * at ~8/s need more headroom than the reaction caps; the cap still bounds a
 * flooder to ~2.4 MB/min.
 */
export const DRAW_RATE_CAP = 600

/** Rolling window over which DRAW_RATE_CAP applies. */
export const DRAW_RATE_WINDOW_MS = 60_000

/**
 * §12.7 — hard encoded-size cap of ONE stroke on the wire, measured on the
 * canonical encoded form (JSON of the normalized stroke). Over it the whole
 * stroke is invalid — drop-whole (§7.3), never a truncated accept.
 */
export const DRAW_PAYLOAD_MAX_BYTES = 4096

/** §12.7 — at most this many points (int pairs) per stroke. */
export const DRAW_MAX_POINTS = 512

/** §12.7 — per-board memory plan: at most this many strokes, FIFO evict oldest, silent. */
export const MAX_STROKES = 400

/** §12.7 — at most this many strokes per `draw-log` batch (the `hist` count cap's sibling). */
export const DRAW_LOG_BATCH_STROKES = 24

/**
 * §12.7 — sender-side encoded-size margin for one `draw-log` batch: the
 * UTF-8 byte length of JSON.stringify({batch}) must stay at or below this
 * BEFORE the wire. Mirrors MAX_HISTORY_BATCH_BYTES: the count cap alone
 * cannot guarantee the transport fit, so batches are cut by MEASURED size
 * (takeLogBatches), leaving headroom under §7.3's 64 KB transport cap.
 */
export const DRAW_LOG_BATCH_BYTES = 48 * 1024

/** §12.7 — at most this many `draw-log` batches answer one catch-up. */
export const DRAW_LOG_MAX_BATCHES = 6

/** §12.7 — minimum spacing between one peer's `draw-req` asks (the `hist-req` mold: 1/min). */
export const DRAW_REQ_MIN_INTERVAL_MS = 60_000

/**
 * §12.7 — the RECEIVE-side `draw-req` cap, per peer per rolling window (the
 * `HISTORY_REQ_RATE_CAP` mold). The SAME numbers bound the local ask side
 * (`requestBoardSync`'s per-room politeness budget — one catch-up ask per
 * room per minute), so asker and receiver agree on the figure.
 */
export const DRAW_REQ_RATE_CAP = 1

/** Rolling window over which DRAW_REQ_RATE_CAP applies. */
export const DRAW_REQ_RATE_WINDOW_MS = 60_000

/**
 * §12.7 — the RECEIVE-side `draw-log` cap: at most this many batches per peer
 * per rolling window (the `HISTORY_RATE_CAP` mold — with the batch count cap
 * this bounds catch-up ingestion at 6 × 24 = 144 strokes/min/peer).
 */
export const DRAW_LOG_RATE_CAP = 6

/** Rolling window over which DRAW_LOG_RATE_CAP applies. */
export const DRAW_LOG_RATE_WINDOW_MS = 60_000

/**
 * §12.7 — the RECEIVE-side `draw-undo` cap, per peer per rolling window (the
 * REACT_RATE_CAP figure: undo bursts are human-scale, a flooder is not).
 */
export const DRAW_UNDO_RATE_CAP = 30

/** Rolling window over which DRAW_UNDO_RATE_CAP applies. */
export const DRAW_UNDO_RATE_WINDOW_MS = 60_000

/**
 * §12.7 — the RECEIVE-side `draw-clear` cap, per peer per rolling window
 * (the REACT_RATE_CAP figure, same reasoning as DRAW_UNDO_RATE_CAP).
 */
export const DRAW_CLEAR_RATE_CAP = 30

/** Rolling window over which DRAW_CLEAR_RATE_CAP applies. */
export const DRAW_CLEAR_RATE_WINDOW_MS = 60_000

/** §12.7 — at most this many stroke ids per `draw-undo`. */
export const DRAW_UNDO_MAX_IDS = 20

/**
 * §12.7 — a sane id length cap: a UUID is 36 chars; anything longer is
 * attacker input (the FILE_NAME_MAX_LENGTH reasoning — its own cap, here
 * 64, since the id IS the dedup/undo key).
 */
export const STROKE_ID_MAX_LENGTH = 64

/**
 * §12.7 — the bounded dedup window of one board, in stroke-content keys
 * (the BoundedSeenIds mold). At the cap the OLDEST key is evicted FIFO; a
 * replayed op whose key was evicted re-applies harmlessly (replace-by-id
 * when still present — no duplicate; append when evicted — the accepted
 * bounded degradation). 2048 keys ≈ 3.4 minutes of max-rate ops, far wider
 * than any catch-up replay burst.
 */
export const BOARD_SEEN_CAP = 2048

/**
 * §10.4 / issue #300 — the author palette's entry count: `color` is an index
 * into the 12 fixed author-palette tokens of `styles/index.css` (the same
 * hash-bucketed palette that colors feed nicks; per-theme shades live in the
 * stylesheet, pinned by tests/color.test.ts).
 */
export const BOARD_COLORS = 12

/** §12.7 — the exact stroke sizes on the wire (logical px in the fixed space). */
export const BOARD_SIZES = [2, 4, 8, 16] as const

/**
 * Issue #300 — the 12 author-palette CSS custom-property NAMES, indexed by
 * the stroke's `color` (0..11). NAMES only, in one place: the VALUES stay in
 * `styles/index.css` (the token block's comment is the source of truth;
 * tests/color.test.ts pins every shade) and the UI composes
 * `var(${BOARD_PALETTE_TOKENS[color]})` — never a hardcoded hex.
 */
export const BOARD_PALETTE_TOKENS = [
  '--gritos-author-0',
  '--gritos-author-1',
  '--gritos-author-2',
  '--gritos-author-3',
  '--gritos-author-4',
  '--gritos-author-5',
  '--gritos-author-6',
  '--gritos-author-7',
  '--gritos-author-8',
  '--gritos-author-9',
  '--gritos-author-10',
  '--gritos-author-11',
] as const

/**
 * Issue #318 — the curated 6-color UI picker subset (half of BOARD_COLORS = 12),
 * spanning the hue wheel (red, orange, green, blue, purple, pink). Every entry
 * is a valid index into BOARD_PALETTE_TOKENS (`--gritos-author-*`); the wire
 * contract and `parseStroke` continue to accept all 0..11 so strokes from
 * mixed-build peers render unchanged (R6) and chat author colors stay untouched.
 */
export const BOARD_PICKER_COLORS = [0, 1, 4, 7, 9, 11] as const

// ---------------------------------------------------------------------------
// Wire shapes (§12.7 skeleton — the §7.1 rows land with task 2)
// ---------------------------------------------------------------------------

/** The two stroke tools. The eraser is an ordinary, order-sensitive stroke. */
export type Tool = 'pen' | 'eraser'

/** One of BOARD_SIZES — the exact four values the wire accepts. */
export type BoardSize = (typeof BOARD_SIZES)[number]

/**
 * The wire form of one stroke (issue #300 data model). Payload types are
 * `type` aliases, not interfaces, so they satisfy Trystero's `DataPayload`
 * (JSON-value index signature) constraint — the protocol.ts convention;
 * array fields stay plain (mutable) like ReactPayload's `ids`. Callers must
 * treat instances as immutable: the reducer copies on every write and never
 * mutates a stroke.
 */
export type Stroke = {
  /** The stroke's identity — upsert/dedup/undo key (sender: crypto.randomUUID()). */
  readonly id: string
  /** Per-author monotonic uint — undo bookkeeping only, never list order. */
  readonly seq: number
  /** 'eraser' strokes render under destination-out, in list order. */
  readonly tool: Tool
  /** Index into BOARD_PALETTE_TOKENS (0..BOARD_COLORS-1). */
  readonly color: number
  /** One of BOARD_SIZES (2|4|8|16), logical px in the fixed space. */
  readonly size: BoardSize
  /** Flat int pairs [x0, y0, x1, y1, …] in the fixed space; 2..1024 ints. */
  readonly pts: number[]
  /** Required boolean with no default: true once the author lifted the pointer. */
  readonly done: boolean
}

/**
 * A stroke as the board stores it: the wire form plus the AUTHOR — the
 * transport peer id recorded at ARRIVAL (uniformly for live `draw`s and
 * `draw-log` answers; the wire stroke carries no author field, so a replayed
 * stroke re-keys to the answerer — the documented §9.5 residual). Authorship
 * is set at first arrival and never changes, and it is the ONLY key the
 * author-scoped ops (R4) honor.
 */
export type BoardStroke = Stroke & { readonly author: string }

/**
 * A board's full state — plain data the engine holds per conversation
 * (memory-only; WHERE it lives is the engine's business). Every field but
 * `seen` is copy-on-write under `applyDrawOp`: an effective op returns a NEW
 * state object with fresh strokes/seqByAuthor, and a NO-OP op returns the
 * SAME reference with zero mutation (the repo's same-reference idiom).
 * `seen` is the one mutable accumulator inside the state — the same
 * in-place discipline as roomManager's per-connection `BoundedSeenIds` —
 * and only an EFFECTIVE op reaches it.
 */
export interface BoardState {
  /** Arrival-ordered strokes, oldest first, at most MAX_STROKES. */
  readonly strokes: readonly BoardStroke[]
  /**
   * Per-author seq high-water marks (undo bookkeeping). `seq` orders ONLY
   * within an author and the marks are monotonic: evictions, undos and
   * clears never lower them.
   */
  readonly seqByAuthor: Readonly<Record<string, number>>
  /** Bounded dedup window of stroke-content keys (BOARD_SEEN_CAP, FIFO evict). */
  readonly seen: BoundedSeenIds
}

/**
 * The five actions' payloads as ONE discriminated union — the reducer's
 * vocabulary. The engine (task 2) strips/attaches the `kind` discriminant
 * when framing the §7.1 wire payloads (`{stroke}`, `{batch}`, `{ids}`,
 * `{}`), so this union is the single shape family; the parsers below are
 * the single validation gate from `unknown` into these members (§7.3
 * drop-whole), and the reducer trusts pre-validated members — unvalidated
 * input is a caller bug, exactly like the `handleFile*` shims' contract.
 */
export type DrawOp =
  | { readonly kind: 'draw'; readonly stroke: Stroke }
  | { readonly kind: 'draw-req' }
  | { readonly kind: 'draw-log'; readonly batch: Stroke[] }
  | { readonly kind: 'draw-undo'; readonly ids: string[] }
  | { readonly kind: 'draw-clear' }

/**
 * Issue #300 (task 3) — one board-state change notification, shared by every
 * engine's subscribe seam (room, DM, signal swarm, manual): the NEW state
 * object (reference-comparable — a no-op never notifies). The type lives in
 * the PURE module because all four engines subscribe through the same
 * contract; each engine keeps its own listener registry.
 */
export type BoardChangeListener = (state: BoardState | null) => void

/** Options of takeLogBatches — the answer's batch budget. */
export interface TakeLogBatchesOptions {
  /**
   * At most this many batches (≤ DRAW_LOG_MAX_BATCHES). The answer covers
   * the NEWEST maxBatches × DRAW_LOG_BATCH_STROKES strokes (the `hist`
   * last-50 rule: the recent work is what a late joiner most needs),
   * packaged oldest→newest so eraser ordering replays coherently.
   */
  readonly maxBatches?: number
}

// ---------------------------------------------------------------------------
// Palette / size mapping — the ONE place the UI reads (task 4)
// ---------------------------------------------------------------------------

/**
 * The CSS `var()` reference of one author-palette color, or null outside
 * 0..BOARD_COLORS-1 (the UI never hardcodes a token name or a hex — the
 * mapping lives only here, the values only in styles/index.css).
 */
export function boardColorToken(color: number): string | null {
  if (typeof color !== 'number' || !Number.isInteger(color) || color < 0 || color >= BOARD_COLORS) {
    return null
  }
  return `var(${BOARD_PALETTE_TOKENS[color]})`
}

// ---------------------------------------------------------------------------
// Fixed-point codec (R7 — identical geometry everywhere)
// ---------------------------------------------------------------------------

/**
 * One coordinate of the fixed space: an integer 0..BOARD_COORD_MAX. Floats,
 * negatives, out-of-range values and non-numbers are invalid — the fixed
 * space is what makes geometry identical on every peer, so the wire is
 * float-free by construction.
 */
export function isValidBoardCoord(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= BOARD_COORD_MAX
  )
}

/**
 * Encodes a pointer position on a rendered canvas of `width × height` px
 * into the fixed logical space: x scales by BOARD_WIDTH/width, y by
 * BOARD_HEIGHT/height, rounded to integers. Slightly-out-of-canvas pointer
 * positions CLAMP to the edges (the desired in-capture drawing behavior —
 * the stroke continues along the border), never wrap or reject. Null for
 * non-finite inputs or a degenerate (≤ 0) element size.
 */
export function encodeBoardPoint(
  x: number,
  y: number,
  width: number,
  height: number,
): { x: number; y: number } | null {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null
  }
  return {
    x: Math.min(BOARD_WIDTH, Math.max(0, Math.round((x / width) * BOARD_WIDTH))),
    y: Math.min(BOARD_HEIGHT, Math.max(0, Math.round((y / height) * BOARD_HEIGHT))),
  }
}

/**
 * Decodes a fixed-space point onto a rendered canvas of `width × height`
 * px (floats — the renderer rounds at paint time). Strict on the fixed
 * coordinates (isValidBoardCoord: ints 0..BOARD_COORD_MAX — decode only
 * ever sees validated strokes) and on the element size. Null on violation.
 */
export function decodeBoardPoint(
  x: number,
  y: number,
  width: number,
  height: number,
): { x: number; y: number } | null {
  if (
    !isValidBoardCoord(x) ||
    !isValidBoardCoord(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null
  }
  return { x: (x / BOARD_WIDTH) * width, y: (y / BOARD_HEIGHT) * height }
}

/**
 * Issue #318 — computes the largest integer CSS pixel box fitting inside
 * `(availWidth, availHeight)` while preserving the exact `BOARD_WIDTH /
 * BOARD_HEIGHT` (10:7) logical aspect ratio. Non-finite inputs or bounds that
 * floor below 1 collapse to `{ width: 1, height: 1 }`; otherwise both bounds
 * floor to integers and the non-constraining axis rounds to the nearest pixel,
 * clamped to `1..avail` so the result always fits inside `(availW, availH)`
 * and stays strictly positive.
 */
export function fitBoardSize(
  availWidth: number,
  availHeight: number,
): { width: number; height: number } {
  if (
    !Number.isFinite(availWidth) ||
    !Number.isFinite(availHeight) ||
    availWidth <= 0 ||
    availHeight <= 0
  ) {
    return { width: 1, height: 1 }
  }
  const availW = Math.floor(availWidth)
  const availH = Math.floor(availHeight)
  if (availW < 1 || availH < 1) {
    return { width: 1, height: 1 }
  }
  if (availW * BOARD_HEIGHT <= availH * BOARD_WIDTH) {
    const width = availW
    const height = Math.max(1, Math.min(availH, Math.round((width * BOARD_HEIGHT) / BOARD_WIDTH)))
    return { width, height }
  }
  const height = availH
  const width = Math.max(1, Math.min(availW, Math.round((height * BOARD_WIDTH) / BOARD_HEIGHT)))
  return { width, height }
}

// ---------------------------------------------------------------------------
// Validation (§7.3 drop-whole — the parseReact/parseFileMeta discipline)
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const encoder = new TextEncoder()

/** The UTF-8 byte length of the stroke's canonical encoded (wire) form. */
function strokeEncodedBytes(stroke: Stroke): number {
  return encoder.encode(JSON.stringify(stroke)).byteLength
}

/**
 * Issue #300 `parseStroke` — the stroke validation contract. Any violation
 * returns null (never throw, never a partial accept — drop-whole, §7.3):
 *
 * - `id` — a non-empty string of ≤ STROKE_ID_MAX_LENGTH chars (the
 *   dedup/undo key; senders use crypto.randomUUID(), the receiver demands
 *   no UUID format).
 * - `seq` — a non-negative integer (≤ Number.MAX_SAFE_INTEGER): the
 *   per-author monotonic uint.
 * - `tool` — exactly 'pen' | 'eraser' (case-sensitive).
 * - `color` — an integer 0..BOARD_COLORS-1 (the author-palette index).
 * - `size` — exactly one of BOARD_SIZES (2|4|8|16).
 * - `pts` — a plain array of 2..DRAW_MAX_POINTS*2 ints (≥ 1 point — a
 *   stroke with no points is not a stroke; the pair count is capped BEFORE
 *   any element work), EVEN length, every element an integer
 *   0..BOARD_COORD_MAX — floats, negatives, > 10000, NaN, Infinity, string
 *   digits and typed arrays all invalid (JSON can only produce plain
 *   arrays).
 * - `done` — a REQUIRED boolean with no default (the FileMeta `enc`
 *   reasoning: it governs how the renderer treats the stroke).
 *
 * Unknown extra fields are ignored (the §7.3 additive convention), the
 * result is a normalized copy (only the known fields, pts copied), and the
 * payload size guard measures the canonical encoded form against
 * DRAW_PAYLOAD_MAX_BYTES at the END — a hostile megabyte array dies at the
 * count cap before it ever reaches a stringify.
 */
export function parseStroke(raw: unknown): Stroke | null {
  if (!isPlainObject(raw)) return null
  const candidate = raw as Record<string, unknown>
  if (
    typeof candidate.id !== 'string' ||
    candidate.id.length === 0 ||
    candidate.id.length > STROKE_ID_MAX_LENGTH
  ) {
    return null
  }
  if (
    typeof candidate.seq !== 'number' ||
    !Number.isInteger(candidate.seq) ||
    candidate.seq < 0 ||
    candidate.seq > Number.MAX_SAFE_INTEGER
  ) {
    return null
  }
  if (candidate.tool !== 'pen' && candidate.tool !== 'eraser') return null
  if (
    typeof candidate.color !== 'number' ||
    !Number.isInteger(candidate.color) ||
    candidate.color < 0 ||
    candidate.color >= BOARD_COLORS
  ) {
    return null
  }
  if (
    typeof candidate.size !== 'number' ||
    !(BOARD_SIZES as readonly number[]).includes(candidate.size)
  ) {
    return null
  }
  const pts = candidate.pts
  if (!Array.isArray(pts)) return null
  if (pts.length < 2 || pts.length % 2 !== 0 || pts.length > DRAW_MAX_POINTS * 2) return null
  for (let i = 0; i < pts.length; i += 1) {
    if (!isValidBoardCoord(pts[i])) return null
  }
  if (typeof candidate.done !== 'boolean') return null
  const stroke: Stroke = {
    id: candidate.id,
    seq: candidate.seq,
    tool: candidate.tool as Tool,
    color: candidate.color,
    size: candidate.size as BoardSize,
    pts: pts.slice(),
    done: candidate.done,
  }
  if (strokeEncodedBytes(stroke) > DRAW_PAYLOAD_MAX_BYTES) return null
  return stroke
}

/**
 * Issue #300 `draw-log` batch validation (§12.7; the parseHistBatch mold):
 * `batch` is an array of 1..DRAW_LOG_BATCH_STROKES strokes, each passing the
 * FULL parseStroke contract. Honest senders never emit anything else
 * (takeLogBatches packs the wire), so any violation drops the WHOLE batch —
 * a half-valid batch cannot apply a fraction of what the sender claimed.
 * The batch byte margin (DRAW_LOG_BATCH_BYTES) is the SENDER's measured
 * chunking discipline, exactly like `hist`'s; the receive path pins the
 * count here and the transport cap (§7.3) bounds the rest.
 */
export function parseDrawBatch(raw: unknown): Stroke[] | null {
  if (!isPlainObject(raw)) return null
  const batch = raw.batch
  if (!Array.isArray(batch) || batch.length === 0 || batch.length > DRAW_LOG_BATCH_STROKES) {
    return null
  }
  const strokes: Stroke[] = []
  for (const item of batch) {
    const stroke = parseStroke(item)
    if (stroke === null) return null
    strokes.push(stroke)
  }
  return strokes
}

/**
 * Issue #300 `draw-undo` validation: `ids` is an array of
 * 1..DRAW_UNDO_MAX_IDS non-empty strings of ≤ STROKE_ID_MAX_LENGTH chars
 * (they reference parsed stroke ids — the same cap). Returns the ids
 * dedup'd (first occurrence kept, the parseReact rule: a duplicated id can
 * neither double-count nor widen the batch past its cap — the raw array is
 * capped BEFORE dedup). Any other shape drops whole.
 */
export function parseDrawUndo(raw: unknown): string[] | null {
  if (!isPlainObject(raw)) return null
  const ids = raw.ids
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > DRAW_UNDO_MAX_IDS) return null
  const valid = ids.every(
    (id) => typeof id === 'string' && id.length > 0 && id.length <= STROKE_ID_MAX_LENGTH,
  )
  if (!valid) return null
  return [...new Set(ids as string[])]
}

/**
 * Issue #300 `draw-req` / `draw-clear` payload gate: both carry `{}` — a
 * plain object with no required fields. The §7.3 additive convention
 * (unknown fields are ignored) keeps the shape future-safe, so any plain
 * object passes; junk (numbers, strings, arrays, null) drops. Abuse is
 * bounded elsewhere: the mute gate pre-parses, `draw-req` is capped at
 * 1/min/peer and `draw-clear` rides the DRAW_RATE_CAP budget.
 */
export function isDrawControlPayload(raw: unknown): boolean {
  return isPlainObject(raw)
}

/**
 * Issue #300 (task 3) — the one-frame validator of the MANUAL DM channel
 * (spec §12.2): the manual wire speaks ONE additive `draw` frame whose
 * payload is the `DrawOp` union itself (the `kind` discriminant rides the
 * payload — the framing Trystero's action names provide everywhere else).
 * This is the single gate from `unknown` into a validated member, reusing
 * the EXACT room parsers per discriminant (`parseStroke` / `parseDrawBatch`
 * / `parseDrawUndo` / `isDrawControlPayload` — never a parallel contract),
 * drop-whole on any violation (§7.3): an unknown `kind`, a non-object, or
 * one bad member returns null and the frame is silently discarded — the
 * `dm`/`typing`/`receipt` routing around it is untouched. The room and
 * signal swarms never call this (their five action names ARE the
 * discriminant); it exists so the manual engine validates with the same
 * pure parsers as every other transport.
 */
export function parseDrawOp(raw: unknown): DrawOp | null {
  if (!isPlainObject(raw)) return null
  const candidate = raw as Record<string, unknown>
  switch (candidate.kind) {
    case 'draw': {
      const stroke = parseStroke(candidate.stroke)
      return stroke === null ? null : { kind: 'draw', stroke }
    }
    case 'draw-req':
      return isDrawControlPayload(candidate) ? { kind: 'draw-req' } : null
    case 'draw-log': {
      const batch = parseDrawBatch(candidate)
      return batch === null ? null : { kind: 'draw-log', batch }
    }
    case 'draw-undo': {
      const ids = parseDrawUndo(candidate)
      return ids === null ? null : { kind: 'draw-undo', ids }
    }
    case 'draw-clear':
      return isDrawControlPayload(candidate) ? { kind: 'draw-clear' } : null
    default:
      return null
  }
}

// ---------------------------------------------------------------------------
// The stroke-log reducer
// ---------------------------------------------------------------------------

/** The empty board (task 2's engine starts every conversation here). */
export function emptyBoard(): BoardState {
  return { strokes: [], seqByAuthor: {}, seen: new BoundedSeenIds(BOARD_SEEN_CAP) }
}

/**
 * FNV-1a (32-bit) over the stroke's canonical JSON — the content key of the
 * dedup window. Content-keyed like `reactSeenKey`: an identical replay (a
 * late draw-log answer, a live resend, a paused-pointer upsert with the
 * same points) collapses onto one key and falls, while ANY accumulated-point
 * upsert of the same id keys differently and re-applies. 32 bits over a
 * ≤ 2048-entry window keeps collision probability ~5e-5; a collision costs
 * one dropped op (cosmetic class), never memory.
 */
function strokeSeenKey(stroke: Stroke): string {
  let hash = 0x811c9dc5
  const json = JSON.stringify(stroke)
  for (let i = 0; i < json.length; i += 1) {
    hash ^= json.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `board-stroke:${(hash >>> 0).toString(16).padStart(8, '0')}`
}

/**
 * One stroke's fold: dedup, upsert-by-id (replace in place / append),
 * FIFO eviction, seq high-water and seen consumption. Shared by `draw` and
 * every stroke of a `draw-log` batch; `authorPeerId` is the transport peer
 * the op ARRIVED from (the §12.7 authorship rule). `key` is precomputed so
 * a batch computes each stroke's key exactly once.
 */
function applyStroke(state: BoardState, stroke: Stroke, authorPeerId: string, key: string): BoardState {
  // Exact replay — falls harmlessly (§7.3 dedup; zero side effects, not
  // even a seen refresh).
  if (state.seen.has(key)) return state
  const index = state.strokes.findIndex((existing) => existing.id === stroke.id)
  let strokes: BoardStroke[]
  if (index >= 0) {
    // Replace in place: the id keeps its ORIGINAL arrival position (a
    // progressive upsert must not jump the stroke to the end — eraser
    // ordering depends on where strokes first appeared), and the
    // FIRST-arrival authorship stands (author-scoped ops key on it; a
    // different peer replaying the id cannot re-attribute the slot).
    strokes = state.strokes.slice()
    strokes[index] = { ...stroke, author: state.strokes[index].author }
  } else {
    // Append at the end; silently FIFO-evict the oldest past MAX_STROKES
    // (the §12.7 memory plan — refuse nothing, evict oldest).
    strokes = [...state.strokes, { ...stroke, author: authorPeerId }]
    if (strokes.length > MAX_STROKES) strokes.splice(0, strokes.length - MAX_STROKES)
  }
  const prevSeq = state.seqByAuthor[authorPeerId]
  const seqByAuthor =
    prevSeq === undefined || stroke.seq > prevSeq
      ? { ...state.seqByAuthor, [authorPeerId]: stroke.seq }
      : state.seqByAuthor
  // The seen set: the state's one mutable accumulator (BoardState's doc).
  // Only effective ops reach this line — a no-op path returned earlier.
  state.seen.add(key)
  return { strokes, seqByAuthor, seen: state.seen }
}

/**
 * `draw-undo` fold (R4): drop ONLY strokes whose recorded author matches
 * the sender AND whose id the op lists — per id, so a mixed batch (own +
 * forged) applies the own ones and ignores the foreign ones. The op is
 * self-idempotent (the second application finds nothing), so it consumes
 * no dedup key. No match at all → the same reference (no-op).
 */
function applyUndo(state: BoardState, ids: readonly string[], authorPeerId: string): BoardState {
  if (ids.length === 0) return state
  const wanted = new Set(ids)
  const kept = state.strokes.filter(
    (stroke) => !(stroke.author === authorPeerId && wanted.has(stroke.id)),
  )
  return kept.length === state.strokes.length ? state : { ...state, strokes: kept }
}

/**
 * The stroke-log reducer (issue #300): folds ONE validated op into the
 * board state under `authorPeerId` — the transport peer id the op arrived
 * from (R4's author key). Returns the next state, or the SAME reference
 * when the op is a no-op (a replay, a forged or empty undo, a clear with
 * none of the sender's strokes, a `draw-req`) with zero mutation — the
 * repo's same-reference idiom, so callers can skip re-renders by
 * reference equality. Pure apart from the documented `seen` accumulator:
 * the input state's strokes/seqByAuthor are never mutated (copy-on-write),
 * and ops are trusted to be parser-clean (the parsers are the single
 * §7.3 gate — an unvalidated member is a caller bug, never a reducer one).
 */
export function applyDrawOp(state: BoardState, op: DrawOp, authorPeerId: string): BoardState {
  if (typeof authorPeerId !== 'string' || authorPeerId.length === 0) return state
  switch (op.kind) {
    case 'draw':
      return applyStroke(state, op.stroke, authorPeerId, strokeSeenKey(op.stroke))
    case 'draw-log':
      // Batch strokes fold in wire order (oldest→newest from takeLogBatches)
      // — eraser ordering replays coherently. An all-replay batch no-ops.
      return op.batch.reduce<BoardState>(
        (next, stroke) => applyStroke(next, stroke, authorPeerId, strokeSeenKey(stroke)),
        state,
      )
    case 'draw-undo':
      return applyUndo(state, op.ids, authorPeerId)
    case 'draw-clear': {
      // R4 — only the sender's own strokes vanish, never other people's
      // work. None of the sender's strokes → the same reference.
      const kept = state.strokes.filter((stroke) => stroke.author !== authorPeerId)
      return kept.length === state.strokes.length ? state : { ...state, strokes: kept }
    }
    case 'draw-req':
      // The catch-up ask mutates nothing: the engine answers it with
      // draw-log batches and rate-caps it (DRAW_REQ_MIN_INTERVAL_MS).
      return state
  }
}

// ---------------------------------------------------------------------------
// Batch helpers — the send side of the catch-up (task 2 wires the sends)
// ---------------------------------------------------------------------------

/**
 * Packs the board's strokes into `draw-log` batches (issue #300; the
 * chunkHistBatches mold): at most DRAW_LOG_BATCH_STROKES strokes and at
 * most DRAW_LOG_BATCH_BYTES of MEASURED encoded JSON per batch, at most
 * `opts.maxBatches` (default DRAW_LOG_MAX_BATCHES) batches in total. The
 * answer covers the NEWEST maxBatches × 24 strokes — a 400-stroke board
 * cannot fit 6 × 24 batches, and the recent work is what a late joiner
 * most needs (the `hist` last-50 rule) — packaged OLDEST→NEWEST so eraser
 * ordering replays coherently within the slice. Pure: nothing is sent, the
 * caller only frames and dispatches; each returned array is one
 * `{batch: strokes}` payload's content. A stroke whose own encoding
 * exceeds the batch margin can never ship and is dropped — unreachable for
 * parseStroke-clean input (≤ 4 KiB) and kept as defense against cap drift
 * (chunkHistBatches' rule). The batch-count invariant holds by
 * construction: the slice is ≤ maxBatches × 24 strokes and every batch
 * carries ≥ 1 and ≤ 24 of them.
 */
export function takeLogBatches(state: BoardState, opts: TakeLogBatchesOptions = {}): Stroke[][] {
  const requested = opts.maxBatches ?? DRAW_LOG_MAX_BATCHES
  if (!Number.isInteger(requested) || requested < 1) return []
  const maxBatches = Math.min(requested, DRAW_LOG_MAX_BATCHES)
  const slice = state.strokes.slice(-maxBatches * DRAW_LOG_BATCH_STROKES)
  const batchEncoder = new TextEncoder()
  const encodedBytes = (batch: Stroke[]): number =>
    batchEncoder.encode(JSON.stringify({ batch })).byteLength
  const batches: Stroke[][] = []
  let current: Stroke[] = []
  for (const stroke of slice) {
    if (
      current.length > 0 &&
      (current.length >= DRAW_LOG_BATCH_STROKES ||
        encodedBytes([...current, stroke]) > DRAW_LOG_BATCH_BYTES)
    ) {
      batches.push(current)
      current = []
    }
    if (encodedBytes([stroke]) <= DRAW_LOG_BATCH_BYTES) {
      current.push(stroke)
    }
  }
  if (current.length > 0) batches.push(current)
  return batches
}
