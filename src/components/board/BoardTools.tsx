import { BOARD_COLORS, BOARD_PALETTE_TOKENS, BOARD_SIZES, type Tool } from '../../lib/p2p/board'
import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { useT } from '../../i18n/index'

/**
 * Issue #300 (task 4) — the board tools row: the 12-color author palette
 * (the §10.4 token names, resolved by CSS custom property — the shade stays
 * in the stylesheet), the four stroke sizes, the pen/eraser segmented
 * control, the author-scoped undo/clear (R4 — only your own strokes) and
 * the honesty hint ("N strokes · memory-only"). Every control meets the
 * hit-area floor (ACTION_AREA) and carries its own accessible name; color
 * and size selection are radio groups (keyboard-accessible, state visible
 * as aria-checked — never color alone: the selected swatch also carries the
 * ✓ glyph).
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

      <div
        role="radiogroup"
        aria-label={t('board.colorLabel')}
        className="flex items-center gap-1"
      >
        {Array.from({ length: BOARD_COLORS }, (_, index) => (
          <button
            key={index}
            type="button"
            role="radio"
            aria-checked={color === index}
            title={t('board.colorName', { n: index + 1 })}
            aria-label={t('board.colorName', { n: index + 1 })}
            onClick={() => onColorChange(index)}
            className={`relative inline-flex h-8 w-8 items-center justify-center rounded-md border ${
              color === index ? 'border-accent' : 'border-border'
            }`}
            style={{ backgroundColor: `var(${BOARD_PALETTE_TOKENS[index] ?? '--gritos-author-0'})` }}
          >
            {color === index ? (
              <span aria-hidden="true" className="text-xs font-bold text-bg drop-shadow">
                ✓
              </span>
            ) : null}
          </button>
        ))}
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

      <button
        type="button"
        onClick={onUndo}
        disabled={!canUndo}
        aria-label={t('board.undo')}
        title={t('board.undo')}
        className={buttonStyle('secondary', 'px-2 py-1 text-xs') + ` ${ACTION_AREA}`}
      >
        ↩ {t('board.undo')}
      </button>
      <button
        type="button"
        onClick={onClear}
        disabled={!canUndo}
        aria-label={t('board.clear')}
        title={t('board.clear')}
        className={buttonStyle('secondary', 'px-2 py-1 text-xs') + ` ${ACTION_AREA}`}
      >
        {t('board.clear')}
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
