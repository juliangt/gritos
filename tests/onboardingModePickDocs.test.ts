import { describe, expect, it } from 'vitest'
import qaChecklistRaw from '../docs/qa-checklist.md?raw'
import securityRaw from '../docs/security.md?raw'
import specRaw from '../docs/spec.md?raw'

/**
 * Release guard for issue #396 (the onboarding mode pick + the same-name
 * twins) — task 4's docs half, pinned against the exact bytes on disk (the
 * roomModeDocs recipe: vite's `?raw` transform, no `node:fs`). The pins
 * match on STABLE phrases this issue's own prose introduced — never on full
 * sentences of neighboring sections — so re-wording a neighbor cannot break
 * them, while dropping any of the documented facts does:
 *
 *  1. spec §10.2 carries the corrected default-draft rule: the choice is the
 *     pickers (mode + password), never the name; the pre-fix discard named;
 *     the keyed join on the default draft with its distinct derivation; the
 *     empty-secret refusal on the default draft; the fully-untouched
 *     day-one carve-out;
 *  2. spec §10.1 pins the enlarged badge (glyph + semibold word, never an
 *     eye-off for sealed) and the persistent one-line mode legend (a status
 *     line, no dismissal, the badge's precedence, the per-mode honest
 *     meanings);
 *  3. spec §10.8 pins the same-name coexistence hint (the memory-only
 *     `sameNamePublicTwin` seam, the explicit user-initiated leave, the
 *     no-arm of public joins);
 *  4. security.md carries the "The prefilled-default mode discard
 *     (issue #396)" incident section: the affected population, the
 *     public-plaintext honesty (no keyed domain ever existed), the
 *     amplifying path, the what-shipped facts and the stated residual;
 *  5. qa-checklist.md ships the manual QA-396-1..6 matrix.
 */
describe('onboarding mode pick documentation (issue #396, task 4)', () => {
  it('documents the corrected default-draft rule in §10.2', () => {
    // The rule itself: the choice keys on the pickers, never on the name.
    expect(specRaw).toContain('the choice is the PICKERS — the mode pick and the password — never the name')
    expect(specRaw).toContain('the enter guard\'s room-choice branch runs when the mode pick is secret OR a password is typed')
    // The pre-fix discard, named honestly in the section's own prose.
    expect(specRaw).toContain('a Private/Sealed pick or a typed password on the prefilled default is no longer silently discarded')
    expect(specRaw).toContain('landed the user in the PUBLIC `#lobby` swarm while they believed themselves keyed')
    // The keyed join on the default draft: same visible name, different swarm.
    expect(specRaw).toContain('joins the keyed swarm under the normalized default `lobby`')
    expect(specRaw).toContain('a DIFFERENT relay topic from the public branch')
    expect(specRaw).toContain('the empty-secret refusal firing on the default draft too')
    // The carve-out: only the fully untouched section keeps day-one behavior.
    expect(specRaw).toContain('ONLY the fully untouched section — default name AND Public AND empty password')
    expect(specRaw).toContain('the exact `#lobby` auto-join with nothing flipped')
  })

  it('pins the enlarged badge and the persistent mode legend in §10.1', () => {
    // The enlarged badge: glyph-led, semibold word, sealed is not an eye-off.
    expect(specRaw).toContain('Since issue #396 the badge is enlarged')
    expect(specRaw).toContain('sealed is deliberately NOT an eye-off, a sealed room is not hidden')
    // The legend: persistent, always visible, badge-derived, honest meanings.
    expect(specRaw).toContain('a persistent one-line mode legend renders under the header')
    expect(specRaw).toContain('a status line, never a banner — always visible while a room is active, no dismissal')
    expect(specRaw).toContain('the legend and the badge can never disagree')
    // The three per-mode honest meanings, in words.
    expect(specRaw).toContain('anyone who knows or guesses the name can join')
    expect(specRaw).toContain('only people who entered it can read them')
    expect(specRaw).toContain('findable by name, the messages stay sealed under the passphrase')
    // The #386 pins this section must NOT reword (the roomModeDocs guard).
    expect(specRaw).toContain('PERSISTENT room-mode badge')
    expect(specRaw).toContain('`roomModeBadge(room)`')
  })

  it('documents the same-name coexistence hint in §10.8', () => {
    expect(specRaw).toContain('the same-name coexistence hint states the overlap')
    expect(specRaw).toContain('leaves the session in TWO same-named rooms')
    // The seam: memory-only, records the public twin's id, public joins arm nothing.
    expect(specRaw).toContain('memory-only `sameNamePublicTwin` session seam')
    expect(specRaw).toContain('a public join arms nothing')
    // The rendered sentence and the explicit, never-automatic leave.
    expect(specRaw).toContain('You are in two rooms named #<name>')
    expect(specRaw).toContain('the leave is user-initiated, NEVER automatic')
    expect(specRaw).toContain('through the same manager `leaveRoom` the sidebar\'s room ✕ uses')
  })

  it('carries the incident section in security.md', () => {
    // The section exists under its title.
    expect(securityRaw).toContain('## The prefilled-default mode discard (issue #396)')
    // Who is affected: the deployed production site, pre-v1.1.0.
    expect(securityRaw).toContain('the DEPLOYED PRODUCTION site predating v1.1.0')
    // The public-plaintext honesty: no keyed domain ever existed to leak from.
    expect(securityRaw).toContain('No keyed room ever existed')
    expect(securityRaw).toContain('wrote to the public `#lobby` swarm in the clear')
    expect(securityRaw).toContain('no keyed domain ever existed to leak from')
    // The amplifying path: the + popover keyed join over the auto-joined lobby.
    expect(securityRaw).toContain('holding TWO same-named rooms at once')
    // What shipped, in one heading line and its three bullets.
    expect(securityRaw).toContain(
      'the corrected picker-keyed rule, the coexistence hint with an explicit leave, and the enlarged badge + persistent legend',
    )
    expect(securityRaw).toContain('a distinct derived room id from the public branch')
    expect(securityRaw).toContain('the leave is user-initiated, never automatic')
    // The residual: no retroactive fix, and the user-side guidance.
    expect(securityRaw).toContain('NO retroactive fix for already-sent public messages')
    expect(securityRaw).toContain('treat every pre-fix "private lobby" message as public')
  })

  it('ships the manual QA matrix (QA-396-1..6) in docs/qa-checklist.md', () => {
    expect(qaChecklistRaw).toContain('## Onboarding mode pick and mode legend (issue #396)')
    expect(qaChecklistRaw.match(/QA-396-\d+/g) ?? []).toHaveLength(6)
    for (let n = 1; n <= 6; n += 1) {
      expect(qaChecklistRaw).toContain(`QA-396-${n}`)
    }
    // The facts the matrix exists to prove, in words.
    expect(qaChecklistRaw).toContain('opens a DIFFERENT swarm')
    expect(qaChecklistRaw).toContain('distinct derived room id')
    expect(qaChecklistRaw).toContain('The day-one behavior is intact')
    expect(qaChecklistRaw).toContain('refused inline with the join popover\'s empty-password error')
    expect(qaChecklistRaw).toContain('exits ONLY the public room')
    expect(qaChecklistRaw).toContain('dismisses without leaving either room')
    expect(qaChecklistRaw).toContain('arms nothing')
    expect(qaChecklistRaw).toContain('visible in every mode on BOTH viewports')
  })
})
