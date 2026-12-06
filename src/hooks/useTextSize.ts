import { useLayoutEffect } from 'react'
import type { TextSizeChoice } from '../stores/useAppStore'
import { useSettingsStore } from '../stores/useSettingsStore'

/** The <html> attribute the CSS text-size overrides key off (audit C10). */
export const TEXT_SIZE_ATTRIBUTE = 'data-textsize'

/**
 * Audit C10 — applies one text-size step as the `data-textsize` attribute
 * on <html> (styles/index.css re-scales Tailwind's `--text-*` variables
 * under it). 'm' removes the attribute so the default state is exactly the
 * untouched Tailwind scale — the DOM of a Medium user is byte-identical to
 * pre-C10. Pure and DOM-guarded so tests and non-DOM imports are safe.
 */
export function applyTextSize(textSize: TextSizeChoice): void {
  if (typeof document === 'undefined') return
  if (textSize === 'm') {
    document.documentElement.removeAttribute(TEXT_SIZE_ATTRIBUTE)
  } else {
    document.documentElement.setAttribute(TEXT_SIZE_ATTRIBUTE, textSize)
  }
}

/**
 * Text-size foundation (audit C10, P3 — umbrella #166): the settings store
 * is the single source of truth and this hook applies the choice live —
 * the exact theme split (settings store ⇄ useTheme ⇄ the Appearance tab
 * writes the store only).
 *
 * useLayoutEffect, not useEffect, ON PURPOSE: unlike theme, this choice has
 * NO anti-flash seed in index.html (the inline bootstrap is hash-pinned by
 * the CSP meta and out of C10's scope), so a useEffect would let the app's
 * first paint render at Medium and jump a frame later for S/L users. A
 * layout effect runs before the browser paints the app's first commit —
 * the very first painted frame is already at the persisted size. The only
 * residual flash is the pre-bundle boot screen (its inline styles are
 * fixed px/rem literals, unaffected by the `--text-*` overrides either
 * way), which React replaces atomically on mount (see index.html).
 */
export function useTextSize(): void {
  const textSize = useSettingsStore((state) => state.settings.textSize)

  useLayoutEffect(() => {
    applyTextSize(textSize)
  }, [textSize])
}
