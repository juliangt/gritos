import { Modal } from './Modal'
import { ACTION_AREA } from './hitArea'
import { buttonStyle } from './buttonStyles'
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
          (ACTION_AREA); the labels keep their text-sm size. Audit C4 — both
          come from the shared variants (danger keeps the C8 tokens: the
          variant carries text-accent-text, not white, so the pair stays
          ≥ 4.5:1 in BOTH themes). */}
      <div className="mt-4 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={props.onCancel}
          className={buttonStyle('secondary', 'px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`}
        >
          {props.cancelLabel ?? t('common.cancel')}
        </button>
        <button
          type="button"
          data-testid="confirm-dialog-confirm"
          onClick={props.onConfirm}
          className={
            props.danger === true
              ? buttonStyle('danger', 'px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`
              : buttonStyle('primary', 'px-3 py-1.5 text-sm') + ` ${ACTION_AREA}`
          }
        >
          {props.confirmLabel}
        </button>
      </div>
    </Modal>
  )
}
