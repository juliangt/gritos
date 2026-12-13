import { describe, expect, it } from 'vitest'
import {
  PBKDF2_ITERATIONS,
  ROOM_HASH_PREFIX,
  ROOM_ID_HASH_PREFIX_V2,
  ROOM_ID_LENGTH,
  SEALED_ROOM_ID_PREFIX,
  SEALED_ROOM_SALT_PREFIX,
  deriveRoomId,
  deriveRoomIdMaterial,
  deriveSealedRoomId,
  newMessageId,
  sha256Hex,
} from '../src/lib/crypto/hashes'

/**
 * Test vectors computed once from the spec §9.4 formulas and verified
 * independently (node:crypto — shasum -a 256 for the public path, pbkdf2Sync
 * for the password path):
 *   public:   roomId = hex(SHA-256('gritos/room/v1/' + name))[0..31]
 *             — byte-identical since v1; issue #151 does not touch it.
 *   password: saltV2     = SHA-256('gritos/room-id/v2/' + name)
 *             idMaterial = PBKDF2-SHA256(password, saltV2, 600 000, 32 B)
 *             roomId     = hex(SHA-256('gritos/room-id/v2/' + name + NUL +
 *                                     idMaterial))[0..31]
 *             — the PBKDF2-backed derivation of issue #151.
 */
const ROOM_ID_LENGTH_OK = /^[0-9a-f]{32}$/

const enc = new TextEncoder()

/** Concatenates byte chunks (mirrors the derivation's wire input). */
function concat(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

describe('deriveRoomId (spec §9.4)', () => {
  it('matches the hardcoded spec vectors', async () => {
    // Public path — BYTE-IDENTICAL to v1 (issue #151 leaves it untouched).
    await expect(deriveRoomId('lobby')).resolves.toBe(
      'fc069e4f5294ed227989c780ef61697c',
    )
    await expect(deriveRoomId('test-room')).resolves.toBe(
      'a406c56047e9d2f57b705da5f2e1d0f1',
    )
    // Password path — the PBKDF2-backed V2 derivation of issue #151.
    await expect(deriveRoomId('lobby', 'secret')).resolves.toBe(
      '61d7824955e2d0dadf187c46f2bb71e9',
    )
    // An empty password stays in the password namespace (it costs the same
    // PBKDF2 pass; the public namespace never merges with it).
    await expect(deriveRoomId('lobby', '')).resolves.toBe(
      '4d7393df63b2767df91aa50a160667d3',
    )
  })

  it('is deterministic with and without password', async () => {
    await expect(deriveRoomId('general')).resolves.toBe(
      await deriveRoomId('general'),
    )
    await expect(deriveRoomId('general', 'pw')).resolves.toBe(
      await deriveRoomId('general', 'pw'),
    )
  })

  it('changes the id when a password is present', async () => {
    const plain = await deriveRoomId('lobby')
    const withPassword = await deriveRoomId('lobby', 'secret')
    expect(withPassword).not.toBe(plain)
    // Even an empty password goes through the password branch.
    expect(await deriveRoomId('lobby', '')).not.toBe(plain)
    expect(await deriveRoomId('lobby', 'a')).not.toBe(
      await deriveRoomId('lobby', 'b'),
    )
  })

  it('keeps the salt/format stable: 32 lowercase hex chars', async () => {
    const id = await deriveRoomId('random')
    expect(id).toMatch(ROOM_ID_LENGTH_OK)
    expect(id).toHaveLength(ROOM_ID_LENGTH)
    expect(ROOM_HASH_PREFIX).toBe('gritos/room/v1/')
    // Issue #151 — the version marker of the password branch's derivation.
    expect(ROOM_ID_HASH_PREFIX_V2).toBe('gritos/room-id/v2/')
    expect(PBKDF2_ITERATIONS).toBe(600_000)
  })

  it('has no collisions between similar names', async () => {
    const ids = await Promise.all(
      ['lobby', 'lobbi', 'Lobby', ' lobby', 'lobby ', 'lobb', 'lobbyy'].map(
        (name) => deriveRoomId(name),
      ),
    )
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('matches a manual SHA-256 reference computation', async () => {
    const id = await deriveRoomId('dev')
    // node: printf 'gritos/room/v1/dev' | shasum -a 256 → 06f96c86...
    expect(id).toBe('06f96c86b8149a94cba7fcb3f621965f')
  })

  it('separates name and password with a NUL byte (no ambiguity)', async () => {
    // 'lobby\u0000secret' must differ from a hypothetical name 'lobbysecret'
    // and from name 'lobby' + password '' vs name 'lobby' + password 'x'.
    const a = await deriveRoomId('lobby', 'secret')
    const b = await deriveRoomId('lobbysecret')
    expect(a).not.toBe(b)
    expect(await deriveRoomId('lobby', '')).not.toBe(await deriveRoomId('lobby', 'x'))
    // Vector for the empty-name room, pinned for format stability.
    await expect(deriveRoomId('')).resolves.toBe(
      'fffbb52e8ae1720976d80f77211a3992',
    )
  })

  it('is NOT computable without the derived key material (issue #151)', async () => {
    // The room id must not be a function of (name, password) alone: it is
    // the final hash over the PBKDF2 material, so reproducing it from
    // public inputs costs the full work factor. Pin both halves:
    //
    // 1. The old v1 scheme — ONE SHA-256 over name + NUL + password — is
    //    gone: its literal output (the previous pinned vector) differs from
    //    the new id.
    const legacy = (
      await sha256Hex(
        concat(
          enc.encode(ROOM_HASH_PREFIX + 'lobby'),
          Uint8Array.of(0x00),
          enc.encode('secret'),
        ),
      )
    ).slice(0, ROOM_ID_LENGTH)
    expect(legacy).toBe('da9f56e0867b6c3c0ef85dee61a03060')
    await expect(deriveRoomId('lobby', 'secret')).resolves.not.toBe(legacy)

    // 2. The id equals the final hash of the exported PBKDF2 material —
    //    the only public reproduction path runs `deriveRoomIdMaterial`
    //    (600 000 iterations) first.
    const material = await deriveRoomIdMaterial('secret', 'lobby')
    const rebuilt = (
      await sha256Hex(
        concat(
          enc.encode(ROOM_ID_HASH_PREFIX_V2 + 'lobby'),
          Uint8Array.of(0x00),
          material,
        ),
      )
    ).slice(0, ROOM_ID_LENGTH)
    await expect(deriveRoomId('lobby', 'secret')).resolves.toBe(rebuilt)
    // And the id is never the raw material (or a hash of the password).
    await expect(deriveRoomId('lobby', 'secret')).resolves.not.toBe(
      (await sha256Hex(material)).slice(0, ROOM_ID_LENGTH),
    )
  })
})

describe('deriveRoomIdMaterial (spec §9.4, issue #151)', () => {
  it('returns 32 raw bytes, deterministically', async () => {
    const first = await deriveRoomIdMaterial('pw', 'sala')
    const second = await deriveRoomIdMaterial('pw', 'sala')
    expect(second).toEqual(first)
    expect(first).toHaveLength(32)
  })

  it('differs for different passwords and names', async () => {
    expect(await deriveRoomIdMaterial('a', 'sala')).not.toEqual(
      await deriveRoomIdMaterial('b', 'sala'),
    )
    expect(await deriveRoomIdMaterial('pw', 'sala')).not.toEqual(
      await deriveRoomIdMaterial('pw', 'salas'),
    )
  })
})

describe('deriveSealedRoomId (issue #294, §12.1 version-marker discipline)', () => {
  // Vectors computed once from the issue's formula and verified
  // independently (node:crypto — shasum -a 256):
  //   roomId = hex(SHA-256('gritos/room-seal/v1/' + name))[0..31]
  // The literal hex ALSO pins the fast-hash property: a single SHA-256 over
  // prefix + name reproduces it, with no PBKDF2 pass — that is the design
  // (sealed discovery carries no secret; a work factor would protect
  // nothing and only slow the join).
  it('matches the hardcoded spec vectors', async () => {
    await expect(deriveSealedRoomId('lobby')).resolves.toBe(
      'f33f1a5d709c6f74494125d4207d6125',
    )
    await expect(deriveSealedRoomId('test-room')).resolves.toBe(
      'c3d075eb6f40448dd92e89d0277b570b',
    )
    // Vector for the empty-name room, pinned for format stability (the
    // deriveRoomId suite pins the same edge).
    await expect(deriveSealedRoomId('')).resolves.toBe(
      'df3806f123ac81f7cbdce7836deef760',
    )
  })

  it('matches a manual SHA-256 reference computation', async () => {
    const id = await deriveSealedRoomId('dev')
    // node: printf 'gritos/room-seal/v1/dev' | shasum -a 256 → 73524ffd...
    expect(id).toBe('73524ffd100f8d719555bc4a841121ff')
  })

  it('is deterministic and keeps the format: 32 lowercase hex chars', async () => {
    await expect(deriveSealedRoomId('general')).resolves.toBe(
      await deriveSealedRoomId('general'),
    )
    const id = await deriveSealedRoomId('random')
    expect(id).toMatch(ROOM_ID_LENGTH_OK)
    expect(id).toHaveLength(ROOM_ID_LENGTH)
    // Both version markers pinned: the id prefix feeds THIS derivation, the
    // salt prefix is consumed by roomKey.ts (`deriveSealedRoomSalt`).
    expect(SEALED_ROOM_ID_PREFIX).toBe('gritos/room-seal/v1/')
    expect(SEALED_ROOM_SALT_PREFIX).toBe('gritos/room-seal-key/v1/')
  })

  it('has no collisions between similar names', async () => {
    const ids = await Promise.all(
      ['lobby', 'lobbi', 'Lobby', ' lobby', 'lobby ', 'lobb', 'lobbyy'].map(
        (name) => deriveSealedRoomId(name),
      ),
    )
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('separates the sealed namespace from the public and password ids', async () => {
    // The same name must yield a different swarm in every mode: an old
    // build handed a sealed link's bare name joins the empty public-branch
    // room (degrades to "does nothing"), never the sealed swarm.
    const sealed = await deriveSealedRoomId('lobby')
    expect(sealed).not.toBe(await deriveRoomId('lobby'))
    // ...and even with the SAME secret, sealed ≠ password: discovery is a
    // function of the name alone in the sealed mode.
    expect(sealed).not.toBe(await deriveRoomId('lobby', 'secret'))
    expect(sealed).not.toBe(await deriveRoomId('lobby', ''))
  })
})

describe('the three-mode derivation matrix (issue #386)', () => {
  // The public, password and sealed ids share one property that keeps the
  // room-mode swarms apart (§12.1 version-marker discipline): each branch
  // hashes a DISTINCT version-marked prefix ('gritos/room/v1/',
  // 'gritos/room-id/v2/', 'gritos/room-seal/v1/'), and the password branch
  // additionally mixes PBKDF2 material in. A regression that unifies two
  // prefixes — or that routes one branch through another's input — does not
  // crash: it silently merges two swarms, and peers of different modes
  // holding the same name start gossiping in one topic. These tests pin the
  // whole matrix for 'lobby' (the reported case) plus a battery of names,
  // and every pairwise assertion names its exact colliding pair so a
  // regression identifies the branch that regressed, not just "some pair".
  it('yields five pairwise-distinct ids for one name across all modes', async () => {
    const name = 'lobby'
    const [publicId, pwA, pwB, pwEmpty, sealedId] = await Promise.all([
      deriveRoomId(name),
      deriveRoomId(name, 'secret'),
      deriveRoomId(name, 'hunter2'),
      deriveRoomId(name, ''),
      deriveSealedRoomId(name),
    ])
    // Set-level check first, then all ten pairs explicitly: a regression in
    // ONE branch must fail on the assertion naming that pair.
    expect(new Set([publicId, pwA, pwB, pwEmpty, sealedId]).size).toBe(5)
    expect(publicId, `public vs password 'secret' ("${name}")`).not.toBe(pwA)
    expect(publicId, `public vs password 'hunter2' ("${name}")`).not.toBe(pwB)
    expect(publicId, `public vs password '' ("${name}")`).not.toBe(pwEmpty)
    expect(publicId, `public vs sealed ("${name}")`).not.toBe(sealedId)
    expect(pwA, `password 'secret' vs 'hunter2' ("${name}")`).not.toBe(pwB)
    expect(pwA, `password 'secret' vs '' ("${name}")`).not.toBe(pwEmpty)
    expect(pwA, `password 'secret' vs sealed ("${name}")`).not.toBe(sealedId)
    expect(pwB, `password 'hunter2' vs '' ("${name}")`).not.toBe(pwEmpty)
    expect(pwB, `password 'hunter2' vs sealed ("${name}")`).not.toBe(sealedId)
    expect(pwEmpty, `password '' vs sealed ("${name}")`).not.toBe(sealedId)
  })

  it('is deterministic in every mode (two calls, same inputs)', async () => {
    await expect(deriveRoomId('lobby')).resolves.toBe(await deriveRoomId('lobby'))
    await expect(deriveRoomId('lobby', 'secret')).resolves.toBe(
      await deriveRoomId('lobby', 'secret'),
    )
    // The empty password is its own deterministic input — it must keep
    // hashing to the same keyed-namespace id on every call.
    await expect(deriveRoomId('lobby', '')).resolves.toBe(
      await deriveRoomId('lobby', ''),
    )
    await expect(deriveSealedRoomId('lobby')).resolves.toBe(
      await deriveSealedRoomId('lobby'),
    )
  })

  it('never lets a public id equal the sealed id of the same name', async () => {
    // Both branches are one SHA-256 over prefix + name, so they differ ONLY
    // by the version marker. If a refactor ever drops or unifies the prefix,
    // these ids merge byte-for-byte — hence the per-name message.
    for (const name of [
      'lobby',
      'general',
      'a',
      'x-y-z',
      'mixedCASE',
      'ñandú',
      'sellada',
    ]) {
      const publicId = await deriveRoomId(name)
      const sealedId = await deriveSealedRoomId(name)
      expect(publicId, `public id of "${name}" equals its sealed id`).not.toBe(
        sealedId,
      )
    }
  })

  it('never lets a password id equal the sealed id of the same name', async () => {
    // The battery includes the EMPTY password: it must stay in the keyed v2
    // namespace (deriveRoomId branches on `password !== undefined`), never
    // collapse onto the fast-hash sealed branch.
    for (const name of ['lobby', 'general', 'ñandú']) {
      for (const password of ['', 'secret', 'hunter2']) {
        const passwordId = await deriveRoomId(name, password)
        const sealedId = await deriveSealedRoomId(name)
        expect(
          passwordId,
          `password id of ("${name}", "${password}") equals its sealed id`,
        ).not.toBe(sealedId)
      }
    }
  })

  it('keeps the 32-lowercase-hex format in every mode', async () => {
    // Shared invariant of all three branches: hex(SHA-256)[0..31]. A branch
    // drifting off this format would break topic comparison upstream even
    // without a namespace collision.
    const ids = await Promise.all([
      deriveRoomId('lobby'),
      deriveRoomId('lobby', 'secret'),
      deriveRoomId('lobby', ''),
      deriveSealedRoomId('lobby'),
      deriveRoomId('ñandú'),
      deriveSealedRoomId('ñandú'),
    ])
    for (const id of ids) {
      expect(id).toMatch(ROOM_ID_LENGTH_OK)
      expect(id).toHaveLength(ROOM_ID_LENGTH)
    }
  })

  it('tripwire: the public id stays byte-identical to its pinned v1 vector', async () => {
    // The public branch is the one derivation that must NEVER change: it is
    // byte-identical to v1 (issue #151 left it untouched), and the #151 hard
    // cutover leans on exactly that — a stale pre-#151 password shell joined
    // a room whose id WAS this public hash, so it still shares the public
    // topic today (issue #386 §2). If this literal ever drifts, every
    // existing public swarm and the signal swarm (§12.5) fork at once.
    // Same vector as the §9.4 suite above, re-asserted here as the matrix's
    // own tripwire; the original stays untouched.
    await expect(deriveRoomId('lobby')).resolves.toBe(
      'fc069e4f5294ed227989c780ef61697c',
    )
  })
})

describe('sha256Hex', () => {
  it('hashes strings to lowercase hex (FIPS vectors)', async () => {
    await expect(sha256Hex('')).resolves.toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    )
    await expect(sha256Hex('abc')).resolves.toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })

  it('hashes bytes identically to the equivalent string', async () => {
    const bytes = new TextEncoder().encode('gritos')
    await expect(sha256Hex(bytes)).resolves.toBe(await sha256Hex('gritos'))
  })
})

describe('newMessageId (spec §7.2)', () => {
  it('generates unique uuids', () => {
    const ids = new Set(Array.from({ length: 1000 }, () => newMessageId()))
    expect(ids.size).toBe(1000)
    expect(newMessageId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
  })
})
