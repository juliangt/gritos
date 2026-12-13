import { useState, type FormEvent } from 'react'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useUiStore } from '../../stores/useUiStore'
import { useAppStore } from '../../stores/useAppStore'
import { useRoomManager } from '../../hooks/useRoomManager'
import { useInstallPrompt } from '../../hooks/useInstallPrompt'
import { isValidNickname, normalizeNickname } from '../../lib/nickname'
import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { SegmentedControl } from '../common/SegmentedControl'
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
 * with the exact same behavior), the theme group — the settings store is
 * the single source of truth and useTheme applies it live — the text-size
 * group (audit C10, S/M/L: the tab writes the store, and useTextSize
 * applies the `data-textsize` attribute on <html> live), the composer
 * Enter-key group (audit D15, 'send'/'newline': the tab writes the store,
 * and ChatInput applies the pick to its next keystroke), the UI language
 * picker (issue #119), the initial sidebar collapsed state from
 * `gritos:ui` and, last, the in-app install entry (audit J3) shown only
 * while the browser offers the install prompt. Audit F5 — the three
 * small-enumeration picks render as ONE segmented control (the shared
 * `common/SegmentedControl`, real same-name radios visually re-styled:
 * keyboard/AR behavior stays native); only the chrome changed, the
 * fieldset/legend naming and the store writes are untouched. Labels
 * resolve through `t` at render time (issue #119); the persisted
 * ThemeChoice VALUES ('light'/'dark'/'system'), the TextSizeChoice VALUES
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
    <section className="flex flex-col gap-2 rounded-xl border border-border bg-bg/50 p-3.5">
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
    <div className="flex flex-col items-start gap-1 rounded-xl border border-border bg-bg/50 p-3.5">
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
    <div className="flex flex-col gap-3">
      {/* Audit F2 — the nickname editor leads the tab as its own section. */}
      <ProfileSection />

      {/* Display & language card */}
      <div className="flex flex-col gap-3.5 rounded-xl border border-border bg-bg/50 p-3.5">
        {/* Audit F5 — the theme pick as a segmented control (real same-name
            radios re-styled; the write path is untouched): the settings
            store is the single source of truth and useTheme applies the
            choice live. */}
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium">{t('settings.themeLabel')}</legend>
          <SegmentedControl
            name="theme"
            value={settings.theme}
            onChange={(theme) => setSettings({ theme })}
            options={THEME_OPTIONS.map((option) => ({
              value: option.value,
              label: t(option.labelKey),
            }))}
          />
        </fieldset>

        {/* Audit C10 (P3, umbrella #166) — the text-size pick, now on the F5
            segmented control like the theme group above it: the tab writes
            the settings store only, and the live application is useTextSize's
            `data-textsize` attribute on <html>. The segment's spacing classes
            stay rem-exact under every step — only the `--text-*` variables
            move. */}
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium">{t('settings.textSizeLabel')}</legend>
          <SegmentedControl
            name="textsize"
            value={settings.textSize}
            onChange={(textSize) => setSettings({ textSize })}
            options={TEXT_SIZE_OPTIONS.map((option) => ({
              value: option.value,
              label: t(option.labelKey),
            }))}
          />
        </fieldset>

        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium">{t('settings.languageLabel')}</legend>
          {/* Audit D16 — the themed StyledSelect chrome (native semantics
              kept, OS artwork stripped); the small-enumeration groups above
              stay segmented radios (audit F5) on purpose — select vs radio
              vocabulary, one of each in the tab. */}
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
      </div>

      {/* Composer & workspace card */}
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-bg/50 p-3.5">
        {/* Audit D15 (P3, umbrella #166) — the composer Enter-key pick, now on
            the F5 segmented control like the theme/text-size groups above:
            the tab writes the settings store only, and ChatInput applies the
            pick live to its very next keystroke (no reload). The two modes:
            'send' (the untouched default — Enter sends, Shift+Enter breaks
            the line) and 'newline' (plain Enter breaks the line for
            Shift-less touch keyboards; Ctrl/Cmd+Enter or the Send button
            send). The slash/mention popups keep picking on Enter in both
            modes. */}
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium">{t('settings.composerEnterLabel')}</legend>
          <SegmentedControl
            name="composerenter"
            value={settings.composerEnter}
            onChange={(composerEnter) => setSettings({ composerEnter })}
            options={COMPOSER_ENTER_OPTIONS.map((option) => ({
              value: option.value,
              label: t(option.labelKey),
            }))}
          />
        </fieldset>

        <div className="border-t border-border pt-2">
          <Toggle
            label={t('settings.collapseSidebarLabel')}
            checked={sidebarCollapsed}
            onChange={setSidebarCollapsed}
          />
        </div>
      </div>

      {/* Audit J3 — the install entry, last and only while installable. */}
      <InstallAppSection />
    </div>
  )
}
