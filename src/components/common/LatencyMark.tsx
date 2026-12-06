import { useT, type TranslationKey } from '../../i18n/index'
import { latencyMarkKind, type LatencyMarkKind } from '../../stores/useAppStore'

/**
 * Audit A8 — the per-peer latency mark (RF-06), replacing the 🟢🟡🔴⚪
 * emoji scale: four identical circles that differed only by color (WCAG
 * 1.4.1 "conveyed by color alone"). The shape language pairs with the
 * semantic status tokens (audit C8) and matches StatusDot's vocabulary:
 *
 *   good (RF-06 <150 ms)  → solid dot, success
 *   mid  (150–400 ms)     → solid dot, warning
 *   poor (>400 ms)        → solid dot, danger
 *   none (no data / degraded peer, or a disconnected DM peer) → hollow
 *          ring-outline dot, muted — the only hollow member, so "no
 *          measurement" never reads as a quality judgment.
 *
 * Color is never the only channel: every mark carries role="img" with the
 * TEXTUAL state in its accessible name (band + measured ms when known),
 * the title keeps the plain value for pointer users, and PeerList renders
 * it focusable so keyboard users reach the same information. The mapping
 * from (latencyMs, degraded) to kind is `latencyMarkKind`
 * (stores/useAppStore) — the same thresholds the emoji scale used, pinned
 * by tests/chatState.test.ts. The labels are dictionary KEYS resolved
 * through `t` at render time (issue #119), like StatusDot's.
 */
const KIND_STYLES: Record<LatencyMarkKind, { className: string; labelKey: TranslationKey }> = {
  good: { className: 'bg-success', labelKey: 'sidebar.latencyGood' },
  mid: { className: 'bg-warning', labelKey: 'sidebar.latencyMid' },
  poor: { className: 'bg-danger', labelKey: 'sidebar.latencyPoor' },
  none: { className: 'border-[1.5px] border-muted', labelKey: 'sidebar.latencyNone' },
}

export function LatencyMark(props: {
  latencyMs: number | null
  degraded?: boolean
  /** Tab stop (PeerList rows): keyboard users reach state + ms on focus. */
  focusable?: boolean
  /** Overrides the derived band label (DmList's 'peer disconnected'). */
  label?: string
  /** Overrides the derived tooltip text (DmList's pinned sentence). */
  title?: string
  /** Extra classes on the mark itself (flow alignment in the debug panel). */
  className?: string
}) {
  const t = useT()
  const kind = latencyMarkKind(props.latencyMs, props.degraded === true)
  const style = KIND_STYLES[kind]
  const stateLabel = props.label ?? t(style.labelKey)
  const measured = props.latencyMs !== null && props.degraded !== true
  const label = measured ? `${stateLabel} · ${props.latencyMs} ms` : stateLabel
  const title = props.title ?? (measured ? `${props.latencyMs} ms` : stateLabel)
  return (
    <span
      role="img"
      aria-label={label}
      title={title}
      tabIndex={props.focusable ? 0 : undefined}
      className={`inline-block h-2 w-2 shrink-0 rounded-full align-[-1px] ${style.className}${
        props.className === undefined ? '' : ` ${props.className}`
      }`}
    />
  )
}
