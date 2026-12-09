import { useEffect, useMemo, useState } from 'react'
import { useT } from '../../i18n/index'
import { formatCallDuration, useCall } from '../../hooks/useCall'
import type { CallTier } from '../../lib/p2p/call'
import { useAppStore } from '../../stores/useAppStore'
import { useUiStore } from '../../stores/useUiStore'
import { CallControls, CallExpandButton } from './CallControls'
import { resolveCallPeerIdentity } from './callPeer'

/**
 * Issue #320 (task 4) — the per-conversation call strip (the transfer-strip
 * slot): the live call's state line, the measured quality indicator, the
 * honest-state lines and the shared control row, rendered under the DM
 * feed for the conversation whose transport peer is on the call. Props are
 * the TRANSPORT peerId (the engine's session key) — ChatLayout resolves it
 * per conversation (the room channel key IS the transport id; the signal
 * channel resolves through its swarm seam), so this component stays
 * store-agnostic.
 *
 * Honest-state discipline (R7 — measured evidence only):
 *  - The quality indicator renders NOTHING without evidence: no ladder row
 *    for the peer (no accept yet), no reading at all. With evidence, the
 *    tier label is text + a 3-segment glyph (the shape; never color alone)
 *    and the reason line renders only from the engine's measured flags —
 *    `parked` names the audio-only floor honestly, a `'bad'` verdict gets
 *    the generic strain wording (the verdict is one flag; no richer claim),
 *    an unknown verdict renders the tier alone. The engine's `'offline'`
 *    hint (issue #320 task 5 — a live call during a local network outage)
 *    renders the visible warning line; it is a warning, never an
 *    auto-cancel: the call stays up and the peer-leave 'failed' end is the
 *    honest terminator if the peer truly vanished.
 *  - "You're on TURN" renders only when EVERY shared room's measured
 *    link path for this peer determinably says 'relay' (the store's
 *    transport samples) — mixed or unknown evidence renders nothing, and a
 *    signal DM (no room rows) never renders it: omitted, not guessed.
 *  - The ended row renders ONE honest line: the recorded timeout hint
 *    ("older build"), the typed end reason, or the duration line — and the
 *    ended line is session-only (memory-only; the engine replaces it on the
 *    next invite to that peer). An `'offline'` hint never reaches the ended
 *    slot's wording: only `'timeout'` is special-cased there, so an
 *    offline-dropped call reports its typed end reason (usually 'failed').
 *
 * The duration ticker is the ONLY timer of the call UI: a 1 s interval
 * armed strictly while THIS bar renders an active call, cleared on phase
 * change/unmount.
 */

/** Tier → filled segments of the 3-segment glyph (audio-only = 0 filled). */
const TIER_SEGMENTS: Record<CallTier, number> = {
  'audio-only': 0,
  low: 1,
  medium: 2,
  high: 3,
}

/** The tier's label key (the glyph rides along; never color alone). */
const TIER_LABEL_KEYS: Record<CallTier, 'call.quality.high' | 'call.quality.medium' | 'call.quality.low' | 'call.quality.audioOnly'> = {
  high: 'call.quality.high',
  medium: 'call.quality.medium',
  low: 'call.quality.low',
  'audio-only': 'call.quality.audioOnly',
}

/**
 * Whether the relayed-media line may render: every shared room that has a
 * MEASURED link path for this peer must say 'relay'. A single 'direct'
 * reading, unknown entries or no evidence at all → false (omit honestly).
 */
function isPeerOnRelayedPaths(peerId: string): boolean {
  const rooms = useAppStore.getState().rooms
  let relay = 0
  let direct = 0
  for (const room of Object.values(rooms)) {
    if (room.peers.some((peer) => peer.id === peerId)) {
      const path = room.linkPaths?.[peerId]
      if (path === 'relay') relay += 1
      if (path === 'direct') direct += 1
    }
  }
  return relay > 0 && direct === 0
}

export function CallBar({ peerId }: { peerId: string }) {
  const t = useT()
  const call = useCall()
  const { snapshot } = call
  const openOverlay = useUiStore((state) => state.openCallOverlay)
  const session = snapshot.sessions[peerId]
  const identity = useMemo(() => resolveCallPeerIdentity(peerId), [peerId])
  const nick = identity?.nick ?? ''

  // The 1 s duration ticker, armed ONLY while the call is active (the
  // ContactFlow waiting-clock mold: the clock lives in the effect — the
  // react-hooks purity rule forbids Date.now() mid-render — the interval
  // is the only writer, and the activation render shows 00:00 for under a
  // second until the first tick).
  const [elapsedMs, setElapsedMs] = useState(0)
  const active = session?.phase === 'active'
  const activeAt = session?.activeAt ?? null
  useEffect(() => {
    if (!active || activeAt === null) return
    const id = setInterval(() => setElapsedMs(Math.max(0, Date.now() - activeAt)), 1_000)
    return () => clearInterval(id)
  }, [active, activeAt])

  if (session === undefined) return null

  // ------------------------------------------------------------------
  // The ended-line slot: one honest line for a terminal row.
  // ------------------------------------------------------------------
  if (session.phase === 'ended') {
    const hint = snapshot.hints[peerId]
    let line: string
    if (hint === 'timeout') {
      line = t('call.reason.timeout')
    } else {
      switch (session.endReason) {
        case 'declined':
          line = t('call.reason.declined')
          break
        case 'busy':
          line = t('call.reason.busy')
          break
        case 'failed':
          line = t('call.reason.failed')
          break
        case 'unsupported':
          line = t('call.reason.unsupported')
          break
        default: {
          const duration =
            session.activeAt !== null && session.endedAt !== null
              ? formatCallDuration(session.endedAt - session.activeAt)
              : null
          line =
            duration !== null
              ? t('call.ended.duration', { duration })
              : t('call.ended.plain')
        }
      }
    }
    return (
      <div
        role="status"
        className="flex items-center gap-2 border-b border-border bg-surface px-3 py-1.5"
      >
        <p className="text-xs text-muted">{line}</p>
      </div>
    )
  }

  // ------------------------------------------------------------------
  // Live phases. The inbound ring renders through the global card, so the
  // bar stays out of its way; ringing-out/connecting/active render here.
  // ------------------------------------------------------------------
  if (session.phase === 'ringing-in') return null

  const quality = snapshot.quality[peerId]
  const parked = quality?.parked === true
  const strain = quality?.verdict === 'bad'
  // The engine's offline hint (issue #320 task 5): the local network went
  // down during this live call. Honest and visible; the stats loop keeps
  // running engine-side (no evidence → no decisions) and no auto-cancel
  // ever fires from here.
  const offline = snapshot.hints[peerId] === 'offline'

  const stateLine =
    session.phase === 'ringing-out'
      ? t('call.state.ringingOut')
      : session.phase === 'connecting'
        ? t('call.state.connecting')
        : null

  return (
    <div className="flex flex-col gap-1.5 border-b border-border bg-surface px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="text-sm font-medium">{nick}</p>
        {stateLine !== null && (
          <p className="text-xs text-muted" role="status">
            {stateLine}
          </p>
        )}
        {active && activeAt !== null && (
          <p className="text-xs text-muted tabular-nums" role="status">
            {formatCallDuration(elapsedMs)}
          </p>
        )}
        {active && isPeerOnRelayedPaths(peerId) && (
          <p className="text-xs text-muted">{t('call.onTurn')}</p>
        )}
        {quality !== undefined && (
          <div className="flex items-center gap-1.5">
            {/* The 3-segment glyph: filled segments per tier — the SHAPE
                half of the honest indicator (the text is the other half;
                never color alone). audio-only renders the empty frame. */}
            <span aria-hidden="true" className="inline-flex items-end gap-0.5">
              {[0, 1, 2].map((segment) => {
                const filled = segment < (TIER_SEGMENTS[quality.tier] ?? 0)
                return (
                  <span
                    key={segment}
                    className={`w-1.5 rounded-sm ${filled ? 'bg-accent' : 'bg-border'}`}
                    style={{ height: `${4 + segment * 3}px` }}
                  />
                )
              })}
            </span>
            <span className="text-xs text-muted">{t(TIER_LABEL_KEYS[quality.tier])}</span>
          </div>
        )}
      </div>
      {parked && <p className="text-xs text-muted">{t('call.quality.weakConnection')}</p>}
      {strain && !parked && <p className="text-xs text-muted">{t('call.quality.strain')}</p>}
      {offline && (
        <p className="text-xs text-muted" role="status">
          {t('call.quality.offline')}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CallControls
          peerId={peerId}
          snapshot={snapshot}
          onToggleMicrophone={call.toggleMicrophone}
          onToggleCamera={call.toggleCamera}
          onHangup={call.hangup}
        />
        {/* Issue #333 (task 2): the visible labeled expand control — a
            granted-'av' session reads "Show video"; `grantedMedia` is null
            until the accept lands, so pre-active rows show the generic
            wording (honest, not guessed). */}
        <CallExpandButton grantedVideo={session.grantedMedia === 'av'} onExpand={() => openOverlay()} />
      </div>
    </div>
  )
}
