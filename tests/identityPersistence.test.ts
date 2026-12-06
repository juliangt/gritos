// @vitest-environment jsdom
import './dom-setup'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  IDENTITY_STORAGE_KEY,
  computeFingerprint,
  createSessionIdentity,
  exportIdentityJwks,
  identityKeyStoredPlaintext,
  importIdentityKeypair,
  loadIdentity,
  persistIdentity,
  regenerateIdentity,
  restoreSessionIdentity,
} from '../src/lib/crypto/identity'
import { resetKeyVaultForTests } from '../src/lib/crypto/keyVault'
import { installFakeIndexedDB } from './fakeIndexedDB'

// jsdom + real timers: the suite only needs localStorage and Node's global
// Web Crypto (both available without fake timers). jsdom has no IndexedDB,
// so the key-vault path runs against the in-memory stub — except in the
// explicit degradation test, which stubs `indexedDB` away.

beforeEach(() => {
  localStorage.clear()
  resetKeyVaultForTests()
  installFakeIndexedDB()
})

afterEach(() => {
  resetKeyVaultForTests()
  vi.unstubAllGlobals()
})

describe('identity persistence — M3 JWK storage (§8.2)', () => {
  it('persists the wrapped record and restores the SAME keypair after a reload', async () => {
    // First visit: create + persist exactly like the onboarding entry point.
    const session = await createSessionIdentity('zorro-bravo')
    const { pubJwk, privJwk } = await exportIdentityJwks(session.keypair)
    await persistIdentity({
      nickname: 'zorro-bravo',
      fingerprint: session.identity.fingerprint,
      createdAt: session.identity.createdAt,
      pubJwk,
      privJwk,
    })

    // "Reload": read the persisted record back and re-import the keys.
    const restoredRecord = loadIdentity()
    expect(restoredRecord).not.toBeNull()
    const restored = await restoreSessionIdentity(restoredRecord as NonNullable<typeof restoredRecord>)

    expect(restored.migrated).toBe(false)
    expect(restored.session.identity).toEqual({
      nickname: 'zorro-bravo',
      fingerprint: session.identity.fingerprint,
      createdAt: session.identity.createdAt,
    })
    expect(restored.session.rawPublicKey).toEqual(session.rawPublicKey)

    // Bit-level equality: same ECDH secret from the reloaded private key.
    const bitsBefore = await crypto.subtle.deriveBits(
      { name: 'ECDH', public: session.keypair.publicKey },
      session.keypair.privateKey,
      256,
    )
    const bitsAfter = await crypto.subtle.deriveBits(
      { name: 'ECDH', public: restored.session.keypair.publicKey },
      restored.session.keypair.privateKey,
      256,
    )
    expect(new Uint8Array(bitsAfter)).toEqual(new Uint8Array(bitsBefore))
    expect(await importIdentityKeypair(pubJwk, privJwk)).toBeDefined()
  })

  it('keeps the raw JSON shape of gritos:identity per §8.2 (issue #24 envelope)', async () => {
    const session = await createSessionIdentity('luna-cauta')
    const { pubJwk, privJwk } = await exportIdentityJwks(session.keypair)
    await persistIdentity({
      nickname: 'luna-cauta',
      fingerprint: session.identity.fingerprint,
      createdAt: 1_700_000_000_000,
      pubJwk,
      privJwk,
    })
    const parsed = JSON.parse(localStorage.getItem(IDENTITY_STORAGE_KEY) as string) as Record<
      string,
      unknown
    >
    expect(Object.keys(parsed).sort()).toEqual(
      ['createdAt', 'fingerprint', 'nickname', 'priv', 'pubJwk'].sort(),
    )
    expect(parsed.createdAt).toBe(1_700_000_000_000)
  })

  it('stores NO plaintext private material: the JWK "d" coordinate is absent (issue #24)', async () => {
    const session = await createSessionIdentity('luna-cauta')
    const { pubJwk, privJwk } = await exportIdentityJwks(session.keypair)
    await persistIdentity({
      nickname: 'luna-cauta',
      fingerprint: session.identity.fingerprint,
      createdAt: session.identity.createdAt,
      pubJwk,
      privJwk,
    })

    const raw = localStorage.getItem(IDENTITY_STORAGE_KEY) as string
    // Neither the legacy field name nor any private-coordinate material may
    // be greppable in the stored JSON (the public `pubJwk` stays plaintext
    // on purpose; the private JWK only appears as AES-GCM ciphertext).
    expect(raw).not.toContain('"privJwk"')
    expect(raw).not.toContain('"d"')
    expect(raw).not.toContain(privJwk.d as string)

    // And the record still restores the exact same keypair/fingerprint.
    const restored = await restoreSessionIdentity(loadIdentity() as NonNullable<
      ReturnType<typeof loadIdentity>
    >)
    expect(restored.session.rawPublicKey).toEqual(session.rawPublicKey)
    expect(restored.session.identity.fingerprint).toBe(session.identity.fingerprint)
  })

  it('degrades to a v0 passthrough envelope (and restores from it) where IndexedDB is missing', async () => {
    vi.stubGlobal('indexedDB', undefined)
    resetKeyVaultForTests()

    const session = await createSessionIdentity('luna-cauta')
    const { pubJwk, privJwk } = await exportIdentityJwks(session.keypair)
    await persistIdentity({
      nickname: 'luna-cauta',
      fingerprint: session.identity.fingerprint,
      createdAt: session.identity.createdAt,
      pubJwk,
      privJwk,
    })

    const parsed = JSON.parse(localStorage.getItem(IDENTITY_STORAGE_KEY) as string) as {
      priv?: string
    }
    // Passthrough envelope: storage behaves exactly like pre-#24 builds.
    expect(JSON.parse(parsed.priv as string)).toMatchObject({ v: 0 })

    const restored = await restoreSessionIdentity(loadIdentity() as NonNullable<
      ReturnType<typeof loadIdentity>
    >)
    // Issue #155: a v0 envelope is migration-eligible now, so the restore
    // reports the storage-upgrade path even though the vault is still
    // missing here (the write degrades to v0 again and the upgrade retries
    // the next time the vault is usable). The identity itself is unchanged.
    expect(restored.migrated).toBe(true)
    expect(restored.session.rawPublicKey).toEqual(session.rawPublicKey)
  })

  it('migrates a pre-#24 plaintext record: keys kept, envelope written back (issue #24)', async () => {
    // A record written by a pre-#24 build: plaintext JWK pair.
    const session = await createSessionIdentity('zorro-bravo')
    const { pubJwk, privJwk } = await exportIdentityJwks(session.keypair)
    localStorage.setItem(
      IDENTITY_STORAGE_KEY,
      JSON.stringify({
        nickname: 'zorro-bravo',
        fingerprint: session.identity.fingerprint,
        createdAt: 1_700_000_000_000,
        pubJwk,
        privJwk,
      }),
    )

    const { session: restored, migrated } = await restoreSessionIdentity(loadIdentity() as NonNullable<
      ReturnType<typeof loadIdentity>
    >)
    expect(migrated).toBe(true)
    // Same identity: the original keypair is re-imported, not re-generated.
    expect(restored.rawPublicKey).toEqual(session.rawPublicKey)
    expect(restored.identity.nickname).toBe('zorro-bravo')
    expect(restored.identity.createdAt).toBe(1_700_000_000_000)

    // The stored record is now wrapped and carries no plaintext material.
    const raw = localStorage.getItem(IDENTITY_STORAGE_KEY) as string
    const parsed = JSON.parse(raw) as Record<string, unknown> & { priv?: string }
    expect(Object.keys(parsed).sort()).toEqual(
      ['createdAt', 'fingerprint', 'nickname', 'priv', 'pubJwk'].sort(),
    )
    expect(raw).not.toContain('"privJwk"')
    expect(raw).not.toContain(privJwk.d as string)
    expect(JSON.parse(parsed.priv as string)).toMatchObject({ v: 1 })

    // A second restore takes the no-migration path with the same key.
    const again = await restoreSessionIdentity(loadIdentity() as NonNullable<
      ReturnType<typeof loadIdentity>
    >)
    expect(again.migrated).toBe(false)
    expect(again.session.rawPublicKey).toEqual(session.rawPublicKey)
  })

  it('migrates a pre-M3 profile-only record: nickname kept, real keypair bound (§8.2)', async () => {
    // The exact M2 persisted shape — no JWKs, fingerprint of an ephemeral key.
    localStorage.setItem(
      IDENTITY_STORAGE_KEY,
      JSON.stringify({
        nickname: 'zorro-bravo',
        fingerprint: 'A31F 09BC 77D2 4E5A',
        createdAt: 1_700_000_000_000,
      }),
    )

    const { session, migrated } = await restoreSessionIdentity(loadIdentity() as NonNullable<
      ReturnType<typeof loadIdentity>
    >)
    expect(migrated).toBe(true)
    // The nickname (and createdAt) survive; the fingerprint now matches a
    // real persisted keypair.
    expect(session.identity.nickname).toBe('zorro-bravo')
    expect(session.identity.createdAt).toBe(1_700_000_000_000)
    expect(await computeFingerprint(session.rawPublicKey)).toBe(session.identity.fingerprint)
    expect(session.identity.fingerprint).not.toBe('A31F 09BC 77D2 4E5A')

    // The record was merged in place: §8.2 shape with the key material added.
    const merged = loadIdentity()
    expect(merged?.nickname).toBe('zorro-bravo')
    expect(merged?.createdAt).toBe(1_700_000_000_000)
    expect(merged?.pubJwk).toBeDefined()
    expect(merged?.priv).toBeDefined()

    // A second restore takes the no-migration path and returns the same key.
    const again = await restoreSessionIdentity(merged as NonNullable<ReturnType<typeof loadIdentity>>)
    expect(again.migrated).toBe(false)
    expect(again.session.rawPublicKey).toEqual(session.rawPublicKey)
  })

  it('regeneration replaces the persisted record with a new keypair and fingerprint', async () => {
    const session = await createSessionIdentity('luna-cauta')
    const { pubJwk, privJwk } = await exportIdentityJwks(session.keypair)
    await persistIdentity({
      nickname: 'luna-cauta',
      fingerprint: session.identity.fingerprint,
      createdAt: session.identity.createdAt,
      pubJwk,
      privJwk,
    })

    const regenerated = await regenerateIdentity('zorro-bravo')
    expect(regenerated.identity.fingerprint).not.toBe(session.identity.fingerprint)

    const stored = loadIdentity()
    expect(stored?.nickname).toBe('zorro-bravo')
    expect(stored?.fingerprint).toBe(regenerated.identity.fingerprint)
    expect(stored?.pubJwk).toBeDefined()
    expect(stored?.priv).toBeDefined()
    // Reload restores the regenerated key, not the old one.
    const reloaded = await restoreSessionIdentity(stored as NonNullable<ReturnType<typeof loadIdentity>>)
    expect(reloaded.session.rawPublicKey).toEqual(regenerated.rawPublicKey)
  })
})

// ---------------------------------------------------------------------------
// Issue #155 — the v0 passthrough fallback is never permanent. A transient
// vault failure at write time used to pin the plaintext record for the
// identity's whole life: restoreSessionIdentity re-wrapped only the pre-#24
// plaintext field, nickname changes re-persisted the envelope verbatim and
// nothing told the user. These tests pin the recovery: v0 records re-wrap on
// the first restore (or rewrite) with a usable vault, a still-broken vault
// never breaks the session (the upgrade retries later), and the degraded
// state stays observable through `identityKeyStoredPlaintext`.
// ---------------------------------------------------------------------------

/** A vault whose `open` always throws — the transient-failure stand-in. */
function stubBrokenVault(): void {
  vi.stubGlobal('indexedDB', {
    open: () => {
      throw new Error('IndexedDB open blocked')
    },
  })
  resetKeyVaultForTests()
}

/** The `priv` string of the stored record. */
function storedPriv(): string {
  const parsed = JSON.parse(localStorage.getItem(IDENTITY_STORAGE_KEY) as string) as {
    priv?: string
  }
  return parsed.priv as string
}

describe('v0 passthrough recovery (issue #155)', () => {
  it('re-wraps a v0 envelope on the first restore with a working vault (the issue #155 repro)', async () => {
    // Step 1 — the exact reproduction: the vault fails at write time and
    // the passthrough envelope (plaintext JWK) lands in localStorage.
    stubBrokenVault()
    const session = await createSessionIdentity('luna-cauta')
    const { pubJwk, privJwk } = await exportIdentityJwks(session.keypair)
    await persistIdentity({
      nickname: 'luna-cauta',
      fingerprint: session.identity.fingerprint,
      createdAt: session.identity.createdAt,
      pubJwk,
      privJwk,
    })
    expect(JSON.parse(storedPriv())).toMatchObject({ v: 0 })
    expect(localStorage.getItem(IDENTITY_STORAGE_KEY) as string).toContain(privJwk.d as string)
    expect(identityKeyStoredPlaintext()).toBe(true)

    // Step 2 — IndexedDB healthy again, vault cache reset (a fresh page
    // load): the restore re-wraps the SAME key into a v1 envelope and
    // reports the migration.
    installFakeIndexedDB()
    resetKeyVaultForTests()
    const restored = await restoreSessionIdentity(loadIdentity() as NonNullable<
      ReturnType<typeof loadIdentity>
    >)
    expect(restored.migrated).toBe(true)
    expect(restored.session.rawPublicKey).toEqual(session.rawPublicKey)
    expect(restored.session.identity.fingerprint).toBe(session.identity.fingerprint)

    // The stored record is wrapped again: no plaintext material at rest.
    const raw = localStorage.getItem(IDENTITY_STORAGE_KEY) as string
    expect(JSON.parse(storedPriv())).toMatchObject({ v: 1 })
    expect(raw).not.toContain(privJwk.d as string)
    expect(identityKeyStoredPlaintext()).toBe(false)

    // A second restore takes the no-migration path with the same key.
    const again = await restoreSessionIdentity(loadIdentity() as NonNullable<
      ReturnType<typeof loadIdentity>
    >)
    expect(again.migrated).toBe(false)
    expect(again.session.rawPublicKey).toEqual(session.rawPublicKey)
  })

  it('a restore with the vault still broken keeps the session working and retries later', async () => {
    stubBrokenVault()
    const session = await createSessionIdentity('zorro-bravo')
    const { pubJwk, privJwk } = await exportIdentityJwks(session.keypair)
    await persistIdentity({
      nickname: 'zorro-bravo',
      fingerprint: session.identity.fingerprint,
      createdAt: session.identity.createdAt,
      pubJwk,
      privJwk,
    })

    // The vault is still broken at restore time: the identity restores with
    // the SAME key material, nothing crashes, and the record stays v0 —
    // the failed upgrade is retried on the next restore, never fatal.
    const restored = await restoreSessionIdentity(loadIdentity() as NonNullable<
      ReturnType<typeof loadIdentity>
    >)
    expect(restored.session.rawPublicKey).toEqual(session.rawPublicKey)
    expect(JSON.parse(storedPriv())).toMatchObject({ v: 0 })
    expect(identityKeyStoredPlaintext()).toBe(true)

    // The vault heals: the very next restore re-wraps the record.
    installFakeIndexedDB()
    resetKeyVaultForTests()
    const healed = await restoreSessionIdentity(loadIdentity() as NonNullable<
      ReturnType<typeof loadIdentity>
    >)
    expect(healed.migrated).toBe(true)
    expect(healed.session.rawPublicKey).toEqual(session.rawPublicKey)
    expect(JSON.parse(storedPriv())).toMatchObject({ v: 1 })
    expect(identityKeyStoredPlaintext()).toBe(false)
  })

  it('a verbatim re-persist (the nickname-change payload) upgrades v0 instead of pinning it', async () => {
    // A v0 record written while the vault was broken...
    stubBrokenVault()
    const session = await createSessionIdentity('luna-cauta')
    const { pubJwk, privJwk } = await exportIdentityJwks(session.keypair)
    await persistIdentity({
      nickname: 'luna-cauta',
      fingerprint: session.identity.fingerprint,
      createdAt: session.identity.createdAt,
      pubJwk,
      privJwk,
    })
    const degradedPriv = storedPriv()

    // ...and the vault healthy by the time the record is re-persisted
    // verbatim (roomManager's repersistNickname payload: the envelope rides
    // the `priv` field untouched). The write re-wraps instead of keeping the
    // plaintext alive.
    installFakeIndexedDB()
    resetKeyVaultForTests()
    await persistIdentity({
      nickname: 'zorro-bravo',
      fingerprint: session.identity.fingerprint,
      createdAt: session.identity.createdAt,
      pubJwk,
      priv: degradedPriv,
    })

    const raw = localStorage.getItem(IDENTITY_STORAGE_KEY) as string
    expect(JSON.parse(storedPriv())).toMatchObject({ v: 1 })
    expect(raw).not.toContain(privJwk.d as string)
    expect(identityKeyStoredPlaintext()).toBe(false)
    expect(loadIdentity()?.nickname).toBe('zorro-bravo')
  })
})

describe('identityKeyStoredPlaintext (issue #155 — the degraded-storage indicator)', () => {
  it('is false without a record and for a wrapped (v1) record', async () => {
    expect(identityKeyStoredPlaintext()).toBe(false)

    const session = await createSessionIdentity('luna-cauta')
    const { pubJwk, privJwk } = await exportIdentityJwks(session.keypair)
    await persistIdentity({
      nickname: 'luna-cauta',
      fingerprint: session.identity.fingerprint,
      createdAt: session.identity.createdAt,
      pubJwk,
      privJwk,
    })
    expect(identityKeyStoredPlaintext()).toBe(false)
  })

  it('is true for the legacy plaintext field and for a v0 passthrough envelope', () => {
    const profile = {
      nickname: 'luna-cauta',
      fingerprint: 'A31F 09BC 77D2 4E5A',
      createdAt: 1_700_000_000_000,
    }
    const privJwk = { kty: 'EC', crv: 'P-256', d: 'secret-coordinate' }

    // Pre-#24 record: plaintext `privJwk` field.
    localStorage.setItem(
      IDENTITY_STORAGE_KEY,
      JSON.stringify({ ...profile, privJwk }),
    )
    expect(identityKeyStoredPlaintext()).toBe(true)

    // v0 passthrough envelope (the transient vault failure's shape).
    localStorage.setItem(
      IDENTITY_STORAGE_KEY,
      JSON.stringify({ ...profile, priv: JSON.stringify({ v: 0, plain: JSON.stringify(privJwk) }) }),
    )
    expect(identityKeyStoredPlaintext()).toBe(true)

    // An unreadable envelope is NOT reported plaintext: it carries no
    // readable key and the restore path re-keys instead of storing garbage.
    localStorage.setItem(
      IDENTITY_STORAGE_KEY,
      JSON.stringify({ ...profile, priv: JSON.stringify({ v: 9 }) }),
    )
    expect(identityKeyStoredPlaintext()).toBe(false)
  })
})
