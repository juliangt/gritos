import { beforeEach, describe, expect, it } from 'vitest'
import {
  DM_KEY_INFO_V3,
  clearDmKeyCache,
  decryptDm,
  deriveDmKeyV2,
  deriveDmKeyV3,
  encryptDm,
  getCachedDmKeyV3,
} from '../src/lib/crypto/dm'
import { DM_PROTOCOL_VERSION } from '../src/lib/p2p/protocol'
import { createSessionIdentity, type SessionIdentity } from '../src/lib/crypto/identity'
import { generateEphemeralSession } from '../src/lib/crypto/sessionEphemeral'
import type { EphemeralSession } from '../src/lib/crypto/sessionEphemeral'

// Invented long-lived identity fingerprints in display form (8 groups of 4
// hex chars + separators, §9.1): canonicalization strips the spaces and
// uppercases. The derivation's canonical ordering sorts by these strings,
// so they let each test pin WHICH side is the "low" identity regardless of
// the random real keypairs: ID_FP_LOW < ID_FP_HIGH always.
const ID_FP_LOW = '09ab 11cd 22ef 3301 4455 6677 8899 aabb'
const ID_FP_HIGH = 'E1F0 2A3B 4C5D 6E7F 8901 2345 6789 ABCD'

/**
 * Issue #138 (spec §9.2) — the v3 identity-bound DM derivation. Fixtures:
 * A and B are the honest DM ends; M is the attacker (its own identity and
 * ephemeral keypairs) that announces a COPIED identity public key next to
 * its OWN ephemeral key — the impersonation the v2 derivation allowed.
 */
let identityLow: SessionIdentity
let identityHigh: SessionIdentity
let identityM: SessionIdentity
let ephA: EphemeralSession
let ephB: EphemeralSession
let ephM: EphemeralSession
let ephStranger: EphemeralSession

beforeEach(async () => {
  clearDmKeyCache()
  identityLow = await createSessionIdentity('zorro-low')
  identityHigh = await createSessionIdentity('zorro-high')
  identityM = await createSessionIdentity('impostor')
  ephA = await generateEphemeralSession()
  ephB = await generateEphemeralSession()
  ephM = await generateEphemeralSession()
  ephStranger = await generateEphemeralSession()
})

describe('migration gate (issue #138, spec §9.2)', () => {
  it('pins the versioned info separator and the dm envelope version', () => {
    expect(DM_KEY_INFO_V3).toBe('gritos/dm/v3')
    // §12.1 discipline: a derivation change bumps BOTH markers. The
    // derivation stayed v3 (info separator unchanged) when issue #152
    // bumped the dm ENVELOPE to v: 4 for the authenticated header; #137
    // (hybrid PQ) planned the next free envelope version — it renumbers
    // to 5.
    expect(DM_PROTOCOL_VERSION).toBe(4)
  })
})

describe('v3 key derivation (spec §9.2, issue #138)', () => {
  it('derives the SAME key on both ends from role-swapped inputs, both identity orders', async () => {
    // Case 1: A's identity fingerprint sorts FIRST (the "low" side). The
    // identity keys travel as raw public keys; the fps are the real ones.
    const keyA = await deriveDmKeyV3(
      identityLow.keypair.privateKey,
      ephA.keypair.privateKey,
      identityHigh.rawPublicKey,
      ephB.rawPublicKey,
      ID_FP_LOW,
      ID_FP_HIGH,
      ephA.fingerprint,
      ephB.fingerprint,
    )
    const keyB = await deriveDmKeyV3(
      identityHigh.keypair.privateKey,
      ephB.keypair.privateKey,
      identityLow.rawPublicKey,
      ephA.rawPublicKey,
      ID_FP_HIGH,
      ID_FP_LOW,
      ephB.fingerprint,
      ephA.fingerprint,
    )
    const sealed = await encryptDm(keyA, 'identity-bound secret')
    await expect(decryptDm(keyB, sealed)).resolves.toBe('identity-bound secret')
    const reply = await encryptDm(keyB, 'identity-bound reply')
    await expect(decryptDm(keyA, reply)).resolves.toBe('identity-bound reply')

    // Case 2: role AND sort order swapped — the other end now sorts first,
    // exercising the OTHER branch of the canonical term ordering.
    clearDmKeyCache()
    const keyA2 = await deriveDmKeyV3(
      identityHigh.keypair.privateKey,
      ephA.keypair.privateKey,
      identityLow.rawPublicKey,
      ephB.rawPublicKey,
      ID_FP_HIGH,
      ID_FP_LOW,
      ephA.fingerprint,
      ephB.fingerprint,
    )
    const keyB2 = await deriveDmKeyV3(
      identityLow.keypair.privateKey,
      ephB.keypair.privateKey,
      identityHigh.rawPublicKey,
      ephA.rawPublicKey,
      ID_FP_LOW,
      ID_FP_HIGH,
      ephB.fingerprint,
      ephA.fingerprint,
    )
    const sealed2 = await encryptDm(keyA2, 'otro orden')
    await expect(decryptDm(keyB2, sealed2)).resolves.toBe('otro orden')
    // The canonical ordering did not collapse the two branches onto one key.
    await expect(decryptDm(keyA, sealed2)).rejects.toThrowError()
  })

  it('changes the derived key when ANY one of the four fingerprints is flipped', async () => {
    const honestKey = await deriveDmKeyV3(
      identityLow.keypair.privateKey,
      ephA.keypair.privateKey,
      identityHigh.rawPublicKey,
      ephB.rawPublicKey,
      ID_FP_LOW,
      ID_FP_HIGH,
      ephA.fingerprint,
      ephB.fingerprint,
    )
    const sealed = await encryptDm(honestKey, 'salted')
    const stranger = ephStranger.fingerprint

    // The dual fingerprint salt stays in the v3 input: one flip per slot —
    // own identity, peer identity, own ephemeral, peer ephemeral — moves
    // the derived AES key, so every wrong-fingerprint derivation fails GCM.
    const wrongKeys = [
      deriveDmKeyV3(
        identityLow.keypair.privateKey,
        ephA.keypair.privateKey,
        identityHigh.rawPublicKey,
        ephB.rawPublicKey,
        ID_FP_HIGH,
        ID_FP_HIGH,
        ephA.fingerprint,
        ephB.fingerprint,
      ),
      deriveDmKeyV3(
        identityLow.keypair.privateKey,
        ephA.keypair.privateKey,
        identityHigh.rawPublicKey,
        ephB.rawPublicKey,
        ID_FP_LOW,
        ID_FP_LOW,
        ephA.fingerprint,
        ephB.fingerprint,
      ),
      deriveDmKeyV3(
        identityLow.keypair.privateKey,
        ephA.keypair.privateKey,
        identityHigh.rawPublicKey,
        ephB.rawPublicKey,
        ID_FP_LOW,
        ID_FP_HIGH,
        stranger,
        ephB.fingerprint,
      ),
      deriveDmKeyV3(
        identityLow.keypair.privateKey,
        ephA.keypair.privateKey,
        identityHigh.rawPublicKey,
        ephB.rawPublicKey,
        ID_FP_LOW,
        ID_FP_HIGH,
        ephA.fingerprint,
        stranger,
      ),
    ]
    for (const wrong of wrongKeys) {
      await expect(decryptDm(await wrong, sealed)).rejects.toThrowError()
    }
  })
})

describe('impersonation regression (issue #138)', () => {
  it('a peer announcing a COPIED identity public key cannot derive the victim DM key', async () => {
    // The attack from the issue: M announces B's raw identity public key
    // (a public value, copied byte for byte) together with M's OWN
    // ephemeral key. A sees B's fingerprint and opens the DM.
    const victimKey = await deriveDmKeyV3(
      identityLow.keypair.privateKey,
      ephA.keypair.privateKey,
      identityHigh.rawPublicKey, // M announces B's identity key…
      ephM.rawPublicKey, // …but its OWN ephemeral key.
      ID_FP_LOW,
      ID_FP_HIGH, // A's entry displays B's fingerprint.
      ephA.fingerprint,
      ephM.fingerprint,
    )
    const sealed = await encryptDm(victimKey, 'para B, o eso creo')

    // The attacker derives from ITS side: its own identity + ephemeral
    // private keys over A's announced keys. Under v2 this produced the
    // SAME key (identical announced fingerprints, its own ephemeral ECDH);
    // under v3 the identity×ephemeral terms guard it: M holds neither B's
    // identity private key nor A's ephemeral private key.
    const attackerKey = await deriveDmKeyV3(
      identityM.keypair.privateKey,
      ephM.keypair.privateKey,
      identityLow.rawPublicKey,
      ephA.rawPublicKey,
      identityM.identity.fingerprint,
      ID_FP_LOW,
      ephM.fingerprint,
      ephA.fingerprint,
    )
    await expect(decryptDm(attackerKey, sealed)).rejects.toThrowError()

    // And the attacker's own forgery never opens on the honest side.
    const forged = await encryptDm(attackerKey, 'soy B')
    await expect(decryptDm(victimKey, forged)).rejects.toThrowError()

    // The REAL B cannot read the traffic either — M replaced it, the
    // matching fingerprint alone never derived anything.
    const realBKey = await deriveDmKeyV3(
      identityHigh.keypair.privateKey,
      ephB.keypair.privateKey,
      identityLow.rawPublicKey,
      ephA.rawPublicKey,
      ID_FP_HIGH,
      ID_FP_LOW,
      ephB.fingerprint,
      ephA.fingerprint,
    )
    await expect(decryptDm(realBKey, sealed)).rejects.toThrowError()
  })

  it('the same copied-key announcement DID derive under the superseded v2 (attack model check)', async () => {
    // Pins WHY v3 exists: the identical scenario over the LEGACY v2
    // derivation (identity only in the fingerprint salt) interops for the
    // attacker — the regression test above must model a real, previously
    // exploitable attack, not a straw man.
    const victimKeyV2 = await deriveDmKeyV2(
      ephA.keypair.privateKey,
      ephM.rawPublicKey,
      ID_FP_LOW,
      ID_FP_HIGH,
      ephA.fingerprint,
      ephM.fingerprint,
    )
    const attackerKeyV2 = await deriveDmKeyV2(
      ephM.keypair.privateKey,
      ephA.rawPublicKey,
      ID_FP_HIGH,
      ID_FP_LOW,
      ephM.fingerprint,
      ephA.fingerprint,
    )
    const sealed = await encryptDm(victimKeyV2, 'v2 era impersonable')
    await expect(decryptDm(attackerKeyV2, sealed)).resolves.toBe('v2 era impersonable')
  })

  it('keeps the forward secrecy: both identity private keys + no ephemeral secrets cannot derive', async () => {
    // Recorded traffic, attacked AFTER the session ended: the worst case
    // hands the attacker BOTH long-lived identity private keys (later
    // device compromise) and every announced public value. The
    // ephemeral-ephemeral term still needs the erased private keys — the
    // best the attacker can do is feed SOME ephemeral private key.
    const honestKey = await deriveDmKeyV3(
      identityLow.keypair.privateKey,
      ephA.keypair.privateKey,
      identityHigh.rawPublicKey,
      ephB.rawPublicKey,
      ID_FP_LOW,
      ID_FP_HIGH,
      ephA.fingerprint,
      ephB.fingerprint,
    )
    const sealed = await encryptDm(honestKey, 'secreto grabado')

    const laterCompromiseKey = deriveDmKeyV3(
      identityLow.keypair.privateKey, // stolen later
      ephStranger.keypair.privateKey, // the erased secrets are gone:
      identityHigh.rawPublicKey, // only an arbitrary guess exists.
      ephB.rawPublicKey,
      ID_FP_LOW,
      ID_FP_HIGH,
      ephA.fingerprint,
      ephB.fingerprint,
    )
    await expect(decryptDm(await laterCompromiseKey, sealed)).rejects.toThrowError()

    // Mirror side: the stolen HIGH identity private key alone does not
    // help either (its identity×ephemeral term needs A's ephemeral
    // private key; the ephemeral-ephemeral term needs BOTH).
    const laterCompromiseMirror = deriveDmKeyV3(
      identityHigh.keypair.privateKey,
      ephStranger.keypair.privateKey,
      identityLow.rawPublicKey,
      ephA.rawPublicKey,
      ID_FP_HIGH,
      ID_FP_LOW,
      ephB.fingerprint,
      ephA.fingerprint,
    )
    await expect(decryptDm(await laterCompromiseMirror, sealed)).rejects.toThrowError()
  })

  it('keeps v2 and v3 keys domain-separated (neither opens the other)', async () => {
    // The SAME key material feeds both derivations; only the HKDF input
    // (three-term IKM vs single secret) and the info separator differ.
    const v2Key = await deriveDmKeyV2(
      ephA.keypair.privateKey,
      ephB.rawPublicKey,
      ID_FP_LOW,
      ID_FP_HIGH,
      ephA.fingerprint,
      ephB.fingerprint,
    )
    const v3Key = await getCachedDmKeyV3(
      identityLow.keypair.privateKey,
      ephA.keypair.privateKey,
      identityHigh.rawPublicKey,
      ephB.rawPublicKey,
      ID_FP_LOW,
      ID_FP_HIGH,
      ephA.fingerprint,
      ephB.fingerprint,
    )

    const v3Sealed = await encryptDm(v3Key, 'solo v3')
    await expect(decryptDm(v2Key, v3Sealed)).rejects.toThrowError()

    const v2Sealed = await encryptDm(v2Key, 'solo v2')
    await expect(decryptDm(v3Key, v2Sealed)).rejects.toThrowError()
  })
})

describe('v3 per-session key cache (§9.2 step 5 idiom)', () => {
  it('returns the identical promise per input set until cleared', async () => {
    const params = [
      identityLow.keypair.privateKey,
      ephA.keypair.privateKey,
      identityHigh.rawPublicKey,
      ephB.rawPublicKey,
      ID_FP_LOW,
      ID_FP_HIGH,
      ephA.fingerprint,
      ephB.fingerprint,
    ] as const
    const first = getCachedDmKeyV3(...params)
    // Role-swapped arguments canonicalize onto the same cache key (the
    // ordered fingerprint pairs match).
    const second = getCachedDmKeyV3(
      identityHigh.keypair.privateKey,
      ephB.keypair.privateKey,
      identityLow.rawPublicKey,
      ephA.rawPublicKey,
      ID_FP_HIGH,
      ID_FP_LOW,
      ephB.fingerprint,
      ephA.fingerprint,
    )
    expect(second).toBe(first)
    await expect(first).resolves.toBeDefined()

    // clearDmKeyCache empties the v3 cache too: the next call resolves to
    // a fresh key (a new promise object, not the cached one).
    clearDmKeyCache()
    const regenerated = getCachedDmKeyV3(...params)
    expect(regenerated).not.toBe(first)
    await expect(regenerated.then((key) => encryptDm(key, 'ok'))).resolves.toBeDefined()
  })

  it('evicts a failed derivation so the next call retries fresh', async () => {
    // A non-ECDH private key makes the derivation reject; the failed entry
    // must evict itself so the retry is a NEW promise, not the same one.
    const badPrivateKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, [
      'encrypt',
    ])
    const params = [
      badPrivateKey,
      ephA.keypair.privateKey,
      identityHigh.rawPublicKey,
      ephB.rawPublicKey,
      ID_FP_LOW,
      ID_FP_HIGH,
      ephA.fingerprint,
      ephB.fingerprint,
    ] as const
    const first = getCachedDmKeyV3(...params)
    await expect(first).rejects.toThrowError()

    const second = getCachedDmKeyV3(...params)
    expect(second).not.toBe(first)
    await expect(second).rejects.toThrowError()
  })
})
