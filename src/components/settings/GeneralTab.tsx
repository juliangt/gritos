import { useSettingsStore } from '../../stores/useSettingsStore'
import { useT } from '../../i18n/index'
import { Toggle } from './Toggle'

/**
 * General tab (RF-07, issue #342 task 1): the FIRST tab of the settings
 * modal, hosting the two session-wide toggles that are not network
 * configuration — the auto-join-#lobby-on-start switch (RF-02) and the
 * floating stats HUD's settings entry (issue #321) — moved here from the
 * top of NetworkTab. The move is presentation-only: each toggle keeps its
 * i18n keys (`settings.autoJoinLobbyLabel`, `settings.statsHudLabel` +
 * hint), reads its flag from `useSettingsStore` and persists instantly
 * through the same single-field `setSettings` path into `gritos:settings`
 * (spec §8.2) as every other control in the modal. The stats HUD's engine
 * seam stays bridged by its own hook (issue #321 task 4) — never wired
 * from this tab.
 */
export function GeneralTab() {
  const t = useT()
  const settings = useSettingsStore((state) => state.settings)
  const setSettings = useSettingsStore((state) => state.setSettings)

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-bg/50 p-3.5">
        {/* RF-02 — join #lobby automatically when the app starts. Same
            single-field write as before the move (issue #342 task 1). */}
        <Toggle
          label={t('settings.autoJoinLobbyLabel')}
          checked={settings.autoJoinLobby}
          onChange={(autoJoinLobby) => setSettings({ autoJoinLobby })}
        />

        {/* Issue #321 — the floating stats HUD's settings entry (moved from
            NetworkTab by issue #342 task 1; the label text rename is issue
            #342 task 2). Persistence only: the flag rides the existing
            `setSettings` path; the engine's seam is the task-4 hook. */}
        <Toggle
          label={t('settings.statsHudLabel')}
          checked={settings.statsHud}
          hint={t('settings.statsHudHint')}
          onChange={(statsHud) => setSettings({ statsHud })}
        />
      </div>
    </div>
  )
}
