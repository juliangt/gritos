import { create } from 'zustand'

/**
 * Audit D2 (P1) — state of the reusable undo toast (`./UndoToast.tsx`, the
 * renderer). Muting from a message row or the peer list was instant with no
 * feedback and no way back except Settings → Privacy; every mute path now
 * shows «Muted @nick — [Undo]» for a few seconds and the Undo button calls
 * the exact inverse store action (unmute by fingerprint).
 *
 * Shape: a tiny module-local zustand store — the `useLocaleStore`
 * precedent (src/i18n/index.ts) for cross-component state too small to
 * deserve a `useUiStore` slice. Session-only by construction (nothing
 * persisted): the toast is transient feedback that must die with the tab.
 * The store lives OUTSIDE the component file on purpose — the module
 * exports the imperative `showUndoToast` write path, and the component
 * file may only export components (react-refresh/only-export-components).
 *
 * The auto-dismiss timer lives here too (not in a component effect) so the
 * behavior is mount-independent: one module-level handle, reset by every
 * `show` (timer restarts per new toast; only the latest is shown — the
 * state is a single slot), cancelled by `dismiss` and by Undo's dismissal.
 */

/** Default auto-dismiss delay: ~5 s to undo, the audit's window. */
export const DEFAULT_TOAST_DURATION_MS = 5_000

/** Payload accepted by `showUndoToast`. */
export interface UndoToastOptions {
  /** The toast text, already translated (e.g. «Muted @nick»). */
  message: string
  /** Called when the user activates the Undo button. */
  onUndo: () => void
  /** Auto-dismiss delay in ms; defaults to DEFAULT_TOAST_DURATION_MS. */
  durationMs?: number
}

interface UndoToastPayload {
  message: string
  onUndo: () => void
}

export interface UndoToastStore {
  /** The latest toast, or null when nothing shows (single slot, latest wins). */
  toast: UndoToastPayload | null
  show: (options: UndoToastOptions) => void
  dismiss: () => void
}

/** The one module-level auto-dismiss handle; reset per toast. */
let dismissTimer: number | null = null

function clearDismissTimer(): void {
  if (dismissTimer !== null) {
    window.clearTimeout(dismissTimer)
    dismissTimer = null
  }
}

export const useUndoToastStore = create<UndoToastStore>()((set) => ({
  toast: null,
  show: ({ message, onUndo, durationMs = DEFAULT_TOAST_DURATION_MS }) => {
    clearDismissTimer()
    dismissTimer = window.setTimeout(() => {
      dismissTimer = null
      set({ toast: null })
    }, durationMs)
    set({ toast: { message, onUndo } })
  },
  dismiss: () => {
    clearDismissTimer()
    set({ toast: null })
  },
}))

/**
 * Show the undo toast: latest wins (a newer call replaces the current one
 * and restarts the timer), auto-dismisses after `durationMs` (default
 * 5 s). Safe to call from anywhere — non-React mute handlers included; if
 * no `UndoToast` is mounted the state simply waits for the next mount.
 */
export function showUndoToast(options: UndoToastOptions): void {
  useUndoToastStore.getState().show(options)
}
