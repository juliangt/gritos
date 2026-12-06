import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

/**
 * Audit C5 (P1): enabled buttons showed the browser default arrow cursor —
 * the UA stylesheet ships `cursor: default` on buttons and Tailwind v4
 * preflight no longer overrides it — so every button read as inert. The fix
 * is ONE base rule in src/styles/index.css (`@layer base`, so utilities can
 * still override per element); no per-button `cursor-pointer` classes.
 * Like tests/color.test.ts, this suite reads the CSS file itself (the
 * narrow `node:fs/promises` surface declared in node-builtins.d.ts) and
 * asserts the invariant against the exact bytes that ship — no duplicated
 * rule.
 */

// The exact bytes on disk (decoded once, asserted below).
const stylesCss = new TextDecoder().decode(
  await readFile(new URL('../src/styles/index.css', import.meta.url)),
)

/** The pointer declaration for enabled buttons, allowing any whitespace. */
const RULE = /button:not\(:disabled\)\s*\{\s*cursor:\s*pointer;\s*\}/

describe('button pointer cursor (src/styles/index.css, audit C5)', () => {
  it('ships one base pointer rule for enabled buttons', () => {
    expect(stylesCss).toMatch(RULE)
  })

  it('pins the rule inside @layer base, so utilities keep overriding', () => {
    // Base loses to utilities: an explicit `cursor-pointer` class on a
    // non-button control (e.g. the file-picker <label>) must still win.
    const baseIndex = stylesCss.indexOf('@layer base')
    expect(baseIndex).toBeGreaterThanOrEqual(0)
    expect(stylesCss.search(RULE)).toBeGreaterThan(baseIndex)
  })

  it('never cursors disabled buttons (no unguarded button cursor rule)', () => {
    // The pointer must disappear with the action: a bare `button { … cursor … }`
    // selector (no :not(:disabled) guard) would also paint disabled buttons.
    expect(stylesCss).not.toMatch(/(?:^|[^\w-])button\s*\{[^}]*cursor/)
  })
})
