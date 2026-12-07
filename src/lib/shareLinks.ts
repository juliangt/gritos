/**
 * Room share deep links (issue #41): the URL hash carries ONLY the room
 * name — `#room=<encoded-name>` — never the password (RF-05: whoever opens
 * a link to a password room must enter it through the regular join flow).
 * Issue #294 adds one non-secret mode marker: a sealed room's link appends
 * `&s=1`. Pure helpers, testable without a network; `parseRoomHash` reuses
 * the exact join-validation rules (RF-02 normalization) so a link can never
 * smuggle a room name the join popover would reject. English hash params
 * per issue #121 (clean break, the slash-command precedent).
 */

import { canonicalFingerprint } from './crypto/dm'
import { normalizeRoomName } from './p2p/roomManager'
import { isValidFingerprint } from './validateSettings'

/** Hash parameter identifying a room deep link: `#room=<name>`. */
export const ROOM_HASH_PARAM = 'room='

/**
 * Issue #294 — the sealed-room mode marker: a `s=1` hash param. The flag is
 * a MODE MARKER, never a secret (RF-05 stands verbatim: the passphrase
 * never appears in a link).
 */
export const SEALED_FLAG_PARAM = 's'

/** The only flag value that means sealed: exactly `"1"` (anything else —
 * `s=0`, `s=true`, garbage — parses as a plain public link). */
export const SEALED_FLAG_VALUE = '1'

/** Issue #105 (spec §12.5) — hash parameter of a contact deep link. */
export const CONTACT_HASH_PARAM = 'contact='

/** What a `#room=` hash parses into: the join-validated name plus whether
 * the link flagged the room as sealed. */
export interface ParsedRoomHash {
  /** RF-02-normalized room name (the same value the join popover derives). */
  name: string
  /** True only when the hash carried the `s=1` sealed-mode marker. */
  sealed: boolean
}

/**
 * Parses a raw URL hash (`window.location.hash`, leading '#' optional) into
 * the requested room name and the sealed flag. Returns null when the hash
 * carries no usable room: missing/foreign hash, empty value, malformed
 * percent-encoding, or a decoded name that fails the join validation rules
 * (RF-02 normalization applies first, so 'My%20Room' lands as 'my-room').
 *
 * Issue #294 — the remainder after `room=` splits on `&`: the first param
 * is the encoded name, the rest are scanned for the `s=1` marker with a
 * STRICT WHITELIST (unknown keys are ignored, so a future flag cannot break
 * this parser and junk params can never leak into the name). An old build —
 * which treats the whole remainder as the name — null-parses a flagged link
 * (`x&s=1` fails the name rule) and routes nothing: the mixed-build
 * degradation is "the link does nothing", never "silently joins the wrong
 * swarm".
 */
export function parseRoomHash(hash: string | null | undefined): ParsedRoomHash | null {
  if (hash === null || hash === undefined) return null
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  if (!raw.startsWith(ROOM_HASH_PARAM)) return null
  const params = raw.slice(ROOM_HASH_PARAM.length).split('&')
  const encodedName = params[0]
  if (encodedName === '') return null
  let sealed = false
  for (let index = 1; index < params.length; index += 1) {
    const param = params[index]
    const eq = param.indexOf('=')
    if (eq === -1) continue
    if (param.slice(0, eq) === SEALED_FLAG_PARAM && param.slice(eq + 1) === SEALED_FLAG_VALUE) {
      sealed = true
    }
  }
  let decoded: string
  try {
    decoded = decodeURIComponent(encodedName)
  } catch {
    return null
  }
  const name = normalizeRoomName(decoded)
  if (name === null) return null
  return { name, sealed }
}

/**
 * Issue #294 (task 6) — the build options: `sealed: true` appends the sealed
 * MODE MARKER (`&s=1`, the exact pair `parseRoomHash` reads back). The shape
 * mirrors the join extension (issue #294 task 4: `joinRoom(name, { mode:
 * 'sealed', ... })`): an options object, so a future flag is an added key and
 * every existing one-argument call stays source- and byte-compatible. The
 * object carries the mode ONLY — it has no secret field by construction
 * (RF-05: the passphrase never travels in a link).
 */
export interface RoomLinkOptions {
  /** True only for a room joined in sealed mode (the store's `Room.sealed`). */
  sealed?: boolean
}

/**
 * Builds the shareable link of a room: origin + path + `#room=<encoded>`,
 * plus `&s=1` when `options.sealed` is true (issue #294 — the sealed-room
 * mode marker, not a secret: the passphrase has no parameter to ride in).
 * Only the hash routes the app, so the relative-base build (issue #40)
 * keeps working on any static host. The password is deliberately not part
 * of the signature.
 */
export function buildRoomLink(roomName: string, options?: RoomLinkOptions): string {
  const sealedFlag = options?.sealed === true ? `&${SEALED_FLAG_PARAM}=${SEALED_FLAG_VALUE}` : ''
  return `${window.location.origin}${window.location.pathname}#room=${encodeURIComponent(roomName)}${sealedFlag}`
}

/**
 * Consumes a deep link: drops the hash while keeping the path and the
 * query (the `?debug` flag survives) so a reload never re-triggers the
 * join. No-op without a hash. Shared by both hash params (`#room=`,
 * `#contact=`): only the value changes, the consumption discipline is
 * the same.
 */
export function clearRoomHash(): void {
  if (window.location.hash === '') return
  window.history.replaceState(null, '', window.location.pathname + window.location.search)
}

// ---------------------------------------------------------------------------
// Issue #105 phase 3 (spec §12.5) — the contact deep link: the hash carries
// ONLY the identity fingerprint (`#contact=<fp>`), never a nickname or any
// secret. Same discipline as `#room=`: leading '#' optional, percent-decoding
// tolerated, and the value must canonicalize to exactly 32 hex chars (the
// issue #95 rule — spaced display forms and either hex case are accepted);
// anything else routes nothing.
// ---------------------------------------------------------------------------

/**
 * Parses a raw URL hash (`window.location.hash`, leading '#' optional) into
 * the CANONICAL fingerprint a contact link carries. Returns null when the
 * hash carries no usable fingerprint: missing/foreign hash, empty value,
 * malformed percent-encoding, or a value that does not canonicalize to
 * 32 hex — an invalid fp is ignored, never surfaced as an error.
 */
export function parseContactHash(hash: string | null | undefined): string | null {
  if (hash === null || hash === undefined) return null
  const raw = hash.startsWith('#') ? hash.slice(1) : hash
  if (!raw.startsWith(CONTACT_HASH_PARAM)) return null
  const encoded = raw.slice(CONTACT_HASH_PARAM.length)
  if (encoded === '') return null
  let decoded: string
  try {
    decoded = decodeURIComponent(encoded)
  } catch {
    return null
  }
  if (!isValidFingerprint(decoded)) return null
  return canonicalFingerprint(decoded)
}

/**
 * Builds the shareable contact link of a fingerprint: origin + path +
 * `#contact=<canonical-fp>`. The canonical (compact, uppercase) form is
 * what travels — recipients pasting it back hit the same validation the
 * knock flow applies. Only the hash routes the app, so the relative-base
 * build (issue #40) keeps working on any static host.
 */
export function buildContactLink(fingerprint: string): string {
  const canonical = canonicalFingerprint(fingerprint)
  return `${window.location.origin}${window.location.pathname}#contact=${encodeURIComponent(canonical)}`
}
