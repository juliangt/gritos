import { useMemo } from 'react'
import { DebugPanel } from './components/debug/DebugPanel'
import { OnboardingScreen } from './components/onboarding/OnboardingScreen'
import { ChatLayout } from './components/chat/ChatLayout'
import { UpdateToast } from './components/common/UpdateToast'
import { FeedbackToast } from './components/common/FeedbackToast'
import { StatsHud } from './components/stats/StatsHud'
import { useAppBootstrap } from './hooks/useAppBootstrap'
import { useTheme } from './hooks/useTheme'
import { useTextSize } from './hooks/useTextSize'
import { useUnreadCues } from './hooks/useUnreadCues'
import { useAppStore } from './stores/useAppStore'
import { useSettingsStore } from './stores/useSettingsStore'

/**
 * View routing (plan §3): no local identity → OnboardingScreen (RF-01);
 * otherwise the chat shell. The M1 debug panel is dev-only (issue #32):
 * `import.meta.env.DEV` is `false` in production builds, so the whole
 * branch — and the DebugPanel module itself — is dead-code-eliminated from
 * the bundle; `?debug` keeps working under `vite dev` (plan §4). The update
 * toast (issue #104, phase 4) rides above both screens: a deployed new
 * version is offered for reload from onboarding and chat alike. The shared
 * feedback toast (audit H2, generalizing D2's undo toast) mounts beside it
 * for the same reach: a mute or a copy confirmation from any surface
 * (message row, peer list, headers) lands on the same single instance.
 * Issue #321 (task 4) — the floating stats HUD mounts beside them too,
 * gated on the persisted `statsHud` flag: the conditional render IS the
 * off switch (R4), so with the toggle off nothing mounts at all — no hook,
 * no engine gate, no timer — and the widget's z-order (z-20) keeps it
 * below the drawer, the modals and these toasts by construction.
 */
export default function App() {
  useTheme()
  // Audit C10 — the persisted S/M/L text size, applied as the data-textsize
  // attribute on <html> before the first paint (see useTextSize).
  useTextSize()
  useAppBootstrap()
  // Audit H3 — the unfocused-window attention cues: "(N) " title prefix and
  // the favicon dot while unread is pending outside the focused window.
  useUnreadCues()
  const identity = useAppStore((state) => state.identity)
  // Issue #321 — the HUD's only mount gate: the flag read straight from
  // the settings store; the engine bridge lives inside the component's own
  // hook (useStatsHud), never here.
  const statsHud = useSettingsStore((state) => state.settings.statsHud)
  const showDebug = useMemo(() => new URLSearchParams(window.location.search).has('debug'), [])

  return (
    // Audit B4 — dynamic viewport wrapper (`min-h-dvh`, not the old fixed
    // 100vh floor): under collapsing mobile toolbars 100vh is taller than
    // the visible height, so the background would extend under the browser
    // chrome (rationale shared with ChatLayout).
    <div className="min-h-dvh bg-bg text-text">
      {identity === null ? <OnboardingScreen /> : <ChatLayout />}
      {import.meta.env.DEV && showDebug && <DebugPanel />}
      {statsHud && <StatsHud />}
      <UpdateToast />
      <FeedbackToast />
    </div>
  )
}
