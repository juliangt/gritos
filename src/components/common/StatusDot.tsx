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
 */
const STATUS_STYLES: Record<RoomStatus, { className: string; labelKey: TranslationKey }> = {
  searching: { className: 'bg-warning motion-safe:animate-pulse', labelKey: 'chat.statusSearching' },
  connected: { className: 'bg-success', labelKey: 'chat.statusConnected' },
  error: { className: 'bg-danger', labelKey: 'chat.statusError' },
}

export function StatusDot({ status }: { status: RoomStatus }) {
  const t = useT()
  const style = STATUS_STYLES[status]
  const label = t(style.labelKey)
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`inline-block h-2 w-2 shrink-0 rounded-full ${style.className}`}
    />
  )
}
