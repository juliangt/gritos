import { describe, expect, it } from 'vitest'
import spec from '../docs/spec.md?raw'
import features from '../docs/features.md?raw'
import limitations from '../docs/limitations.md?raw'
import qaChecklist from '../docs/qa-checklist.md?raw'
import readme from '../README.md?raw'
import {
  BOARD_SEEN_CAP,
  DRAW_CLEAR_RATE_CAP,
  DRAW_LOG_BATCH_BYTES,
  DRAW_LOG_BATCH_STROKES,
  DRAW_LOG_MAX_BATCHES,
  DRAW_LOG_RATE_CAP,
  DRAW_PAYLOAD_MAX_BYTES,
  DRAW_RATE_CAP,
  DRAW_REQ_RATE_CAP,
  DRAW_UNDO_RATE_CAP,
  DRAW_UNDO_MAX_IDS,
  MAX_STROKES,
} from '../src/lib/p2p/board'

/**
 * Release guard for issue #300 (the shared drawing board) — the task-2 docs
 * phase, following the fileTransferDocs pattern: the §12.7 design note is
 * the BINDING CONTRACT for the later phases, so the wire-phase documentation
 * is pinned to the shipped constants. Pins:
 *
 *  1. the §12.7 subsection heading and the task-2 status lead (what shipped:
 *     the room engine — registration, mute-gated shims, caps, catch-up,
 *     engine-side boards — and what is still pending: DM transports, UI),
 *  2. the §7.1 action table rows for the five board actions, in lockstep
 *     with the shipped engine constants (payload shapes, cap figures),
 *  3. the receive-side rolling caps (draw-req 1/min, draw-log 6/min,
 *     draw-undo/draw-clear 30/min) and the send-side budget (600/min),
 *  4. the stroke validation contract (fixed space, drop-whole, the 4 KiB
 *     and 512-point caps),
 *  5. the catch-up sync shape (the hist-req/hist mold: the parked ask, the
 *     newest-slice oldest→newest batches, the seen-set dedup, the §9.5
 *     re-keying residual),
 *  6. the engine representation (R1: the seams — `getBoardSnapshot`,
 *     `onBoardChange`, `sendDrawOp`, `sendDrawUndo`, `sendDrawClear`,
 *     `requestBoardSync` — and never the store), and
 *  7. the lifecycle (R2: teardown/panic/identity-regeneration, nothing
 *     persisted, the five-keys invariant intact),
 *  8. the mobile usability revision (issue #318): the §12.7 revision
 *     paragraph (`BOARD_PICKER_COLORS`, `fitBoardSize`, the responsive
 *     surface), the features bullet (6-color picker, the 10:7 fit, the
 *     overlay) and the QA-300-3/-8 rows,
 *  9. the PNG export revision (issue #345): the §12.7 revision paragraph
 *     (the fixed 10:7 sheet, the shared `paintBoardStroke` painter, the
 *     transparent-replay-then-composite eraser correctness, the filename
 *     scheme, the silent no-op) and the features bullet (the secondary PNG
 *     button, the solid live-theme background, the committed-snapshot
 *     honesty).
 *
 * The markdown is read through vite's `?raw` transform (no `node:fs` — the
 * project deliberately ships no Node types), so the assertions run against
 * the exact bytes on disk.
 */

describe('board documentation (issue #300, implemented)', () => {
  it('carries the §12.7 design note with the implemented status lead', () => {
    expect(spec).toContain('### 12.7 Design note: the shared drawing board (issue #300)')
    expect(spec).toContain('**Status: implemented (issue #300).**')
    expect(spec).toContain('the five §7.1 actions are on the wire')
    expect(spec).toContain('`draw` → `draw-req` → `draw-log` → `draw-undo` → `draw-clear`')
    expect(spec).toContain('before `ping`/`pong`')
    expect(spec).toContain('the registration list is pinned by `tests/roomManager.test.ts` (28 actions)')
    expect(spec).not.toContain('Still pending:')
    expect(spec).not.toContain('wire-pending')
    // Task 3: the DM transports paragraph (three boards, one reducer).
    expect(spec).toContain('**DM transports (task 3 — three boards per conversation kind, one reducer).**')
    expect(spec).toContain('`room:<roomId>`')
    expect(spec).toContain('`dm:<peerId>`')
    expect(spec).toContain('`manual:<canonical-fp>`')
    expect(spec).toContain('additive `dm: true` marker')
    expect(spec).toContain("ONE additive `'draw'` JSON frame")
    expect(spec).toContain('NO mute gate exists on the manual path')
  })

  it('documents the five board actions in the §7.1 table, in lockstep with the engine constants', () => {
    // The five rows, in the registration reading order (after `file-abort`,
    // before `ping`/`pong`).
    expect(spec).toContain('| `draw`')
    expect(spec).toContain('| `draw-req`')
    expect(spec).toContain('| `draw-log`')
    expect(spec).toContain('| `draw-undo`')
    expect(spec).toContain('| `draw-clear`')
    // Wire payload shapes.
    expect(spec).toContain('`{stroke: {id, seq, tool, color, size, pts, done}}` (JSON)')
    expect(spec).toContain('`{batch: Stroke[]}`')
    expect(spec).toContain('`{ids: string[]}`')
    // Caps and budgets, straight from the shipped constants.
    expect(spec).toContain(`DRAW_RATE_CAP = ${DRAW_RATE_CAP}`)
    expect(spec).toContain(`DRAW_REQ_RATE_CAP = ${DRAW_REQ_RATE_CAP}`)
    expect(spec).toContain(`DRAW_LOG_RATE_CAP = ${DRAW_LOG_RATE_CAP}`)
    expect(spec).toContain(`DRAW_UNDO_RATE_CAP = ${DRAW_UNDO_RATE_CAP}`)
    expect(spec).toContain(`DRAW_CLEAR_RATE_CAP = ${DRAW_CLEAR_RATE_CAP}`)
    expect(spec).toContain(`1..${DRAW_UNDO_MAX_IDS} ids (\`DRAW_UNDO_MAX_IDS\`)`)
    expect(spec).toContain('the mute gate BEFORE any parsing')
    // Author-scoped mutation (R4) and zero chat effects (R5).
    expect(spec).toContain('a forged undo of another peer\'s stroke is a no-op')
    expect(spec).toContain('never other people\'s work')
    expect(spec).toContain('the open board IS the disclosure')
  })

  it('pins the stroke validation contract: fixed space, drop-whole, size and point caps', () => {
    expect(spec).toContain('the float-free fixed logical space 10000 × 7000')
    expect(spec).toContain('R7: identical geometry on every peer')
    expect(spec).toContain(`DRAW_PAYLOAD_MAX_BYTES = ${DRAW_PAYLOAD_MAX_BYTES}`)
    expect(spec).toContain('the size MEASURED on the encoded form, drop-whole')
    expect(spec).toContain(`MAX_STROKES = ${MAX_STROKES}`)
    expect(spec).toContain(`\`BOARD_SEEN_CAP = ${BOARD_SEEN_CAP}\``)
    expect(spec).toContain('ORDER-SENSITIVE stroke')
    expect(spec).toContain('`destination-out`')
  })

  it('pins the receive-side rolling caps next to the send-side budget', () => {
    // §12.7's caps paragraph names every figure with its constant.
    expect(spec).toContain('`DRAW_REQ_RATE_CAP = 1` per peer per minute for `draw-req`')
    expect(spec).toContain(`\`DRAW_LOG_RATE_CAP = ${DRAW_LOG_RATE_CAP}\` batches per peer per minute`)
    expect(spec).toContain('≤ 144 strokes/min/peer with the batch cap')
    expect(spec).toContain('`DRAW_UNDO_RATE_CAP = DRAW_CLEAR_RATE_CAP = 30` per peer per minute')
    expect(spec).toContain('the `REACT_RATE_CAP` figure')
    expect(spec).toContain('the `consumeRollingBudget` discipline')
    // The single validation gate runs in BOTH directions.
    expect(spec).toContain('the local send seams re-validate through them too')
  })

  it('pins the catch-up sync shape: the hist mold, the parked ask, dedup, the §9.5 residual', () => {
    expect(spec).toContain('**Sync (the catch-up, the `hist-req`/`hist` mold).**')
    expect(spec).toContain('FIRST board open per session calls `requestBoardSync`')
    expect(spec).toContain('is PARKED and leaves with the first peer join')
    expect(spec).toContain('the ask budget is consumed at accept time')
    expect(spec).toContain('the mute gate is the whole policy')
    expect(spec).toContain('`takeLogBatches`')
    expect(spec).toContain(`DRAW_LOG_BATCH_STROKES = ${DRAW_LOG_BATCH_STROKES}`)
    expect(spec).toContain(`DRAW_LOG_BATCH_BYTES = ${DRAW_LOG_BATCH_BYTES / 1024} KiB`)
    expect(spec).toContain(`DRAW_LOG_MAX_BATCHES = ${DRAW_LOG_MAX_BATCHES}`)
    expect(spec).toContain('the NEWEST 6 × 24 strokes')
    expect(spec).toContain('packaged OLDEST→NEWEST so eraser ordering replays coherently')
    expect(spec).toContain('a late answer, a replay and a live resend all fall')
    expect(spec).toContain('re-key to the ANSWERER')
  })

  it('pins the engine representation: the seams, the lazy board, never the store', () => {
    expect(spec).toContain('**Engine representation and seams (R1).**')
    expect(spec).toContain('`board: BoardState | null`')
    expect(spec).toContain('the `transferRecords`/`fileOffers` precedent')
    expect(spec).toContain('Populated lazily on the first EFFECTIVE op')
    for (const seam of [
      '`getBoardSnapshot(roomId)`',
      '`onBoardChange(roomId, cb)`',
      '`sendDrawOp(roomId, op)`',
      '`sendDrawUndo(roomId, ids)`',
      '`sendDrawClear(roomId)`',
      '`requestBoardSync(roomId)`',
    ]) {
      expect(spec).toContain(seam)
    }
    expect(spec).toContain('The canvas never touches the transport.')
    expect(spec).toContain('fires on every effective op, local ones included')
    expect(spec).toContain('never on a no-op')
  })

  it('pins the lifecycle: teardown, panic, identity regeneration, nothing persisted', () => {
    expect(spec).toContain('**Lifecycle (R2 — memory-only).**')
    expect(spec).toContain('A board dies with its connection')
    expect(spec).toContain('`teardownConnection`')
    expect(spec).toContain('the RF-08 panic wipe')
    expect(spec).toContain('identity regeneration (RF-07) nulls every live board')
    expect(spec).toContain('the five-`gritos:*`-keys invariant stays intact')
    expect(spec).toContain('A reload loses every board')
  })

  it('documents the shipped board guarantees and limitations across features, limitations, QA and README', () => {
    expect(features).toContain('**Shared drawing board (issue #300)**')
    expect(features).toContain('10000 × 7000')
    expect(features).toContain('author-scoped undo and clear')
    expect(features).toContain('memory-only')

    expect(limitations).toContain('13. **Shared drawing board trade-offs (issue #300):**')
    expect(limitations).toContain('pointer-only')
    expect(limitations).toContain('400 strokes')
    expect(limitations).toContain('6 × 24 strokes')
    expect(limitations).toContain('re-key to the answerer')

    expect(qaChecklist).toContain('## Shared drawing board (issue #300)')
    for (let i = 1; i <= 8; i++) {
      expect(qaChecklist).toContain(`| QA-300-${i} |`)
    }

    expect(readme).toContain('**Shared drawing board**')
    expect(readme).toContain('memory-only')
  })

  it('documents the mobile usability revision (issue #318) in spec, features and QA', () => {
    // §12.7: the appended revision paragraph (the status lead stays historical).
    expect(spec).toContain('**Mobile usability revision (issue #318).**')
    expect(spec).toContain('`BOARD_PICKER_COLORS`')
    expect(spec).toContain('Color 1..6')
    expect(spec).toContain('`parseStroke` still accept 0..11')
    expect(spec).toContain('`fitBoardSize`')
    expect(spec).toContain('never stretched')
    expect(spec).toContain('`cssWidth / 1000`')
    expect(spec).toContain('full-viewport overlay')
    expect(spec).toContain('`MessageFeed` staying mounted underneath')
    // features: the 6-color picker subset, the 10:7 fit, the responsive surface.
    expect(features).toContain('6-color picker')
    expect(features).toContain('0..11')
    expect(features).toContain('10:7')
    expect(features).toContain('full-viewport overlay')
    expect(features).toContain('`Escape`')
    // QA-300-3/-8: the aspect comparison and the mobile overlay matrix.
    expect(qaChecklist).toContain('identical 10:7 proportions')
    expect(qaChecklist).toContain('375 × 667')
    expect(qaChecklist).toContain('844 × 390')
    expect(qaChecklist).toContain('full-viewport overlay')
    expect(qaChecklist).toContain('6 color swatches')
    expect(qaChecklist).toContain('40×40 px')
  })

  it('documents the PNG export revision (issue #345) in spec and features', () => {
    // §12.7: the appended revision paragraph, matching the #318 precedent.
    expect(spec).toContain('**PNG export revision (issue #345).**')
    expect(spec).toContain('FIXED 2000 × 1400 px sheet')
    expect(spec).toContain('exact 10:7 aspect')
    expect(spec).toContain('`paintBoardStroke` routine the live canvas')
    expect(spec).toContain('TRANSPARENT offscreen canvas first')
    expect(spec).toContain('composited over a solid fill of the live theme')
    expect(spec).toContain('`--gritos-bg`')
    expect(spec).toContain('`#fafaf9`')
    expect(spec).toContain('`gritos-board-<roomId>.png`')
    expect(spec).toContain('`gritos-board.png`')
    expect(spec).toContain('`board.snapshot.strokes`')
    expect(spec).toContain('no-ops silently instead of throwing')
    // features: the drawing-board bullet carries the export.
    expect(features).toContain('secondary **PNG** button')
    expect(features).toContain('disabled until at least one stroke has committed')
    expect(features).toContain('fixed 2000 × 1400 px sheet')
    expect(features).toContain('regardless of window size and device pixel ratio')
    expect(features).toContain('composited over a solid fill of the live theme background')
    expect(features).toContain('erased areas show that background instead of transparent holes')
    expect(features).toContain('`gritos-board-<roomId>.png`')
    expect(features).toContain('`gritos-board.png`')
    expect(features).toContain('only the committed snapshot strokes')
    expect(features).toContain('a stroke still being drawn never reaches the PNG')
  })
})
