import { BOARD_PALETTE_TOKENS, BOARD_PICKER_COLORS, BOARD_SIZES, type Tool } from '../../lib/p2p/board'
import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { useT } from '../../i18n/index'

/**
 * Issue #300 (task 4) — the board tools row: the color picker, the four
 * stroke sizes, the pen/eraser segmented control, the author-scoped
 * undo/clear (R4 — only your own strokes) and the honesty hint ("N strokes
 * · memory-only"). Issue #318 (task 4) narrows the picker to the curated
 * 6-color subset (BOARD_PICKER_COLORS — picker positions 1..6 label the
 * swatches, clicks emit the underlying 0..11 BOARD_PALETTE_TOKENS index on
 * the wire) and hardens the row for phones: the swatches meet the 40×40 px
 * hit-area floor (min-h-10 min-w-10), the color radiogroup degrades to
 * horizontal scrolling (overflow-x-auto inside a min-w-0 wrapper — never
 * clipping the shell), and Undo/Clear render compact visible labels
 * (board.undoShort / board.clearShort) while keeping their full
 * descriptive accessible names. Every control meets the hit-area floor
 * (ACTION_AREA) and carries its own accessible name; color and size
 * selection are radio groups (keyboard-accessible, state visible as
 * aria-checked — never color alone: the selected swatch also carries the
 * ✓ glyph).
 *
 * Issue #345 (task 2) — the PNG download button joins the undo/clear group:
 * the same secondary styling and hit-area floor, the compact visible label
 * (board.downloadShort) behind the full descriptive accessible name, and an
 * honest disabled state on an empty board (nothing committed = nothing to
 * export).
 */

export interface BoardToolsProps {
  tool: Tool
  onToolChange: (tool: Tool) => void
  color: number
  onColorChange: (color: number) => void
  size: 2 | 4 | 8 | 16
  onSizeChange: (size: 2 | 4 | 8 | 16) => void
  strokeCount: number
  canUndo: boolean
  onUndo: () => void
  onClear: () => void
  onDownload: () => void
  onClose: () => void
}

export function BoardTools({
  tool,
  onToolChange,
  color,
  onColorChange,
  size,
  onSizeChange,
  strokeCount,
  canUndo,
  onUndo,
  onClear,
  onDownload,
  onClose,
}: BoardToolsProps) {
  const t = useT()

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div
        role="radiogroup"
        aria-label={t('board.toolLabel')}
        className="flex items-center gap-1"
      >
        {(['pen', 'eraser'] as const).map((candidate) => (
          <button
            key={candidate}
            type="button"
            role="radio"
            aria-checked={tool === candidate}
            onClick={() => onToolChange(candidate)}
            className={buttonStyle(tool === candidate ? 'primary' : 'secondary', 'px-2 py-1 text-xs') + ` ${ACTION_AREA}`}
          >
            {t(`board.tool.${candidate}`)}
          </button>
        ))}
      </div>

      {/* Issue #318 — the 6-color picker subset: positions label the
          swatches (Color 1..6), clicks emit the underlying palette index.
          min-w-0 + overflow-x-auto keep the row inside 320–430 px shells. */}
      <div className="min-w-0 max-w-full">
        <div
          role="radiogroup"
          aria-label={t('board.colorLabel')}
          className="flex max-w-full items-center gap-1 overflow-x-auto"
        >
          {BOARD_PICKER_COLORS.map((paletteIndex, position) => (
            <button
              key={paletteIndex}
              type="button"
              role="radio"
              aria-checked={color === paletteIndex}
              title={t('board.colorName', { n: position + 1 })}
              aria-label={t('board.colorName', { n: position + 1 })}
              onClick={() => onColorChange(paletteIndex)}
              className={`inline-flex h-10 w-10 min-h-10 min-w-10 items-center justify-center rounded-md border ${
                color === paletteIndex ? 'border-accent' : 'border-border'
              }`}
              style={{ backgroundColor: `var(${BOARD_PALETTE_TOKENS[paletteIndex] ?? '--gritos-author-0'})` }}
            >
              {color === paletteIndex ? (
                <span aria-hidden="true" className="text-xs font-bold text-bg drop-shadow">
                  ✓
                </span>
              ) : null}
            </button>
          ))}
        </div>
      </div>

      <div
        role="radiogroup"
        aria-label={t('board.sizeLabel')}
        className="flex items-center gap-1"
      >
        {BOARD_SIZES.map((candidate) => (
          <button
            key={candidate}
            type="button"
            role="radio"
            aria-checked={size === candidate}
            onClick={() => onSizeChange(candidate)}
            className={buttonStyle(size === candidate ? 'primary' : 'secondary', 'px-2 py-1 text-xs') + ` ${ACTION_AREA}`}
          >
            {candidate}
          </button>
        ))}
      </div>

      {/* Issue #318 — compact visible labels for phones; the full descriptive
          copy stays on aria-label/title so the accessible names never shrink. */}
      <button
        type="button"
        onClick={onUndo}
        disabled={!canUndo}
        aria-label={t('board.undo')}
        title={t('board.undo')}
        className={buttonStyle('secondary', 'px-2 py-1 text-xs') + ` ${ACTION_AREA}`}
      >
        ↩ {t('board.undoShort')}
      </button>
      <button
        type="button"
        onClick={onClear}
        disabled={!canUndo}
        aria-label={t('board.clear')}
        title={t('board.clear')}
        className={buttonStyle('secondary', 'px-2 py-1 text-xs') + ` ${ACTION_AREA}`}
      >
        {t('board.clearShort')}
      </button>
      {/* Issue #345 — the PNG download rides the committed snapshot (the
          exporter takes nothing else), so it is honestly disabled until at
          least one stroke has committed. */}
      <button
        type="button"
        onClick={onDownload}
        disabled={strokeCount === 0}
        aria-label={t('board.download')}
        title={t('board.download')}
        className={buttonStyle('secondary', 'px-2 py-1 text-xs') + ` ${ACTION_AREA}`}
      >
        {t('board.downloadShort')}
      </button>

      <span className="ml-auto text-xs text-muted" role="status">
        {t('board.hint', { n: strokeCount })}
      </span>

      <button
        type="button"
        onClick={onClose}
        aria-label={t('board.close')}
        title={t('board.close')}
        className={buttonStyle('secondary', 'px-2 py-1 text-xs') + ` ${ACTION_AREA}`}
      >
        ✕
      </button>
    </div>
  )
}
