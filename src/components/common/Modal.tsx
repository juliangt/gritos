import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useFocusTrap } from '../../hooks/useFocusTrap'

/**
 * Accessible modal base (RNF-05): rendered into a portal over a backdrop,
 * with `role="dialog"` + `aria-modal`, a Tab focus trap, Esc to close and
 * focus restored to the opener on close/unmount. Backdrop clicks close.
 *
 * Stacked modals (the ConfirmDialog over the SettingsModal) coordinate
 * through a module-level open stack: only the topmost open modal reacts to
 * Esc, so confirming a dialog never dismisses the settings modal behind it.
 * (The trap/Esc/focus coordination is shared with the mobile drawer in
 * `useFocusTrap`.)
 *
 * Audit C6 — a minimal entrance: the overlay fades and the panel fades in
 * with a 0.98→1 scale (150 ms). Both are plain classes (`gritos-*`) that
 * index.css only defines inside `prefers-reduced-motion: no-preference`,
 * so under `reduce` they resolve to nothing and the modal opens statically.
 * The panel class prefixes custom classNames too, so every consumer
 * (SettingsModal, the wizard, ConfirmDialog…) gets the same entrance.
 *
 * Audit B9 — every panel is capped at `max-h-[90dvh]` and scrolls
 * internally (`overflow-y-auto`), in BOTH branches so consumers passing
 * custom classNames (SettingsModal, FileSendDialog…) are capped too.
 * Without the cap a tall modal (e.g. /help on a small or landscape phone)
 * overflows the centered flex wrapper with its top out of view and
 * unreachable; capped and self-scrolling, the whole panel always stays
 * within the viewport. SettingsModal keeps its own inner scroll section —
 * its `flex flex-col` + `min-h-0 flex-1` tabpanel shrinks to fit, so the
 * base panel never overflows and only one scrollbar ever shows.
 *
 * Audit C2 — elevation: the panel carries the `shadow-elevated-lg` token
 * shadow in BOTH branches (custom-className consumers get it from the same
 * prefix that carries the C6/B9 classes), and the default panel's boundary
 * uses the strong border token — the old 1.26:1 hairline left the edges
 * unfindable in dark theme. The backdrop dims harder in light theme
 * (bg-black/60 vs the dark theme's unchanged bg-black/50) so the lifted
 * panel separates from the page it floats over; shadows defined by the
 * --gritos-shadow-* tokens (index.css), never Tailwind defaults.
 */

export interface ModalProps {
  open: boolean
  /** Called on Esc and on backdrop clicks (never on inside clicks). */
  onClose: () => void
  /** Accessible name of the dialog (aria-label). */
  label: string
  children: ReactNode
  /** Additional classes for the dialog panel. */
  className?: string
}

export function Modal(props: ModalProps) {
  const { open, onClose, label } = props
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useFocusTrap({
    open,
    panelRef: dialogRef,
    onEscape: () => onCloseRef.current(),
  })

  if (!open) return null

  return createPortal(
    <div
      className="gritos-fade-in fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px] dark:bg-black/50"
      // Audit G8 — marks this overlay for the shared anchored-popover's
      // outside-close (hooks/useAnchoredPopover): a pointer-down inside an
      // open modal — e.g. the E7 swap consent riding on the join popover —
      // belongs to an in-progress dialog flow whose own Esc/backdrop
      // contract governs, never to an outside dismissal of the surface
      // underneath.
      data-gritos-overlay="true"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCloseRef.current()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={
          props.className
            ? `gritos-modal-in max-h-[90dvh] overflow-y-auto shadow-elevated-lg ${props.className}`
            : 'gritos-modal-in w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-xl border border-border-strong bg-surface p-4 shadow-elevated-lg outline-none'
        }
      >
        {props.children}
      </div>
    </div>,
    document.body,
  )
}
