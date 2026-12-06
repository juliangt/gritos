import { useState, type FormEvent } from 'react'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useUiStore } from '../../stores/useUiStore'
import { useAppStore } from '../../stores/useAppStore'
import { useRoomManager } from '../../hooks/useRoomManager'
import { useInstallPrompt } from '../../hooks/useInstallPrompt'
import { isValidNickname, normalizeNickname } from '../../lib/nickname'
import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { StyledSelect } from '../common/StyledSelect'
import { setLanguagePreference, useT, type LanguageSetting } from '../../i18n/index'
import { Toggle } from './Toggle'
import {
  COMPOSER_ENTER_OPTIONS,
  LANGUAGE_OPTIONS,
  TEXT_SIZE_OPTIONS,
  THEME_OPTIONS,
} from './appearanceOptions'

/**
 * Appearance tab (RF-07/RF-10): the «Profile» section with the nickname
 * editor (audit F2 — moved here from the strip above the settings tabs,
 * with the exact same behavior), the theme radio group — the settings
 * store is the single source of truth and useTheme applies it live — the
 * text-size radio group (audit C10, S/M/L: the tab writes the store, and
 * useTextSize applies the `data-textsize` attribute on <html> live), the
 * composer Enter-key radio group (audit D15, 'send'/'newline': the tab
 * writes the store, and ChatInput applies the pick to its next keystroke),
 * the UI language picker (issue #119), the initial sidebar collapsed state
 * from `gritos:ui` and, last, the in-app install entry (audit J3) shown
 * only while the browser offers the install prompt. Labels resolve
 * through `t` at render time (issue #119); the persisted ThemeChoice
 * VALUES ('light'/'dark'/'system'), the TextSizeChoice VALUES
 * ('s'/'m'/'l'), the ComposerEnterChoice VALUES ('send'/'newline') and the
 * LanguageSetting VALUES ('auto'/'en'/'es') are data and stay literal.
 */

/**
 * Audit F2 — the nickname editor (RF-01), moved verbatim from the strip
 * above the settings tabs: the draft seeds from the session identity, the
 * same RF-01 validation applies on blur/Enter (`errors.nicknameInvalid`
 * inline on a role=alert), an empty draft restores the current nickname,
 * an unchanged one is a no-op, and a real change persists the §8.2
 * identity record and re-announces presence through the room manager
 * (never bootstrapping an identity — `ensureIdentity: false`, like the
 * modal and the Privacy tab). The section heading uses the F1/E5
 * vocabulary (`h3 text-sm font-semibold`); the form's classes are the
 * strip's, unchanged.
 */
function ProfileSection() {
  const t = useT()
  const identity = useAppStore((state) => state.identity)
  // The settings modal only MUTATES an existing session (nickname,
  // regeneration, reconnect): it must never bootstrap an identity as a
  // side effect of being opened.
  const { changeNickname } = useRoomManager({ ensureIdentity: false })
  const [nicknameDraft, setNicknameDraft] = useState(identity?.nickname ?? '')
  const [nicknameError, setNicknameError] = useState<string | null>(null)

  const applyNickname = (): void => {
    const normalized = normalizeNickname(nicknameDraft)
    if (normalized === '') {
      setNicknameDraft(identity?.nickname ?? '')
      setNicknameError(null)
      return
    }
    if (!isValidNickname(normalized)) {
      setNicknameError(t('errors.nicknameInvalid'))
      return
    }
    setNicknameError(null)
    if (normalized !== identity?.nickname) {
      changeNickname(normalized)
    }
    setNicknameDraft(normalized)
  }

  const submitNickname = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    applyNickname()
  }

  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{t('settings.profileHeading')}</h3>
      <form aria-label={t('settings.changeNicknameLabel')} onSubmit={submitNickname} className="flex flex-col gap-1">
        <label className="text-xs font-medium text-muted" htmlFor="settings-nickname">
          {t('common.yourNickname')}
        </label>
        <div className="flex items-center gap-1">
          <input
            id="settings-nickname"
            value={nicknameDraft}
            maxLength={40}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={nicknameError !== null}
            onChange={(event) => {
              setNicknameDraft(event.target.value)
              setNicknameError(null)
            }}
            onBlur={applyNickname}
            className="min-w-0 flex-1 rounded-md border border-border-strong bg-surface px-2 py-1.5 text-sm focus:border-accent"
          />
          {/* Audit C4 — the audit's hoverless "Save nickname" primary action
              is the secondary variant: hover/press/disabled states come with
              it, the compact label footprint is unchanged. */}
          <button
            type="submit"
            className={buttonStyle('secondary', 'shrink-0 px-2 py-1.5 text-xs') + ` ${ACTION_AREA}`}
          >
            {t('settings.saveNickname')}
          </button>
        </div>
        {nicknameError !== null && (
          <p role="alert" className="text-xs text-danger">
            {nicknameError}
          </p>
        )}
      </form>
    </section>
  )
}

/** Audit G1 — the theme/language option lists moved to
 * `./appearanceOptions` (a constants-only module, per the react-refresh
 * contract) so the onboarding screen's quick pickers share this exact
 * definition; the tab imports them like any other consumer. */

/**
 * Audit J3 (P3, umbrella #166) — the in-app install affordance. The
 * proposal's home survives F2 intact: the three-tab IA is pinned everywhere
 * (docs M5-1, the A6 suite), Network is connection config, Privacy is
 * identity/data — so the entry lands at the BOTTOM of this tab (the tab
 * already hosts the session's UI-wide prefs: language, sidebar), the
 * quietest slot in the modal. It renders ONLY while the browser offered
 * the install prompt (`canInstall` — hooks/useInstallPrompt captures
 * `beforeinstallprompt`, suppressing the browser's own banner): the ghost
 * button triggers the native dialog, and the entry disappears for good
 * once the choice resolves or the app installs (`appinstalled`). No
 * persistence: the offer is the browser's, per session.
 */
function InstallAppSection() {
  const t = useT()
  const { canInstall, promptInstall } = useInstallPrompt()
  if (!canInstall) return null
  return (
    <div className="flex flex-col items-start gap-1 border-t border-border pt-3">
      <p className="text-xs text-muted">{t('settings.installAppHint')}</p>
      <button
        type="button"
        onClick={() => {
          void promptInstall()
        }}
        className={buttonStyle('ghost', 'px-2 py-1.5 text-sm') + ` ${ACTION_AREA}`}
      >
        {t('settings.installApp')}
      </button>
    </div>
  )
}

export function AppearanceTab() {
  const t = useT()
  const settings = useSettingsStore((state) => state.settings)
  const setSettings = useSettingsStore((state) => state.setSettings)
  const sidebarCollapsed = useUiStore((state) => state.sidebarCollapsed)
  const setSidebarCollapsed = useUiStore((state) => state.setSidebarCollapsed)

  return (
    <div className="flex flex-col gap-4">
      {/* Audit F2 — the nickname editor leads the tab as its own section. */}
      <ProfileSection />

      <fieldset className="flex flex-col gap-1">
        <legend className="text-sm font-medium">{t('settings.themeLabel')}</legend>
        <div className="flex flex-col gap-1">
          {THEME_OPTIONS.map((option) => (
            // Audit A5 — the whole label is the click target for the small
            // native radio; min-h-10 keeps the row at the 40 px floor.
            <label key={option.value} className="flex min-h-10 items-center gap-2 text-sm">
              <input
                type="radio"
                name="theme"
                value={option.value}
                checked={settings.theme === option.value}
                onChange={() => setSettings({ theme: option.value })}
                className="size-4 accent-[var(--color-accent)]"
              />
              {t(option.labelKey)}
            </label>
          ))}
        </div>
      </fieldset>

      {/* Audit C10 (P3, umbrella #166) — the text-size pick, the theme
          group's exact pattern (radio rows at the 40 px floor): the tab
          writes the settings store only, and the live application is
          useTextSize's `data-textsize` attribute on <html>. The spacing
          classes here (min-h-10 rows, the 40 px hit floor) stay rem-exact
          under every step — only the `--text-*` variables move. */}
      <fieldset className="flex flex-col gap-1">
        <legend className="text-sm font-medium">{t('settings.textSizeLabel')}</legend>
        <div className="flex flex-col gap-1">
          {TEXT_SIZE_OPTIONS.map((option) => (
            <label key={option.value} className="flex min-h-10 items-center gap-2 text-sm">
              <input
                type="radio"
                name="textsize"
                value={option.value}
                checked={settings.textSize === option.value}
                onChange={() => setSettings({ textSize: option.value })}
                className="size-4 accent-[var(--color-accent)]"
              />
              {t(option.labelKey)}
            </label>
          ))}
        </div>
      </fieldset>

      {/* Audit D15 (P3, umbrella #166) — the composer Enter-key pick, the
          theme/text-size groups' exact pattern (radio rows at the 40 px
          floor): the tab writes the settings store only, and ChatInput
          applies the pick live to its very next keystroke (no reload). The
          two modes: 'send' (the untouched default — Enter sends,
          Shift+Enter breaks the line) and 'newline' (plain Enter breaks
          the line for Shift-less touch keyboards; Ctrl/Cmd+Enter or the
          Send button send). The slash/mention popups keep picking on Enter
          in both modes. */}
      <fieldset className="flex flex-col gap-1">
        <legend className="text-sm font-medium">{t('settings.composerEnterLabel')}</legend>
        <div className="flex flex-col gap-1">
          {COMPOSER_ENTER_OPTIONS.map((option) => (
            <label key={option.value} className="flex min-h-10 items-center gap-2 text-sm">
              <input
                type="radio"
                name="composerenter"
                value={option.value}
                checked={settings.composerEnter === option.value}
                onChange={() => setSettings({ composerEnter: option.value })}
                className="size-4 accent-[var(--color-accent)]"
              />
              {t(option.labelKey)}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-1">
        <legend className="text-sm font-medium">{t('settings.languageLabel')}</legend>
        {/* Audit D16 — the themed StyledSelect chrome (native semantics
            kept, OS artwork stripped); the theme/text-size groups above
            stay radio rows on purpose. */}
        <StyledSelect
          value={settings.language}
          // Issue #119 invariant: one helper writes the setting AND applies
          // the locale (store-only writes would need a reload to show).
          onChange={(event) => setLanguagePreference(event.target.value as LanguageSetting)}
          aria-label={t('settings.languageLabel')}
          className="text-sm"
        >
          {LANGUAGE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.labelKey === null ? option.label : t(option.labelKey)}
            </option>
          ))}
        </StyledSelect>
      </fieldset>

      <div className="border-t border-border pt-3">
        <Toggle
          label={t('settings.collapseSidebarLabel')}
          checked={sidebarCollapsed}
          onChange={setSidebarCollapsed}
        />
      </div>

      {/* Audit J3 — the install entry, last and only while installable. */}
      <InstallAppSection />
    </div>
  )
}
