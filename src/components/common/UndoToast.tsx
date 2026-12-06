import { ACTION_AREA, HIT_AREA } from './hitArea'
import { buttonStyle } from './buttonStyles'
import { CloseIcon } from './icons'
import { useUndoToastStore } from './undoToastStore'
import { useT } from '../../i18n/index'

/**
 * Audit D2 (P1) — the reusable undo toast: «Muted @nick — [Undo] (✕)».
 * Mounted ONCE at App level, next to the UpdateToast it mirrors: both ride
 * above onboarding and chat alike, so a mute from any surface (message row,
 * peer list, DM-dialog confirm) reaches the same toast. State comes from
 * the sibling `undoToastStore` module (the imperative `showUndoToast` is
 * the write path the mute handlers call).
 *
 * Styling copies the UpdateToast recipe on purpose (the audit judges this
 * placement the safest): C2's `shadow-elevated-sm` floating elevation, C3's
 * `rounded-lg` surface radius (controls keep their own `rounded-md`), C4
 * variants (secondary Undo, ghost ✕) and A5 hit areas. B10's compact-shell
 * placement is reused verbatim — fixed bottom-right on desktop, top-center
 * 96 px below the cutout on drawer-mode viewports, where the composer's
 * Send button sits (top-center like UpdateToast; the two toasts can only
 * coincide when a deploy waits behind the page during the 5 s after a
 * mute — vanishingly rare, and audit H2 will unify both into one system).
 *
 * Accessibility: `role="status"` (§10.3's inline-status vocabulary) — an
 * implicit polite live region, so the message is announced without
 * stealing focus; the Undo button is named by its visible text and the ✕
 * by aria-label (the shared `common.dismissNotice` wording). Motion is C6
 *-guarded: the `gritos-fade-in` class is defined only inside
 * `prefers-reduced-motion: no-preference` (index.css), so under `reduce`
 * the toast simply appears.
 */
export function UndoToast() {
  const t = useT()
  const toast = useUndoToastStore((state) => state.toast)
  const dismiss = useUndoToastStore((state) => state.dismiss)

  if (toast === null) return null

  return (
    <div
      role="status"
      className="gritos-fade-in fixed bottom-4 right-4 z-50 flex items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2 text-xs shadow-elevated-sm compact-shell:top-safe-24 compact-shell:bottom-auto compact-shell:left-1/2 compact-shell:right-auto compact-shell:w-fit compact-shell:-translate-x-1/2"
    >
      <p className="min-w-0 flex-1 text-muted">{toast.message}</p>
      <button
        type="button"
        onClick={() => {
          toast.onUndo()
          dismiss()
        }}
        className={buttonStyle('secondary', 'shrink-0 px-2 py-1 font-medium') + ` ${ACTION_AREA}`}
      >
        {t('common.undo')}
      </button>
      <button
        type="button"
        onClick={dismiss}
        aria-label={t('common.dismissNotice')}
        title={t('common.dismissNotice')}
        className={buttonStyle('ghost', 'shrink-0 px-1 text-muted hover:text-text') + ` ${HIT_AREA}`}
      >
        <CloseIcon size={14} />
      </button>
    </div>
  )
}
