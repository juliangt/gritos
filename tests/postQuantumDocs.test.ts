import { describe, expect, it } from 'vitest'
import securityPolicy from '../SECURITY.md?raw'
import spec from '../docs/spec.md?raw'
import security from '../docs/security.md?raw'
import limitations from '../docs/limitations.md?raw'

/**
 * Drift guard for issue #136 (the post-quantum gap documented where users and
 * reporters look for accepted risks). The SECURITY.md harvest-now bullet had
 * already lagged one migration — it still described the v1 static-static
 * derivation and promised the #25 fix after v2 shipped — so these assertions
 * keep the three surfaces from drifting apart again:
 *
 *  1. `SECURITY.md`'s _Harvest now, decrypt later_ bullet names the quantum
 *     adversary and tracks the mitigation at issue #137 (the stale v1
 *     wording and the obsolete "planned fix (issue #25)" pointer stay dead),
 *  2. `docs/spec.md` carries the §9.6 posture inventory and every
 *     "stops being decryptable" claim is qualified as classical-only,
 *  3. `docs/security.md`'s transport paragraph carries the same
 *     qualification and points at spec §9.6,
 *  4. `docs/limitations.md` records the gap as an accepted limitation.
 *
 * All four files are read through vite's `?raw` transform (no `node:fs` —
 * the project deliberately ships no Node types), so the assertions run
 * against the exact bytes on disk.
 */
describe('post-quantum posture documentation (issue #136)', () => {
  it('SECURITY.md describes the quantum gap and tracks the mitigation at issue #137', () => {
    const bullet = securityPolicy.match(/^- _Harvest now, decrypt later_[^\n]*/m)?.[0] ?? ''
    expect(bullet, 'the harvest-now bullet must exist under "Out of scope"').not.toBe('')
    // What v2 fixed (the classical half) and what remains (the quantum one):
    expect(bullet).toContain('issue #93')
    expect(bullet).toContain('quantum')
    expect(bullet).toContain('issue #137')
    // The bullet must not lag behind again: the stale v1 wording and the
    // obsolete "fix is planned (issue #25)" pointer both predate the v2
    // migration and were exactly the drift this guard exists for.
    expect(bullet).not.toContain('static-static')
    expect(bullet).not.toContain('issue #25')
  })

  it('spec.md carries the §9.6 posture inventory with the mitigation pointer', () => {
    expect(spec).toContain('### 9.6 Post-quantum posture')
    // Issue #138: the agreement is three ECDH terms now — every one of them
    // broken by Shor from a recording alone.
    expect(spec).toContain(
      'session-ephemeral ECDH P-256 plus the two identity×ephemeral terms → HKDF-SHA-256',
    )
    expect(spec).toContain('broken by Shor')
    expect(spec).toContain('issue #137')
  })

  it('§9.5 lists the quantum adversary under "Not covered"', () => {
    const notCovered = spec.slice(
      spec.indexOf('**Not covered (documented, accepted)**'),
      spec.indexOf('## 10. UX/UI'),
    )
    expect(notCovered).not.toBe('')
    expect(notCovered).toContain('cryptographically relevant quantum computer')
    expect(notCovered).toContain('issue #137')
  })

  it('every "stops being decryptable" claim in spec.md is qualified as classical-only', () => {
    // The unqualified sentence is exactly what over-promised: a future edit
    // reintroducing it (in §9.2, §9.5, §12.1 or §9.6) fails here unless it
    // carries the classical-adversary qualifier on the same line.
    const lines = spec.split('\n').filter((line) => line.includes('stops being decryptable'))
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) {
      expect(line.toLowerCase(), `unqualified claim: ${line.trim()}`).toContain('classical')
    }
  })

  it('docs/security.md qualifies the transport claim and points at spec §9.6', () => {
    expect(security).toContain(
      'stops being decryptable once it ends, even against a later compromise of both long-lived identity keys — a claim about classical adversaries only',
    )
    expect(security).toContain('spec §9.6')
    expect(security).toContain('issue #137')
  })

  it('limitations.md records the gap as entry 10', () => {
    expect(limitations).toContain('10. **DMs are not post-quantum (issues #136, #137):**')
    expect(limitations).toContain('_harvest now, decrypt later_')
    expect(limitations).toContain('spec §9.6')
  })
})
