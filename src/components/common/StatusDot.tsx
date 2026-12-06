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
}: {
  status: RoomStatus
  peerless?: boolean
  /** Audit E1 — full §10.3 sentence for the header's error dot (see above). */
  errorDetail?: string
}) {
  const t = useT()
  const peerlessSearching = peerless && status === 'searching'
  // Audit E1 — the detail overrides only in the `error` state (the only one
  // ChatHeader passes it for); every other dot resolves the label keys.
  const detail = status === 'error' && errorDetail !== undefined ? errorDetail : null
  const label =
    detail ?? (peerlessSearching ? t('chat.statusSearchingPeerless') : t(STATUS_LABEL_KEYS[status]))
  const title =
    detail ??
    (peerlessSearching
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
