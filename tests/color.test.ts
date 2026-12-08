import { readFile, readdir } from 'node:fs/promises'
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

describe('message bubble tokens (src/styles/index.css, issue #311)', () => {
  it('ships the audited bubble surface and border values per theme', () => {
    expect(tokenOf(LIGHT, 'bubble-other', ':root')).toBe('#ffffff')
    expect(tokenOf(LIGHT, 'bubble-other-border', ':root')).toBe('#e7e5e4')
    expect(tokenOf(LIGHT, 'bubble-own', ':root')).toBe('#fff3e8')
    expect(tokenOf(LIGHT, 'bubble-own-border', ':root')).toBe('#f2d8c2')

    expect(tokenOf(DARK, 'bubble-other', '.dark')).toBe('#181513')
    expect(tokenOf(DARK, 'bubble-other-border', '.dark')).toBe('#292524')
    expect(tokenOf(DARK, 'bubble-own', '.dark')).toBe('#241913')
    expect(tokenOf(DARK, 'bubble-own-border', '.dark')).toBe('#3a271d')

    for (const name of [
      'bubble-other',
      'bubble-other-border',
      'bubble-own',
      'bubble-own-border',
    ] as const) {
      expect(tokenOf(DARK, name, '.dark'), `dark vs light --gritos-${name}`).not.toBe(
        tokenOf(LIGHT, name, ':root'),
      )
    }
  })

  it('maintains noticeable separation between bubbles, borders, and the feed background', () => {
    for (const [theme, tokens] of [
      [':root', LIGHT],
      ['.dark', DARK],
    ] as const) {
      const bg = tokenOf(tokens, 'bg', theme)
      const bubbleOther = tokenOf(tokens, 'bubble-other', theme)
      const bubbleOtherBorder = tokenOf(tokens, 'bubble-other-border', theme)
      const bubbleOwn = tokenOf(tokens, 'bubble-own', theme)
      const bubbleOwnBorder = tokenOf(tokens, 'bubble-own-border', theme)

      expect(bubbleOther, `${theme} bubble-other vs bg`).not.toBe(bg)
      expect(bubbleOwn, `${theme} bubble-own vs bg`).not.toBe(bg)
      expect(bubbleOwn, `${theme} bubble-own vs bubble-other`).not.toBe(bubbleOther)
      expect(bubbleOwnBorder, `${theme} bubble-own-border vs bubble-other-border`).not.toBe(
        bubbleOtherBorder,
      )

      expect(
        contrast(bubbleOwn, bubbleOther),
        `${theme} bubble-own vs bubble-other`,
      ).toBeGreaterThan(1.05)
      expect(contrast(bubbleOther, bg), `${theme} bubble-other vs bg`).toBeGreaterThan(1.04)
      expect(contrast(bubbleOwn, bg), `${theme} bubble-own vs bg`).toBeGreaterThan(1.04)

      if (theme === '.dark') {
        expect(contrast(bubbleOther, bg), '.dark bubble-other vs bg').toBeGreaterThan(1.08)
        expect(contrast(bubbleOwn, bg), '.dark bubble-own vs bg').toBeGreaterThan(1.12)
      }

      expect(
        contrast(bubbleOtherBorder, bg),
        `${theme} bubble-other-border vs bg`,
      ).toBeGreaterThanOrEqual(1.15)
      expect(
        contrast(bubbleOtherBorder, bubbleOther),
        `${theme} bubble-other-border vs bubble-other`,
      ).toBeGreaterThanOrEqual(1.15)
      expect(
        contrast(bubbleOwnBorder, bg),
        `${theme} bubble-own-border vs bg`,
      ).toBeGreaterThanOrEqual(1.15)
      expect(
        contrast(bubbleOwnBorder, bubbleOwn),
        `${theme} bubble-own-border vs bubble-own`,
      ).toBeGreaterThanOrEqual(1.15)
    }
  })

  it('keeps text, muted text, and accent WCAG AA (≥ 4.5:1) inside both bubbles in both themes', () => {
    for (const [theme, tokens] of [
      [':root', LIGHT],
      ['.dark', DARK],
    ] as const) {
      for (const bubbleName of ['bubble-other', 'bubble-own'] as const) {
        const bubble = tokenOf(tokens, bubbleName, theme)
        for (const fgName of ['text', 'text-muted', 'accent'] as const) {
          expect(
            contrast(tokenOf(tokens, fgName, theme), bubble),
            `${theme} --gritos-${fgName} on --gritos-${bubbleName}`,
          ).toBeGreaterThanOrEqual(4.5)
        }
      }
    }
  })

  it('keeps all 12 author palette colors WCAG AA (≥ 4.5:1) inside incoming bubbles in both themes', () => {
    for (const [theme, tokens] of [
      [':root', LIGHT],
      ['.dark', DARK],
    ] as const) {
      const bubbleOther = tokenOf(tokens, 'bubble-other', theme)
      for (let index = 0; index < AUTHOR_PALETTE_SIZE; index += 1) {
        expect(
          contrast(tokenOf(tokens, `author-${index}`, theme), bubbleOther),
          `${theme} author-${index} on bubble-other`,
        ).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('maps the four bubble tokens into the Tailwind color namespace', () => {
    expect(stylesCss).toMatch(/--color-bubble-other:\s*var\(--gritos-bubble-other\)/)
    expect(stylesCss).toMatch(/--color-bubble-other-border:\s*var\(--gritos-bubble-other-border\)/)
    expect(stylesCss).toMatch(/--color-bubble-own:\s*var\(--gritos-bubble-own\)/)
    expect(stylesCss).toMatch(/--color-bubble-own-border:\s*var\(--gritos-bubble-own-border\)/)
  })
})

describe('semantic status tokens (src/styles/index.css, audit C8)', () => {
  /* Usage modes after the C8 migration (what each token renders as, and
   * therefore which WCAG minimum applies):
   * - danger — TEXT (role="alert" error lines, the rejected-submit hint,
   *   the keyChanged warning glyph) and FILL (the destructive
   *   ConfirmDialog/panic buttons paired with accent-text, the error
   *   StatusDot) → text minimum 4.5:1 vs every backdrop (bg, surface) in
   *   both themes; the button text-on-fill pair is pinned too.
   * - warning — FILL only (the `searching` StatusDot ring, the `mid`
   *   LatencyMark dot) → non-text minimum 3:1 (WCAG 1.4.11) vs bg and
   *   surface in both themes.
   * - success — FILL only (the `connected` StatusDot, the `good`
   *   LatencyMark dot) → non-text 3:1.
   * (Neither token renders as text, so only the 3:1 non-text minimum
   * applies; danger clears 4.5:1 anyway, so a future text migration cannot
   * regress by adopting it.) */
  it('ships the three audited values per theme', () => {
    expect(tokenOf(LIGHT, 'danger', ':root')).toBe('#dc2626')
    expect(tokenOf(LIGHT, 'warning', ':root')).toBe('#a16207')
    expect(tokenOf(LIGHT, 'success', ':root')).toBe('#059669')
    expect(tokenOf(DARK, 'danger', '.dark')).toBe('#ef4444')
    expect(tokenOf(DARK, 'warning', '.dark')).toBe('#fbbf24')
    expect(tokenOf(DARK, 'success', '.dark')).toBe('#10b981')
    // Per-theme shades (same relative-luminance argument as the A1 palette).
    expect(tokenOf(DARK, 'danger', '.dark')).not.toBe(tokenOf(LIGHT, 'danger', ':root'))
    expect(tokenOf(DARK, 'warning', '.dark')).not.toBe(tokenOf(LIGHT, 'warning', ':root'))
    expect(tokenOf(DARK, 'success', '.dark')).not.toBe(tokenOf(LIGHT, 'success', ':root'))
  })

  it('danger clears the text minimum (≥ 4.5:1) on every backdrop it renders on', () => {
    // Used as text on the feed background AND inside surface panels
    // (settings alerts, the composer hint bar), in both themes.
    for (const [theme, tokens] of [
      [':root', LIGHT],
      ['.dark', DARK],
    ] as const) {
      const danger = tokenOf(tokens, 'danger', theme)
      for (const backdropName of ['bg', 'surface'] as const) {
        expect(
          contrast(danger, tokenOf(tokens, backdropName, theme)),
          `${theme} danger vs --gritos-${backdropName}`,
        ).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('the destructive button pair (accent-text on danger) clears AA in both themes', () => {
    // ConfirmDialog / PrivacyTab panic render bg-danger filled buttons.
    // The label borrows --gritos-accent-text (the same warm-white /
    // near-black pair the accent buttons use) because pure white on the
    // dark danger shade measures only 3.76:1.
    expect(contrast(tokenOf(LIGHT, 'accent-text', ':root'), tokenOf(LIGHT, 'danger', ':root'))).toBeGreaterThanOrEqual(4.5)
    expect(contrast(tokenOf(DARK, 'accent-text', '.dark'), tokenOf(DARK, 'danger', '.dark'))).toBeGreaterThanOrEqual(4.5)
  })

  it('warning and success clear the non-text minimum (≥ 3:1) on every backdrop', () => {
    // StatusDot fills render on surface panels (header, banner, sidebar
    // rows) and the tokens are checked against the feed background too so
    // any future placement stays safe.
    for (const [theme, tokens] of [
      [':root', LIGHT],
      ['.dark', DARK],
    ] as const) {
      for (const tokenName of ['warning', 'success'] as const) {
        const value = tokenOf(tokens, tokenName, theme)
        for (const backdropName of ['bg', 'surface'] as const) {
          expect(
            contrast(value, tokenOf(tokens, backdropName, theme)),
            `${theme} ${tokenName} vs --gritos-${backdropName}`,
          ).toBeGreaterThanOrEqual(3)
        }
      }
    }
  })

  it('warning is hues apart from the accent, so a warning never reads as brand', () => {
    // The audit's explicit concern: the old accent IS orange-ish, so the
    // warning token must be clearly yellow-amber, never the brand orange.
    expect(tokenOf(DARK, 'warning', '.dark')).not.toBe(tokenOf(DARK, 'accent', '.dark'))
    expect(tokenOf(LIGHT, 'warning', ':root')).not.toBe(tokenOf(LIGHT, 'accent', ':root'))
    // Sanity check on the dark pair: the amber-400 warning sits clearly
    // above the orange accent in luminance (≈ 1.4×) — the two never
    // collapse into one perceived shade.
    expect(luminance(tokenOf(DARK, 'warning', '.dark'))).toBeGreaterThan(
      luminance(tokenOf(DARK, 'accent', '.dark')),
    )
  })

  it('maps the three tokens into the Tailwind color namespace', () => {
    // Same @theme wiring as border-strong / fill-subtle: without these
    // lines the bg-danger / text-danger / bg-warning / bg-success
    // utilities never generate and the migrated class strings go dead.
    expect(stylesCss).toMatch(/--color-danger:\s*var\(--gritos-danger\)/)
    expect(stylesCss).toMatch(/--color-warning:\s*var\(--gritos-warning\)/)
    expect(stylesCss).toMatch(/--color-success:\s*var\(--gritos-success\)/)
  })

  it('keeps the minimal-palette posture: no raw Tailwind status shades in components', async () => {
    // The audit evidence: red was hard-coded OUTSIDE the token system
    // (bg-red-600) while dots shipped raw amber/emerald shades. After C8
    // the status hue families may only ship through the semantic tokens —
    // walk the component sources for the old escape hatches (the
    // buildOutput.test.ts CSP-audit walk pattern). index.css is exempt:
    // its token comments name the Tailwind shades the values derive from.
    const srcPath = decodeURIComponent(new URL('../src/', import.meta.url).pathname).replace(
      /\/$/,
      '',
    )
    const files = (await readdir(srcPath, { recursive: true, withFileTypes: true })).filter(
      (entry) => entry.isFile() && /\.(ts|tsx)$/.test(entry.name),
    )
    expect(files.length, 'the audit must have walked the real source tree').toBeGreaterThan(20)
    expect(
      files.some((entry) => entry.name === 'StatusDot.tsx'),
      'the dot component — one raw-shade carrier — must be part of the walk',
    ).toBe(true)
    const forbidden = /(?:bg|text|border)-(?:red|amber|emerald|green|yellow|orange)-\d{2,3}/
    for (const entry of files) {
      const parent = entry.parentPath.slice(srcPath.length + 1)
      const relative = parent === '' ? entry.name : `${parent}/${entry.name}`
      const source = await readFile(`${srcPath}/${relative}`, 'utf8')
      expect(
        source,
        `raw Tailwind status shade in src/${relative} — use the semantic tokens (audit C8)`,
      ).not.toMatch(forbidden)
    }
  })
})

describe('elevation shadow tokens (src/styles/index.css, audit C2)', () => {
  /* Audit C2 evidence: the modal panel shipped `box-shadow: none` behind a
   * 1.26:1 hairline — no elevation in light theme, and in dark theme the
   * panel edges were unfindable against the near-black backdrop. The fix
   * ships three full box-shadow tokens per theme (sm/md/lg), exposed as
   * shadow-elevated-sm/md/lg utilities through the --shadow-* theme
   * namespace. The dark set runs deeper and stronger ON PURPOSE: black
   * shadows read far worse on dark surfaces, so there the border-strong
   * boundary (audit A2) carries the edge and the shadow adds the depth
   * cue on top. */

  /**
   * Collects the `--gritos-shadow-*` declarations of one top-level rule
   * block. The values are full box-shadow lists (comma-separated rgb()
   * layers), not hex — so unlike tokenBlock above, the capture runs to the
   * semicolon.
   */
  function shadowTokens(selector: RegExp): Map<string, string> {
    const body = selector.exec(stylesCss)?.[1] ?? ''
    const tokens = new Map<string, string>()
    for (const [, name, value] of body.matchAll(/--gritos-(shadow-[\w-]+):\s*([^;]+);/g)) {
      tokens.set(name, value.trim())
    }
    return tokens
  }

  /** The `rgb(0 0 0 / a)` alphas of a box-shadow value, in layer order. */
  function shadowAlphas(value: string): number[] {
    return [...value.matchAll(/rgb\(0 0 0 \/ ([\d.]+)\)/g)].map((match) => Number(match[1]))
  }

  /** Blur radius of one shadow layer (`0 <offset> <blur> rgb(...)`). */
  function shadowBlur(layer: string): number {
    return Number(layer.split(' ')[2]?.replace('px', ''))
  }

  const LEVELS = ['sm', 'md', 'lg'] as const
  const LIGHT_SHADOWS = shadowTokens(/^:root \{([^}]*)\}/m)
  const DARK_SHADOWS = shadowTokens(/^\.dark \{([^}]*)\}/m)

  it('ships the three elevation levels in both themes', () => {
    for (const level of LEVELS) {
      expect(LIGHT_SHADOWS.get(`shadow-${level}`), `light --gritos-shadow-${level}`).toBeDefined()
      expect(DARK_SHADOWS.get(`shadow-${level}`), `dark --gritos-shadow-${level}`).toBeDefined()
      // Per-theme values like every other audited token: the dark set is
      // not the light set transplanted (see the deepening pin below).
      expect(DARK_SHADOWS.get(`shadow-${level}`)).not.toBe(LIGHT_SHADOWS.get(`shadow-${level}`))
    }
  })

  it('every value layers a tight contact shadow with a wider ambient one', () => {
    // The lift cue is the layering: a vertical-only contact layer plus a
    // wider, fainter ambient spread, both pure black. Exactly two layers
    // per value — no runaway lists.
    for (const [theme, tokens] of [
      [':root', LIGHT_SHADOWS],
      ['.dark', DARK_SHADOWS],
    ] as const) {
      for (const level of LEVELS) {
        const value = tokens.get(`shadow-${level}`) ?? ''
        const layers = value.split(',').map((layer) => layer.trim())
        expect(layers, `${theme} shadow-${level} layer count`).toHaveLength(2)
        const [contact, ambient] = layers
        expect(contact).toMatch(/^0 [\d.]+px [\d.]+px rgb\(0 0 0 \/ [\d.]+\)$/)
        expect(ambient).toMatch(/^0 [\d.]+px [\d.]+px rgb\(0 0 0 \/ [\d.]+\)$/)
        const alphas = shadowAlphas(value)
        for (const alpha of alphas) {
          expect(alpha, `${theme} shadow-${level} alpha range`).toBeGreaterThan(0)
          expect(alpha, `${theme} shadow-${level} alpha range`).toBeLessThan(1)
        }
        // The ambient layer reaches further than the contact layer.
        expect(shadowBlur(ambient), `${theme} shadow-${level} ambient blur`).toBeGreaterThan(
          shadowBlur(contact),
        )
      }
    }
  })

  it('dark shadows run deeper and stronger than the light ones', () => {
    // Shadows read worse on dark surfaces, so every dark layer must beat
    // its light counterpart's alpha, layer by layer (contact, ambient).
    for (const level of LEVELS) {
      const light = shadowAlphas(LIGHT_SHADOWS.get(`shadow-${level}`) ?? '')
      const dark = shadowAlphas(DARK_SHADOWS.get(`shadow-${level}`) ?? '')
      expect(dark, `dark shadow-${level} layer count`).toHaveLength(light.length)
      for (const [index, lightAlpha] of light.entries()) {
        expect(dark[index], `dark shadow-${level} layer ${index} alpha`).toBeGreaterThan(
          lightAlpha,
        )
      }
    }
  })

  it('maps the three tokens into the Tailwind shadow namespace', () => {
    // The @theme inline wiring behind shadow-elevated-sm/md/lg: without it
    // the utilities never generate and the class strings in the components
    // go dead. `inline` keeps the utilities pointing at the theme-scoped
    // --gritos-shadow-* vars, so the shadow flips with .dark like every
    // other token utility.
    expect(stylesCss).toMatch(/--shadow-elevated-sm:\s*var\(--gritos-shadow-sm\)/)
    expect(stylesCss).toMatch(/--shadow-elevated-md:\s*var\(--gritos-shadow-md\)/)
    expect(stylesCss).toMatch(/--shadow-elevated-lg:\s*var\(--gritos-shadow-lg\)/)
  })

  it('the components reference every level and no raw shadow default survives', async () => {
    // The applied-class half of the contract: each of the three utilities
    // is actually used in src (lg = modal panels and the mobile drawer,
    // md = popovers and menus, sm = small floating bits), and no ad-hoc
    // Tailwind shadow default remains anywhere in src — the token system
    // is the only shadow supply (the C8 raw-shade walk pattern).
    const srcPath = decodeURIComponent(new URL('../src/', import.meta.url).pathname).replace(
      /\/$/,
      '',
    )
    const files = (await readdir(srcPath, { recursive: true, withFileTypes: true })).filter(
      (entry) => entry.isFile() && /\.(ts|tsx)$/.test(entry.name),
    )
    expect(files.length, 'the audit must have walked the real source tree').toBeGreaterThan(20)
    expect(
      files.some((entry) => entry.name === 'Modal.tsx'),
      'the modal — the headline carrier of this audit — must be part of the walk',
    ).toBe(true)

    const used = new Set<string>()
    // shadow-elevated-* utilities are fine (their names never match the
    // bare level list); `drop-shadow-*` filters are excluded by the
    // leading lookbehind (`-` may not precede the name).
    const forbidden = /(?<![\w-])shadow-(?:2xs|xs|sm|md|lg|xl|2xl|inner|none)(?![\w-])/
    for (const entry of files) {
      const parent = entry.parentPath.slice(srcPath.length + 1)
      const relative = parent === '' ? entry.name : `${parent}/${entry.name}`
      const source = await readFile(`${srcPath}/${relative}`, 'utf8')
      for (const [, level] of source.matchAll(/shadow-elevated-(sm|md|lg)/g)) {
        used.add(level)
      }
      expect(
        source,
        `raw Tailwind shadow default in src/${relative} — use the shadow-elevated-* tokens (audit C2)`,
      ).not.toMatch(forbidden)
    }
    expect([...used].sort(), 'every elevation level must be applied in src').toEqual([
      'lg',
      'md',
      'sm',
    ])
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
