import { useT } from '../../i18n/index'
import { GlobeIcon, LinkIcon } from './icons'

/**
 * Audit I3 — the DM channel-kind markers (spec §12.2 manual, §12.5 global,
 * §10.10): small inline glyphs replacing the frozen English text markers
 * «(no room)»/«(global)». Those literals were a deliberate spec freeze that
 * nonetheless left English text on the row in every locale, rendered at a
 * 10 px font; the freeze is lifted in favor of a locale-independent GLYPH
 * (a chain link for the invitation-created manual channel, a globe for the
 * global-swarm channel) whose meaning rides a translated tooltip AND a
 * translated accessible name — the glyph itself is anonymous
 * (icons.tsx house rules: `aria-hidden`), so the `role="img"` span carries
 * both, resolved through `t` at render time like every other copy (issue
 * #119: a language switch re-renders them).
 *
 * Same badge vocabulary as the RoomList lock marker (audit C1's
 * `role="img"` + `title` pattern, the LatencyMark sibling) so every
 * per-row mark reads the same way; DmList and the collapsed-header
 * RoomSwitcher menu render it alike. The 10 px text disappears with the
 * literals (the audit-A10 minimum-size concern), and the visual footprint
 * stays at the LockIcon's 14 px.
 */

/** The DM channel kinds that carry a sidebar marker. */
export type DmChannelMarkKind = 'manual' | 'global'

export function DmChannelMark(props: { kind: DmChannelMarkKind; size?: number }) {
  const t = useT()
  const manual = props.kind === 'manual'
  const size = props.size ?? 14
  return (
    <span
      role="img"
      aria-label={manual ? t('dm.manualMarkAria') : t('dm.globalMarkAria')}
      title={manual ? t('dm.manualMarkTitle') : t('dm.globalMarkTitle')}
    >
      {manual ? <LinkIcon size={size} /> : <GlobeIcon size={size} />}
    </span>
  )
}
