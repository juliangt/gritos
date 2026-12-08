import type { RoomStatus } from '../../stores/useAppStore'
import { useT, type TranslationKey } from '../../i18n/index'
import { WarningIcon } from './icons'

/**
 * Connection status dot (RF-06 / §10.1), shape-coded since audit A8 —
 * color is never the only channel (WCAG 1.4.1). Every state keeps its
 * semantic status token (audit C8, never raw Tailwind palette shades) AND
 * gets a distinct shape:
 *
 *   searching → hollow ring in warning with a transparent top arc,
 *               spinning under the motion-safe guard (audit A9's
 *               `motion-safe:` variant = the C6 reduced-motion guard);
 *               under `prefers-reduced-motion: reduce` it stays a static
 *               ring — still shape-distinct from the other two states. The
 *               spin REPLACES the old pulse: one coherent searching visual.
 *   connected → solid dot, success (the only filled circle).
 *   error     → the shared WarningIcon triangle (audit C1), danger.
 *
 * The per-peer latency marks speak the same vocabulary through LatencyMark
 * (solid dot vs hollow ring). The a11y labels are dictionary KEYS resolved
 * through `t` at render time (issue #119): a module-level string map would
 * freeze the boot locale.
 *
 * Audit H1 — a peerless room (issue #125: the §10.3 heuristic expired over
 * reachable trackers with zero peers, so the room stays `searching`) no
 * longer stacks a second alarm line under the header status text: the
 * "may be empty" nuance lives in the dot itself. The accessible name states
 * the composed state (`chat.statusSearchingPeerless`) and the tooltip
 * carries the pinned issue-#125 sentence (`chat.peerlessHint`) — the same
 * information, on demand, one visible status line. Only the `searching`
 * state composes: the latch only exists while searching (a real error or a
 * peer arrival clears it), and the plain labels stay byte-identical
 * everywhere else.
 *
 * Audit E1 — the header's error dot takes the full §10.3 sentence through
 * the optional `errorDetail` prop: the visible header line there is the
 * short `chat.statusErrorShort` label (the NetworkErrorBanner owns the
 * detail), so the dot's tooltip and accessible name carry the sentence
 * instead and nothing is lost — including after the banner is dismissed.
 * Without the prop every dot (the banner's own ones included) keeps the
 * generic `chat.statusError` label, byte-identical.
 *
 * Audit H4 — the human-first §10.3 lines keep their honest technical detail
 * on demand: the plain `searching` dot's tooltip carries the relay detail
 * the visible status line dropped (`chat.statusSearchingDetail` — "on the
 * Nostr relays"); the peerless latch still overrides it with the issue-#125
 * sentence, and `connected`/`error` keep their label as the tooltip.
 *
 * Issue #295 (task 4) — two new optional inputs, both resolved through `t`
 * at render time like every label here:
 *
 *  - `iceBlocked` (R3) — while a `searching` room latches the blocked
 *    verdict (peers found, handshakes failing over healthy relays), the
 *    dot's accessible name becomes the blocked fragment
 *    (`chat.statusIceBlocked`) and the tooltip the pinned sentence
 *    (`chat.iceBlockedTooltip`) — the #125 latch's exact pattern. The
 *    spinner shape is KEPT (Open question 2: it IS still trying; the text
 *    layers carry the verdict, no new dot shape). Blocked outranks peerless
 *    (the store latches them apart; the component stays defensive).
 *  - `linkDetail` (R6) — the composed per-peer transport counts
 *    ("2 direct P2P · 1 via TURN", lib/rooms `roomLinkDetail`): while the
 *    room is `connected` it overrides the label and tooltip like E1's
 *    `errorDetail` does for errors, so the per-peer detail survives on
 *    demand next to the summary fact in the status line. Without it every
 *    dot stays byte-identical to the pre-#295 rendering.
 *
 * Issue #301 (task 2, R2/R8) — the recovering fragment: while a `searching`
 * room latches the network-recovery flag (`netRecovering`: the browser
 * fired `offline` and the room rides out the outage with its heuristic
 * disarmed), the dot KEEPS its spinner (it IS still trying — no new dot
 * shape) and its accessible name becomes "Reconnecting…"
 * (`chat.statusNetRecovering`) with the pinned tooltip sentence
 * (`chat.netRecoveringTooltip`). Slot priority in this component mirrors
 * the banner slot's: error > iceBlocked > netRecovering > peerless — a
 * recovering room suppresses the peerless hint exactly as the watcher's
 * exclusion pass repairs it at the store level. Like the other latches the
 * fragment composes ONLY on the `searching` state: a connected room's
 * honest dot stays (the outage flips it to `searching` when the peers drop,
 * where the fragment then speaks), and an `error` outranks the latch.
 */
const STATUS_LABEL_KEYS: Record<RoomStatus, TranslationKey> = {
  searching: 'chat.statusSearching',
  connected: 'chat.statusConnected',
  error: 'chat.statusError',
}

/** Audit H4 — tooltip per state (defaults to the label when no detail key). */
const STATUS_TITLE_KEYS: Partial<Record<RoomStatus, TranslationKey>> = {
  searching: 'chat.statusSearchingDetail',
}

/** `searching` shape: the spinning ring (static ring when motion-reduced). */
const RING_CLASSES =
  'inline-block h-2 w-2 rounded-full border-[1.5px] border-warning border-t-transparent motion-safe:animate-spin'

/** `connected` shape: the solid dot — the only filled circle in the set. */
const DOT_CLASSES = 'inline-block h-2 w-2 rounded-full bg-success'

export function StatusDot({
  status,
  peerless = false,
  errorDetail,
  iceBlocked = false,
  netRecovering = false,
  linkDetail,
}: {
  status: RoomStatus
  peerless?: boolean
  /** Audit E1 — full §10.3 sentence for the header's error dot (see above). */
  errorDetail?: string
  /** Issue #295 (R3) — the room's latched blocked verdict (see above). */
  iceBlocked?: boolean
  /** Issue #301 (R2) — the room's latched recovering flag (see above). */
  netRecovering?: boolean
  /** Issue #295 (R6) — composed per-peer transport detail (see above). */
  linkDetail?: string
}) {
  const t = useT()
  // Issue #295 — the blocked verdict outranks the peerless hint (mutually
  // exclusive latches at the store level; the component stays defensive).
  // Issue #301 — the slot priority extends: iceBlocked > netRecovering >
  // peerless, the banner slot's exact order minus the fragments that never
  // speak here (the recovering room renders nothing NEW in the banner slot).
  const blockedSearching = iceBlocked && status === 'searching'
  const recoveringSearching = netRecovering && status === 'searching' && !blockedSearching
  const peerlessSearching = peerless && status === 'searching' && !blockedSearching && !recoveringSearching
  // Audit E1 — the detail overrides only in the `error` state (the only one
  // ChatHeader passes it for); every other dot resolves the label keys.
  const detail = status === 'error' && errorDetail !== undefined ? errorDetail : null
  // Issue #295 (R6) — the transport detail overrides only in `connected`.
  const link = status === 'connected' && linkDetail !== undefined ? linkDetail : null
  const label =
    detail ??
    link ??
    (blockedSearching
      ? t('chat.statusIceBlocked')
      : recoveringSearching
        ? t('chat.statusNetRecovering')
        : peerlessSearching
          ? t('chat.statusSearchingPeerless')
          : t(STATUS_LABEL_KEYS[status]))
  const title =
    detail ??
    link ??
    (blockedSearching
      ? t('chat.iceBlockedTooltip')
      : recoveringSearching
        ? t('chat.netRecoveringTooltip')
        : peerlessSearching
          ? t('chat.peerlessHint')
          : t(STATUS_TITLE_KEYS[status] ?? STATUS_LABEL_KEYS[status]))
  return (
    <span
      role="img"
      aria-label={label}
      title={title}
      className={`inline-flex shrink-0 items-center justify-center ${
        status === 'error' ? 'text-danger' : ''
      }`}
    >
      {status === 'error' ? (
        // IconBase marks the artwork aria-hidden; this span's role/aria-label
        // keep announcing the state (same pattern as PeerList's keyChanged ⚠).
        <WarningIcon size={12} />
      ) : (
        <span aria-hidden="true" className={status === 'searching' ? RING_CLASSES : DOT_CLASSES} />
      )}
    </span>
  )
}
