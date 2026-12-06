import { newMessagesButtonText } from '../../lib/feed'
import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { ArrowDownIcon } from '../common/icons'
import { useT } from '../../i18n/index'

/**
 * Floating '↓ N new messages' button (RF-03): shown while auto-scroll is
 * disengaged; clicking jumps to the bottom and clears the counter. The
 * label resolves locale-live through the builder; useT re-renders the
 * button on a locale switch. Audit A5 — the floating pill was ~28 px tall;
 * `ACTION_AREA` raises it to ≥40 px without changing the label size.
 *
 * Audit C1 — the RF-03 copy (and its '↓' prefix) is frozen spec text the
 * i18n suites pin verbatim, so `newMessagesButtonText` stays untouched:
 * the button renders the ArrowDownIcon instead and strips the glyph from
 * the displayed string. The icon is aria-hidden, so the accessible name
 * is the plain 'N new message(s)' text.
 */
export function NewMessagesButton(props: { count: number; onClick: () => void }) {
  useT()
  const label = newMessagesButtonText(props.count)
  const text = label.replace(/^↓\s*/, '')
  // Audit C4 — the primary variant with the pill radius override (the one
  // pill-shaped button; a radius in `extra` replaces the base `rounded-md`,
  // see buttonStyles.ts), plus its floating-anchor layout classes.
  return (
    <button
      type="button"
      onClick={props.onClick}
      className={
        buttonStyle(
          'primary',
          'absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full px-3 py-1.5 text-xs shadow-elevated-sm gap-1',
        ) + ` ${ACTION_AREA}`
      }
    >
      <ArrowDownIcon size={12} />
      {text}
    </button>
  )
}
