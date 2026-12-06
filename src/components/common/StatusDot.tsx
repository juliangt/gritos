import type { RoomStatus } from '../../stores/useAppStore'
import { useT, type TranslationKey } from '../../i18n/index'

/**
 * Connection status dot (RF-06 / §10.1): warning amber pulsing while
 * searching, success green once connected, danger red on the tracker-error
 * heuristic — all through the semantic status tokens (audit C8), never raw
 * Tailwind palette shades. The per-peer latency scale (🟢🟡🔴⚪) lives in
 * `latencyDot` (stores/useAppStore), which speaks in emoji, not classes.
 * The a11y labels are dictionary KEYS resolved through `t` at render time
 * (issue #119): a module-level string map would freeze the boot locale.
 * The pulse is wrapped in `motion-safe:` (audit A9) so it dies under
 * `prefers-reduced-motion: reduce`, matching the C6 CSS guard.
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
 */
const STATUS_STYLES: Record<RoomStatus, { className: string; labelKey: TranslationKey }> = {
  searching: { className: 'bg-warning motion-safe:animate-pulse', labelKey: 'chat.statusSearching' },
  connected: { className: 'bg-success', labelKey: 'chat.statusConnected' },
  error: { className: 'bg-danger', labelKey: 'chat.statusError' },
}

export function StatusDot({ status, peerless = false }: { status: RoomStatus; peerless?: boolean }) {
  const t = useT()
  const style = STATUS_STYLES[status]
  const peerlessSearching = peerless && status === 'searching'
  const label = peerlessSearching ? t('chat.statusSearchingPeerless') : t(style.labelKey)
  const title = peerlessSearching ? t('chat.peerlessHint') : label
  return (
    <span
      role="img"
      aria-label={label}
      title={title}
      className={`inline-block h-2 w-2 shrink-0 rounded-full ${style.className}`}
    />
  )
}
