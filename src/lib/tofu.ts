import { canonicalFingerprint } from './crypto/dm'
import { engineStorage } from './core/storage'

/**
 * TOFU pin store — issue #22. Persists the first-seen fingerprint per peer
 * under `gritos:tofu` (`{peerId: pin}`, JSON) so a later key rotation is
 * detectable instead of silent (trust on first use — README, spec §9.5).
 * Only public values are stored: fingerprints are the SHA-256 of announced
 * public keys, never message content or key material.
 *
 * Audit G2 (issue #267) — the record VALUE grows an optional out-of-band
 * verification mark: a peer's entry becomes `{fingerprint, verified}` once
 * the user confirms it against their contact. It is the same single
 * storage key, the same flat record per peer — nothing new is persisted —
 * and the reader still accepts the previous bare-string values, so records
 * written by earlier builds keep working with no migration (a missing
 * `verified` simply means "not verified").
 *
 * Same conventions as the other `gritos:*` stores (spec §8.2): null-safe
 * (tests, private modes — never throws) and corruption-safe (invalid JSON
 * → empty map). Wiped by the panic button (RF-08).
 *
 * Issue #433 — the record's home is the engine's resolved persistence
 * adapter (`src/lib/core/storage`): the SPA's `'localStorage'` mode keeps
 * the §8.2 behavior byte-identical, and the zero-trace `'none'` mode keeps
 * the pins strictly in JS memory — TOFU still works WITHIN the session
 * (per-session pinning), while a reload/destroy/panic forgets every pin
 * and no browser storage API is ever touched.
 */

export const TOFU_STORAGE_KEY = 'gritos:tofu'

/** One peer's pin: the first-seen fingerprint plus the optional mark. */
export interface TofuPin {
  fingerprint: string
  /**
   * Audit G2 — true once the user confirmed this fingerprint with the peer
   * out of band. Absent/false on every unverified pin (the default); the
   * `keyChanged` warning always outranks it in the UI.
   */
  verified?: boolean
}

/**
 * True when `pinned` and `live` render the SAME key even across format
 * versions. Issue #23 widened the displayed fingerprint from 64 to 128
 * bits: a pin persisted by the previous build is the 16-hex prefix of the
 * same key's current 32-hex string (both cut the digest at byte 0), so a
 * stale-format pin stays valid — it neither flags `keyChanged` nor keeps
 * the truncated value on display. A pin from a genuinely different key
 * never prefixes the live fingerprint (2⁻64 coincidence, ignored).
 */
export function pinMatchesFingerprint(pinned: string, live: string): boolean {
  return canonicalFingerprint(live).startsWith(canonicalFingerprint(pinned))
}

/**
 * Reads the pins; corruption-safe. Legacy bare-string values (pre-G2
 * builds) normalize to `{fingerprint}` records with no mark. Issue #433:
 * the engine's resolved persistence adapter is the store — in `'none'`
 * mode the pins live (and die) in JS memory.
 */
export function loadTofuPins(): Record<string, TofuPin> {
  const raw = engineStorage().getItem(TOFU_STORAGE_KEY)
  if (raw === null) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const pins: Record<string, TofuPin> = {}
    for (const [peerId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (peerId === '') continue
      // Legacy shape: the fingerprint string itself (pre-G2 record).
      if (typeof value === 'string' && value !== '') {
        pins[peerId] = { fingerprint: value }
        continue
      }
      // G2 shape: `{fingerprint, verified?}` — the fingerprint stays the
      // required load-bearing field; a malformed one drops the record.
      // `verified` only ever materializes as true (absent = false), so an
      // unverified record roundtrips exactly as it was written.
      if (
        value !== null &&
        typeof value === 'object' &&
        typeof (value as { fingerprint?: unknown }).fingerprint === 'string' &&
        (value as { fingerprint: string }).fingerprint !== ''
      ) {
        const record = value as { fingerprint: string; verified?: unknown }
        pins[peerId] =
          record.verified === true
            ? { fingerprint: record.fingerprint, verified: true }
            : { fingerprint: record.fingerprint }
      }
    }
    return pins
  } catch {
    return {}
  }
}

/** Writes the pins to the resolved persistence adapter; failure-safe. */
export function saveTofuPins(pins: Record<string, TofuPin>): void {
  try {
    engineStorage().setItem(TOFU_STORAGE_KEY, JSON.stringify(pins))
  } catch {
    // Quota/host-adapter failures are non-fatal: TOFU degrades to
    // per-session pinning and the advisory warning simply cannot persist.
  }
}

/** The pinned fingerprint of a peer, or null when never seen before. */
export function getTofuFingerprint(peerId: string): string | null {
  return loadTofuPins()[peerId]?.fingerprint ?? null
}

/**
 * Pins the first-seen fingerprint of a peer. First write wins: a peer that
 * already has a pin keeps it — and its verification mark — forever (that
 * is the whole TOFU point); empty ids/fingerprints are ignored.
 */
export function pinTofuFingerprint(peerId: string, fingerprint: string): void {
  if (peerId === '' || fingerprint === '') return
  const pins = loadTofuPins()
  if (pins[peerId] !== undefined) return
  saveTofuPins({ ...pins, [peerId]: { fingerprint } })
}

/** True when the peer's pinned fingerprint carries the user's verified mark. */
export function isTofuVerified(peerId: string): boolean {
  return loadTofuPins()[peerId]?.verified === true
}

/**
 * Audit G2 — stores (or revokes) the out-of-band verification mark on the
 * peer's EXISTING pin record. There is nothing to verify without a pin, so
 * an unknown peer is a no-op; an unchanged mark never rewrites storage.
 */
export function setTofuVerified(peerId: string, verified: boolean): void {
  if (peerId === '') return
  const pins = loadTofuPins()
  const pin = pins[peerId]
  if (pin === undefined || pin.verified === verified) return
  saveTofuPins({ ...pins, [peerId]: { ...pin, verified } })
}
