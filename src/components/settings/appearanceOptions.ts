import type { ComposerEnterChoice, TextSizeChoice, ThemeChoice } from '../../stores/useAppStore'
import type { LanguageSetting, TranslationKey } from '../../i18n/index'

/**
 * The Settings → Appearance option lists, in one shared module (audit G1):
 * the onboarding screen's quick corner pickers reuse the EXACT settings
 * options and their write paths (`setLanguagePreference` / the settings
 * store's `setSettings({ theme })`, which `useTheme` applies live), so the
 * two surfaces can never drift. A dedicated constants file — not exports
 * from the tab component — keeps the react-refresh contract (components
 * export components only) and keeps the onboarding import type-only-light.
 */

/** The theme picker options (RF-07/RF-10): persisted ThemeChoice VALUES in
 * tab order; labels through the `settings.theme*` keys. */
export const THEME_OPTIONS: { value: ThemeChoice; labelKey: TranslationKey }[] = [
  { value: 'light', labelKey: 'settings.themeLight' },
  { value: 'dark', labelKey: 'settings.themeDark' },
  { value: 'system', labelKey: 'settings.themeSystem' },
]

/**
 * Audit C10 — the text-size picker options (Small/Medium/Large) in tab
 * order: the persisted TextSizeChoice VALUES ('s'/'m'/'l') with labels
 * through the `settings.textSize*` keys. The tab writes them through the
 * settings store (`setSettings({ textSize })`, the same write path as
 * theme) and `useTextSize` applies the `data-textsize` attribute live.
 */
export const TEXT_SIZE_OPTIONS: { value: TextSizeChoice; labelKey: TranslationKey }[] = [
  { value: 's', labelKey: 'settings.textSizeSmall' },
  { value: 'm', labelKey: 'settings.textSizeMedium' },
  { value: 'l', labelKey: 'settings.textSizeLarge' },
]

/**
 * Audit D15 — the composer Enter-key options in persisted-value order: the
 * ComposerEnterChoice VALUES ('send'/'newline') with labels through the
 * `settings.composerEnter*` keys. The tab writes them through the settings
 * store (`setSettings({ composerEnter })`, the same write path as theme)
 * and ChatInput applies the pick to its very next keystroke (no reload).
 */
export const COMPOSER_ENTER_OPTIONS: { value: ComposerEnterChoice; labelKey: TranslationKey }[] = [
  { value: 'send', labelKey: 'settings.composerEnterSend' },
  { value: 'newline', labelKey: 'settings.composerEnterNewline' },
]

/**
 * Issue #119 — the language picker's options in persisted-value order
 * (issue #393 added Portuguese). Only 'Auto' translates
 * (`settings.languageAuto`); 'English'/'Español'/'Português' are endonyms
 * that render in their own language under every locale, so they stay
 * literal (see the dictionary note on `settings.languageLabel`).
 */
export const LANGUAGE_OPTIONS: {
  value: LanguageSetting
  labelKey: TranslationKey | null
  label: string
}[] = [
  { value: 'auto', labelKey: 'settings.languageAuto', label: '' },
  { value: 'en', labelKey: null, label: 'English' },
  { value: 'es', labelKey: null, label: 'Español' },
  { value: 'pt', labelKey: null, label: 'Português' },
]
