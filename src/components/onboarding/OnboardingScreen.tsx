import { useRef, useState, type FormEvent } from 'react'
import { NicknameInput } from './NicknameInput'
import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { generateNickname, isValidNickname, normalizeNickname } from '../../lib/nickname'
import { useRoomManager } from '../../hooks/useRoomManager'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useAppStore, type ThemeChoice } from '../../stores/useAppStore'
import { clearRoomHash, parseRoomHash } from '../../lib/shareLinks'
import { setLanguagePreference, useT, type LanguageSetting } from '../../i18n/index'
import { LANGUAGE_OPTIONS, THEME_OPTIONS } from '../settings/appearanceOptions'

/**
 * The app mark (audit G1): the favicon artwork (public/favicon.svg) inlined
 * byte-for-byte so the onboarding mark costs no extra request and resolves
 * under any deploy subpath (the build's `./` base). It is deliberately NOT
 * a member of the shared icon set (icons.tsx house rules: monochrome
 * 20×20 stroke glyphs) — this is brand artwork with its own fixed palette.
 * public/favicon.svg stays the source of truth; keep the two in sync.
 */
function AppMark() {
  return (
    <svg
      viewBox="0 0 32 32"
      width={48}
      height={48}
      aria-hidden="true"
      focusable="false"
      className="shrink-0"
    >
      <rect width="32" height="32" rx="7" fill="#1c1917" />
      <path
        d="M8 7h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-8.6l-4.7 4.3A1 1 0 0 1 9 24.6V21H8a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z"
        fill="#fafaf9"
      />
      <path
        d="M16 9.6c.9 0 1.63.77 1.53 1.68l-.5 4.35a1.04 1.04 0 0 1-2.06 0l-.5-4.35c-.1-.91.63-1.68 1.53-1.68Z"
        fill="#1c1917"
      />
      <circle cx="16" cy="17.9" r="1.35" fill="#1c1917" />
    </svg>
  )
}

/**
 * First-visit onboarding (RF-01, spec §10.2): centered screen over the
 * theme background with the favicon mark, the typographic logo, the
 * nickname field with the random-nickname helper, the 'Surprise me'
 * generator and the 'Enter →' action. Entering persists the identity
 * profile and — when `autoJoinLobby` is on — joins #lobby, which becomes
 * the initial active view. A '#room' deep link (issue #41) is carried
 * through: after the nickname is chosen the linked room is joined and
 * focused, and the hash is consumed. The chat layout takes over as soon
 * as the store holds an identity. Every rendered string resolves through
 * `t` (issue #119 — locale-live; the phase-2 legacy shims are gone).
 *
 * Audit G1 (P1) additions:
 * - the favicon mark above the logo;
 * - corner language + theme pickers before entering — the exact options of
 *   Settings → Appearance (LANGUAGE_OPTIONS/THEME_OPTIONS), each through
 *   its existing write path (`setLanguagePreference` applies the locale
 *   live; the theme write lands in the settings store that `useTheme`
 *   applies live at App level);
 * - the issue #35 P2P disclosure promoted from a muted line to the shared
 *   info-callout look (FeedbackToast's info kind: surface + accent left
 *   border) — the string itself stays byte-identical (contract-pinned);
 * - while the identity generates, Enter flips to a disabled 'Entering…'
 *   label and a ref guard backs the `entering` state so a re-entrant
 *   submit in the same batch cannot double-create the identity.
 */
export function OnboardingScreen() {
  const t = useT()
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [entering, setEntering] = useState(false)
  // Audit G1 — synchronous twin of `entering`: state updates only flush at
  // the end of the event, so two submits inside one batch would both read
  // `entering === false`. The ref is the real gate; the state drives UI.
  const busyRef = useRef(false)
  // Issue #41 — room requested by a share link, read once on mount for the
  // hint line (the join re-reads the hash on 'Enter').
  const [linkedRoom] = useState(() => parseRoomHash(window.location.hash))
  const { enterWithNickname, joinRoomFocused } = useRoomManager({
    // The identity is created on 'Enter' with the chosen nickname; an
    // anonymous ephemeral identity must not be generated on mount.
    ensureIdentity: false,
  })
  const autoJoinLobby = useSettingsStore((state) => state.settings.autoJoinLobby)
  const language = useSettingsStore((state) => state.settings.language)
  const theme = useSettingsStore((state) => state.settings.theme)
  const setSettings = useSettingsStore((state) => state.setSettings)

  const surprise = () => {
    setValue(generateNickname())
    setError(null)
  }

  const enter = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busyRef.current) return

    // Empty field → random valid nickname (RF-01 acceptance).
    const normalized = normalizeNickname(value)
    const nickname = normalized === '' ? generateNickname() : normalized
    if (!isValidNickname(nickname)) {
      setError(t('errors.nicknameInvalid'))
      return
    }

    busyRef.current = true
    setEntering(true)
    try {
      await enterWithNickname(nickname)
      if (useSettingsStore.getState().settings.autoJoinLobby) {
        await joinRoomFocused('lobby')
      }
      // Issue #41 — a '#room' deep link survives onboarding: the linked
      // room is joined and focused after the nickname is chosen (the lobby
      // above may still join per settings; the link wins the focus). The
      // hash is consumed so a reload never re-triggers the join. A failed
      // join (cap) degrades to the lobby default.
      const linkedName = parseRoomHash(window.location.hash)
      if (linkedName !== null) {
        clearRoomHash()
        await joinRoomFocused(linkedName)
      }
      // Identity in the store switches App to the chat layout.
      if (useAppStore.getState().identity === null) {
        busyRef.current = false
        setEntering(false)
      }
    } catch {
      // Web Crypto unavailable (non-secure context): stay and explain.
      setError(t('onboarding.insecureContextError'))
      busyRef.current = false
      setEntering(false)
    }
  }

  return (
    // Audit B4 — dynamic viewport like the chat shell: a fixed 100vh floor
    // is taller than the visible height under collapsing mobile toolbars,
    // so the centered form could sit partially off-screen; `min-h-dvh`
    // tracks the real visible height. No 100vh fallback — same rationale
    // as ChatLayout (dvh is Baseline; B9's `max-h-[90dvh]` precedent).
    // Audit B5 — the old `py-12` splits so the top keeps its 3rem floor
    // but grows to the notch inset in standalone mode (`pt-safe-*`,
    // index.css; 0 elsewhere, so browser/desktop layouts are unchanged).
    // Audit G1 — `relative` anchors the corner pickers without disturbing
    // the centered column.
    <main className="relative flex min-h-dvh flex-col items-center justify-center gap-8 px-6 pt-safe-12 pb-12">
      {/* Audit G1 — quick appearance controls before entering: the same
          language options (issue #119) and theme choices (RF-07/RF-10) as
          Settings → Appearance, each through its existing write path.
          Native selects stay keyboard-accessible with no extra code; the
          `top-safe-4` corner rides the same notch inset as the column. */}
      <div className="absolute right-4 top-safe-4 flex items-center gap-2">
        <select
          aria-label={t('settings.languageLabel')}
          value={language}
          onChange={(event) => setLanguagePreference(event.target.value as LanguageSetting)}
          className="min-h-10 rounded-md border border-border-strong bg-surface px-2 py-1.5 text-xs focus:border-accent"
        >
          {LANGUAGE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.labelKey === null ? option.label : t(option.labelKey)}
            </option>
          ))}
        </select>
        <select
          aria-label={t('settings.themeLabel')}
          value={theme}
          onChange={(event) => setSettings({ theme: event.target.value as ThemeChoice })}
          className="min-h-10 rounded-md border border-border-strong bg-surface px-2 py-1.5 text-xs focus:border-accent"
        >
          {THEME_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {t(option.labelKey)}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-col items-center gap-3">
        <AppMark />
        <h1 className="text-5xl font-bold tracking-tight">gritos</h1>
        <p className="max-w-md text-center text-sm text-muted">{t('onboarding.tagline')}</p>
      </div>

      <form
        aria-label={t('onboarding.formAria')}
        onSubmit={(event) => void enter(event)}
        className="flex w-full max-w-sm flex-col gap-4"
      >
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t('common.yourNickname')}
          <NicknameInput
            value={value}
            onValueChange={(next) => {
              setValue(next)
              setError(null)
            }}
            error={error}
            disabled={entering}
          />
        </label>

        {/* Audit A5 — both onboarding actions were ~36 px tall; the
            ACTION_AREA floor brings them to 40 px. */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={surprise}
            disabled={entering}
            className={buttonStyle('secondary', 'px-3 py-2 text-sm') + ` ${ACTION_AREA}`}
          >
            {t('onboarding.surpriseButton')}
          </button>
          <button
            type="submit"
            disabled={entering}
            className={buttonStyle('primary', 'ml-auto px-4 py-2 text-sm') + ` ${ACTION_AREA}`}
          >
            {entering ? t('onboarding.enteringButton') : t('onboarding.enterButton')}
          </button>
        </div>
        {autoJoinLobby && (
          <p className="text-center text-xs text-muted">{t('onboarding.lobbyHint')}</p>
        )}
        {linkedRoom !== null && (
          <p className="text-center text-xs text-muted">
            {t('onboarding.linkedRoomPrefix')}{' '}
            <span className="font-mono text-text">#{linkedRoom}</span>{' '}
            {t('onboarding.linkedRoomSuffix')}
          </p>
        )}
        {/* Audit G1 — the issue #35 disclosure as an info callout (the
            FeedbackToast info recipe: surface + accent left border, message
            text stays muted). The string is contract-pinned (security docs,
            i18n suites) and must stay byte-identical. */}
        <p className="rounded-lg border border-border border-l-4 border-l-accent bg-surface px-3 py-2 text-xs text-muted">
          {t('settings.p2pDisclosure')}
        </p>
      </form>
    </main>
  )
}
