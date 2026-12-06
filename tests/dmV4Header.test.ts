import { beforeEach, describe, expect, it } from 'vitest'
import {
  DM_IV_BYTES,
  clearDmKeyCache,
  decryptDm,
  deriveDmKeyV3,
  dmHeaderAad,
  encryptDm,
  sealDmEnvelope,
} from '../src/lib/crypto/dm'
import {
  DM_PROTOCOL_VERSION,
  createEnvelope,
  parseEnvelope,
  type Envelope,
} from '../src/lib/p2p/protocol'
import { createSessionIdentity, type SessionIdentity } from '../src/lib/crypto/identity'
import { generateEphemeralSession, type EphemeralSession } from '../src/lib/crypto/sessionEphemeral'

/**
 * Issue #152 (spec §9.2) — the v4 dm envelope authenticates its ENTIRE
 * header: the seal carries the canonical header serialization
 * (`dmHeaderAad`) as the AES-GCM additional data, so an on-path party
 * cannot alter `id`, `ts`, `from`, `nick`, `to` or `ttl` undetectably (v3
 * sealed only the text; the substituted-SDP manual MITM was the attacker
 * that class let in). The residual whole-message dropping is out of crypto
 * reach on any channel and is documented (spec §9.5, §12.2), not tested
 * here.
 *
 * The derivation itself is untouched: every failure below is a GCM
 * authentication failure under the SAME v3 key.
 */

let a: SessionIdentity
let b: SessionIdentity
let ephA: EphemeralSession
let ephB: EphemeralSession

beforeEach(async () => {
  clearDmKeyCache()
  a = await createSessionIdentity('zorro-a')
  b = await createSessionIdentity('zorro-b')
  ephA = await generateEphemeralSession()
  ephB = await generateEphemeralSession()
})

/** The shared §9.2 v3 key of the a↔b pair (both sides derive it). */
async function sharedKey(): Promise<CryptoKey> {
  return deriveDmKeyV3(
    a.keypair.privateKey,
    ephA.keypair.privateKey,
    b.rawPublicKey,
    ephB.rawPublicKey,
    a.identity.fingerprint,
    b.identity.fingerprint,
    ephA.fingerprint,
    ephB.fingerprint,
  )
}

/** A wire-shaped v4 dm envelope sealed from A's side. */
async function sealedEnvelope(
  key: CryptoKey,
  text: string,
  overrides?: { nick?: string; ttl?: number },
): Promise<Envelope> {
  return sealDmEnvelope(
    key,
    {
      from: 'peer-a',
      nick: overrides?.nick ?? 'zorro-a',
      to: 'peer-b',
      ...(overrides?.ttl !== undefined ? { ttl: overrides.ttl } : {}),
    },
    text,
  )
}

describe('dmHeaderAad determinism (issue #152)', () => {
  it('seals and opens an honest envelope end to end', async () => {
    const key = await sharedKey()
    const envelope = await sealedEnvelope(key, 'hola autenticado', { ttl: 600 })
    expect(envelope.v).toBe(DM_PROTOCOL_VERSION)
    expect(parseEnvelope(envelope)).toEqual(envelope)

    const opened = await decryptDm(
      key,
      { iv: envelope.iv ?? '', payload: envelope.body },
      dmHeaderAad(envelope),
    )
    expect(opened).toBe('hola autenticado')
  })

  it('normalizes the nick identically on both ends (sanitize-before-seal)', async () => {
    // The sender's raw nickname carries an invisible character: the seal
    // must run over the SANITIZED form (what parseEnvelope delivers on the
    // receiving end), or every honest message would fail.
    const key = await sharedKey()
    const envelope = await sealDmEnvelope(
      key,
      { from: 'peer-a', nick: 'zorro-a\u200b', to: 'peer-b' },
      'nick normalizado',
    )
    // The wire envelope keeps the raw nick (parseEnvelope sanitizes on
    // receive); the AAD of BOTH forms must agree.
    const fromWire = parseEnvelope(envelope)
    expect(fromWire?.nick).toBe('zorro-a')
    await expect(
      decryptDm(
        key,
        { iv: envelope.iv ?? '', payload: envelope.body },
        dmHeaderAad(fromWire as Envelope),
      ),
    ).resolves.toBe('nick normalizado')
  })

  it('does not depend on the iv/body fields (sealed separately)', async () => {
    const key = await sharedKey()
    const envelope = await sealedEnvelope(key, 'sin iv en el aad')
    const headerOnly = { ...envelope, iv: '', body: '' }
    // The additional data is computed BEFORE iv/body exist: an envelope
    // copy with blank iv/body serializes the identical header.
    expect(dmHeaderAad(headerOnly)).toEqual(dmHeaderAad(envelope))
  })
})

describe('header tamper matrix (issue #152)', () => {
  const edits: Array<[string, (e: Envelope) => void]> = [
    [
      'id',
      (e) => {
        e.id = '99999999-9999-4999-8999-999999999999'
      },
    ],
    [
      'ts',
      (e) => {
        e.ts += 1_000
      },
    ],
    [
      'from',
      (e) => {
        e.from = 'peer-mallory'
      },
    ],
    [
      'nick',
      (e) => {
        e.nick = 'suplantador'
      },
    ],
    [
      'to',
      (e) => {
        e.to = 'peer-victim'
      },
    ],
    [
      'ttl attach',
      (e) => {
        e.ttl = 30
      },
    ],
    [
      'ttl rewrite',
      (e) => {
        e.ttl = 3600
      },
    ],
    [
      'ttl strip',
      (e) => {
        delete e.ttl
      },
    ],
    [
      'v downgrade',
      (e) => {
        e.v = 1
      },
    ],
  ]

  for (const [what, edit] of edits) {
    it(`fails authentication when "${what}" is edited on the wire`, async () => {
      const key = await sharedKey()
      const honest = await sealedEnvelope(key, 'intacto', { ttl: 600 })
      const tampered = JSON.parse(JSON.stringify(honest)) as Envelope
      edit(tampered)
      // A v1-downgraded dm is dropped by the version gate before the crypto
      // ever runs; every other edit reaches the GCM check and fails it.
      if (tampered.v === DM_PROTOCOL_VERSION) {
        await expect(
          decryptDm(key, { iv: tampered.iv ?? '', payload: tampered.body }, dmHeaderAad(tampered)),
        ).rejects.toThrowError()
      } else {
        expect(parseEnvelope(tampered)).toBeNull()
      }
    })
  }

  it('keeps the iv consistency check under the authenticated seal', async () => {
    // The envelope iv field rides OUTSIDE the AAD deliberately: decryptDm
    // cross-checks it against the payload's embedded IV, which the GCM tag
    // itself protects.
    const key = await sharedKey()
    const envelope = await sealedEnvelope(key, 'iv constante')
    const ivSwapped = { ...envelope, iv: 'AAAAAAAAAAAAAAAAAAAAAA==' }
    await expect(
      decryptDm(key, { iv: ivSwapped.iv ?? '', payload: ivSwapped.body }, dmHeaderAad(ivSwapped)),
    ).rejects.toThrowError()
  })
})

describe('sealDmEnvelope (the v4 builder shared by every DM path)', () => {
  it('produces a parseEnvelope-valid, correctly addressed envelope', async () => {
    const key = await sharedKey()
    const envelope = await sealedEnvelope(key, 'construido', { ttl: 600 })
    expect(envelope.kind).toBe('dm')
    expect(envelope.enc).toBe(true)
    expect(envelope.from).toBe('peer-a')
    expect(envelope.to).toBe('peer-b')
    expect(envelope.ttl).toBe(600)
    expect(envelope.iv).not.toBe('')
    expect(envelope.body.startsWith(envelope.iv ?? '')).toBe(true)
    expect(parseEnvelope(envelope)).toEqual(envelope)
    // The sealed payload embeds the IV (§9.2 step 4): base64(IV ‖ ct).
    expect(atob(envelope.iv ?? '').length).toBe(DM_IV_BYTES)
  })

  it('rejects over-limit plaintexts before any envelope survives', async () => {
    const key = await sharedKey()
    await expect(
      sealDmEnvelope(key, { from: 'a', nick: 'n', to: 'b' }, 'x'.repeat(4001)),
    ).rejects.toThrowError(/4000/)
  })
})

describe('the headerless seal stays byte-compatible (§9.3 chat path)', () => {
  it('a headerless encryptDm still opens without a header (chat reuse)', async () => {
    const key = await sharedKey()
    const sealed = await encryptDm(key, 'chat sin cabecera')
    await expect(decryptDm(key, sealed)).resolves.toBe('chat sin cabecera')
    // …and the headerless ciphertext does NOT open when a header is
    // demanded: the two formats are distinct on the GCM input.
    const envelope = createEnvelope({
      from: 'peer-a',
      nick: 'zorro-a',
      kind: 'dm',
      to: 'peer-b',
      enc: true,
      iv: sealed.iv,
      body: sealed.payload,
      v: DM_PROTOCOL_VERSION,
    })
    await expect(
      decryptDm(key, { iv: sealed.iv, payload: sealed.payload }, dmHeaderAad(envelope)),
    ).rejects.toThrowError()
  })
})
