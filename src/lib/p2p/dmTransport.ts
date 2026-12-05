import { getCachedDmKeyV3 } from '../crypto/dm'
import { ensureEphemeralSession } from '../crypto/sessionEphemeral'
import type { Envelope } from './protocol'

/**
 * Issue #105 (spec §12.5) — the DmTransport abstraction: the minimal
 * interface a DM channel's backing swarm must expose so the store and (in
 * phase 3) the UI stay unaware of the difference between a ROOM-swarm-backed
 * channel (keyed by Trystero peerId, today) and a SIGNAL-swarm-backed one
 * (keyed by the canonical identity fingerprint, new).
 *
 * Deliberately minimal, per §12.5's contract:
 *
 * - `sendDmEnvelope` carries the sealed `dm` Envelope (v:3, §9.2, directed) —
 *   sealing is NOT transport work: both backings resolve the SAME cached v3
 *   derivation (`deriveDmSessionKey` below), so the crypto layer is shared
 *   and only the wire differs.
 * - `sendTyping` / `sendReceipts` are §7.1 exactly as the room path sends
 *   them (directed, `dm: true` typing flag, ≤ MAX_RECEIPT_BATCH id batches).
 * - `available()` is the RF-04 «par desconectado» state from the transport's
 *   point of view: room = the peer shares a live room + the channel is open;
 *   signal = the swarm is joined and the peer is present.
 * - `peerIdentityKey` / `peerIdentityFingerprint` / `peerEphemeralKey` are
 *   the key-resolution halves of the v3 derivation (issue #138): the
 *   announced raw identity public key and its keys-derived fingerprint (the
 *   TOFU anchor, never the spoofable self-declaration) — the identity key
 *   now ECDHs into the derivation — and the announced session-ephemeral key
 *   with its fingerprint.
 *
 * This module imports NOTHING from roomManager (the room transport's home):
 * roomManager, signalChannel and the tests all depend on the interface
 * here — a one-way dependency that keeps the swarm managers decoupled.
 */

/** Which backing swarm a transport rides — parity tests table on this. */
export type DmTransportKind = 'room' | 'signal'

/**
 * A peer's announced session-ephemeral key (the `ephkeys` announce, spec
 * §12.1) with its derived fingerprint. Crypto-trust only: never pinned,
 * never displayed — the long-lived identity key stays the TOFU anchor.
 */
export interface PeerEphemeralKey {
  readonly rawKey: Uint8Array
  readonly fingerprint: string
}

/**
 * A peer's announced long-lived identity key (the `keys` announce, §9.1)
 * with its keys-derived fingerprint. Issue #138: the raw key feeds the v3
 * derivation's identity×ephemeral ECDH terms; the fingerprint stays the
 * displayed/pinned TOFU anchor.
 */
export interface PeerIdentityKey {
  readonly rawKey: Uint8Array
  readonly fingerprint: string
}

export interface DmTransport {
  readonly kind: DmTransportKind
  /**
   * The store channel key this transport feeds: the Trystero peerId for the
   * room backing (`dms[peerId]`), the canonical identity fingerprint for the
   * signal backing (`dms[fp]`).
   */
  readonly channelKey: string
  /** The transport-level address of the peer (envelope `to`, send target). */
  readonly peerId: string
  /** RF-04 availability recomputed on every call — never cached. */
  available(): boolean
  /** The keys-derived identity fingerprint (TOFU anchor), null when unknown. */
  peerIdentityFingerprint(): string | null
  /**
   * The announced raw identity public key with its fingerprint, null when
   * the `keys` announce has not landed (issue #138: feeds the v3
   * derivation's identity×ephemeral ECDH terms).
   */
  peerIdentityKey(): PeerIdentityKey | null
  /** The announced session-ephemeral key, null when unknown (legacy v1 peer). */
  peerEphemeralKey(): PeerEphemeralKey | null
  /** Sends the SEALED v2 `dm` Envelope, directed at the peer. */
  sendDmEnvelope(envelope: Envelope): void
  /** §7.1 DM typing signal, directed, flagged `dm: true`. */
  sendTyping(on: boolean): void
  /** §7.1 delivery receipt batch, directed at the author. */
  sendReceipts(ids: string[]): void
}

/**
 * The shared half of the DM send path (spec §9.2, issue #138): resolves the
 * cached v3 key — the ephemeral-ephemeral ECDH PLUS the two identity×
 * ephemeral ECDH terms, with both fingerprint pairs (identity and ephemeral)
 * bound into the HKDF salt — over the session-ephemeral pairs. The
 * session-ephemeral keypair is generated lazily on first use — AFTER the
 * guards, so a refused derivation never triggers a pointless keygen.
 * Returns null when the peer's identity key/fingerprint or ephemeral key
 * has not landed (an older build that never announced them can never open
 * a v3 dm) or on crypto failure — never throws.
 */
export async function deriveDmSessionKey(
  ownIdentityFingerprint: string,
  ownIdentityPrivateKey: CryptoKey,
  transport: DmTransport,
): Promise<CryptoKey | null> {
  const theirId = transport.peerIdentityKey()
  const eph = transport.peerEphemeralKey()
  if (theirId === null || eph === null) return null
  try {
    const session = await ensureEphemeralSession()
    return await getCachedDmKeyV3(
      ownIdentityPrivateKey,
      session.keypair.privateKey,
      theirId.rawKey,
      eph.rawKey,
      ownIdentityFingerprint,
      theirId.fingerprint,
      session.fingerprint,
      eph.fingerprint,
    )
  } catch {
    return null
  }
}
