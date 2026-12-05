import { describe, expect, it } from 'vitest'
import readme from '../README.md?raw'
import security from '../docs/security.md?raw'
import limitations from '../docs/limitations.md?raw'
import features from '../docs/features.md?raw'
import qaChecklist from '../docs/qa-checklist.md?raw'

/**
 * Drift guard for issue #142 (the persistent transport identity Trystero
 * 0.27 keeps in IndexedDB, and the on-demand cleanup shipped with it). Task
 * A's migration had already surfaced the keypair in docs/security.md — as a
 * brief note promising "a dedicated in-app reset control arrives in a
 * follow-up PR" — so these assertions keep the disclosure complete and the
 * five surfaces from drifting apart:
 *
 *  1. `docs/security.md`'s "Persistent transport identity" section is the
 *     full reference: what is stored (ECDSA P-256 signing keypair, IndexedDB,
 *     keyed by the app id, no profile data), why it exists (unforgeable
 *     stable `userId` per the signed-handshake model), what it does NOT
 *     protect against (not anonymity; compromised-origin residual risk), and
 *     EVERY in-app/environment removal path — a future edit that drops any
 *     of the four fails here,
 *  2. the stale Task-A promise ("a dedicated in-app reset control arrives in
 *     a follow-up PR") stays dead — the control has shipped,
 *  3. `README.md` keeps the honest "persist (almost) nothing" nuance with
 *     the anchor link to the security model,
 *  4. `docs/limitations.md` records the continuity-vs-anonymity trade-off,
 *  5. `docs/features.md` names the forget control and the extended
 *     regeneration, and
 *  6. `docs/qa-checklist.md` carries the manual matrix (QA-142-1..7) for the
 *     new/extended privacy controls.
 *
 * All files are read through vite's `?raw` transform (no `node:fs` — the
 * project deliberately ships no Node types), so the assertions run against
 * the exact bytes on disk.
 */

/** The section under guard, sliced from its heading to the next `## `. */
function securitySection(): string {
  const start = security.indexOf('## Persistent transport identity (issue #142)')
  expect(start, 'the persistent-transport-identity section must exist').toBeGreaterThanOrEqual(0)
  const next = security.indexOf('\n## ', start + 1)
  return security.slice(start, next === -1 ? undefined : next)
}

describe('persistent transport identity documentation (issue #142)', () => {
  it('docs/security.md documents what is stored and that it holds no profile data', () => {
    const section = securitySection()
    expect(section).toContain('ECDSA P-256')
    expect(section).toContain('IndexedDB')
    expect(section).toContain('trystero_identity_v1')
    expect(section).toContain('keyed by the normalized app id')
    expect(section).toContain('no profile data')
    // The keyed record's contents, spelled out (private key, public JWK,
    // derived userId) — and what is NOT in it.
    expect(section).toContain('non-extractable `CryptoKey`')
    expect(section).toContain('no nickname, no messages, no contact list, no room names')
  })

  it('docs/security.md explains why the keypair exists and what it does not protect against', () => {
    const section = securitySection()
    // The signed-handshake rationale: an unforgeable stable userId, so a
    // reload is not mistaken for an impostor.
    expect(section).toContain('unforgeable')
    expect(section).toContain('signed-handshake')
    // The honest limits: not anonymity, and the compromised-origin residual.
    expect(section).toContain('it is not anonymity')
    expect(section).toContain('malicious extension')
  })

  it('docs/security.md documents every removal path', () => {
    const section = securitySection()
    // 1. the dedicated forget control,
    expect(section).toContain('Forget device transport identity')
    expect(section).toContain('clearUserIdentity(appId)')
    // 2. the extended regeneration (fully new on the wire),
    expect(section).toContain('**"Regenerate identity"**')
    // 3. the panic wipe, erasing BEFORE the reload and never blocking it,
    expect(section).toContain('The panic button')
    expect(section).toContain('before** reloading')
    expect(section).toContain('never blocks the wipe')
    // 4. the environment-level path.
    expect(section).toContain('site-data clearing')
    expect(section).toContain('cookies and site data')
  })

  it('the stale Task-A promise of a follow-up control stays dead', () => {
    // The control has shipped: the section must not promise it anymore (the
    // exact drift class this guard exists for).
    expect(security).not.toContain('follow-up PR')
  })

  it('README.md keeps the persistence nuance and links the security model', () => {
    expect(readme).toContain('device signing keypair')
    expect(readme).toContain('Forget device transport identity')
    expect(readme).toContain('docs/security.md#persistent-transport-identity-issue-142')
    // The header claims stay scoped to messages (which are RAM-only), so
    // "almost" remains the honest quantifier for the on-disk footprint.
    expect(readme).toContain('Persist (almost) nothing')
  })

  it('limitations.md records the continuity trade-off as entry 11', () => {
    expect(limitations).toContain('11. **The device keeps a persistent transport identity (issue #142):**')
    expect(limitations).toContain('deliberate continuity, not anonymity')
    expect(limitations).toContain('Forget device transport identity')
  })

  it('features.md names the forget control and the extended regeneration', () => {
    expect(features).toContain('"Forget device transport identity"')
    expect(features).toContain('fully new on the wire')
  })

  it('qa-checklist.md carries the manual matrix for the new/extended controls', () => {
    // QA-142-1..7, one contiguous matrix: render, cancel, forget, failure
    // surfacing, regenerate, panic and the browser site-data path.
    for (let row = 1; row <= 7; row += 1) {
      expect(qaChecklist).toContain(`QA-142-${row}`)
    }
  })
})
