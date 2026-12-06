import { describe, expect, it } from 'vitest'
import spec from '../docs/spec.md?raw'
import security from '../docs/security.md?raw'
import { en } from '../src/i18n/en'
import { es } from '../src/i18n/es'

/**
 * Drift guard for issue #154 (the transport identity: its lifetime was
 * misdocumented and the panic wipe did not cover the persisted record). The
 * runtime fix lives in roomManager/panic with its own behavioral suites
 * (roomManager.test.ts pins `identity: 'none'`; panic.test.ts pins the
 * awaited clears, the deadline path and the empty
 * `trystero_identity_v1`); this suite keeps the WRITTEN claims from
 * regressing:
 *
 *  1. the peerId lifetime is stated as ONE per page load, shared by every
 *     room and the signal swarm (the old "one per room or swarm join" /
 *     "per transport" phrasing stays dead),
 *  2. what leaves the browser is stated precisely (only the private key
 *     material never does; the public key and userId ride the signed
 *     handshake),
 *  3. the identity-mode decision (`identity: 'none'`, with the named
 *     condition that would bring `'local'` back) is recorded in spec §12.6,
 *  4. the panic wipe covers `trystero_identity_v1` and awaits the IndexedDB
 *     clears under a hard deadline before reloading (RF-08, §8.2),
 *  5. the TOFU pin keying is recorded as an accepted limitation,
 *  6. the i18n dictionaries (both locales) carry the reset control's copy.
 *
 * The documents are read through vite's `?raw` transform (no `node:fs` —
 * the project deliberately ships no Node types), so the assertions run
 * against the exact bytes on disk.
 */
describe('transport identity documentation (issue #154)', () => {
  it('docs/security.md states the one-peerId-per-page-load lifetime', () => {
    expect(security).toContain('## Transport identity (issues #142, #154)')
    expect(security).toContain('one per page load, shared by every room and the signal swarm')
    // The superseded phrasing must not come back anywhere in the document.
    expect(security).not.toContain('per room or swarm join')
    expect(security).not.toContain('PER TRANSPORT')
  })

  it('docs/security.md scopes the "never leaves the browser" claim to private key material', () => {
    expect(security).toContain(
      'public key of the endpoint identity and the `userId` are sent to every peer',
    )
    expect(security).toContain('true only of the private key material')
  })

  it('docs/security.md records the TOFU pin keying as an accepted limitation', () => {
    expect(security).toContain('accepted keying limitation')
    expect(security).toContain('Cross-reload rotation is silent')
    // The rotation alert's coverage must stay scoped to one page load.
    expect(security).toContain('can only fire within one page load')
    // The stranger-entry growth stays disclosed.
    expect(security).toContain('The map grows with strangers')
  })

  it('spec.md records the identity-mode decision in §12.6 with the revert condition', () => {
    expect(spec).toContain('### 12.6 Design note: the transport identity')
    expect(spec).toContain("Decision (issue #154): gritos now configures `identity: 'none'`")
    expect(spec).toContain("What would bring `identity: 'local'` back")
    // The spec's own glossary carries the corrected lifetime too.
    expect(spec).toContain('ONE per page load, shared by every room and the signal swarm')
  })

  it('spec.md documents the transport identity store and the awaited wipe (RF-08, §8.2)', () => {
    expect(spec).toContain('`trystero_identity_v1`')
    expect(spec).toContain('short hard deadline')
    expect(spec).toContain('Reset transport identity')
  })

  it('both locales carry the reset control copy', () => {
    for (const dictionary of [en, es] as const) {
      expect(dictionary['settings.transportIdentityNote']).toBeTruthy()
      expect(dictionary['settings.transportIdentityAction']).toBeTruthy()
      expect(dictionary['settings.transportIdentityDialogBody']).toBeTruthy()
      expect(dictionary['settings.transportIdentityConfirm']).toBeTruthy()
    }
    // English copy names the consequence the issue called for: a new
    // transport identity means peers see a new peer.
    expect(en['settings.transportIdentityDialogBody']).toContain('see you as a new peer')
  })
})
