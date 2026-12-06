import { Modal } from '../common/Modal'
import { SLASH_COMMANDS } from '../../lib/slashCommands'
import { useT } from '../../i18n/index'

/**
 * /help overlay (issue #99; English copy per issue #112): a small modal
 * listing the v1 slash commands straight from the parser's SLASH_COMMANDS
 * table — verb, usage and the one-line English help — plus the `\/`
 * escape-hatch explanation the issue requires documented here. Audit E3 —
 * a second block documents the shell's navigation shortcuts (Ctrl/Cmd+B,
 * Ctrl/Cmd+K, Alt+↑/↓): the combos are literal key names in both locales
 * (the `chat.toggleSidebarTitle` precedent) while the descriptions resolve
 * through `t`, so the block translates like the rest of the modal. Focus
 * trap, Esc and backdrop-close come from the shared Modal base; keyboard-
 * only by construction (RNF-05).
 */
export function SlashHelpModal(props: { open: boolean; onClose: () => void }) {
  const t = useT()
  return (
    <Modal open={props.open} onClose={props.onClose} label={t('slash.helpLabel')}>
      <h2 className="text-base font-semibold">{t('slash.helpTitle')}</h2>
      <ul className="mt-3 flex flex-col gap-2">
        {SLASH_COMMANDS.map((command) => (
          <li key={command.verb} className="text-sm">
            <code className="font-mono text-text">{command.usage}</code>
            <p className="text-muted">{command.help}</p>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-muted">{t('slash.helpEscapeHint')}</p>

      {/* Audit E3 — navigation shortcuts, same row shape as the commands. */}
      <h2 className="mt-4 text-base font-semibold">{t('slash.helpShortcutsTitle')}</h2>
      <ul className="mt-3 flex flex-col gap-2">
        <li className="text-sm">
          <code className="font-mono text-text">{t('slash.shortcutSidebarKey')}</code>
          <p className="text-muted">{t('slash.shortcutSidebarDesc')}</p>
        </li>
        <li className="text-sm">
          <code className="font-mono text-text">{t('slash.shortcutSwitcherKey')}</code>
          <p className="text-muted">{t('slash.shortcutSwitcherDesc')}</p>
        </li>
        <li className="text-sm">
          <code className="font-mono text-text">{t('slash.shortcutCycleKey')}</code>
          <p className="text-muted">{t('slash.shortcutCycleDesc')}</p>
        </li>
      </ul>
    </Modal>
  )
}
