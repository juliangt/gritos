import { describe, expect, it } from 'vitest'
import { buttonStyle } from '../src/components/common/buttonStyles'

/**
 * Audit C4 — the four button variants defined once in buttonStyles.ts.
 * Every variant must expose the COMPLETE interaction-state set: base
 * identity + hover + active + disabled, plus the controls radius (audit C3)
 * and the unified disabled treatment (one opacity step, no pointer). Focus
 * is never opted out — no variant may carry `outline-none`, so the global
 * `:focus-visible` outline (index.css base layer, RNF-05) stays in effect.
 */
describe('button variant primitives (audit C4)', () => {
  it('every variant carries the shared base: radius + disabled state', () => {
    for (const style of [
      buttonStyle('primary'),
      buttonStyle('secondary'),
      buttonStyle('ghost'),
      buttonStyle('danger'),
      buttonStyle('dangerTinted'),
    ]) {
      expect(style).toContain('rounded-md')
      expect(style).toContain('disabled:opacity-50')
      expect(style).toContain('disabled:cursor-not-allowed')
      expect(style).toContain('motion-safe:duration-150')
      expect(style).toContain('motion-safe:enabled:active:scale-[0.98]')
    }
  })

  it('no variant disables the keyboard-focus outline', () => {
    for (const style of [
      buttonStyle('primary'),
      buttonStyle('secondary'),
      buttonStyle('ghost'),
      buttonStyle('danger'),
      buttonStyle('dangerTinted'),
    ]) {
      expect(style).not.toContain('outline-none')
    }
  })

  it('primary: accent fill with hover and press feedback', () => {
    const style = buttonStyle('primary')
    expect(style).toContain('bg-accent')
    expect(style).toContain('text-accent-text')
    expect(style).toContain('hover:opacity-90')
    expect(style).toContain('active:opacity-80')
  })

  it('secondary: surface fill + strong border with hover and press fills', () => {
    const style = buttonStyle('secondary')
    expect(style).toContain('bg-surface')
    expect(style).toContain('border')
    expect(style).toContain('border-border-strong')
    expect(style).toContain('hover:bg-bg')
    expect(style).toContain('active:bg-fill-subtle')
  })

  it('ghost: transparent with hover and press fills, no token fill of its own', () => {
    const style = buttonStyle('ghost')
    expect(style).toContain('hover:bg-bg')
    expect(style).toContain('active:bg-fill-subtle')
    expect(style).not.toContain('bg-surface')
    expect(style).not.toContain('bg-accent')
    expect(style).not.toContain('bg-danger')
    expect(style).not.toContain('border-border-strong')
  })

  it('danger: destructive fill whose states mirror primary', () => {
    const style = buttonStyle('danger')
    expect(style).toContain('bg-danger')
    expect(style).toContain('text-accent-text')
    expect(style).toContain('hover:opacity-90')
    expect(style).toContain('active:opacity-80')
  })

  it('dangerTinted: quiet destructive outline — no solid fill at rest (issue #412)', () => {
    const style = buttonStyle('dangerTinted')
    // Resting: danger-hued outline + danger TEXT on surface (the C8-pinned
    // ≥ 4.5:1 pair) — deliberately NOT the loud accent-text-on-danger fill.
    expect(style).toContain('border-danger/40')
    expect(style).toContain('text-danger')
    expect(style).not.toContain('bg-danger ')
    expect(style).not.toContain('text-accent-text')
    // Hover/press tint the fill subtly (never the fill's own opacity steps).
    expect(style).toContain('hover:bg-danger/10')
    expect(style).toContain('active:bg-danger/15')
    expect(style).not.toContain('hover:opacity-90')
    // The standing tone stays quiet: no font-semibold like the loud variants.
    expect(style).not.toContain('font-semibold')
  })

  it('extra classes compose per call site (size, hit area, pill override)', () => {
    expect(buttonStyle('primary', 'px-3 py-1.5 text-xs')).toContain('px-3 py-1.5 text-xs')
    // The floating pill REPLACES the default radius instead of stacking on
    // it: Tailwind emits .rounded-full before .rounded-md, so with both
    // classes on the element the default would win and square the pill.
    const pill = buttonStyle('primary', 'rounded-full')
    expect(pill).toContain('rounded-full')
    expect(pill).not.toContain('rounded-md')
    expect(buttonStyle('secondary')).not.toBe('')
  })
})
