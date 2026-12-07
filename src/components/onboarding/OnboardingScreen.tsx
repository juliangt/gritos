import { useRef, useState, type FormEvent } from 'react'
import { NicknameInput } from './NicknameInput'
import { RelayPicker } from './RelayPicker'
import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { Spinner } from '../common/Spinner'
import { StyledSelect } from '../common/StyledSelect'
import { BrandMark } from '../common/BrandMark'
import { generateNickname, isValidNickname, normalizeNickname } from '../../lib/nickname'
import { useRoomManager } from '../../hooks/useRoomManager'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useAppStore, type ThemeChoice } from '../../stores/useAppStore'
import { clearRoomHash, parseRoomHash } from '../../lib/shareLinks'
import { setLanguagePreference, useT, type LanguageSetting } from '../../i18n/index'
import { LANGUAGE_OPTIONS, THEME_OPTIONS } from '../settings/appearanceOptions'

/**
 * First-visit onboarding (RF-01, spec §10.2): centered screen over the
 * theme background with the favicon mark (the shared BrandMark, audit
 * G1 — extracted for reuse by C9), the typographic logo, the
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
 * - Audit H5 — the busy label carries the shared G4 Spinner (aria-hidden;
 *   the label carries the state, the D17 idiom): the enter sequence spans
 *   keypair generation, the vault write and the auto-join round-trips, so
 *   the wait is user-noticeable.
 * - Issue #288 — the relay picker renders next to the P2P callout below
 *   the enter form, disabled while entering. The enter path itself is
 *   untouched: the lobby/deep-link joins already re-read the stored relay
 *   list at join time (`buildSwarmConfig`), so a choice made in the
 *   picker reaches the first connection with no enter-code change (the
 *   picker only writes settings storage — its R1).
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
          Native selects stay keyboard-accessible with no extra code (D16:
          through the shared themed chrome — native semantics kept, OS
          artwork stripped); the `top-safe-4` corner rides the same notch
          inset as the column. */}
      <div className="absolute right-4 top-safe-4 flex items-center gap-2">
        <StyledSelect
          aria-label={t('settings.languageLabel')}
          value={language}
          onChange={(event) => setLanguagePreference(event.target.value as LanguageSetting)}
          className="text-xs"
        >
          {LANGUAGE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.labelKey === null ? option.label : t(option.labelKey)}
            </option>
          ))}
        </StyledSelect>
        <StyledSelect
          aria-label={t('settings.themeLabel')}
          value={theme}
          onChange={(event) => setSettings({ theme: event.target.value as ThemeChoice })}
          className="text-xs"
        >
          {THEME_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {t(option.labelKey)}
            </option>
          ))}
        </StyledSelect>
      </div>

      <div className="flex flex-col items-center gap-3">
        <BrandMark />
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
            {entering ? (
              // Audit H5 — the D17 busy idiom: shared Spinner (aria-hidden)
              // + the state label on top of the disabled dim.
              <span className="flex items-center gap-1.5">
                <Spinner className="h-3 w-3 shrink-0 border-current" />
                {t('onboarding.enteringButton')}
              </span>
            ) : (
              t('onboarding.enterButton')
            )}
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
      </form>

      {/* Audit G1 — the issue #35 disclosure as an info callout (the
          FeedbackToast info recipe: surface + accent left border, message
          text stays muted). The string is contract-pinned (security docs,
          i18n suites) and must stay byte-identical.
          Issue #288 — the relay picker sits directly below the callout so
          the two network disclosures read as one block. Both live OUTSIDE
          the enter form on purpose: the picker embeds its own manual-entry
          form, and a nested form would bubble the relay submits up to the
          enter form (adding a relay must never enter a room). R1 holds:
          `enter` reads nothing from the picker; the lobby/deep-link joins
          re-read the stored list at join time (`buildSwarmConfig`), so a
          choice made here reaches the first connection as-is. */}
      <div className="flex w-full max-w-sm flex-col gap-2">
        <p className="rounded-lg border border-border border-l-4 border-l-accent bg-surface px-3 py-2 text-xs text-muted">
          {t('settings.p2pDisclosure')}
        </p>
        <RelayPicker disabled={entering} />
      </div>
    </main>
  )
}
