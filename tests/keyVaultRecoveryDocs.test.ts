import { describe, expect, it } from 'vitest'
import spec from '../docs/spec.md?raw'
import security from '../docs/security.md?raw'
import { en } from '../src/i18n/en'
import { es } from '../src/i18n/es'

/**
 * Drift guard for issue #155 (the key vault failed open permanently: one
 * transient IndexedDB error wrote the private identity key as a v0
 * passthrough envelope — plaintext in `localStorage` — and nothing ever
 * re-wrapped it or told the user). The runtime fix lives in
 * `src/lib/crypto/keyVault.ts` (the observable `isPassthroughEnvelope`
 * shape), `src/lib/crypto/identity.ts` (the auto re-wrap on restore and on
 * any rewrite, plus the `identityKeyStoredPlaintext` indicator source) and
 * `src/components/settings/PrivacyTab.tsx` (the visible notice), with
 * behavioral suites of their own (`identityPersistence.test.ts`,
 * `keyVault.test.ts`, `settingsModal.test.tsx`); this suite keeps the
 * WRITTEN claims from regressing:
 *
 *  1. spec §8.2 states the fallback's trigger (ANY vault error at write
 *     time, not only missing IndexedDB), its recovery (auto re-wrap on the
 *     next write/restore with a usable vault) and the Privacy-tab notice,
 *  2. spec §9.1 states the same trigger and the automatic recovery,
 *  3. docs/security.md carries the dedicated at-rest section describing
 *     fallback, trigger, recovery and the envelope-derived indicator,
 *  4. the i18n dictionaries (both locales) carry the degraded-storage
 *     notice, with the English copy naming the condition plainly.
 *
 * The documents are read through vite's `?raw` transform (no `node:fs` —
 * the project deliberately ships no Node types), so the assertions run
 * against the exact bytes on disk.
 */
describe('key vault recovery documentation (issue #155)', () => {
  it('spec.md §8.2 states the trigger, the recovery and the Privacy-tab notice', () => {
    // The trigger is ANY vault error at write time — not only "without
    // IndexedDB".
    expect(spec).toContain('Where the vault errors AT WRITE TIME')
    expect(spec).toContain('an encryption failure with a live key')
    // The recovery: never permanent, re-wrapped on the next write/restore.
    expect(spec).toContain('Since issue #155 that fallback is never permanent')
    expect(spec).toContain('the session restore re-wraps it at every app start')
    expect(spec).toContain('such as a nickname change re-wraps it in the same stroke')
    // The indicator is visible while the plaintext record applies.
    expect(spec).toContain(
      'Settings → Privacy shows a visible notice that the private key is stored unencrypted',
    )
    expect(spec).toContain('survives reloads and disappears exactly when the record is wrapped')
  })

  it('spec.md §9.1 states the same trigger and the automatic re-wrap', () => {
    expect(spec).toContain('or on any other vault error at write time (issue #155)')
    expect(spec).toContain('it is re-wrapped automatically at the first restore with a usable vault')
    expect(spec).toContain('with the Privacy tab saying so while the plaintext fallback is in effect')
  })

  it('docs/security.md carries the dedicated at-rest section (fallback, recovery, indicator)', () => {
    expect(security).toContain('## The identity key at rest (issues #24, #155)')
    // The fallback and its deliberately broad trigger.
    expect(security).toContain('the write degrades to the v0 passthrough envelope')
    expect(security).toContain('Any vault error counts')
    // The recovery: the pre-fix permanent-plaintext behavior is named dead.
    expect(security).toContain('The recovery (issue #155): the fallback is never permanent')
    expect(security).toContain('re-wrapped to `{v:1, iv, ct}` on the next write with a usable vault')
    expect(security).toContain('the record simply stays v0, to be retried the next time')
    // The indicator tracks the stored envelope, not a session flag.
    expect(security).toContain('derived from the persisted envelope itself (a v0 shape means degraded)')
    // The transport section points here instead of describing only the missing-IDB case.
    expect(security).toContain('on any vault error at write time the app degrades to the old plaintext-at-rest behavior')
  })

  it('both locales carry the degraded-storage notice copy', () => {
    for (const dictionary of [en, es] as const) {
      expect(dictionary['settings.identityPlaintextNotice']).toBeTruthy()
    }
    // The English copy names the condition the issue called out: the key
    // sits unencrypted right now, and the recovery is automatic.
    expect(en['settings.identityPlaintextNotice']).toContain('stored UNENCRYPTED')
    expect(en['settings.identityPlaintextNotice']).toContain('encrypt it again automatically')
    // The Spanish copy states the same two facts.
    expect(es['settings.identityPlaintextNotice']).toContain('SIN CIFRAR')
    expect(es['settings.identityPlaintextNotice']).toContain('la cifrará de nuevo automáticamente')
  })
})
