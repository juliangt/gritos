import { ACTION_AREA, HIT_AREA } from './hitArea'
import { buttonStyle } from './buttonStyles'
import { CloseIcon } from './icons'
import { useToastStore, type ToastKind } from './toastStore'
import { useT } from '../../i18n/index'

/**
 * Audit H2 (P2) — the C8 semantic accent per feedback kind: a thick left
 * border in the kind's token color over the shared surface (info rides the
 * accent token; success/warning/danger their own). The message text keeps
 * the shared muted color — the border carries the kind.
 */
const KIND_ACCENT_CLASSES: Record<ToastKind, string> = {
  info: 'border-l-accent',
  success: 'border-l-success',
  warning: 'border-l-warning',
  danger: 'border-l-danger',
}

/**
 * Audit H2 (P2) — the app's one shared feedback toast: a kind-coded
 * message with an optional one-shot action button and a dismiss ✕. This
 * generalizes audit D2's undo toast (mute confirmations arrive through the
 * `showUndoToast` wrapper as info kind with the Undo action) and absorbs
 * the scattered copy confirmations (ChatHeader's transient header span,
 * PeerList's bottom paragraph, DmHeader's inline span) plus their
 * previously silent clipboard failures (warning kind, honest wording).
 * Mounted ONCE at App level, next to UpdateToast — which stays its own
 * module on purpose (the special PWA-update surface: waiting-worker
 * detection, page-reload action, per-occurrence dismissal), so both ride
 * above onboarding and chat alike but never share state.
 *
 * Styling copies the UpdateToast recipe on purpose: C2's `shadow-elevated-sm`
 * floating elevation, C3's `rounded-lg` surface radius (controls keep their
 * own `rounded-md`), C4 variants (secondary action, ghost ✕) and A5 hit
 * areas; the kind accent is the extra C8 border on the left. B10's
 * compact-shell placement is reused verbatim — fixed bottom-right on
 * desktop, top-center 96 px below the cutout on drawer-mode viewports,
 * where the composer's Send button sits (top-center like UpdateToast; the
 * two toasts can only coincide when a deploy waits behind the page during
 * the seconds after some feedback — rare, dismissible, non-blocking).
 *
 * Accessibility: `role="status"` for every kind (§10.3's inline-status
 * vocabulary) — an implicit polite live region, so the message announces
 * without stealing focus; feedback toasts never block. The action button
 * is named by its visible text and the ✕ by aria-label (the shared
 * `common.dismissNotice` wording). Motion is C6-guarded: the
 * `gritos-fade-in` class is defined only inside
 * `prefers-reduced-motion: no-preference` (index.css), so under `reduce`
 * the toast simply appears.
 */
export function FeedbackToast() {
  const t = useT()
  const toast = useToastStore((state) => state.toast)
  const dismiss = useToastStore((state) => state.dismiss)

  if (toast === null) return null

  // A const snapshot so the closure below keeps TS's non-null view of the
  // action (narrowing a store property does not survive into callbacks).
  const action = toast.action

  return (
    <div
      role="status"
      data-kind={toast.kind}
      className={`gritos-fade-in fixed bottom-4 right-4 z-50 flex items-center gap-3 rounded-lg border border-border bg-surface/95 px-3 py-2 text-xs shadow-elevated-sm backdrop-blur-md compact-shell:top-safe-24 compact-shell:bottom-auto compact-shell:left-1/2 compact-shell:right-auto compact-shell:w-fit compact-shell:-translate-x-1/2 border-l-4 ${KIND_ACCENT_CLASSES[toast.kind]}`}
    >
      <p className="min-w-0 flex-1 text-muted">{toast.message}</p>
      {action !== null && (
        <button
          type="button"
          onClick={() => {
            action.onAction()
            dismiss()
          }}
          className={buttonStyle('secondary', 'shrink-0 px-2 py-1 font-medium') + ` ${ACTION_AREA}`}
        >
          {action.label}
        </button>
      )}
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
