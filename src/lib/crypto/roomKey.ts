import {
  DM_IV_BYTES,
  decryptDm,
  encryptDm,
  type SealedPayload,
} from './dm'
import { PBKDF2_ITERATIONS, SEALED_ROOM_SALT_PREFIX } from './hashes'

/**
 * Password-protected rooms — spec.md §9.3:
 *
 * 1. `salt = SHA-256('gritos/room-salt/v1/' + normalizedName)` —
 *    deterministic and public by design (it only prevents per-room rainbow
 *    tables; it is not secret).
 * 2. `roomKey = PBKDF2-SHA256(password, salt, 600 000 iterations, 32 B)`
 *    → non-extractable AES-GCM-256 key. A pure function of (password,
 *    name): independent of the identity — regenerating the identity never
 *    changes room keys (RF-05).
 * 3. Message sealing is IDENTICAL to the DM format (§9.3 step 3 = §9.2
 *    step 4): random 12-byte IV per message, wire blob
 *    `base64(IV ‖ ciphertext)`, Envelope `iv` = base64 of the IV alone.
 *    The sealing helpers of `dm.ts` are reused verbatim so chat and DM
 *    ciphertexts keep the exact same shape on the wire.
 * 4. The password and the derived key live only in session memory
 *    (`roomManager`); they are never persisted — after a reload the user
 *    re-enters the password (RF-05).
 *
 * The room's DISCOVERY id is derived separately in `hashes.ts` (§9.4) and,
 * since issue #151, it runs its OWN PBKDF2 pass there — domain-separated
 * salt, the same work factor — so the relay-visible topic cannot be tested
 * without paying it either. §9.3's room key is untouched by that fix: this
 * module's derivations and the sealed-message format are exactly as above.
 *
 * Issue #294 adds the SEALED-room branch of the SAME recipe: the share link
 * finds the swarm through a fast public discovery id (hashes.ts), while the
 * content is sealed under `deriveSealedRoomKey` — §9.3 step 2 verbatim
 * (PBKDF2-SHA256, the shared `PBKDF2_ITERATIONS`, non-extractable
 * AES-GCM-256) with the salt domain-separated under `SEALED_ROOM_SALT_PREFIX`
 * (hashes.ts, imported here — this module must never shadow the §9.4 leaf).
 * One PBKDF2 pass per join, never per message; the same (name, passphrase)
 * never yields the same key as the password room, and the same sealing
 * helpers seal both modes' messages.
 *
 * Everything runs on Web Crypto (`crypto.subtle`); no hand-rolled
 * primitives.
 */

/** §9.3 step 1 — deterministic, public salt domain separator. */
export const ROOM_SALT_PREFIX = 'gritos/room-salt/v1/'

/**
 * §9.3 step 2 — PBKDF2 work factor. Fixed by the spec (≥ 600 000); both
 * ends must agree to derive the same key. Defined in `hashes.ts` — the §9.4
 * leaf this module must not shadow with a cycle — and re-exported here so
 * the room-key pass and the password-room id pass (§9.4, issue #151) share
 * ONE source of truth: both gates of a password room always cost the same
 * deliberate work factor.
 */
export { PBKDF2_ITERATIONS }

/** AES-GCM nonce length in bytes — identical to the DM wire format. */
export const ROOM_IV_BYTES = DM_IV_BYTES

const textEncoder = new TextEncoder()

/**
 * §9.3 step 1 — `SHA-256('gritos/room-salt/v1/' + name)` as 32 raw bytes.
 * Deterministic: the same name always yields the same public salt.
 */
export async function deriveRoomSalt(roomName: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    textEncoder.encode(ROOM_SALT_PREFIX + roomName),
  )
  return new Uint8Array(digest)
}

/**
 * §9.3 step 2, shared tail of BOTH room modes: PBKDF2-SHA256
 * (`PBKDF2_ITERATIONS`, the given domain-separated salt, 32 bytes) →
 * non-extractable AES-GCM-256 `CryptoKey` usable for encrypt/decrypt.
 * Factored out so the password key and the sealed key cannot drift apart:
 * the only difference between the modes is the salt.
 */
async function deriveAesGcmKeyFromSalt(
  secret: string,
  salt: Uint8Array,
): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret) as BufferSource,
    'PBKDF2',
    false,
    ['deriveKey'],
  )
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: salt as BufferSource,
      iterations: PBKDF2_ITERATIONS,
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

/**
 * §9.3 step 2 — derives the room key with PBKDF2-SHA256 (600 000
 * iterations, the room salt, 32 bytes) → non-extractable AES-GCM-256
 * `CryptoKey` usable for encrypt/decrypt. Depends only on the password and
 * the room name — never on the identity (RF-05 identity-regeneration
 * invariance).
 */
export async function deriveRoomKey(
  password: string,
  roomName: string,
): Promise<CryptoKey> {
  return deriveAesGcmKeyFromSalt(password, await deriveRoomSalt(roomName))
}

/**
 * Issue #294 — the sealed-room content-key salt, symmetric to
 * `deriveRoomSalt`: `SHA-256(SEALED_ROOM_SALT_PREFIX + name)` as 32 raw
 * bytes, deterministic and public (it only prevents per-room rainbow
 * tables; it is not secret). The distinct prefix is what keeps the sealed
 * key different from the password key for the same (secret, name).
 */
export async function deriveSealedRoomSalt(
  roomName: string,
): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    textEncoder.encode(SEALED_ROOM_SALT_PREFIX + roomName),
  )
  return new Uint8Array(digest)
}

/**
 * Issue #294 — sealed-room content key: THE SAME §9.3 recipe as
 * `deriveRoomKey` (PBKDF2-SHA256, the shared `PBKDF2_ITERATIONS`, 32 bytes
 * → non-extractable AES-GCM-256, `encryptRoomMessage`/`decryptRoomMessage`
 * helpers unchanged) with the salt domain-separated under
 * `SEALED_ROOM_SALT_PREFIX`. One PBKDF2 pass per join — never per message.
 * A pure function of (passphrase, name): independent of the identity
 * (RF-05), and deliberately a DIFFERENT key than the password room's for
 * the same pair — what one mode seals, the other can never open.
 */
export async function deriveSealedRoomKey(
  passphrase: string,
  roomName: string,
): Promise<CryptoKey> {
  return deriveAesGcmKeyFromSalt(
    passphrase,
    await deriveSealedRoomSalt(roomName),
  )
}

/**
 * §9.3 step 3 — seals a room message exactly like a DM: random 12-byte IV,
 * AES-GCM-256, `{iv: base64(IV), payload: base64(IV ‖ ct)}`. Plaintext
 * above the protocol limit (4000 chars, §7.3) is rejected before any crypto
 * work. Reuses `encryptDm` verbatim so both wire formats cannot drift.
 */
export async function encryptRoomMessage(
  key: CryptoKey,
  plaintext: string,
): Promise<SealedPayload> {
  return encryptDm(key, plaintext)
}

/**
 * Opens a sealed room message (§9.3 step 3): splits the 12-byte IV from the
 * blob, verifies the Envelope `iv` field matches it and checks the GCM tag.
 * Tampered or wrong-key ciphertexts reject (OperationError); malformed
 * payloads throw RangeError. Reuses `decryptDm` verbatim.
 */
export async function decryptRoomMessage(
  key: CryptoKey,
  payload: SealedPayload,
): Promise<string> {
  return decryptDm(key, payload)
}
