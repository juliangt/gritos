import { create } from 'zustand'

/**
 * Audit J3 (P3) — the in-app install affordance (umbrella #166, item #284).
 *
 * `beforeinstallprompt` was never handled: installing relied entirely on the
 * browser's own UI (the address-bar icon / mini-infobar). This module
 * captures that event once per session — `preventDefault()` suppresses the
 * browser banner and the event is stashed — and exposes it through a tiny
 * module-local zustand store (the toastStore/useLocaleStore precedent for
 * cross-component state too small to deserve a useUiStore slice):
 *
 *   - `useInstallPrompt()` — the React binding: `{ canInstall, promptInstall }`.
 *     The Settings → Appearance tab renders its «Install app» entry ONLY while
 *     `canInstall` is true, so the offer is exactly as available as the
 *     browser says it is.
 *   - `promptInstall()` — the imperative write path: calls the stashed
 *     event's `prompt()` and awaits its `userChoice`. Whatever the outcome
 *     (accepted, dismissed, or a rejected `prompt()`), the stash clears and
 *     the entry hides for the rest of the session — no re-prompt nagging.
 *     The `appinstalled` event clears the stash too: once the app is
 *     installed, the offer is moot.
 *
 * The listeners attach at module evaluation, guarded for non-DOM
 * environments (node test runs import the module transitively). The module
 * ships in the main chunk (AppearanceTab → SettingsModal → ChatLayout →
 * App), so it is listening long before the browser can fire the event —
 * `beforeinstallprompt` needs the service worker plus the install
 * heuristics and always lands after load. Nothing persists: the stash dies
 * with the tab (a reload gets a fresh event or none), and no new
 * `gritos:*` storage key exists (the §8.2 four-key invariant holds).
 */

/** The slice of the `BeforeInstallPromptEvent` this module touches (the
 * registerSw structural-typing pattern, so tests can drive the flow with
 * plain object events). `preventDefault` runs on the raw event before the
 * cast, so it needs no member here. */
interface BeforeInstallPromptEventLike {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

interface InstallPromptStore {
  /** True only while a captured install prompt sits ready to be shown. */
  canInstall: boolean
}

export const useInstallPromptStore = create<InstallPromptStore>()(() => ({
  canInstall: false,
}))

/** The stashed event, or null once consumed (or never delivered). */
let deferredPrompt: BeforeInstallPromptEventLike | null = null

function onBeforeInstallPrompt(event: Event): void {
  // Suppress the browser's own banner: the in-app entry is the affordance.
  event.preventDefault()
  // The double cast mirrors the structural contract above (a real
  // BeforeInstallPromptEvent satisfies it; tests drive it with stand-ins).
  deferredPrompt = event as unknown as BeforeInstallPromptEventLike
  useInstallPromptStore.setState({ canInstall: true })
}

function onAppInstalled(): void {
  deferredPrompt = null
  useInstallPromptStore.setState({ canInstall: false })
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt)
  window.addEventListener('appinstalled', onAppInstalled)
}

/**
 * Triggers the native install dialog from the stashed event. A no-op when
 * nothing was captured (the button that calls it only renders while one
 * was). Clearing is unconditional: the event is single-use by spec, so even
 * a rejected `prompt()` leaves nothing worth offering again.
 */
export async function promptInstall(): Promise<void> {
  const event = deferredPrompt
  if (event === null) return
  try {
    await event.prompt()
    await event.userChoice
  } catch {
    // prompt() can reject (no user gesture, unsupported engine); the stash
    // is spent either way — fall through to the clear.
  }
  deferredPrompt = null
  useInstallPromptStore.setState({ canInstall: false })
}

/** Session-scoped React binding for the settings entry (and any future
 * surface): `{ canInstall, promptInstall }`, re-rendering on every
 * capture/consumption of the deferred prompt. */
export function useInstallPrompt(): {
  canInstall: boolean
  promptInstall: () => Promise<void>
} {
  const canInstall = useInstallPromptStore((state) => state.canInstall)
  return { canInstall, promptInstall }
}

/** Test seam — resets the session stash between tests (the
 * `resetManagerForTests` pattern). The window listeners stay attached:
 * they are idempotent state writers. */
export function resetInstallPromptForTests(): void {
  deferredPrompt = null
  useInstallPromptStore.setState({ canInstall: false })
}
