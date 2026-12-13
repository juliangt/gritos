import { describe, expect, it } from 'vitest'
import securityRaw from '../docs/security.md?raw'
import featuresRaw from '../docs/features.md?raw'
import qaChecklistRaw from '../docs/qa-checklist.md?raw'
import specRaw from '../docs/spec.md?raw'

/**
 * Release guard for issue #392 (verify a peer's fingerprint by scanning
 * their QR in person) — task 4's docs half, pinned against the exact bytes
 * on disk (the roomModeDocs/transportIdentityDocs recipe: vite's `?raw`
 * transform, no `node:fs`). The pins match on STABLE phrases this issue's
 * own prose introduced — never on full sentences of neighboring sections —
 * so re-wording a neighbor cannot break them, while dropping any of the
 * documented facts does:
 *
 *  1. security.md carries the "Out-of-band verification: the QR ritual
 *     (issue #392)" section after the TOFU pins limitation: what TOFU
 *     cannot see (the MITM at first contact), what the ritual proves (the
 *     in-person match of the pinned fingerprint), the match/mismatch
 *     semantics (a mismatch never writes), the local-decoding privacy fact,
 *     the lifecycle/release honesty and the session-scope caveat;
 *  2. features.md's Direct-messages block carries the QR ritual bullet: the
 *     two panes, the generic-camera-app-readable QR, the ✓ semantics (the
 *     modal reports, the header's seam marks) and the honest states;
 *  3. the QA matrix carries the QA-392 rows for every behavior the issue's
 *     acceptance criteria name, including the jsqr lazy-load row;
 *  4. spec §9.5's nickname-impersonation bullet carries the short
 *     camera-assisted-form note (the one spec touch this docs-only task
 *     makes — no §12 design note exists because the feature adds no wire,
 *     storage or protocol surface; security.md is the contract).
 *
 * The trust copy the docs quote verbatim ("The camera runs locally…", the
 * mismatch guidance) is frozen in all three dictionaries by
 * tests/qrVerifyModal.test.tsx (task 2) — not re-pinned here.
 */
describe('QR verification ritual documentation (issue #392, task 4)', () => {
  it('security.md carries the ritual section with the MITM-at-first-contact fact', () => {
    // The section exists under its title, placed after the TOFU pins
    // limitation (the issue's named contract).
    expect(securityRaw).toContain('### Out-of-band verification: the QR ritual (issue #392)')
    // What TOFU cannot see: the first contact itself.
    expect(securityRaw).toContain('What TOFU cannot see is the first contact itself')
    expect(securityRaw).toContain('No in-session machinery can detect it')
    // What the ritual proves: the in-person match — the Signal-mold check.
    expect(securityRaw).toContain('the MITM-at-first-contact check TOFU alone cannot do')
    expect(securityRaw).toContain('the Signal safety-number ritual, in QR form')
    // The ritual's payload: my contact QR, readable by any camera app.
    expect(securityRaw).toContain('`#contact=<my canonical fingerprint>`')
    expect(securityRaw).toContain('scannable by this app AND by any generic camera app')
    expect(securityRaw).toContain('the camera starts ONLY on the explicit "Start camera" gesture')
  })

  it('security.md pins the local-decoding privacy fact and the match semantics', () => {
    // Frames never leave the device, stated as a privacy fact.
    expect(securityRaw).toContain('**The decoding is local, stated as a privacy fact.**')
    expect(securityRaw).toContain('Frames are decoded on the device and never sent anywhere')
    expect(securityRaw).toContain(
      'The camera runs locally — frames are decoded on this device and never sent.',
    )
    // The match is per-side and local: the header's seam marks, nothing sent.
    expect(securityRaw).toContain('**What a match proves, and what it writes.**')
    expect(securityRaw).toContain('lights the existing ✓ (`setTofuVerified` on the same `gritos:tofu` record')
    expect(securityRaw).toContain('no sixth storage key, no wire message, no protocol change')
    // A foreign QR is a calm notice that verifies nothing.
    expect(securityRaw).toContain('verifies nothing, writes nothing, and never interrupts the scan')
  })

  it('security.md pins the mismatch-writes-nothing semantics and the entry gating', () => {
    expect(securityRaw).toContain('**A mismatch writes nothing.**')
    expect(securityRaw).toContain('the pin is not overwritten, the verified mark is not set, nothing is sent')
    expect(securityRaw).toContain('This can be a different identity — or an interception attempt. Nothing was changed.')
    // The entry is withheld exactly like the mark-verified control.
    expect(securityRaw).toContain('withheld while a `keyChanged` rotation stands')
    expect(securityRaw).toContain('when the channel carries no pinned fingerprint to compare against')
  })

  it('security.md restates the session-scope caveat honestly and the lifecycle', () => {
    expect(securityRaw).toContain('**The session-scope caveat, restated honestly.**')
    expect(securityRaw).toContain('The ritual strengthens the IN-SESSION guarantee')
    expect(securityRaw).toContain('It does NOT change the pin-persistence story')
    expect(securityRaw).toContain('the verified mark does not survive a reload by itself')
    expect(securityRaw).toContain('Cross-device pin persistence is the separate identity-portability discussion')
    // Lifecycle: every close releases the tracks; failures are honest states.
    expect(securityRaw).toContain('stops every camera track')
    expect(securityRaw).toContain('reopening always lands on the gesture state, never a live camera')
    expect(securityRaw).toContain('never a silent failure and never a browser alert')
    // The lazy chunk stays out of the initial bundle (the task-2 build pin).
    expect(securityRaw).toContain('deliberately never rides the initial bundle')
  })

  it('features.md carries the QR ritual bullet with both panes and the QR payload', () => {
    expect(featuresRaw).toContain('**The QR verification ritual (issue #392)**')
    // The two panes, by their shipped headings.
    expect(featuresRaw).toContain('**"This is you"** renders MY contact QR')
    expect(featuresRaw).toContain('**"Scan your contact"** starts the camera ONLY on the explicit "Start camera" gesture')
    // The payload is a public value, readable by generic camera apps.
    expect(featuresRaw).toContain('`#contact=<canonical fingerprint>` link, only a public value')
    expect(featuresRaw).toContain('scannable by this app AND by any generic camera app')
    expect(featuresRaw).toContain('the spaced 8×4 fingerprint as the analog fallback')
    // Local decode: BarcodeDetector + the lazy jsqr fallback.
    expect(featuresRaw).toContain('a lazily imported `jsqr` fallback elsewhere (the ~250 KB decoder never rides the initial bundle)')
    expect(featuresRaw).toContain('frames never leave the device')
  })

  it('features.md pins the ✓ semantics, the honest states and the caveat', () => {
    // The gating rides the mark-verified gate's exact conditions.
    expect(featuresRaw).toContain('hidden while a key-changed warning stands, once the pin is already verified')
    // The modal reports, the header marks: the ✓ semantics.
    expect(featuresRaw).toContain('lights the existing ✓ through the header\'s mark seam (`setTofuVerified` on the same `gritos:tofu` record')
    expect(featuresRaw).toContain('no new persistence, no wire message; marking is per-side')
    // Mismatch and foreign QR.
    expect(featuresRaw).toContain('a mismatch renders both fingerprints (Scanned/Pinned) with the key-changed guidance')
    expect(featuresRaw).toContain('writes NOTHING')
    expect(featuresRaw).toContain('a foreign QR (any non-gritos code) is a calm notice while the camera keeps running')
    // Honest states and the release-on-close promise.
    expect(featuresRaw).toContain('camera denied (with the site-settings recovery path and the gesture back for a retry)')
    expect(featuresRaw).toContain('every close (✕/Esc/backdrop) releases the camera tracks')
    // The caveat rides with the feature, not buried.
    expect(featuresRaw).toContain('the ritual strengthens the IN-SESSION guarantee — a real MITM check at contact time')
    expect(featuresRaw).toContain('the TOFU pin stays session-scoped')
  })

  it('the QA matrix carries the ten QA-392 rows', () => {
    expect(qaChecklistRaw).toContain('## QR fingerprint verification (issue #392)')
    for (let i = 1; i <= 10; i++) {
      expect(qaChecklistRaw).toContain(`| QA-392-${i} |`)
    }
    // The honesty-critical rows the task names, as stable fragments.
    expect(qaChecklistRaw).toContain('the camera is NOT live')
    expect(qaChecklistRaw).toContain('No `getUserMedia` before the tap')
    expect(qaChecklistRaw).toContain('`verified: true` on B\'s pin for A')
    expect(qaChecklistRaw).toContain('marking is per-side, no wire message')
    expect(qaChecklistRaw).toContain('`gritos:tofu` is byte-identical')
    expect(qaChecklistRaw).toContain('This QR is not a gritos contact code')
    expect(qaChecklistRaw).toContain('never a silent failure or a browser alert')
    expect(qaChecklistRaw).toContain('the browser\'s capture indicator turns off')
    expect(qaChecklistRaw).toContain('the "Verify by QR" entry is ABSENT')
    expect(qaChecklistRaw).toContain('no jsqr markers')
    expect(qaChecklistRaw).toContain('Still exactly the five `gritos:*` keys')
  })

  it('spec §9.5 carries the short camera-assisted-form note (the only spec touch)', () => {
    // The note rides the nickname-impersonation bullet — the MITM-at-
    // first-contact prose — not a new §12 design note: no wire, storage or
    // protocol surface exists, and security.md is the issue's contract.
    expect(specRaw).toContain('Since issue #392 the comparison has a camera-assisted form')
    expect(specRaw).toContain('`#contact=<canonical fingerprint>`, scannable by this app and by generic camera apps')
    expect(specRaw).toContain('frames never leave the device')
    expect(specRaw).toContain('marks the SAME TOFU pin verified (8.2')
    expect(specRaw).toContain('a mismatch shows the key-changed guidance and writes nothing')
    expect(specRaw).toContain('the in-person MITM-at-first-contact check TOFU cannot perform by itself')
    // The caveat travels with the spec note too.
    expect(specRaw).toContain('the session-scope keying of the pins (8.2) stands unchanged')
    expect(specRaw).toContain('the mark does not survive a reload by itself')
  })
})
