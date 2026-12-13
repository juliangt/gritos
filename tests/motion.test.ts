import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import spec from '../docs/spec.md?raw'
import modalTsx from '../src/components/common/Modal.tsx?raw'
import chatLayoutTsx from '../src/components/chat/ChatLayout.tsx?raw'
import statusDotTsx from '../src/components/common/StatusDot.tsx?raw'

/**
 * Audit C6 (P1): besides the searching-status `animate-pulse` the UI had no
 * motion at all — the theme switch, modals and the mobile drawer all snapped,
 * while spec §10.6 promised a 150 ms theme transition (the drift audited as
 * K1). This suite pins the guarded motion that closes both:
 *
 *  1. the §10.6 themed-color transition (150 ms) scoped to <body> and the
 *     token utilities, in the base layer so Tailwind transition utilities
 *     keep overriding it,
 *  2. the modal entrance (`gritos-fade-in` overlay + `gritos-modal-in`
 *     panel with a 0.98→1 scale), custom classNames included,
 *  3. the mobile drawer slide-in (`gritos-drawer-in`) over a fading backdrop.
 *
 * The hard constraint is the guard: under `prefers-reduced-motion: reduce`
 * the UI must be exactly as static as before the audit. index.css enforces
 * this structurally — every rule that applies motion lives inside the single
 * `no-preference` media query at the end of the file (only the inert
 * keyframe declarations sit outside it) — so the assertions cover BOTH
 * halves: the classes exist, and no transition/animation declaration exists
 * outside the guard. Like tests/buttonCursor.test.ts, the CSS half reads the
 * exact shipped bytes of src/styles/index.css; the component halves read the
 * sources through vite's `?raw` transform (as in license.test.ts), and the
 * spec half pins the §10.6 wording so the K1 drift cannot reopen silently.
 */

// The exact bytes on disk (decoded once, asserted below).
const stylesCss = new TextDecoder().decode(
  await readFile(new URL('../src/styles/index.css', import.meta.url)),
)

/** Start of the single guard block every motion rule must live inside. */
const GUARD = '@media (prefers-reduced-motion: no-preference)'

describe('guarded motion (src/styles/index.css, audit C6 / K1)', () => {
  it('ships the 150 ms themed-color transition of §10.6', () => {
    // Exactly the three color channels, never layout properties.
    expect(stylesCss).toMatch(
      /transition-property:\s*background-color,\s*border-color,\s*color;\s*transition-duration:\s*150ms/,
    )
  })

  it('scopes the transition to <body> and every themed token utility', () => {
    // <body> fades the page background AND every inherited text color (an
    // inherited value tracks the parent while it animates); the class
    // selectors cover surfaces that set tokens explicitly, because these
    // properties do not inherit. All of them live in the guard block.
    const guarded = stylesCss.slice(stylesCss.indexOf(GUARD))
    for (const selector of [
      'body',
      '.bg-bg',
      '.bg-surface',
      '.bg-fill-subtle',
      '.bg-bubble-other',
      '.bg-bubble-own',
      '.border-border',
      '.border-border-strong',
      '.border-bubble-other-border',
      '.border-bubble-own-border',
      '.text-text',
      '.text-muted',
      '.text-accent',
      '.text-accent-text',
      '.text-danger',
      '.bg-accent',
      '.bg-danger',
      '.bg-warning',
      '.bg-success',
    ]) {
      expect(guarded).toContain(selector)
    }
  })

  it('defines the modal, popover, and drawer entrance keyframes', () => {
    expect(stylesCss).toContain('@keyframes gritos-fade-in')
    expect(stylesCss).toContain('@keyframes gritos-modal-in')
    expect(stylesCss).toContain('@keyframes gritos-drawer-in')
    expect(stylesCss).toContain('@keyframes gritos-popover-in')
    expect(stylesCss).toContain('@keyframes gritos-drawer-right-in')
    // The panel starts slightly scaled down; the drawers enter from their
    // respective edges. All end states are the identity, so no fill mode needed.
    expect(stylesCss).toContain('scale(0.98)')
    expect(stylesCss).toContain('scale(0.97)')
    expect(stylesCss).toContain('translateX(-100%)')
    expect(stylesCss).toContain('translateX(100%)')
  })

  it('applies the entrance classes inside the guard', () => {
    const guarded = stylesCss.slice(stylesCss.indexOf(GUARD))
    for (const cls of ['gritos-fade-in', 'gritos-modal-in', 'gritos-drawer-in', 'gritos-drawer-right-in']) {
      expect(guarded).toMatch(
        new RegExp(`\\.${cls}\\s*\\{\\s*animation:\\s*${cls} 150ms ease-out;`),
      )
    }
    expect(guarded).toMatch(
      /\.gritos-popover-in\s*\{\s*animation:\s*gritos-popover-in 120ms ease-out;/,
    )
  })

  it('guards EVERY motion declaration behind prefers-reduced-motion: no-preference', () => {
    const guardIndex = stylesCss.indexOf(GUARD)
    expect(guardIndex).toBeGreaterThanOrEqual(0)
    // Nothing may move before the guard: no transition or animation
    // declaration outside the no-preference block.
    expect(stylesCss.slice(0, guardIndex)).not.toMatch(/(?:transition|animation)\s*:/)
    // And the declarations really live inside the guard block.
    const guarded = stylesCss.slice(guardIndex)
    expect(guarded).toMatch(/transition-property:\s*background-color/)
    expect(guarded).toContain('.gritos-fade-in')
    expect(guarded).toContain('.gritos-modal-in')
    expect(guarded).toContain('.gritos-drawer-in')
    expect(guarded).toContain('.gritos-popover-in')
    expect(guarded).toContain('.gritos-drawer-right-in')
  })

  it('puts the motion rules in the base layer, so utilities keep overriding', () => {
    // Same composition argument as tests/buttonCursor.test.ts: an explicit
    // Tailwind `transition-*` class on an element must beat the base rule.
    const baseIndex = stylesCss.lastIndexOf('@layer base')
    const guardIndex = stylesCss.indexOf(GUARD)
    expect(guardIndex).toBeGreaterThan(baseIndex)
  })
})

describe('motion consumers (Modal.tsx, ChatLayout.tsx)', () => {
  it('fades the modal overlay and animates every panel, custom className included', () => {
    // The overlay (backdrop + centered content) fades in once.
    expect(modalTsx).toContain('gritos-fade-in fixed inset-0')
    // The panel class prefixes BOTH branches — the default class string and
    // consumer-provided classNames (SettingsModal, wizard, ConfirmDialog…) —
    // so every modal gets the same entrance. Audit B9 rides the same prefix
    // pattern: `max-h-[90dvh] overflow-y-auto` sits in both branches too, so
    // the entrance and the viewport cap always ship together. Audit C2 adds
    // the `shadow-elevated-lg` token to the same prefix (custom panels get
    // the elevation without declaring it), and the default panel's boundary
    // moves to the strong border token.
    expect(modalTsx).toContain(
      '`gritos-modal-in max-h-[90dvh] overflow-y-auto shadow-elevated-lg ${props.className}`',
    )
    expect(modalTsx).toContain(
      "'gritos-modal-in w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-xl border border-border-strong bg-surface p-4 shadow-elevated-lg outline-none",
    )
  })

  it('slides the drawer panel in over a fading backdrop', () => {
    expect(chatLayoutTsx).toContain('gritos-fade-in absolute inset-0 bg-black/50')
    expect(chatLayoutTsx).toContain('gritos-drawer-in relative h-full')
  })

  it('keeps the only animation utility, the status-dot spinner, behind motion-safe (audit A9)', () => {
    // Audit A8 reshaped the searching dot into the spinner ring; the motion
    // contract is unchanged. Tailwind's `motion-safe:` variant wraps the
    // utility in the same `no-preference` media query as the CSS guard
    // above, so reduced-motion users get a static ring — still
    // shape-distinct from the solid dot and the error triangle. Pin both
    // the guard and the absence of any unguarded `animate-*` utility (a
    // bare occurrence must not return).
    expect(statusDotTsx).toContain('motion-safe:animate-spin')
    expect(statusDotTsx).not.toMatch(/(?<!motion-safe:)animate-/)
  })
})

describe('§10.6 documents the shipped motion (K1)', () => {
  it('states the 150 ms fade and its reduce guard instead of the old promise', () => {
    expect(spec).toContain('Smooth theme transition: themed colors fade over 150 ms')
    expect(spec).toContain('prefers-reduced-motion: reduce')
    // The stale text must not survive anywhere in the spec.
    expect(spec).not.toContain('Smooth theme transition (150 ms)')
  })
})
