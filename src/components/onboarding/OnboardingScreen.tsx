import { useState, type FormEvent } from 'react'
import { NicknameInput } from './NicknameInput'
import { ACTION_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { generateNickname, isValidNickname, normalizeNickname } from '../../lib/nickname'
import { useRoomManager } from '../../hooks/useRoomManager'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useAppStore } from '../../stores/useAppStore'
import { clearRoomHash, parseRoomHash } from '../../lib/shareLinks'
import { useT } from '../../i18n/index'

/**
 * First-visit onboarding (RF-01, spec §10.2): centered screen over the
 * theme background with the typographic logo, the nickname field, the
 * 'surprise me' generator and the 'Enter →' action. Entering persists the
 * identity profile and — when `autoJoinLobby` is on — joins #lobby, which
 * becomes the initial active view. A '#room' deep link (issue #41) is
 * carried through: after the nickname is chosen the linked room is joined
 * and focused, and the hash is consumed. The chat layout takes over as soon
 * as the store holds an identity. Every rendered string resolves through
 * `t` (issue #119 — locale-live; the phase-2 legacy shims are gone).
 */
export function OnboardingScreen() {
  const t = useT()
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [entering, setEntering] = useState(false)
  // Issue #41 — room requested by a share link, read once on mount for the
  // hint line (the join re-reads the hash on 'Enter').
  const [linkedRoom] = useState(() => parseRoomHash(window.location.hash))
  const { enterWithNickname, joinRoomFocused } = useRoomManager({
    // The identity is created on 'Enter' with the chosen nickname; an
    // anonymous ephemeral identity must not be generated on mount.
    ensureIdentity: false,
  })
  const autoJoinLobby = useSettingsStore((state) => state.settings.autoJoinLobby)

  const surprise = () => {
    setValue(generateNickname())
    setError(null)
  }

  const enter = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (entering) return

    // Empty field → random valid nickname (RF-01 acceptance).
    const normalized = normalizeNickname(value)
    const nickname = normalized === '' ? generateNickname() : normalized
    if (!isValidNickname(nickname)) {
      setError(t('errors.nicknameInvalid'))
      return
    }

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
      if (useAppStore.getState().identity === null) setEntering(false)
    } catch {
      // Web Crypto unavailable (non-secure context): stay and explain.
      setError(t('onboarding.insecureContextError'))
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
    <main className="flex min-h-dvh flex-col items-center justify-center gap-8 px-6 pt-safe-12 pb-12">
      <div className="flex flex-col items-center gap-3">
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
            {t('onboarding.enterButton')}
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
        <p className="text-center text-xs text-muted">{t('settings.p2pDisclosure')}</p>
      </form>
    </main>
  )
}
