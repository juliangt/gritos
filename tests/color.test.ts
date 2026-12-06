import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { AUTHOR_PALETTE_SIZE, authorColor, authorHue, selfColor } from '../src/lib/color'

/**
 * Audit A1 (P0): author-name colors must meet WCAG AA (contrast ≥ 4.5:1)
 * against the feed background in BOTH themes. The palette ships as CSS
 * custom properties in src/styles/index.css (`:root` / `.dark`, RF-10 token
 * style) and src/lib/color.ts only maps hash(peerId) → a var() reference,
 * so this suite reads the CSS file itself (the buildOutput.test.ts pattern:
 * the narrow `node:fs/promises` surface declared in node-builtins.d.ts —
 * vite's `?raw` transform returns an empty string for `.css`) and asserts
 * the invariant against the exact values that ship — no duplicated
 * constants. The WCAG 2.x math is implemented inline below: pure
 * arithmetic, no deps.
 */

// The exact bytes on disk (decoded, then parsed into the token maps below).
const stylesCss = new TextDecoder().decode(
  await readFile(new URL('../src/styles/index.css', import.meta.url)),
)

/* ---------- WCAG 2.x relative luminance / contrast, inline ---------- */

/** One sRGB channel → linear light, per the WCAG 2.x formula. */
function linear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
}

/** `#rrggbb` → WCAG 2.x relative luminance. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((offset) =>
    linear(parseInt(hex.slice(offset, offset + 2), 16) / 255),
  )
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG 2.x contrast ratio between two `#rrggbb` colors. */
function contrast(a: string, b: string): number {
  const la = luminance(a) + 0.05
  const lb = luminance(b) + 0.05
  return Math.max(la, lb) / Math.min(la, lb)
}

/* ---------- the shipped token values, parsed from index.css ---------- */

/**
 * Collects the `--gritos-*` hex declarations of one top-level rule block
 * (both targeted blocks are flat — no nested braces — so `[^}]*` is exact).
 */
function tokenBlock(selector: RegExp): Map<string, string> {
  const body = selector.exec(stylesCss)?.[1] ?? ''
  const tokens = new Map<string, string>()
  for (const [, name, value] of body.matchAll(/--gritos-([\w-]+):\s*(#[0-9a-fA-F]{6})/g)) {
    tokens.set(name, value)
  }
  return tokens
}

/** Fetches one token or fails loudly (keeps the assertions type-honest). */
function tokenOf(tokens: Map<string, string>, name: string, theme: string): string {
  const value = tokens.get(name)
  if (value === undefined) throw new Error(`missing --gritos-${name} in the ${theme} block`)
  return value
}

const LIGHT = tokenBlock(/^:root \{([^}]*)\}/m)
const DARK = tokenBlock(/^\.dark \{([^}]*)\}/m)
const LIGHT_BG = tokenOf(LIGHT, 'bg', ':root')
const DARK_BG = tokenOf(DARK, 'bg', '.dark')

describe('author palette tokens (src/styles/index.css, audit A1)', () => {
  it('keeps the audited feed backgrounds as the AA targets', () => {
    // The audit measured these exact backgrounds; the palette is checked
    // against them — the surface every author line actually renders on.
    expect(LIGHT_BG).toBe('#fafaf9')
    expect(DARK_BG).toBe('#0c0a09')
  })

  it('defines a contiguous --gritos-author-0..11 set in both themes', () => {
    for (let index = 0; index < AUTHOR_PALETTE_SIZE; index += 1) {
      expect(tokenOf(LIGHT, `author-${index}`, ':root')).toMatch(/^#[0-9a-f]{6}$/)
      expect(tokenOf(DARK, `author-${index}`, '.dark')).toMatch(/^#[0-9a-f]{6}$/)
    }
    // Exactly N author tokens per theme: no gaps, no strays.
    const authorNames = (tokens: Map<string, string>): string[] =>
      [...tokens.keys()].filter((name) => name.startsWith('author-'))
    expect(authorNames(LIGHT)).toHaveLength(AUTHOR_PALETTE_SIZE)
    expect(authorNames(DARK)).toHaveLength(AUTHOR_PALETTE_SIZE)
  })

  it('every entry passes WCAG AA (≥ 4.5:1) against its theme background', () => {
    // The heart of audit A1: the old single-HSL scheme failed on 272/360
    // hues (light) and 125/360 (dark); every fixed entry must now clear
    // 4.5:1 against the SAME background the author line renders on.
    for (let index = 0; index < AUTHOR_PALETTE_SIZE; index += 1) {
      const light = tokenOf(LIGHT, `author-${index}`, ':root')
      const dark = tokenOf(DARK, `author-${index}`, '.dark')
      expect(contrast(light, LIGHT_BG), `light author-${index}`).toBeGreaterThanOrEqual(4.5)
      expect(contrast(dark, DARK_BG), `dark author-${index}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('ships headroom: every entry is ≥ 5.0:1 (AA only demands 4.5:1)', () => {
    // The palette was tuned to ≈ 5.2:1; a regression must not land right
    // on the AA line where any nudge of a background token would break it.
    for (let index = 0; index < AUTHOR_PALETTE_SIZE; index += 1) {
      const light = tokenOf(LIGHT, `author-${index}`, ':root')
      const dark = tokenOf(DARK, `author-${index}`, '.dark')
      expect(contrast(light, LIGHT_BG), `light author-${index}`).toBeGreaterThanOrEqual(5.0)
      expect(contrast(dark, DARK_BG), `dark author-${index}`).toBeGreaterThanOrEqual(5.0)
    }
  })

  it('flips the shade per theme (one color cannot pass both backgrounds)', () => {
    // Why the palette is per-theme at all: AA on #fafaf9 needs relative
    // luminance ≤ 0.1734, on #0c0a09 it needs ≥ 0.1892 — disjoint windows,
    // so the same entry MUST ship two different shades.
    for (let index = 0; index < AUTHOR_PALETTE_SIZE; index += 1) {
      const light = tokenOf(LIGHT, `author-${index}`, ':root')
      const dark = tokenOf(DARK, `author-${index}`, '.dark')
      expect(dark, `author-${index}`).not.toBe(light)
    }
  })

  it('keeps the self accent token AA on both feed backgrounds', () => {
    // 'self' renders the semantic accent (RF-10, --gritos-accent). Both
    // shipped accent values must clear AA on their own theme's feed
    // background — verified here so no extra accent variants are needed.
    expect(tokenOf(LIGHT, 'accent', ':root')).toBe('#c2410c')
    expect(tokenOf(DARK, 'accent', '.dark')).toBe('#fb923c')
    expect(contrast(tokenOf(LIGHT, 'accent', ':root'), LIGHT_BG)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(tokenOf(DARK, 'accent', '.dark'), DARK_BG)).toBeGreaterThanOrEqual(4.5)
  })
})

describe('border tokens (src/styles/index.css, audit A2)', () => {
  it('keeps the subtle hairline and ships a distinct strong token per theme', () => {
    // Audit A2 split: the old single border token (1.26:1 on white) now
    // serves only decorative separations; control boundaries get a stronger
    // shade. Both themes pin their audited value.
    expect(tokenOf(LIGHT, 'border', ':root')).toBe('#e7e5e4')
    expect(tokenOf(DARK, 'border', '.dark')).toBe('#292524')
    expect(tokenOf(LIGHT, 'border-strong', ':root')).toBe('#78716c')
    expect(tokenOf(DARK, 'border-strong', '.dark')).toBe('#716b65')
    expect(tokenOf(DARK, 'border-strong', '.dark')).not.toBe(tokenOf(LIGHT, 'border-strong', ':root'))
  })

  it('strong border clears WCAG 1.4.11 (≥ 3:1) on every surface it borders', () => {
    // The heart of audit A2: input/select/button boundaries render against
    // the surface panels AND directly on the feed background in both themes
    // (e.g. settings inputs are bg-bg inside bg-surface panels; feed rows sit
    // on bg) — every shipped pair must clear the non-text contrast minimum.
    for (const [theme, tokens] of [
      [':root', LIGHT],
      ['.dark', DARK],
    ] as const) {
      const strong = tokenOf(tokens, 'border-strong', theme)
      for (const surfaceName of ['bg', 'surface'] as const) {
        expect(
          contrast(strong, tokenOf(tokens, surfaceName, theme)),
          `${theme} border-strong vs --gritos-${surfaceName}`,
        ).toBeGreaterThanOrEqual(3)
      }
    }
  })

  it('ships headroom: strong border is ≥ 3.2:1 on its weakest surface', () => {
    // Same rationale as the A1 headroom pin: a regression must not land
    // right on the 3:1 line where any background nudge would break it.
    for (const [theme, tokens] of [
      [':root', LIGHT],
      ['.dark', DARK],
    ] as const) {
      const strong = tokenOf(tokens, 'border-strong', theme)
      for (const surfaceName of ['bg', 'surface'] as const) {
        expect(
          contrast(strong, tokenOf(tokens, surfaceName, theme)),
          `${theme} border-strong vs --gritos-${surfaceName}`,
        ).toBeGreaterThanOrEqual(3.2)
      }
    }
  })

  it('maps the strong token into the Tailwind color namespace', () => {
    // The @theme inline block must expose --gritos-border-strong exactly
    // like --gritos-border, or the border-border-strong utility never
    // generates and the class strings in the components go dead.
    expect(stylesCss).toMatch(/--color-border-strong:\s*var\(--gritos-border-strong\)/)
  })
})

describe('subtle fill token (src/styles/index.css, audit A3)', () => {
  it('keeps the audited subtle fill values per theme', () => {
    // Audit A3: inline code chips rendered with bg-surface on the feed
    // background — 1.04:1, indistinguishable. The dedicated fill is a warm
    // stone-slope hex per theme: ≈ 5 % black over the light bg, ≈ 10 % white
    // over the dark one.
    expect(tokenOf(LIGHT, 'fill-subtle', ':root')).toBe('#eceae8')
    expect(tokenOf(DARK, 'fill-subtle', '.dark')).toBe('#262220')
    expect(tokenOf(DARK, 'fill-subtle', '.dark')).not.toBe(tokenOf(LIGHT, 'fill-subtle', ':root'))
  })

  it('differs from every backdrop by more than the audited invisible fill', () => {
    // The old fill measured 1.04:1 — imperceptible. Every shipped pair (fill
    // vs feed bg, fill vs surface) must clear that floor outright, and the
    // pair that matters (fill vs the feed bg where code, mentions and pre
    // actually render) must stay clearly perceivable in both themes.
    for (const [theme, tokens] of [
      [':root', LIGHT],
      ['.dark', DARK],
    ] as const) {
      const fill = tokenOf(tokens, 'fill-subtle', theme)
      for (const backdropName of ['bg', 'surface'] as const) {
        expect(
          contrast(fill, tokenOf(tokens, backdropName, theme)),
          `${theme} fill-subtle vs --gritos-${backdropName}`,
        ).toBeGreaterThan(1.05)
      }
      expect(
        contrast(fill, tokenOf(tokens, 'bg', theme)),
        `${theme} fill-subtle vs --gritos-bg`,
      ).toBeGreaterThanOrEqual(1.1)
    }
  })

  it('maps the fill token into the Tailwind color namespace', () => {
    // Same @theme wiring as border-strong: without it bg-fill-subtle never
    // generates and the class strings in the markdown renderer go dead.
    expect(stylesCss).toMatch(/--color-fill-subtle:\s*var\(--gritos-fill-subtle\)/)
  })
})

describe('authorColor (spec §10.4, audit A1)', () => {
  it('is deterministic: same nick ⇒ same color, every call', () => {
    for (const nick of ['alice', 'bob', 'luna-cauta', 'mallory', 'x', '0', 'ñandú']) {
      expect(authorColor(nick), nick).toBe(authorColor(nick))
    }
    // The FNV-1a hue is pinned (unchanged from the pre-A1 hash — only the
    // palette indexing changed). 'self' hashed to hue 127, the audit's
    // own-nickname worst case — it no longer hashes at all (see selfColor).
    expect(authorHue('self')).toBe(127)
    expect(authorHue('alice')).toBe(239)
    expect(authorHue('bob')).toBe(284)
    expect(authorHue('luna-cauta')).toBe(86)
    expect(authorHue('mallory')).toBe(49)
  })

  it('indexes the fixed palette by the hash hue bucket', () => {
    for (const nick of ['alice', 'bob', 'luna-cauta', 'mallory', 'x', '0', 'ñandú']) {
      const bucket = Math.floor(authorHue(nick) / (360 / AUTHOR_PALETTE_SIZE))
      expect(authorColor(nick), nick).toBe(`var(--gritos-author-${bucket})`)
    }
  })

  it('spreads nicks across the whole palette', () => {
    // 2000 deterministic nicks: the uniform hash yields ≈ 167 per bucket
    // (shipped distribution's minimum is 147), so full coverage and a
    // wide-spread floor are stable expectations, not luck.
    const used = new Set<string>()
    const counts = new Map<number, number>()
    for (let index = 0; index < 2000; index += 1) {
      const color = authorColor(`nick-${index}`)
      used.add(color)
      const bucket = Number(color.slice(color.lastIndexOf('-') + 1))
      counts.set(bucket, (counts.get(bucket) ?? 0) + 1)
    }
    expect(used.size).toBe(AUTHOR_PALETTE_SIZE)
    for (const [bucket, count] of counts) {
      expect(count, `bucket ${bucket}`).toBeGreaterThanOrEqual(100)
    }
  })

  it('sends the own nickname to the accent token, not a hash color', () => {
    expect(selfColor()).toBe('var(--gritos-accent)')
    // Stable and theme-independent (the token flips its shade underneath).
    expect(selfColor()).toBe(selfColor())
    // Never a hash entry, even though 'self' hashes to hue 127 (bucket 4):
    expect(selfColor()).not.toBe(authorColor('self'))
  })
})
