import { describe, expect, it } from 'vitest'
import {
  PBKDF2_ITERATIONS,
  ROOM_HASH_PREFIX,
  ROOM_ID_HASH_PREFIX_V2,
  ROOM_ID_LENGTH,
  deriveRoomId,
  deriveRoomIdMaterial,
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
