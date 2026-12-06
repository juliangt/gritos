/**
 * Audit A5 — shared ≥40 px hit-area classes for small controls (Apple HIG
 * asks 44 pt and Material 48 dp; WCAG 2.5.8's 24×24 px is only the AA
 * floor). The glyph or label keeps its own font size — only the clickable
 * box grows, via min-width/min-height + flex centering.
 *
 * Audits B1/B2 landed a phone-scoped variant of the same idea
 * (`max-sm:min-h-10 …`) as a local constant in ChatHeader and
 * NetworkErrorBanner; A5's controls are small at every viewport, so the
 * floor applies at ALL widths and the constants live here once.
 */

/**
 * Icon-only controls (✕, 🙂, ⚙…): a ≥40×40 px box with the small glyph
 * centered inside. The button keeps its rounded/hover classes.
 */
export const HIT_AREA = 'inline-flex min-h-10 min-w-10 items-center justify-center'

/**
 * Small text controls (Send, Cancel, chips…): ≥40 px tall with the label
 * vertically centered; the label keeps its compact footprint.
 */
export const ACTION_AREA = 'inline-flex min-h-10 items-center'

/**
 * B1/B2 phone-scoped variant, kept for the already-landed header and
 * banner rows (the §10.1 spec keeps them compact at ≥640 px): a ≥40×40 px
 * hit area under 640 px, the compact control above.
 */
export const MOBILE_HIT_AREA =
  'max-sm:inline-flex max-sm:min-h-10 max-sm:min-w-10 max-sm:items-center max-sm:justify-center'
