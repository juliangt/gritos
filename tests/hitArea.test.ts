import { describe, expect, it } from 'vitest'
import { ACTION_AREA, HIT_AREA, MOBILE_HIT_AREA } from '../src/components/common/hitArea'

/**
 * Audit A5 — the shared hit-area constants every small control composes
 * (ChatInput controls, the sidebar leave ✕, UpdateToast, dialogs, settings
 * rows…): `min-h-10` is the 40 px floor (Apple HIG 44 pt / Material 48 dp
 * territory; WCAG 2.5.8's 24×24 px is only the AA floor), `min-w-10` adds
 * the width leg for icon-only targets, and the flex centering keeps the
 * small glyph/label centered inside the grown box — never a bigger glyph.
 * The per-control assertions live next to each suite; this pins the
 * constants themselves once.
 */
describe('shared hit-area constants (audit A5)', () => {
  it('icon-only targets: a ≥40×40 px box with the glyph centered', () => {
    expect(HIT_AREA).toContain('inline-flex')
    expect(HIT_AREA).toContain('min-h-10')
    expect(HIT_AREA).toContain('min-w-10')
    expect(HIT_AREA).toContain('items-center')
    expect(HIT_AREA).toContain('justify-center')
  })

  it('text targets: ≥40 px tall, label kept compact and centered', () => {
    expect(ACTION_AREA).toContain('inline-flex')
    expect(ACTION_AREA).toContain('min-h-10')
    expect(ACTION_AREA).toContain('items-center')
    // Text buttons grow height only — the label keeps its footprint.
    expect(ACTION_AREA).not.toContain('min-w-10')
  })

  it('the B1/B2 phone-scoped variant stays under 640 px only', () => {
    // Already-landed header/banner rows keep the §10.1 compact desktop
    // control; their rendered classes are pinned in the B1/B2 suites.
    expect(MOBILE_HIT_AREA).toContain('max-sm:inline-flex')
    expect(MOBILE_HIT_AREA).toContain('max-sm:min-h-10')
    expect(MOBILE_HIT_AREA).toContain('max-sm:min-w-10')
    expect(MOBILE_HIT_AREA).not.toMatch(/(^|\s)min-h-10/)
  })
})
