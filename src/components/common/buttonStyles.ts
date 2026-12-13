/**
 * Audit C4 — the button variants and their COMPLETE interaction-state
 * sets, defined once (issue #412 adds the quiet `dangerTinted` destructive
 * outline to the original four). Before this module the app had no interaction-state
 * system: zero `active:` variants, hover semantics that differed per button
 * (opacity on some accent fills, border-color on others, nothing on the QR
 * /contact "Download PNG" or the knock "Send"), and two disabled opacity
 * steps (40 and 50) in parallel use.
 *
 * Shape: a `variant` helper returning class strings — the established
 * `hitArea.ts` precedent — instead of a React `Button` component, which
 * would touch every text/button with complex children for no extra safety.
 * The constants compose with the hit-area constants at the call site:
 *
 *   <button className={buttonStyle('primary', 'px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`}>
 *
 * The variants carry ONLY the visual identity and its state feedback — the
 * size (padding/text) and the hit area stay per call site, exactly like the
 * hit-area constants never grew a glyph.
 */

/** The interaction styles. Everything user-visible picks exactly one. */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'dangerTinted'

/**
 * Shared across every variant (the unified disabled state):
 * `disabled:opacity-50` is the single disabled step (replacing the parallel
 * 40/50 pair the old buttons ran) and `disabled:cursor-not-allowed` pairs
 * with the base-layer `button:not(:disabled){cursor:pointer}` rule (audit
 * C5) so the affordance disappears with the action. Tailwind emits the
 * disabled variant AFTER hover/active, so a hovered disabled button keeps
 * the dimmed state. Focus NEVER opts out: no `outline-none` here, so every
 * variant keeps the global `:focus-visible` outline from index.css's base
 * layer (RNF-05). The controls radius (audit C3) is prepended by
 * `buttonStyle` so an explicit radius in `extra` can replace it.
 */
const BASE_WITHOUT_RADIUS =
  'disabled:cursor-not-allowed disabled:opacity-50 motion-safe:transition-[opacity,background-color,border-color,color,transform] motion-safe:duration-150 motion-safe:enabled:active:scale-[0.98]'

/** Per-variant identity + the full hover/active set (disabled lives in BASE). */
const VARIANTS: Record<ButtonVariant, string> = {
  /** Accent fill (Join, Send, Enter, accept, confirm…). */
  primary: 'bg-accent font-semibold text-accent-text hover:opacity-90 active:opacity-80',
  /** Outlined surface fill (Cancel, Add tracker, Unmute, declines…). */
  secondary: 'border border-border-strong bg-surface hover:bg-bg active:bg-fill-subtle',
  /** Transparent quiet control (✕ dismissals, ☰/⚙ header icons). The text
   * color stays inherited or per call site (e.g. `text-muted`). */
  ghost: 'hover:bg-bg active:bg-fill-subtle',
  /** Destructive fill (panic, dangerous confirms; audit C8 tokens). */
  danger: 'bg-danger font-semibold text-accent-text hover:opacity-90 active:opacity-80',
  /**
   * Issue #412 — the quiet destructive control for STANDING buttons in
   * settings (identity regeneration, the transport reset): a danger-hued
   * outline on the surface, not a solid fill, so a tab full of destructive
   * options stops reading as a wall of loud orange-red blocks. The loud
   * `danger` fill stays reserved for the moment a destructive action
   * actually fires (the panic button, ConfirmDialog confirms).
   *
   * Resting state is `text-danger` on `surface` — the exact pair the C8
   * contrast suite already pins ≥ 4.5:1 in both themes (no tinted backdrop
   * at rest to audit). The 40%-alpha danger border rides the danger box's
   * established `border-danger/40` pattern (audit C8's section styling).
   * Hover/press tint the fill subtly instead of mirroring the loud
   * variants' opacity steps; disabled comes from BASE like everywhere else.
   */
  dangerTinted: 'border border-danger/40 text-danger hover:bg-danger/10 active:bg-danger/15',
}

/**
 * The class string for one variant. `extra` composes the per-context size,
 * layout and hit-area classes (e.g. `'px-3 py-1.5 text-xs'`, `ACTION_AREA`,
 * `HIT_AREA`). An explicit radius in `extra` (the NewMessagesButton pill's
 * `rounded-full` — the one pill-shaped button) REPLACES the base
 * `rounded-md` instead of stacking on top of it: Tailwind emits
 * `.rounded-full` BEFORE `.rounded-md` in the utilities layer, so with both
 * classes on the element the default would win and square the pill.
 */
export function buttonStyle(variant: ButtonVariant, extra?: string): string {
  const radius = /(?:^|\s)rounded-/.test(extra ?? '') ? '' : 'rounded-md '
  const style = `${radius}${BASE_WITHOUT_RADIUS} ${VARIANTS[variant]}`
  return extra === undefined || extra === '' ? style.trim() : `${style} ${extra}`
}
