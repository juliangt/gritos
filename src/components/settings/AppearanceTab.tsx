import { useState, type FormEvent } from 'react'
import type { ThemeChoice } from '../../stores/useAppStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useUiStore } from '../../stores/useUiStore'
import { useAppStore } from '../../stores/useAppStore'
import { useRoomManager } from '../../hooks/useRoomManager'
import { isValidNickname, normalizeNickname } from '../../lib/nickname'
import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import {
  setLanguagePreference,
  useT,
  type LanguageSetting,
  type TranslationKey,
} from '../../i18n/index'
import { Toggle } from './Toggle'

/**
 * Appearance tab (RF-07/RF-10): the «Profile» section with the nickname
 * editor (audit F2 — moved here from the strip above the settings tabs,
 * with the exact same behavior), the theme radio group — the settings
 * store is the single source of truth and useTheme applies it live — the
 * UI language picker (issue #119) and the initial sidebar collapsed state
 * from `gritos:ui`. Labels resolve through `t` at render time (issue
 * #119); the persisted ThemeChoice VALUES ('light'/'dark'/'system') and
 * the LanguageSetting VALUES ('auto'/'en'/'es') are data and stay literal.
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

const THEME_OPTIONS: { value: ThemeChoice; labelKey: TranslationKey }[] = [
  { value: 'light', labelKey: 'settings.themeLight' },
  { value: 'dark', labelKey: 'settings.themeDark' },
  { value: 'system', labelKey: 'settings.themeSystem' },
]

/**
 * Issue #119 — the language picker's options in persisted-value order. Only
 * 'Auto' translates (`settings.languageAuto`); 'English'/'Español' are
 * endonyms that render in their own language under every locale, so they
 * stay literal (see the dictionary note on `settings.languageLabel`).
 */
const LANGUAGE_OPTIONS: {
  value: LanguageSetting
  labelKey: TranslationKey | null
  label: string
}[] = [
  { value: 'auto', labelKey: 'settings.languageAuto', label: '' },
  { value: 'en', labelKey: null, label: 'English' },
  { value: 'es', labelKey: null, label: 'Español' },
]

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

      <fieldset className="flex flex-col gap-1">
        <legend className="text-sm font-medium">{t('settings.languageLabel')}</legend>
        <select
          value={settings.language}
          // Issue #119 invariant: one helper writes the setting AND applies
          // the locale (store-only writes would need a reload to show).
          onChange={(event) => setLanguagePreference(event.target.value as LanguageSetting)}
          aria-label={t('settings.languageLabel')}
          className="min-h-10 rounded-md border border-border-strong bg-surface px-2 py-1.5 text-sm focus:border-accent"
        >
          {LANGUAGE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.labelKey === null ? option.label : t(option.labelKey)}
            </option>
          ))}
        </select>
      </fieldset>

      <div className="border-t border-border pt-3">
        <Toggle
          label={t('settings.collapseSidebarLabel')}
          checked={sidebarCollapsed}
          onChange={setSidebarCollapsed}
        />
      </div>
    </div>
  )
}
