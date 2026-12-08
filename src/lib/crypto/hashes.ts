/**
 * Hashing and key-derivation helpers — spec.md §9.4 (roomId derivation) and
 * §9.1 (fingerprint base). Everything goes through Web Crypto
 * (`crypto.subtle`), which Node 22 ships globally, so the module is testable
 * without DOM or network.
 *
 * This module must stay a LEAF of the crypto import graph: `protocol.ts`
 * imports `newMessageId` from here and `dm.ts` imports `protocol.ts`, so
 * anything `dm.ts` needs (`roomKey.ts`) must never be imported here — that
 * would close the cycle hashes → roomKey → dm → protocol → hashes. That is
 * why issue #151's PBKDF2 pass for the password-room id lives in THIS module
 * next to `deriveRoomId`, and `roomKey.ts` (§9.3) imports the shared
 * `PBKDF2_ITERATIONS` work factor from here, never the other way around.
 */

/** Spec §9.4 — constant derivation domain prefix (public rooms). */
export const ROOM_HASH_PREFIX = 'gritos/room/v1/'

/**
 * Issue #151 (spec §9.4) — domain separator of the PBKDF2-backed
 * password-room id: both the salt and the final hash use it, and it differs
 * from `ROOM_HASH_PREFIX`, so the password branch can never collide with the
 * public namespace (which keeps its v1 prefix byte-identical for every
 * public room and the signal swarm, spec §12.5).
 */
export const ROOM_ID_HASH_PREFIX_V2 = 'gritos/room-id/v2/'

/**
 * Issue #294 (sealed rooms) — discovery-id domain prefix: the input of
 * `deriveSealedRoomId`. Its own namespace (spec §12.1 version-marker
 * discipline) so a sealed room can never collide with the public
 * (`gritos/room/v1/`) or password (`gritos/room-id/v2/`) swarms: the same
 * name lands in a different swarm in each mode.
 */
export const SEALED_ROOM_ID_PREFIX = 'gritos/room-seal/v1/'

/**
 * Issue #294 (sealed rooms) — salt domain separator of the sealed-room
 * CONTENT key (`deriveSealedRoomKey`, roomKey.ts). Defined HERE — the §9.4
 * leaf — for the same reason as `PBKDF2_ITERATIONS`: `roomKey.ts` imports it
 * without closing a cycle. The distinct prefix is the whole point: the same
 * (name, secret) pair must derive a different key in a sealed room than in
 * a password room (`gritos/room-salt/v1/`).
 */
export const SEALED_ROOM_SALT_PREFIX = 'gritos/room-seal-key/v1/'

/**
 * PBKDF2-SHA-256 work factor shared by BOTH deliberate gates of a password
 * room — the §9.3 room key and, since issue #151, the §9.4 discovery id.
 * Fixed by the spec (≥ 600 000); both ends must agree to derive the same
 * key and id. Defined HERE (the §9.4 leaf) and re-exported by `roomKey.ts`
 * so both spec sections share one source of truth.
 */
export const PBKDF2_ITERATIONS = 600_000

/** Derived roomId length: hex(SHA-256)[0..31] → 32 lowercase hex chars. */
export const ROOM_ID_LENGTH = 32

const textEncoder = new TextEncoder()

/** Envelope ids — spec §7.2. Node 22 and all evergreen browsers ship this. */
export function newMessageId(): string {
  return crypto.randomUUID()
}

function toHex(bytes: Uint8Array): string {
  let hex = ''
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

/** SHA-256 → lowercase hex; fingerprint base (§9.1) and general helper. */
export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const bytes =
    typeof input === 'string' ? textEncoder.encode(input) : (input as Uint8Array)
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
  return toHex(new Uint8Array(digest))
}

/**
 * Concatenates byte chunks and returns hex(SHA-256) of the whole content.
 * WebCrypto's `digest` is one-shot, so multi-piece inputs (issue #299: the
 * receiver's assembled plaintext parts at transfer completion) are joined
 * into one bounded buffer first — the caller owns the bound (the file cap
 * keeps the receiver's parts ≤ MAX_FILE_BYTES).
 */
export async function sha256HexOfChunks(chunks: Uint8Array[]): Promise<string> {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const input = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    input.set(chunk, offset)
    offset += chunk.length
  }
  return sha256Hex(input)
}

/** Concatenates byte chunks and returns hex(SHA-256)[0..ROOM_ID_LENGTH]. */
async function hashChunksToRoomId(chunks: Uint8Array[]): Promise<string> {
  return (await sha256HexOfChunks(chunks)).slice(0, ROOM_ID_LENGTH)
}

/**
 * Issue #151 (spec §9.4) — the PBKDF2 pass dedicated to the password-room
 * DISCOVERY id: `PBKDF2-SHA256(password, SHA-256(ROOM_ID_HASH_PREFIX_V2 +
 * name), PBKDF2_ITERATIONS, 32 B)` as RAW bytes (`deriveBits` — the output
 * gets hashed, never used as a key, so no `CryptoKey` is imported).
 *
 * Why a second pass instead of hashing §9.3's room key: `deriveRoomKey`
 * returns a NON-extractable AES-GCM `CryptoKey`, so its raw material cannot
 * be hashed — the issue's own blessed equivalent is exactly this: a second
 * PBKDF2 pass with a distinct (domain-separated) salt and the same work
 * factor. The salt is public and deterministic, the same pattern as §9.3
 * step 1 (it only prevents per-room rainbow tables; it is not a secret).
 *
 * Cost: one full PBKDF2 derivation (~45 ms on desktop). That is the point —
 * before #151 the relay-visible topic was a deterministic public function of
 * (name, password) costing ~2 SHA-256 per guess, a password oracle for relay
 * observers; now testing ANY candidate against a relay-visible value costs
 * the room-key work factor (~4 600× more per guess).
 */
export async function deriveRoomIdMaterial(
  password: string,
  roomName: string,
): Promise<Uint8Array> {
  const salt = await crypto.subtle.digest(
    'SHA-256',
    textEncoder.encode(ROOM_ID_HASH_PREFIX_V2 + roomName) as BufferSource,
  )
  const baseKey = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(password) as BufferSource,
    'PBKDF2',
    false,
    ['deriveBits'],
  )
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: salt as BufferSource,
      iterations: PBKDF2_ITERATIONS,
    },
    baseKey,
    256,
  )
  return new Uint8Array(bits)
}

/**
 * Spec §9.4 — `hex(SHA-256(...))[0..31]`, 32 lowercase hex chars.
 *
 * Public room (`password` undefined): SHA-256 over `ROOM_HASH_PREFIX + name`
 * — BYTE-IDENTICAL to v1, and it must stay that way: every public room and
 * the signal swarm (§12.5, `deriveSignalRoomId`) derive through this branch,
 * so any change here forks every swarm at once.
 *
 * Password room (issue #151): the id is a function of the PBKDF2 id
 * material, so the relay-visible topic cannot be computed without paying the
 * full work factor per password candidate:
 *
 *   hex(SHA-256(ROOM_ID_HASH_PREFIX_V2 + name + '\u0000' +
 *               deriveRoomIdMaterial(password, name)))[0..31]
 *
 * The NUL separator keeps name and material unambiguous (the material is a
 * fixed-length 32-byte suffix). An EMPTY password still routes through this
 * branch (`password !== undefined`): the public and password namespaces
 * never merge.
 *
 * Cost note: the password branch runs a full PBKDF2 pass (~45 ms) — fine for
 * a user-initiated join (`roomManager.doJoinRoom` is the only app call site
 * with a password); it must never be called per message or per keystroke.
 */
export async function deriveRoomId(
  name: string,
  password?: string,
): Promise<string> {
  if (password !== undefined) {
    const material = await deriveRoomIdMaterial(password, name)
    return hashChunksToRoomId([
      textEncoder.encode(ROOM_ID_HASH_PREFIX_V2 + name),
      Uint8Array.of(0x00),
      material,
    ])
  }
  return hashChunksToRoomId([textEncoder.encode(ROOM_HASH_PREFIX + name)])
}

/**
 * Issue #294 — discovery id of a SEALED room:
 *
 *   hex(SHA-256(SEALED_ROOM_ID_PREFIX + name))[0..31]
 *
 * A fast hash ON PURPOSE. Unlike the password branch, sealed-room discovery
 * holds NO secret: the share link must find the swarm for anyone who has it,
 * so a PBKDF2 pass here would protect nothing while doubling the join cost.
 * The honest consequence: name guessability = swarm findability, and that
 * exposure is METADATA ONLY — presence, nicknames, join/leave, typing, IPs.
 * It is never content: messages, files and recovered history are sealed
 * under `deriveSealedRoomKey` (PBKDF2-SHA-256, roomKey.ts), which a name
 * guess does not help test offline. (#292's random-name generator is the
 * mitigation; the UI copy must state the trade-off.)
 *
 * The dedicated prefix keeps this namespace disjoint from the public and
 * password ids (§12.1): an old build handed a sealed link's bare name lands
 * in the empty public-branch swarm — degraded to "does nothing", never to
 * "silently joins the wrong swarm".
 */
export async function deriveSealedRoomId(name: string): Promise<string> {
  return hashChunksToRoomId([textEncoder.encode(SEALED_ROOM_ID_PREFIX + name)])
}
