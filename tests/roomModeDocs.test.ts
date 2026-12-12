import { describe, expect, it } from 'vitest'
import securityRaw from '../docs/security.md?raw'
import specRaw from '../docs/spec.md?raw'

/**
 * Release guard for issue #386 (room-mode convergence) — task 5's docs half,
 * pinned against the exact bytes on disk (the directModeDocs/
 * sealedRoomsDocs recipe: vite's `?raw` transform, no `node:fs`). The pins
 * match on STABLE phrases this issue's own prose introduced — never on full
 * sentences of neighboring sections — so re-wording a neighbor cannot break
 * them, while dropping any of the four documented facts does:
 *
 *  1. spec §7.1's `presence` row carries the `rm` marker contract: the three
 *     marker values on the wire column, the per-swarm derivation-branch
 *     reading, the drop-whole-vs-ignore split and the stated residual
 *     (pre-marker builds indistinguishable on the public branch);
 *  2. spec §7.3 pins the convergence-ignore rule (connection-lifetime,
 *     stricter than mute — no announce grace window);
 *  3. spec §10.1 pins the persistent header mode badge and §10.8 the
 *     name-only linked-join disclosure (population-independent recovery);
 *  4. spec §12.1's #151 cutover paragraph carries the marker's mixed-build
 *     semantics (new↔new guarded, new↔old degrades to the cutover);
 *  5. security.md carries the "Room-mode convergence (issue #386)" section:
 *     the pre-v1.1.0 window with the fail-open keyed receive, the deliberate
 *     no-`skipWaiting` stale-shell fact, the residual limitation and the
 *     stale-shell guidance (reload BEFORE re-entering passwords).
 */
describe('room-mode convergence documentation (issue #386, task 5)', () => {
  it('documents the rm marker contract in the §7.1 presence row', () => {
    // The wire shape: the payload column states the marker and its three values.
    expect(specRaw).toContain(`rm?: 'public'\\|'password'\\|'sealed'`)
    // The reading: per-swarm branch truth, additive like caps.
    expect(specRaw).toContain('the per-swarm room-mode marker (issue #386)')
    expect(specRaw).toContain('the derivation branch (9.4) the sender used for THIS swarm')
    expect(specRaw).toContain('Strictly ADDITIVE like `caps`')
    // The validation split: invalid = drop-whole, never an ignore; mismatched = ignore.
    expect(specRaw).toContain('a protocol violation is never an ignore')
    expect(specRaw).toContain('IGNORES the peer for the connection\'s LIFETIME')
    // The residual, stated honestly in the row itself.
    expect(specRaw).toContain('the marker protects new↔new pairs only')
  })

  it('pins the §7.3 convergence-ignore rule and the §12.1 mixed-build semantics', () => {
    // §7.3 — the rule exists as its own bullet, stricter than mute.
    expect(specRaw).toContain('**Room-mode convergence ignore (issue #386)**')
    expect(specRaw).toContain('NO un-ignore and NO announce grace window')
    expect(specRaw).toContain('the decision came from a VALIDATED announce')
    // §12.1 — the #151 cutover paragraph names what the marker guards.
    expect(specRaw).toContain('a new↔new pair that converges onto one swarm is detected and ignored loudly')
    expect(specRaw).toContain('a new↔old pair degrades to exactly the cutover\'s documented behavior')
  })

  it('mentions the header mode badge (§10.1) and the linked-join disclosure (§10.8)', () => {
    // §10.1 — the persistent badge with its derivation precedence.
    expect(specRaw).toContain('PERSISTENT room-mode badge')
    expect(specRaw).toContain('`roomModeBadge(room)`')
    expect(specRaw).toContain('a sealed record wins even over a malformed `hasPassword`')
    // §10.8 — the name-only linked-join disclosure and the seam.
    expect(specRaw).toContain('the NAME-ONLY linked join states its branch')
    expect(specRaw).toContain('memory-only `linkedPublicJoin` session seam')
    expect(specRaw).toContain('POPULATION-INDEPENDENT')
    expect(specRaw).toContain('a sealed `&s=1` link never arms it')
  })

  it('carries the Room-mode convergence section in security.md', () => {
    // The section exists under its title.
    expect(securityRaw).toContain('## Room-mode convergence (issue #386)')
    // The root-cause narrative: the pre-#151 window, the fail-open receive,
    // and the deliberate stale-shell fact.
    expect(securityRaw).toContain('deployed October 3, 2026 and replaced December 10, 2026')
    expect(securityRaw).toContain('derived from the NAME ONLY')
    expect(securityRaw).toContain('NO plaintext discard')
    expect(securityRaw).toContain('ships no `skipWaiting`')
    // The residual limitation and the stale-shell guidance.
    expect(securityRaw).toContain('cannot be distinguished from an old public peer')
    expect(securityRaw).toContain('reload the page (the toast\'s Reload, or a manual refresh) BEFORE re-entering any room password')
    expect(securityRaw).toContain('never swaps it under a live session by design')
  })
})
