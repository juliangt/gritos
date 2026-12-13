import { describe, expect, it } from 'vitest'
import featuresRaw from '../docs/features.md?raw'
import limitationsRaw from '../docs/limitations.md?raw'
import qaChecklistRaw from '../docs/qa-checklist.md?raw'
import securityRaw from '../docs/security.md?raw'
import { en } from '../src/i18n/en'

/**
 * Release guard for issue #405 (the DM acceptance gate + the per-message
 * sealed badges) — task 5's docs half, pinned against the exact bytes on
 * disk (the transcriptDocs recipe: vite's `?raw` transform, no `node:fs` —
 * the project deliberately ships no Node types). The pins match on STABLE
 * phrases this issue's own prose introduced — never on full sentences of
 * neighboring sections — so re-wording a neighbor cannot break them, while
 * dropping any of the documented facts does:
 *
 *  1. security.md's "The DM acceptance gate (issue #405)" section (placed
 *     beside the DM/TOFU prose): the setting's shape and strict-enum
 *     posture, the receiver gate's silent whole-drop before channel
 *     materialization, the contact definition (open channel / TOFU ✓ /
 *     knock-accepted), the identity discipline (transport peerId +
 *     keys-derived fingerprint, never the envelope nick), the silent-drop
 *     rationale, the caps bit's posture (a local preference announced, not
 *     a wire capability negotiation), the sealed badge's custody and the
 *     four-point what-it-does-NOT-prove ledger;
 *  2. features.md's Direct messages block: the gate bullet (the setting,
 *     the gate behavior, the composer notice) and the sealed-badges bullet
 *     (both tooltips' semantics + what an UNMARKED public row honestly
 *     means), plus the Privacy controls mention;
 *  3. limitations.md's entry 16 — the session-scoped contact set (the gate
 *     resets on reload; first messages re-block until channels are
 *     re-established);
 *  4. the QA matrix's QA-405-1..12 rows for every behavior the issue names.
 *
 * The shipped copy the docs quote verbatim is pinned in lockstep (the
 * transcriptDocs mold): the composer notice, the DM badge label and the two
 * room-header badge tooltips are dictionary values — re-wording either side
 * (the doc or the string) breaks the pair loudly instead of leaving the
 * docs quoting copy that no longer ships.
 */
describe('DM acceptance gate documentation (issue #405, task 5)', () => {
  it('security.md carries the DM acceptance gate section beside the DM/TOFU prose', () => {
    expect(securityRaw).toContain('## The DM acceptance gate (issue #405)')
    // The section sits between the QR ritual (the TOFU prose) and the
    // identity-at-rest section — near the DM material it filters.
    const section = securityRaw.split('## The DM acceptance gate (issue #405)')[1] ?? ''
    expect(section).toContain('## The identity key at rest (issues #24, #155)')
    // The setting: shape, storage, validation, default.
    expect(section).toContain("`dmPolicy: 'everyone' | 'contacts'`")
    expect(section).toContain('the single `gritos:settings` record')
    expect(section).toContain('Validation is a strict enum')
    expect(section).toContain('an unknown value is never promoted to the stricter gate')
    expect(section).toContain('wiped by the panic button with the record')
  })

  it('security.md pins the receiver gate: the silent whole-drop, the contact set, the identity discipline', () => {
    const section = securityRaw.split('## The DM acceptance gate (issue #405)')[1] ?? ''
    // The drop: whole, silent, at the seam, before any materialization.
    expect(section).toContain('dropped whole and silently at the DM receive seam')
    expect(section).toContain("the mute gate's sibling (issue #95)")
    expect(section).toContain('a dropped stranger creates no `dms` entry')
    expect(section).toContain('The gate is room-backed by construction')
    // The contact set, all three clauses.
    expect(section).toContain('replies inside conversations you opened always flow')
    expect(section).toContain('a TOFU-verified ✓ fingerprint this session')
    expect(section).toContain('knock-accepted this session')
    expect(section).toContain('the accept opens the fp-keyed channel on both sides')
    // Consented-by-construction paths stay untouched.
    expect(section).toContain('the signal swarm')
    expect(section).toContain('the accept IS the consent')
    expect(section).toContain('the manual invite wizard (the out-of-band SDP blob exchange IS the consent)')
    // Identity discipline: the spoofable envelope nick is never consulted.
    expect(section).toContain('by its TRANSPORT `peerId`')
    expect(section).toContain('keys-derived identity fingerprint')
    expect(section).toContain("the envelope's `from`/`nick` are never consulted")
    // The silent-drop rationale, stated as a deliberate posture.
    expect(section).toContain('a visible refusal leaks the recipient')
    expect(section).toContain('the mute gate already established the posture')
  })

  it('security.md pins the caps bit posture: a local preference announced, not a capability negotiation', () => {
    const section = securityRaw.split('## The DM acceptance gate (issue #405)')[1] ?? ''
    expect(section).toContain('LOCAL PREFERENCE ANNOUNCED, not a wire capability negotiation')
    expect(section).toContain('an optional `dmGate: true` bit')
    expect(section).toContain('absent meaning legacy or non-gating')
    expect(section).toContain('the bare `{pv, dmPv}` pair stays byte-identical')
    expect(section).toContain('a lie can only make a gate holder look OPEN, never the reverse')
    expect(section).toContain('an old build ignores the unknown field; a new build reads absence as no-gate')
    expect(section).toContain('The signal-swarm `whoami` deliberately carries NO bit')
    // The composer-side block and its reactive dissolve.
    expect(section).toContain('blocks a COLD send to a gate-announcing non-contact')
    expect(section).toContain('the moment any of those exists')
    // The sender read's two deliberate narrowings, and the conservative residue.
    expect(section).toContain('only a message the PEER authored does')
    expect(section).toContain('the TOFU ✓ drops out entirely')
    expect(section).toContain('fail toward NOT sending')
  })

  it('security.md pins the sealed badge custody and the four-point NOT-proves ledger', () => {
    const section = securityRaw.split('## The DM acceptance gate (issue #405)')[1] ?? ''
    // The badge: local-only, per-context vocabulary, exports' treatment.
    expect(section).toContain('`Message.sealed`')
    expect(section).toContain('never a wire marker and never persisted')
    expect(section).toContain('the JSON transcript export carries it verbatim')
    expect(section).toContain('the Markdown export is unchanged')
    expect(section).toContain('a placeholder never claims a seal it could not open')
    // The honest limits, as ledger items.
    expect(section).toContain('**The contact set is session-scoped.**')
    expect(section).toContain('**It is consent-shaped, not crypto-shaped.**')
    expect(section).toContain('All DMs were already E2EE')
    expect(section).toContain('rejected ON PURPOSE')
    expect(section).toContain('**It does not sign or authenticate room chat.**')
    expect(section).toContain('**It blocks COLD contact only.**')
    expect(section).toContain('it never claims the second one cannot be invited by you')
    // The limitation cross-link lands on the entry it names.
    expect(section).toContain('[limitations.md](limitations.md) (entry 16)')
  })

  it('features.md carries the gate bullet: the setting, the behavior, the composer notice', () => {
    expect(featuresRaw).toContain('**The DM acceptance gate (issue #405)**')
    expect(featuresRaw).toContain('**Everyone** (the default, the untouched behavior')
    expect(featuresRaw).toContain('**Only verified & accepted contacts**')
    // The drop and its zero-side-effects guarantee.
    expect(featuresRaw).toContain('dropped whole and silently')
    expect(featuresRaw).toContain('no notification, no unread badge, no sidebar row, no channel created')
    // The contact definition and the honest session scope.
    expect(featuresRaw).toContain('a fingerprint you verified with the ✓ mark this session')
    expect(featuresRaw).toContain('a knock you accepted on the global channel')
    expect(featuresRaw).toContain('after a reload first messages are blocked again until conversations are re-established')
    // The sender side, additive and mixed-build safe; the swarm stays bare.
    expect(featuresRaw).toContain('announces the `dmGate` bit in their room presence caps')
    expect(featuresRaw).toContain('mixed-build safe in both directions')
    expect(featuresRaw).toContain('knock consent is its own gate')
    // The composer notice quoted verbatim, with the reactive dissolve.
    expect(featuresRaw).toContain(
      '"This peer only accepts direct messages from their accepted contacts — open a channel first (their knock consent, a verification, or a room conversation they reply in)."',
    )
    expect(featuresRaw).toContain('the moment a channel actually exists')
    // The ledger pointer.
    expect(featuresRaw).toContain('The what-it-does-not-prove ledger lives in [security.md](security.md)')
  })

  it('features.md carries the sealed-badges bullet: both tooltips, the unmarked public row', () => {
    expect(featuresRaw).toContain('**Per-message sealed badges (issue #405)**')
    // DM rows speak the E2EE fact; room rows reuse the header vocabulary.
    expect(featuresRaw).toContain('badge "End-to-end encrypted"')
    expect(featuresRaw).toContain('reuse the room-header mode badge tooltips verbatim')
    // The two tooltip texts, quoted verbatim (pinned in lockstep below).
    expect(featuresRaw).toContain(
      '"Messages travel encrypted under a password — only people who entered it can read them."',
    )
    expect(featuresRaw).toContain(
      '"The room is findable by name; the messages stay sealed under the password."',
    )
    // Local-only custody and the exports' treatment.
    expect(featuresRaw).toContain('never a wire marker, never persisted')
    expect(featuresRaw).toContain('the JSON transcript export carries the flag verbatim')
    expect(featuresRaw).toContain('the Markdown export is byte-for-byte unchanged')
    // The UNMARKED public row is the honest signal, and placeholders stay clean.
    expect(featuresRaw).toContain('an unmarked row is the honest')
    expect(featuresRaw).toContain('standard connection encryption (DTLS) only')
    expect(featuresRaw).toContain('Failed-decrypt placeholders never carry the badge')
  })

  it('features.md lists the policy among the Privacy controls', () => {
    expect(featuresRaw).toContain(
      'the DM acceptance policy (issue #405: Everyone | Only verified & accepted contacts',
    )
  })

  it('limitations.md entry 16 records the session-scoped contact set', () => {
    expect(limitationsRaw).toContain('16. **The contacts-only DM gate is session-scoped (issue #405):**')
    expect(limitationsRaw).toContain('the gate RESETS on reload')
    expect(limitationsRaw).toContain('first messages are blocked again from everyone until your conversations are re-established')
    expect(limitationsRaw).toContain('the TOFU ✓ verification mark (it lives in `gritos:tofu`)')
    expect(limitationsRaw).toContain('no state records the old contact set and none is kept')
    // The entry points back at the security section that owns the semantics.
    expect(limitationsRaw).toContain("security.md)'s DM acceptance gate section")
  })

  it('the QA matrix carries the twelve QA-405 rows', () => {
    expect(qaChecklistRaw).toContain('## DM acceptance gate and sealed badges (issue #405)')
    for (let i = 1; i <= 12; i += 1) {
      // The table pads the # column to the widest id — match the cell with
      // flexible spacing, not a literal pipe pair.
      expect(qaChecklistRaw).toMatch(new RegExp(`\\| QA-405-${i} +\\|`))
    }
    // The honesty-critical rows the issue names, as stable fragments.
    expect(qaChecklistRaw).toContain('a junk or missing value falls back to **Everyone**')
    expect(qaChecklistRaw).toContain('no `dms` entry for C')
    expect(qaChecklistRaw).toContain('replies inside conversations A opened always flow')
    expect(qaChecklistRaw).toContain('the ✓ mark under any pin key')
    expect(qaChecklistRaw).toContain('The accept opens the fp-keyed channel on both sides')
    expect(qaChecklistRaw).toContain("byte-for-byte today's behavior")
    expect(qaChecklistRaw).toContain('the blob exchange is its own consent')
    expect(qaChecklistRaw).toContain('This peer only accepts direct messages from their accepted contacts')
    expect(qaChecklistRaw).toContain('The old build ignores the unknown `dmGate` caps field without error')
    expect(qaChecklistRaw).toContain('reads the old build\'s bare `{pv, dmPv}` pair as NO gate')
    expect(qaChecklistRaw).toContain('PUBLIC-room rows carry NO badge')
    expect(qaChecklistRaw).toContain('the failed-decrypt placeholder carries NO badge')
    expect(qaChecklistRaw).toContain('`"sealed": true` verbatim')
    expect(qaChecklistRaw).toContain('the Markdown export is byte-for-byte unchanged by the feature')
    expect(qaChecklistRaw).toContain('the DM policy reads **Everyone**')
  })

  it('the shipped copy the docs quote is pinned in lockstep', () => {
    // The frozen strings the features bullet and the QA rows quote verbatim:
    // re-wording either side breaks the pair loudly.
    expect(en['dm.gatedPeer']).toBe(
      'This peer only accepts direct messages from their accepted contacts — open a channel first (their knock consent, a verification, or a room conversation they reply in).',
    )
    expect(en['feed.sealedRowDm']).toBe('End-to-end encrypted')
    expect(en['chat.modeBadgePrivateTitle']).toBe(
      'Messages travel encrypted under a password — only people who entered it can read them.',
    )
    expect(en['chat.modeBadgeSealedTitle']).toBe(
      'The room is findable by name; the messages stay sealed under the password.',
    )
    expect(en['settings.dmPolicyOptionContacts']).toBe('Only verified & accepted contacts')
    expect(en['settings.dmPolicyOptionEveryone']).toBe('Everyone')
    // And the docs quote exactly those values (the direction that can rot).
    expect(featuresRaw).toContain(en['dm.gatedPeer'])
    expect(featuresRaw).toContain(en['feed.sealedRowDm'])
    expect(featuresRaw).toContain(en['chat.modeBadgePrivateTitle'])
    expect(featuresRaw).toContain(en['chat.modeBadgeSealedTitle'])
    expect(featuresRaw).toContain(en['settings.dmPolicyOptionContacts'])
    expect(qaChecklistRaw).toContain(en['chat.modeBadgePrivateTitle'])
    expect(qaChecklistRaw).toContain(en['chat.modeBadgeSealedTitle'])
  })
})
