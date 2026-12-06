import { create } from 'zustand'
import { t } from '../../i18n/index'

/**
 * Audit H2 (P2) — state of the app's ONE shared feedback toast system (the
 * `FeedbackToast` renderer, `./FeedbackToast.tsx`). This generalizes audit
 * D2's undo toast: mute confirmations keep their exact contract (the
 * `showUndoToast` wrapper below), while the small confirmations that used
 * to be scattered inline — copy feedback riding transient spans in
 * headers/list paragraphs — land here too, kind-coded, with honest failure
 * wording instead of silently swallowed clipboard rejections.
 *
 * UpdateToast is deliberately NOT folded in: it is the special PWA-update
 * surface (its own waiting-worker detection lifecycle via registerSw, a
 * Reload action that reloads the page, per-occurrence dismissal state), so
 * it keeps its component-local state and module. It only ever shares the
 * visual corner, which the compact-shell placement already handles.
 *
 * Shape: a tiny module-local zustand store — the `useLocaleStore`
 * precedent (src/i18n/index.ts) for cross-component state too small to
 * deserve a `useUiStore` slice. Session-only by construction (nothing
 * persisted): toasts are transient feedback that must die with the tab.
 * The store lives OUTSIDE the component file on purpose — the module
 * exports the imperative `showToast` write path, and the component
 * file may only export components (react-refresh/only-export-components).
 *
 * Semantics stay D2's: a SINGLE slot, latest wins (a newer call replaces
 * the current one and restarts the timer — sane for feedback, where the
 * most recent event is the one that matters). The auto-dismiss timer
 * lives here too (not in a component effect) so the behavior is
 * mount-independent: one module-level handle, reset by every `show`,
 * cancelled by `dismiss` and by an action's dismissal.
 */

/** Default auto-dismiss delay: D2's ~5 s undo window. */
export const DEFAULT_TOAST_DURATION_MS = 5_000

/** The feedback kind — picks the C8 semantic accent (`FeedbackToast`). */
export type ToastKind = 'info' | 'success' | 'warning' | 'danger'

/** An optional one-shot action button (D2's Undo is the common case). */
export interface ToastAction {
  /** The button text, already translated (e.g. `t('common.undo')`). */
  label: string
  /** Called when the user activates the button; the toast then closes. */
  onAction: () => void
}

/** Payload accepted by `showToast`. */
export interface ToastOptions {
  /** The feedback kind (accent border color per the C8 tokens). */
  kind: ToastKind
  /** The toast text, already translated (e.g. «Link copied»). */
  message: string
  /** Optional action button; omit for plain feedback. */
  action?: ToastAction
  /** Auto-dismiss delay in ms; defaults to DEFAULT_TOAST_DURATION_MS. */
  durationMs?: number
}

interface ToastPayload {
  kind: ToastKind
  message: string
  action: ToastAction | null
}

export interface ToastStore {
  /** The latest toast, or null when nothing shows (single slot, latest wins). */
  toast: ToastPayload | null
  show: (options: ToastOptions) => void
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

export const useToastStore = create<ToastStore>()((set) => ({
  toast: null,
  show: ({ kind, message, action, durationMs = DEFAULT_TOAST_DURATION_MS }) => {
    clearDismissTimer()
    dismissTimer = window.setTimeout(() => {
      dismissTimer = null
      set({ toast: null })
    }, durationMs)
    set({ toast: { kind, message, action: action ?? null } })
  },
  dismiss: () => {
    clearDismissTimer()
    set({ toast: null })
  },
}))

/**
 * Show a feedback toast: latest wins (a newer call replaces the current one
 * and restarts the timer), auto-dismisses after `durationMs` (default
 * 5 s). Safe to call from anywhere — non-React handlers included; if no
 * `FeedbackToast` is mounted the state simply waits for the next mount.
 */
export function showToast(options: ToastOptions): void {
  useToastStore.getState().show(options)
}

/**
 * Audit D2's mute-undo contract, unchanged («Muted @nick — [Undo]», info
 * accent, the shared Undo label resolved at call time): a thin wrapper
 * over `showToast` so the mute call sites keep their exact shape.
 */
export function showUndoToast(options: {
  message: string
  onUndo: () => void
  durationMs?: number
}): void {
  showToast({
    kind: 'info',
    message: options.message,
    action: { label: t('common.undo'), onAction: options.onUndo },
    durationMs: options.durationMs,
  })
}
