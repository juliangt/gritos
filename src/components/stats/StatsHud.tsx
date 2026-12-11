import { useEffect, useRef, useState, type ReactElement } from 'react'
import { useStatsHud } from '../../hooks/useStatsHud'
import { useLiveNetworkStatus } from '../../hooks/useLiveNetworkStatus'
import { useMediaQuery } from '../../hooks/useMediaQuery'
import { useAppStore, type Peer, type Room } from '../../stores/useAppStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { formatByteCount, type WireBytesSample } from '../../lib/p2p/statsHud'
import type { LinkPath } from '../../lib/p2p/transportStats'
import { tPlural, useT, type TranslationKey } from '../../i18n/index'
import { HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { ChevronDownIcon } from '../common/icons'
import { LatencyMark } from '../common/LatencyMark'
import { TIER_LABEL_KEYS } from '../call/callPeer'

/**
 * The floating stats HUD (issue #321, task 4 — spec §12.9): an opt-in
 * collapsible widget reporting the session's live statistics in ONE place —
 * relay rows, peers per room with expandable per-peer detail, message /
 * file counters, wire bytes, handshake failures, rooms/DMs and uptime.
 *
 * Rules it serves:
 *
 * - R1 one seam: the snapshot comes from `useStatsHud` (which bridges the
 *   roomManager engine AND owns the enable gate); the relay rows reuse the
 *   Live-status source (`useLiveNetworkStatus` — read-only polling, never
 *   a probe); latency/link facts read what the store ALREADY holds (the
 *   RF-06 loop and the #295 sampler write them). This component never
 *   touches RTC. Issue #342 (task 4): the same bridge also delivers the
 *   call engine's plain snapshot (`getCallSnapshot` — the §12.9 parity,
 *   no media surface is read) beside the stats snapshot, plus the read
 *   instant, so the live-call rows derive durations as plain state math.
 * - Counts only, never content: peer labels are the nicknames the app
 *   already shows; no message text, no file names, ever.
 * - Measured honesty (R3 / the #295 discipline): an undeterminable fact
 *   renders NOTHING — no wire-bytes section when no reading is
 *   determinable, no link fragment for an 'unknown' path, no relay section
 *   when there is no live fact at all — while counter zeros are facts
 *   (event-driven counters measured zero, a "0 files sent" is true).
 *   Wire-byte resets render the "reset on reconnect" note, never smoothed
 *   continuity, and the snapshot's `signal` pseudo-room fold is never
 *   rendered as a room (its DM traffic already counts inside the totals
 *   and the aggregate wire bytes; room rows come from the STORE's rooms).
 *   The live-call rows follow the same rule: granted media (the truth)
 *   renders only once an accept set it — never the invite's request; the
 *   duration renders only from `activeAt`; the quality row renders the
 *   applied tier's CallBar label alone (an 'unknown' verdict fabricates no
 *   verdict line).
 * - Light (R6): the hook throttles reads to ≤ 1 Hz; the widget holds no
 *   timer of its own (the relay poll is `useLiveNetworkStatus`'s existing
 *   5 s cadence, reused as-is; the live call's duration refresh rides the
 *   engine's own notifications through the same throttle).
 * - a11y: the chip is one keyboard-reachable toggle (≥ 40 px hit area)
 *   with `aria-expanded`/`aria-controls`; `Esc` collapses (yielding to any
 *   modal dialog and to editable fields outside the widget — the #318
 *   board pattern) and returns focus to the toggle; NO `aria-live`
 *   anywhere (no per-tick announcements — the panel reads on focus); no
 *   animation beyond the established `gritos-fade-in` (reduced-motion
 *   gated in index.css); every state rides shape + text, never color
 *   alone (the relay dots reuse the live-status vocabulary; degraded
 *   latency renders the established hollow mark).
 * - Layout: the wrapper is `pointer-events-none` — only the widget itself
 *   is `pointer-events-auto`, so the floating box never blocks the UI
 *   underneath. Z-order sits BELOW the app's overlays: the mobile drawer
 *   and board panel (z-30), the modals (z-40) and the toasts (z-50) all
 *   paint above the widget (z-20). Open decision 4: fixed corner, no
 *   dragging. Open decision 5: per-peer detail collapsed behind each peer
 *   row. Expanded state is session-only component state (collapsed
 *   default, no persistence). Compact viewports (ChatLayout's breakpoint,
 *   read through `useMediaQuery`) start collapsed AND re-collapse when the
 *   viewport crosses into the compact range while open; there the widget
 *   also moves to the toasts' top-center slot (the UpdateToast precedent —
 *   bottom-right is the phone composer's Send button), where the z-order
 *   keeps drawer, modals and toasts above it.
 */

/**
 * ChatLayout's MOBILE_QUERY verbatim (the §10.1 compact breakpoint): the
 * same viewport reading drives the chip-by-default behavior, while the
 * compact placement classes key off the `compact-shell` CSS variant that
 * mirrors it (one breakpoint per medium, like the toasts).
 */
const STATS_HUD_COMPACT_QUERY = '(max-width: 960px), (max-height: 500px)'

/** The panel's aria-controls id (one instance per app — a stable id is safe). */
const PANEL_ID = 'stats-hud-panel'

/**
 * The relay-row shape vocabulary, copied from the LiveStatusSection mold
 * (audit A8/C8: solid dot = connected, hollow ring = offline; the adjacent
 * text carries the state, the mark is aria-hidden): same tokens, so both
 * surfaces read identically.
 */
const RELAY_OPEN_DOT_CLASSES = 'inline-block h-2 w-2 shrink-0 rounded-full bg-success'
const RELAY_CLOSED_RING_CLASSES =
  'inline-block h-2 w-2 shrink-0 rounded-full border-[1.5px] border-border-strong'

/**
 * The per-peer link-path vocabulary reuses the header's `chat.link*` keys
 * (the #295 task-3 set, no duplicates). 'unknown' has NO entry — an
 * undeterminable path renders nothing, never a guess (R3).
 */
const PEER_LINK_KEYS: Partial<Record<LinkPath, TranslationKey>> = {
  direct: 'chat.linkDirect',
  relay: 'chat.linkRelay',
}

/** Deterministic room order: by name, then id (the live-status mold). */
function byRoomName(a: Room, b: Room): number {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * Session uptime, rendered as literal `d/h/m/s` unit letters (the feed's
 * HH:MM precedent: numeric formatting, not prose — no i18n round-trip).
 * Only the two most significant units render, so the line stays compact
 * at every session age.
 */
function formatUptime(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const days = Math.floor(totalSeconds / 86_400)
  const hours = Math.floor(totalSeconds / 3_600) % 24
  const minutes = Math.floor(totalSeconds / 60) % 60
  const seconds = totalSeconds % 60
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${minutes}m`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

/** One label/value row of the panel: the muted label names the fact, the
 * value carries it. */
function StatRow(props: { label: string; value: string }) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="min-w-0 flex-1 text-muted">{props.label}</span>
      <span className="shrink-0 font-mono">{props.value}</span>
    </div>
  )
}

/** One expandable per-peer row (open decision 5): the visible label is the
 * peer's nickname — an already-visible label, never content — and
 * expanding reveals the MEASURED facts only: the RF-06 latency mark (the
 * established hollow ring when there is no measurement), the determinable
 * link path ('unknown' omitted) and the wire bytes with the reset note. */
function PeerRow(props: {
  peer: Peer
  index: number
  linkPath: LinkPath | undefined
  wire: WireBytesSample | undefined
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const detailId = `stats-hud-peer-${props.index}`
  const sent = props.wire === undefined ? undefined : formatByteCount(props.wire.bytesSent)
  const received = props.wire === undefined ? undefined : formatByteCount(props.wire.bytesReceived)
  const linkKey = props.linkPath === undefined ? undefined : PEER_LINK_KEYS[props.linkPath]
  const measured = props.peer.latencyMs !== null && props.peer.degraded !== true
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={detailId}
        title={open ? t('stats.peerCollapseTitle') : t('stats.peerExpandTitle')}
        onClick={() => setOpen((value) => !value)}
        className={
          buttonStyle('ghost', 'min-h-6 gap-1 rounded-md px-1 py-0.5 text-left text-xs') +
          (open ? ' font-medium' : '')
        }
      >
        <span className="min-w-0 flex-1 truncate">{props.peer.nickname}</span>
        <ChevronDownIcon size={12} className={open ? 'rotate-180' : ''} />
      </button>
      {open && (
        <div id={detailId} className="flex flex-col items-start gap-1 pb-1 pl-3">
          {/* RF-06 latency: the same mark the peer list renders — shape +
              text (band label in the accessible name, plain ms beside it
              when measured), degraded rides the hollow no-data mark. */}
          <span className="flex items-center gap-1.5">
            <LatencyMark latencyMs={props.peer.latencyMs} degraded={props.peer.degraded} />
            {measured && <span className="font-mono">{props.peer.latencyMs} ms</span>}
          </span>
          {linkKey !== undefined && <span>{t(linkKey)}</span>}
          {sent !== undefined && received !== undefined && (
            <span className="flex flex-wrap gap-x-2 font-mono">
              <span>{t('stats.wireOutFragment', { bytes: sent })}</span>
              <span>{t('stats.wireInFragment', { bytes: received })}</span>
            </span>
          )}
          {props.wire?.reset === true && (
            <span className="text-muted">{t('stats.wireResetNote')}</span>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * The widget. Mounted by App ONLY while `settings.statsHud` is on — the
 * conditional mount is the off switch (an unmounted HUD holds no hook, no
 * timer, no subscription: R4's "off means off" ends at the JSX gate).
 */
export function StatsHud(): ReactElement {
  const t = useT()
  const { stats: snapshot, call, readAt } = useStatsHud()
  const live = useLiveNetworkStatus()
  const rooms = useAppStore((state) => state.rooms)
  const trackers = useSettingsStore((state) => state.settings.trackers)
  const compact = useMediaQuery(STATS_HUD_COMPACT_QUERY)
  // Session-only (open decision 4): collapsed default, memory-only, gone on
  // reload — no persistence, no storage key (R2).
  const [expanded, setExpanded] = useState(false)
  const toggleRef = useRef<HTMLButtonElement>(null)

  // Chip by default on compact viewports: crossing INTO the compact range
  // re-collapses an open panel. This is React's documented "adjust state
  // when a prop changes" render-time pattern (no effect, no cascading
  // render): it keys on the media FLIP, so a manual expansion inside one
  // medium is never overridden.
  const [prevCompact, setPrevCompact] = useState(compact)
  if (compact !== prevCompact) {
    setPrevCompact(compact)
    if (compact) setExpanded(false)
  }

  // Esc collapses — the #318 board pattern: yield to any modal dialog
  // layered above (the HUD is z-20, below modals) and to editable fields
  // outside the widget (Esc there cancels the field's own affordance
  // first), then return focus to the chip toggle (the disclosure's opener).
  useEffect(() => {
    if (!expanded) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('[role="dialog"][aria-modal="true"]') !== null) return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') &&
        !toggleRef.current?.parentElement?.contains(target)
      ) {
        return
      }
      setExpanded(false)
      toggleRef.current?.focus()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [expanded])

  const sortedRooms = Object.values(rooms).sort(byRoomName)
  const totalPeers = sortedRooms.reduce((sum, room) => sum + room.peers.length, 0)
  // The chip's aggregate latency: the mean over peers with a measured,
  // non-degraded RTT — a fact about the measured peers, rendered only when
  // at least one exists (never a guessed 0 ms).
  let latencySum = 0
  let latencyCount = 0
  for (const room of sortedRooms) {
    for (const peer of room.peers) {
      if (peer.latencyMs !== null && peer.degraded !== true) {
        latencySum += peer.latencyMs
        latencyCount += 1
      }
    }
  }
  const avgLatency = latencyCount > 0 ? Math.round(latencySum / latencyCount) : null

  // Per-peer rows with render-stable detail ids (index-based — the list is
  // rebuilt per render, the ids only need uniqueness at a time).
  let peerCursor = 0
  const roomBlocks = sortedRooms.map((room) => ({
    room,
    fold: snapshot.rooms[room.id],
    peers: room.peers.map((peer) => ({ peer, index: peerCursor++ })),
  }))

  // The relays section renders only with a live fact: rows when the pool
  // holds sockets; the defaults note when nothing is configured AND nothing
  // is pooled (the LiveStatusSection branch, reusing its hint verbatim);
  // configured-but-not-pooled renders NOTHING — no honest fact exists yet.
  const relaysVisible = live.relays.length > 0 || trackers.length === 0
  const counters = snapshot.counters
  const wire = snapshot.wireBytes
  const wireSent = wire === undefined ? undefined : formatByteCount(wire.bytesSent)
  const wireReceived = wire === undefined ? undefined : formatByteCount(wire.bytesReceived)
  // The live call's plain facts (issue #342 task 4): pure reads of the
  // bridge state — the direction/media/duration come from the session row
  // (grantedMedia is the truth; the duration is state math against the
  // read instant, never a mid-render clock) and the tier label reuses the
  // CallBar vocabulary verbatim. A missing fact omits its row (R3).
  const liveSession = call.livePeerId !== null ? call.sessions[call.livePeerId] : undefined
  const liveQuality = call.livePeerId !== null ? call.quality[call.livePeerId] : undefined

  return (
    // The wrapper paints nothing and intercepts nothing: pointer-events
    // re-enable ONLY on the widget below (its bounding box never blocks
    // the UI underneath).
    <div className="pointer-events-none fixed bottom-4 right-4 z-20 flex flex-col items-end compact-shell:top-safe-24 compact-shell:bottom-auto compact-shell:left-1/2 compact-shell:right-auto compact-shell:w-fit compact-shell:items-center">
      <div className="pointer-events-auto flex flex-col">
        <button
          ref={toggleRef}
          type="button"
          aria-expanded={expanded}
          aria-controls={PANEL_ID}
          aria-label={expanded ? t('stats.collapseTitle') : t('stats.expandTitle')}
          title={expanded ? t('stats.collapseTitle') : t('stats.expandTitle')}
          onClick={() => setExpanded((value) => !value)}
          className={buttonStyle('secondary', 'gap-1.5 rounded-full px-3 text-xs shadow-elevated-sm') + ` ${HIT_AREA}`}
        >
          {/* Shape + text: the chevron flips with the state (a static
              swap — no transition), the visible title stays put. */}
          <ChevronDownIcon size={14} className={expanded ? 'rotate-180' : ''} />
          <span className="font-medium">{t('stats.chipTitle')}</span>
          {!expanded && (
            <>
              <span aria-hidden="true" className="text-muted">
                ·
              </span>
              <span className="text-muted">{tPlural('common.peerCount', totalPeers)}</span>
              {avgLatency !== null && (
                <>
                  <span aria-hidden="true" className="text-muted">
                    ·
                  </span>
                  <span className="text-muted">{t('stats.chipLatency', { ms: avgLatency })}</span>
                </>
              )}
            </>
          )}
        </button>

        {expanded && (
          <div
            id={PANEL_ID}
            role="region"
            aria-label={t('stats.panelLabel')}
            className="gritos-fade-in mt-1 flex max-h-[60dvh] w-64 flex-col gap-1.5 overflow-y-auto rounded-lg border border-border-strong bg-surface p-2.5 text-xs shadow-elevated-md"
          >
            {/* The honest netWatch state (R3): visible note, not frozen
                numbers pretending to be live. */}
            {snapshot.online === false && (
              <p className="border-l-2 border-warning pl-2 text-muted">{t('stats.offlineNote')}</p>
            )}

            {relaysVisible && (
              <div className="flex flex-col gap-1">
                <p className="font-semibold">{t('stats.relaysHeading')}</p>
                {live.relays.map((relay) => (
                  <div key={relay.url} className="flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className={relay.open ? RELAY_OPEN_DOT_CLASSES : RELAY_CLOSED_RING_CLASSES}
                    />
                    <span className="min-w-0 flex-1 truncate font-mono">{relay.url}</span>
                    <span className="shrink-0 text-muted">
                      {relay.open ? t('settings.relayRowOpen') : t('settings.relayRowClosed')}
                    </span>
                  </div>
                ))}
                {live.relays.length === 0 && trackers.length === 0 && (
                  <p className="text-muted">{t('settings.emptyTrackersHint')}</p>
                )}
              </div>
            )}

            {/* The session summary: the peers total (store rooms), the
                engine's joined/open counts (facts at read time), uptime. */}
            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap gap-x-2 gap-y-0.5">
                <span>{tPlural('common.peerCount', totalPeers)}</span>
                <span aria-hidden="true" className="text-muted">
                  ·
                </span>
                <span>{tPlural('stats.roomsCount', snapshot.roomsJoined ?? 0)}</span>
                <span aria-hidden="true" className="text-muted">
                  ·
                </span>
                <span>{tPlural('stats.dmsCount', snapshot.dmsOpen ?? 0)}</span>
              </div>
              {snapshot.uptimeMs !== undefined && (
                <StatRow label={t('stats.uptimeLabel')} value={formatUptime(snapshot.uptimeMs)} />
              )}
            </div>

            {/* Event-driven counters: zeros are facts here — a session that
                sent nothing measured zero. The DM rows are a SUBSET of the
                totals (open decision 2); control is its own pair. */}
            <div className="flex flex-col gap-1">
              <StatRow label={t('stats.messagesInLabel')} value={String(counters.messagesIn)} />
              <StatRow label={t('stats.messagesOutLabel')} value={String(counters.messagesOut)} />
              <StatRow label={t('stats.dmInLabel')} value={String(counters.dmMessagesIn)} />
              <StatRow label={t('stats.dmOutLabel')} value={String(counters.dmMessagesOut)} />
              <StatRow label={t('stats.controlInLabel')} value={String(counters.controlIn)} />
              <StatRow label={t('stats.controlOutLabel')} value={String(counters.controlOut)} />
              <StatRow
                label={t('stats.filesSentLabel')}
                value={
                  counters.filesSent === 0
                    ? '0'
                    : `${counters.filesSent} · ${
                        formatByteCount(counters.fileBytesSent) ?? String(counters.fileBytesSent)
                      }`
                }
              />
              <StatRow
                label={t('stats.filesReceivedLabel')}
                value={
                  counters.filesReceived === 0
                    ? '0'
                    : `${counters.filesReceived} · ${
                        formatByteCount(counters.fileBytesReceived) ?? String(counters.fileBytesReceived)
                      }`
                }
              />
              {/* Count-only endings above zero only — diagnostics, not
                  alarm (the handshake-failure discipline). */}
              {counters.filesAborted > 0 && (
                <StatRow label={t('stats.filesAbortedLabel')} value={String(counters.filesAborted)} />
              )}
              {counters.filesFailed > 0 && (
                <StatRow label={t('stats.filesFailedLabel')} value={String(counters.filesFailed)} />
              )}
            </div>

            {/* Call counters (issue #342 task 4): the session's call
                transitions, zeros rendering as the facts they are — a
                session that placed no calls measured zero (the same
                event-driven discipline as the message rows above, unlike
                the count-only file endings). Talk time is the engine's
                measured sum over ACTIVE calls, in the uptime format (the
                panel's one duration vocabulary). */}
            <div className="flex flex-col gap-1">
              <StatRow label={t('stats.callPlacedLabel')} value={String(counters.callsPlaced)} />
              <StatRow label={t('stats.callAnsweredLabel')} value={String(counters.callsAnswered)} />
              <StatRow label={t('stats.callDeclinedLabel')} value={String(counters.callsDeclined)} />
              <StatRow label={t('stats.callMissedLabel')} value={String(counters.callsMissed)} />
              <StatRow label={t('stats.callFailedLabel')} value={String(counters.callsFailed)} />
              <StatRow label={t('stats.callTalkLabel')} value={formatUptime(counters.callsTalkMs)} />
            </div>

            {/* The live call (issue #342 task 4): rendered only while a
                call is live — the section appears and disappears with it.
                Plain rows, no aria-live (the panel reads on focus); every
                row is a measured fact or omitted: granted media (never the
                invite's request) only once an accept set it, the duration
                only from `activeAt` at the bridge's read instant, and the
                applied tier with CallBar's exact label — an 'unknown'
                verdict fabricates no verdict line. */}
            {liveSession !== undefined && (
              <div className="flex flex-col gap-1">
                <p className="font-semibold">{t('stats.callLiveHeading')}</p>
                <StatRow
                  label={t('stats.callDirectionLabel')}
                  value={t(liveSession.direction === 'in' ? 'stats.callDirectionIn' : 'stats.callDirectionOut')}
                />
                {liveSession.grantedMedia !== null && (
                  <StatRow
                    label={t('stats.callMediaLabel')}
                    value={
                      t(liveSession.grantedMedia === 'av' ? 'call.action.videoCall' : 'call.action.voiceCall')
                    }
                  />
                )}
                {liveSession.phase === 'active' && liveSession.activeAt !== null && (
                  <StatRow
                    label={t('stats.callDurationLabel')}
                    value={formatUptime(Math.max(0, readAt - liveSession.activeAt))}
                  />
                )}
                {liveQuality !== undefined && (
                  <StatRow
                    label={t('stats.callQualityLabel')}
                    value={t(TIER_LABEL_KEYS[liveQuality.tier])}
                  />
                )}
              </div>
            )}

            {/* Wire bytes: the whole section renders nothing when no peer
                reading is determinable (a sum over nothing is not a
                measurement); the reset note shows the reconnect. */}
            {wire !== undefined && wireSent !== undefined && wireReceived !== undefined && (
              <div className="flex flex-col gap-1">
                <StatRow label={t('stats.wireOutLabel')} value={wireSent} />
                <StatRow label={t('stats.wireInLabel')} value={wireReceived} />
                {wire.reset && (
                  <p className="text-muted">{t('stats.wireResetNote')}</p>
                )}
              </div>
            )}

            {/* The Live-status source reused as-is, above zero only. */}
            {(snapshot.handshakeFailures ?? 0) > 0 && (
              <p className="text-muted">
                {tPlural('settings.handshakeFailuresCount', snapshot.handshakeFailures ?? 0)}
              </p>
            )}

            {/* Peers per room, detail collapsed per peer (open decision
                5). The snapshot's `signal` pseudo-room fold is never a room
                row: room rows come from the store, and the fold's DM
                traffic already counts in the totals and the aggregate wire
                bytes above. */}
            {roomBlocks.length > 0 && (
              <div className="flex flex-col gap-1">
                <p className="font-semibold">{t('stats.peersHeading')}</p>
                {roomBlocks.map(({ room, fold, peers }) => (
                  <div key={room.id} className="flex flex-col gap-0.5">
                    <div className="flex items-baseline gap-2">
                      <span className="min-w-0 flex-1 truncate font-medium">#{room.name}</span>
                      <span className="shrink-0 text-muted">
                        {tPlural('common.peerCount', room.peers.length)}
                      </span>
                    </div>
                    {peers.map(({ peer, index }) => (
                      <PeerRow
                        key={peer.id}
                        peer={peer}
                        index={index}
                        linkPath={room.linkPaths?.[peer.id]}
                        wire={fold?.peers[peer.id]}
                      />
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
