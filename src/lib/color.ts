/**
 * Stable author colors — spec §10.4: the author name takes a stable color
 * derived from hash(peerId). A tiny FNV-1a is enough: it only needs to be
 * stable and well-spread, never cryptographic.
 *
 * Audit A1 (P0): the previous scheme — one HSL color per hue
 * (`hsl(hue 65% 52%)`) — failed WCAG AA on most hues in both themes (272/360
 * hues below 4.5:1 on the light background, 125/360 on dark; the own
 * nickname at 1.89:1). Two pieces of contrast math forced the redesign, and
 * both point to the SAME minimal-dependency shape (plain hex token
 * constants, no color library, no runtime color math):
 *
 * 1. Per-theme shades are mandatory, not an optimization. AA (4.5:1) on
 *    light `#fafaf9` needs relative luminance ≤ 0.1734; on dark `#0c0a09`
 *    it needs ≥ 0.1892. The windows are disjoint — the best simultaneous
 *    ratio for any single color is ≈ 4.37:1 — so no shared palette can ever
 *    pass and the shades must flip with the theme.
 * 2. A single HSL lightness per theme still fails AA for whole hue ranges,
 *    because HSL lightness is not WCAG luminance (hue 60 at L 40% is only
 *    ≈ 2.7:1 on light). So each entry is a per-hue-TUNED hex constant.
 *
 * The palette therefore lives where the other semantic tokens live:
 * `--gritos-author-0 … --gritos-author-11` in src/styles/index.css
 * (`:root` / `.dark`, RF-10). This module maps the hash to the var()
 * reference and nothing else — the browser flips the token on theme change,
 * so the memoized feed rows (M6, RNF-03) carry no theme subscription and
 * re-render for nothing. 12 entries per theme, hues evenly spaced (entry
 * k ≈ hue 30·k) at saturation 65%, lightness tuned per hue so every entry
 * is ≥ 5.18:1 against its theme's feed background (AA needs 4.5:1). The
 * same id maps to the same ENTRY in both themes — only the shade flips —
 * so an author stays recognizable across theme switches.
 * tests/color.test.ts parses the shipped CSS and pins the whole invariant.
 */

/** Stable hue (0–359) for an identifier (peerId or 'self'). */
export function authorHue(id: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0) % 360
}

/** Palette size — `--gritos-author-0 … -11` in src/styles/index.css. */
export const AUTHOR_PALETTE_SIZE = 12

/**
 * CSS color for an author name: the fixed, AA-checked palette entry indexed
 * by the hash hue (bucket = floor(hue / 30), so the 360 hues spread
 * uniformly over the 12 entries). Deterministic: same id ⇒ same color on
 * every peer, in every session; the theme only swaps the token's shade
 * underneath.
 */
export function authorColor(id: string): string {
  const bucket = Math.min(
    Math.floor(authorHue(id) / (360 / AUTHOR_PALETTE_SIZE)),
    AUTHOR_PALETTE_SIZE - 1,
  )
  return `var(--gritos-author-${bucket})`
}

/**
 * The own nickname wears the theme accent token (`--gritos-accent`, RF-10)
 * instead of a hash color: 'self' is stable, so hashing it would be
 * meaningless noise — the own name deserves the app's semantic highlight.
 * Both shipped accent values already pass AA on their own theme's feed
 * background (#c2410c ≈ 4.96:1 on light, #fb923c ≈ 8.73:1 on dark), so no
 * extra variants were needed. Keep this reference in sync with
 * src/styles/index.css; tests/color.test.ts pins the token and its contrast.
 */
export function selfColor(): string {
  return 'var(--gritos-accent)'
}
