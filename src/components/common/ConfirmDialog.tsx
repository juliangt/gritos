import { Modal } from './Modal'
import { ACTION_AREA } from './hitArea'
import { useT } from '../../i18n/index'

/**
 * Confirmation dialog (RF-07/RF-08): used for destructive actions
 * (identity regeneration, panic button). Focus starts on the cancel
 * button — the safe choice — and Esc/backdrop/cancel all abort. The
 * default cancel label resolves through `t` on every render (issue #119 —
 * a module-level default would freeze the boot locale).
 */
export function ConfirmDialog(props: {
  open: boolean
  title: string
  body: string
  confirmLabel: string
  cancelLabel?: string
  /** Red destructive styling on the confirm button (RF-08). */
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const t = useT()
  return (
    <Modal open={props.open} onClose={props.onCancel} label={props.title}>
      <h2 className="text-base font-semibold">{props.title}</h2>
      <p className="mt-2 text-sm text-text">{props.body}</p>
      {/* Audit A5 — both dialog buttons carry a ≥40 px hit area
          (ACTION_AREA); the labels keep their text-sm size. */}
      <div className="mt-4 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={props.onCancel}
          className={`rounded-md border border-border-strong px-3 py-1.5 text-sm hover:border-accent ${ACTION_AREA}`}
        >
          {props.cancelLabel ?? t('common.cancel')}
        </button>
        <button
          type="button"
          data-testid="confirm-dialog-confirm"
          onClick={props.onConfirm}
          className={
            props.danger === true
              ? // Audit C8 — token-driven destructive fill. text-accent-text
                // (not white) keeps the pair ≥ 4.5:1 in BOTH themes: 4.66:1
                // on light, 4.65:1 on dark — white on the dark shade is
                // only 3.76:1.
                `rounded-md bg-danger px-3 py-1.5 text-sm font-semibold text-accent-text hover:opacity-90 ${ACTION_AREA}`
              : `rounded-md bg-accent px-3 py-1.5 text-sm font-semibold text-accent-text hover:opacity-90 ${ACTION_AREA}`
          }
        >
          {props.confirmLabel}
        </button>
      </div>
    </Modal>
  )
}
