import { displayFingerprint } from '../../lib/crypto/identity'
import type { TranslationKey } from '../../i18n/index'
import type { CallTier } from '../../lib/p2p/call'
import { getSignalPresence, signalDmTransport } from '../../lib/p2p/signalChannel'
import type { PlaceCallOutcome } from '../../lib/p2p/roomManager'
import { useAppStore, type DmChannel } from '../../stores/useAppStore'

/** The `useT` translate signature (locale-live; passed in, never stored). */
type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string

/**
 * Issue #320 (task 4) — the two look-ups the call UI needs that the engine
 * deliberately does not answer (R1: the engine never reads the store):
 *
 *  - `callTargetForChannel` maps a DM channel (the STORE row) to the
 *    TRANSPORT peerId the engine keys its sessions by. Room-backed channels
 *    are keyed by the Trystero peerId (the same string the engine uses);
 *    signal-swarm channels are keyed by the canonical fingerprint, so the
 *    transport peerId resolves live through the signal swarm's existing
 *    `signalDmTransport` seam (null while the swarm is off or the peer's
 *    keys have not landed — an honest "no call"). Manual channels have no
 *    transport at all: null, always.
 *  - `resolveCallPeerIdentity` maps a TRANSPORT peerId back to a display
 *    name + fingerprint for the card/bar/overlay wording, from EXISTING
 *    seams only (the room-backed DM row, the room peer lists, the signal
 *    presence + the fp-keyed channel rows). Omitting honestly (nulls) is a
 *    valid result — the UI renders without the name rather than guessing.
 */

export interface CallPeerIdentity {
  /** The peer's display nickname, null when no seam resolves one. */
  nick: string | null
  /** The display (spaced 8×4) fingerprint, null when unresolved. */
  fingerprintDisplay: string | null
}

/**
 * The quality tier's label key — the ONE tier naming of the call UI: the
 * CallBar renders it beside its 3-segment glyph, and the stats HUD's
 * live-call row reuses it verbatim (issue #342 task 4 — one vocabulary,
 * never a fork; an 'unknown' verdict renders this label alone).
 */
export const TIER_LABEL_KEYS: Record<
  CallTier,
  'call.quality.high' | 'call.quality.medium' | 'call.quality.low' | 'call.quality.audioOnly'
> = {
  high: 'call.quality.high',
  medium: 'call.quality.medium',
  low: 'call.quality.low',
  'audio-only': 'call.quality.audioOnly',
}

/**
 * The transport peerId a call to this DM channel must target, or null when
 * the channel has no call-capable transport (manual) or the backing swarm
 * cannot currently reach the peer (signal, keys not landed / swarm off).
 */
export function callTargetForChannel(channel: DmChannel): string | null {
  // Issue #97 — manual channels have no transport: no call surface, ever.
  if (channel.manual === true) return null
  // Issue #105 — signal channels are store-keyed by the canonical fp; the
  // transport peerId resolves through the swarm's own seam (null while the
  // swarm is off or the peer's announced keys have not landed).
  if (channel.global === true) return signalDmTransport(channel.peerId)?.peerId ?? null
  // Room-backed: the store key IS the Trystero transport peerId.
  return channel.peerId
}

/** Whether a DM channel row is signal-backed (store-keyed by fingerprint). */
function isSignalChannel(channel: DmChannel | undefined): boolean {
  return channel?.global === true
}

export function resolveCallPeerIdentity(transportId: string): CallPeerIdentity {
  const state = useAppStore.getState()

  // 1. Room-backed DM channel: keyed by the same transport id, and it is
  //    the richest row (announced nick + pinned fingerprint).
  const dm = state.dms[transportId]
  if (dm !== undefined && !isSignalChannel(dm)) {
    return {
      nick: dm.peerNick,
      fingerprintDisplay: dm.peerFingerprint !== null ? displayFingerprint(dm.peerFingerprint) : null,
    }
  }

  // 2. Any active room's peer list (a call to a peer whose DM channel is
  //    not open yet — the peer-menu entry point before openDm lands).
  for (const room of Object.values(state.rooms)) {
    const peer = room.peers.find((candidate) => candidate.id === transportId)
    if (peer !== undefined) {
      return {
        nick: peer.nickname,
        fingerprintDisplay: peer.fingerprint !== null ? displayFingerprint(peer.fingerprint) : null,
      }
    }
  }

  // 3. The signal swarm: scan the presence and match the transport peerId
  //    through the swarm's own seam; the fp-keyed channel row (when open)
  //    supplies the pinned fingerprint.
  for (const entry of getSignalPresence()) {
    if (signalDmTransport(entry.fp)?.peerId !== transportId) continue
    const channel = state.dms[entry.fp]
    return {
      nick: entry.nick,
      fingerprintDisplay:
        channel?.peerFingerprint !== null && channel?.peerFingerprint !== undefined
          ? displayFingerprint(channel.peerFingerprint)
          : displayFingerprint(entry.fp),
    }
  }

  return { nick: null, fingerprintDisplay: null }
}

/**
 * The honest copy for a typed place-call refusal (the DmHeader button and
 * the peer menu share it): every engine refusal names its own line — never
 * a silently swallowed click.
 */
export function placeCallRefusalText(
  reason: Extract<PlaceCallOutcome, { ok: false }>['reason'],
  t: Translate,
): string {
  switch (reason) {
    case 'no-peer':
      return t('call.error.peerUnavailable')
    case 'media-unavailable':
      return t('call.error.mediaUnavailable')
    case 'in-call':
      return t('call.error.inCall')
    case 'cooldown':
      return t('call.error.cooldown')
  }
}
