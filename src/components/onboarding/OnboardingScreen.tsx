import { useRef, useState, type FormEvent } from 'react'
import { NicknameInput } from './NicknameInput'
import { RoomPicker, type RoomMode } from './RoomPicker'
import { RelayPicker } from './RelayPicker'
import { OnboardingSummary } from './OnboardingSummary'
import { ACTION_AREA, HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { SetupLinkDisclosure } from '../common/SetupLinkDisclosure'
import { Spinner } from '../common/Spinner'
import { StyledSelect } from '../common/StyledSelect'
import { BrandMark } from '../common/BrandMark'
import { BuildStamp } from '../common/BuildStamp'
import { EyeIcon, EyeOffIcon } from '../common/icons'
import { generateNickname, isValidNickname, normalizeNickname } from '../../lib/nickname'
import { DEFAULT_ROOM_NAME, generateRoomName, isDefaultRoomDraft } from '../../lib/roomNames'
import { useRoomManager } from '../../hooks/useRoomManager'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { useAppStore, type ThemeChoice } from '../../stores/useAppStore'
import { useUiStore } from '../../stores/useUiStore'
import { clearRoomHash, parseRoomHash } from '../../lib/shareLinks'
import { parseSetupHash, setupPayloadToSettingsPatch } from '../../lib/setupLinks'
import { setLanguagePreference, useT, type LanguageSetting } from '../../i18n/index'
import { LANGUAGE_OPTIONS, THEME_OPTIONS } from '../settings/appearanceOptions'

/**
 * The RF-02 room-name rule, mirrored from the manager's own pattern (the
 * RoomPicker docs explain why it is not read from there): 1–32 chars of
 * lowercase ascii letters, digits, hyphens and underscores. This is the
 * enter-time gate; the picker mirrors it for its per-keystroke feedback,
 * and the drift guard is the manager's behavior plus tests/roomNames.test.ts.
 */
const ROOM_NAME_PATTERN = /^[a-z0-9_-]{1,32}$/

/**
 * HTML5 `id` of the onboarding enter `<form>`, referenced by the bottom
 * "Enter →" submit button's `form` attribute (issue #313, task 13). Keeping
 * the button outside `<form>` lets `RelayPicker` sit directly below
 * `RoomPicker` — without ever nesting `RelayPicker`'s own manual-entry form
 * inside the enter form — while placing the primary submit action at the very
 * bottom of the column.
 */
const ENTER_FORM_ID = 'onboarding-enter-form'

/**
 * First-visit onboarding (RF-01, spec §10.2): centered screen over the
 * theme background with the favicon mark (the shared BrandMark, audit
 * G1 — extracted for reuse by C9), the typographic logo, the
 * nickname field with the random-nickname helper and its inline die
 * generator (issue #292 review — icon-only, riding the field row), the
 * room section and the 'Enter →' action. Entering persists the identity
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
 * - while the identity generates, Enter flips to a disabled 'Entering…'
 *   label and a ref guard backs the `entering` state so a re-entrant
 *   submit in the same batch cannot double-create the identity.
 * - Audit H5 — the busy label carries the shared G4 Spinner (aria-hidden;
 *   the label carries the state, the D17 idiom): the enter sequence spans
 *   keypair generation, the vault write and the auto-join round-trips, so
 *   the wait is user-noticeable.
 * - Issue #288 — the relay picker renders OUTSIDE and directly below the
 *   enter form (stacked immediately under RoomPicker since issue #313, task
 *   13, with the primary 'Enter →' button below it linked back to the enter
 *   form via HTML5 `form={ENTER_FORM_ID}`), disabled while entering (issue
 *   #313, task 12 removed the P2P IP callout that previously sat above it,
 *   along with the form-level `#lobby` auto-join hint; Settings → Privacy
 *   keeps the full P2P IP exposure note). The enter path itself is untouched:
 *   the lobby/deep-link joins already re-read the stored relay list at join
 *   time (`buildSwarmConfig`), so a choice made in the picker reaches the first
 *   connection with no enter-code change (the picker only writes settings
 *   storage — its R1).
 * - Issue #292 — the room section rides INSIDE the enter form (directly below
 *   the nickname field, stacked above RelayPicker with the 'Enter →' action
 *   row at the very bottom of the column): the RoomPicker's plain fields
 *   carry no nested-form hazard (unlike RelayPicker, it renders no form
 *   of its own), so the choice lands in the same submit. The screen owns
 *   the three drafts plus the room error; the picker renders and
 *   validates but never joins (its own R1, one step past #288's).
 *   Decision 1b of the issue: choosing a room flips `autoJoinLobby` off
 *   once in the enter path — every later visit (ChatLayout's own
 *   auto-join reads the same setting) lands on the no-room empty state
 *   with the chosen room under Recents instead of `#lobby`. The behavior
 *   rules R1–R8 all hold here:
 *   R1 — a `#room=` deep link wins: the section does not even render
 *   (the linked-room hint stands alone) and `enter` ignores the choice
 *   entirely, running today's sequence untouched (nothing flipped);
 *   R2 — Private is the existing §9.3/§9.4 password room, joined through
 *   the ordinary `joinRoomFocused` password argument (no new crypto);
 *   R3 — one draw per screen: the field arrives written with the shared
 *   lobby default (issue #292 review — today's destination, visible) and
 *   only the inline die redraws it;
 *   R4 — the "no choice" rule keys on the pickers, not the name alone
 *   (issue #396): a fully untouched section (default lobby draft AND
 *   Public AND an empty password) is day-one behavior byte-for-byte,
 *   while an invalid name blocks Enter with the join popover's inline
 *   error, the same discipline as the nickname check;
 *   R5 — Enter joins the chosen room and focuses it INSTEAD of the
 *   lobby, the PBKDF2 passes riding the existing 'Entering…' busy state;
 *   a failed join degrades exactly like today's lobby failure
 *   (`joinRoomFocused` resolves `{ error }` — the chat opens and the
 *   no-room empty state offers the join form);
 *   R6 — the lobby auto-join skip falls out of the 1b flip itself;
 *   R7 — the honest privacy copy is the picker's (Task 2's strings);
 *   R8 — no new `gritos:*` key: the only persistence is the existing
 *   `autoJoinLobby` setting flip, and the password is never stored.
 * - Issue #414 — the baked build stamp rides the bottom-left corner (the
 *   same BuildStamp the sidebar footer mounts): a pre-identity user —
 *   first visit or post-wipe — can now tell which version they are on
 *   when a bug report needs it. Non-interactive, renders nothing when
 *   the build had no git facts (the honesty rule), and the
 *   `bottom-safe-*` inset keeps it clear of the standalone home
 *   indicator (the corner pickers' `top-safe-4` pattern, mirrored).
 * - Issue #294 — a SEALED-flagged ('&s=1') deep link keeps R1's shape and
 *   adds the passphrase prompt: the linked-room hint gains the
 *   `chat.sealedDeepLinkPrompt` line and the reused password row, the join
 *   goes out as the options object (`{ mode: 'sealed', passphrase }`), and
 *   an empty passphrase refuses Enter BEFORE the identity exists (the
 *   no-half-entered discipline — no join, the reused
 *   `settings.emptyRoomPassword` inline error). The #41 unflagged paths
 *   (the recovery-armed join and the plain join) are byte-for-byte today.
 *   Task 8 — the picker's own third segment extends R2/R4/R5 to Sealed:
 *   picking it renders the honest Task-3 disclosures in the picker and
 *   the SAME empty-secret refusal (a sealed enter without a passphrase
 *   never joins — `roomMode !== 'public'`), and the join goes out as the
 *   options object so the id and key derive under the sealed prefixes.
 *   R1 still owns the deep-link screen: the picker does not even render
 *   there, so a flagged link's prompt flow can never fight the choice
 *   (the drafts hold their initial values and are ignored). The
 *   passphrase is session memory only (R8) — never persisted anywhere —
 *   and a sealed join's Recents purge is the manager's #31 path.
 */
export function OnboardingScreen() {
  const t = useT()
  // Issue #313 — the field arrives preloaded with a drawn nickname (the lazy
  // initializer: exactly one draw per mount, never re-run by re-renders), so
  // the 'leave empty for a random nickname' hint is gone. The RF-01 fallback
  // stays in `enter`: an emptied field still generates at submit time.
  const [value, setValue] = useState(() => generateNickname())
  const [error, setError] = useState<string | null>(null)
  const [entering, setEntering] = useState(false)
  // Audit G1 — synchronous twin of `entering`: state updates only flush at
  // the end of the event, so two submits inside one batch would both read
  // `entering === false`. The ref is the real gate; the state drives UI.
  const busyRef = useRef(false)
  // Issue #41 — room requested by a share link, read once on mount for the
  // hint line (the join re-reads the hash on 'Enter'). Issue #294 — the
  // parse now also carries the sealed flag: a flagged link renders the
  // passphrase prompt below and its join goes out as the options object.
  const [linkedRoom] = useState(() => parseRoomHash(window.location.hash))
  // Issue #279 (task 3) — setup configuration carried by `#setup=<b64>`, read
  // once on mount. Never applied silently: only an explicit Apply click writes
  // to settings, and both Apply and Not now consume the hash so a reload never
  // re-asks or re-applies.
  const [pendingSetup, setPendingSetup] = useState(() => parseSetupHash(window.location.hash))
  const [setupApplied, setSetupApplied] = useState(false)
  // Issue #294 — the sealed deep-link passphrase draft (and its G8 eye
  // state), collected INSIDE the enter form when the link is flagged: the
  // join only happens on 'Enter', so the field IS the before-join prompt.
  // Session memory only — it never persists (R8 custody, verbatim).
  const [linkedPassphrase, setLinkedPassphrase] = useState('')
  const [showLinkedPassphrase, setShowLinkedPassphrase] = useState(false)
  // Issue #292 — the room section's drafts, ALL parent-owned (the picker is
  // controlled). The field arrives written with the shared lobby default
  // (issue #292 review): today's destination is the visible starting state,
  // and only the inline die replaces it with a drawn four-word name. With a
  // '#room' deep link (R1) the section does not render, so these stay at
  // their initial values and are ignored by `enter`.
  const [roomName, setRoomName] = useState(() => DEFAULT_ROOM_NAME)
  const [roomMode, setRoomMode] = useState<RoomMode>('public')
  const [roomPassword, setRoomPassword] = useState('')
  const [roomError, setRoomError] = useState<string | null>(null)
  const { enterWithNickname, joinRoomFocused } = useRoomManager({
    // The identity is created on 'Enter' with the chosen nickname; an
    // anonymous ephemeral identity must not be generated on mount.
    ensureIdentity: false,
  })
  const language = useSettingsStore((state) => state.settings.language)
  const theme = useSettingsStore((state) => state.settings.theme)
  const autoJoinLobby = useSettingsStore((state) => state.settings.autoJoinLobby)
  const setSettings = useSettingsStore((state) => state.setSettings)

  // Live destination chip values for the hero card (mirrors `enter()` and
  // `OnboardingSummary` without rendering passwords/passphrases).
  const isDefaultRoom = roomName.trim() === '' || isDefaultRoomDraft(roomName)
  const normalizedRoom = roomName.trim().toLowerCase().replace(/\s+/g, '-')
  const destinationValid = isDefaultRoom || ROOM_NAME_PATTERN.test(normalizedRoom)
  const destinationUntouched = isDefaultRoom && roomMode === 'public' && roomPassword === ''
  const destinationTarget = isDefaultRoom
    ? destinationUntouched && !autoJoinLobby
      ? t('onboarding.summaryNone')
      : '#lobby'
    : destinationValid
      ? `#${normalizedRoom}`
      : '—'
  const destinationModeLabel = destinationUntouched
    ? autoJoinLobby
      ? t('onboarding.roomModePublic')
      : null
    : destinationValid
      ? roomMode === 'public'
        ? t('onboarding.roomModePublic')
        : roomMode === 'private'
          ? t('onboarding.roomModePrivate')
          : t('sidebar.sealedRoomLabel')
      : null
  const destinationBadge =
    destinationModeLabel !== null
      ? `${destinationTarget} · ${destinationModeLabel}`
      : destinationTarget

  // The nickname generator callback, handed to NicknameInput's inline die
  // (the glyph button rides the field row; the accessible name is the
  // shared onboarding.surpriseButton string).
  const surprise = () => {
    setValue(generateNickname())
    setError(null)
  }

  // Issue #292 — the room section's INJECTED draw (R3): only the room
  // field's inline die redraws, and a fresh name retires any enter-time
  // room error (the same contract the nickname generator holds).
  const surpriseRoom = () => {
    setRoomName(generateRoomName())
    setRoomError(null)
  }

  // Issue #279 (task 3) — explicit confirm-to-apply for `#setup=` deep links.
  // Settings are NEVER written on mount or on Enter without clicking Apply;
  // both Apply and Not now clear the hash so a reload never re-asks.
  const applySetup = () => {
    if (pendingSetup === null) return
    setSettings(setupPayloadToSettingsPatch(pendingSetup))
    setPendingSetup(null)
    setSetupApplied(true)
    clearRoomHash()
  }

  const dismissSetup = () => {
    if (pendingSetup === null) return
    setPendingSetup(null)
    clearRoomHash()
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

    // Issue #41 + #279 — re-read the hash when still present, falling back to
    // the mount-time `linkedRoom` when clicking Apply / Not now on a companion
    // `#setup=` disclosure already consumed the hash. One read serves both the
    // #294 sealed refusal below and the join at the end of the sequence.
    const linked = parseRoomHash(window.location.hash) ?? linkedRoom
    // Issue #294 — a flagged link REQUIRES the passphrase before any join:
    // the refusal lands here, before the identity exists (the same
    // no-half-entered discipline as the checks above) — the reused inline
    // error, no join, nothing flipped.
    if (linked !== null && linked.sealed && linkedPassphrase === '') {
      setRoomError(t('settings.emptyRoomPassword'))
      return
    }

    // Issue #292 — the room branch, resolved BEFORE the identity exists so
    // there is no half-entered state: every refusal lands here, identity
    // untouched (the same discipline as the nickname check above).
    // R1 — a deep link wins: the mount-time read already proved a hash, so
    // the choice is ignored ENTIRELY (no flip, no chosen-room join) and
    // today's sequence below runs byte-for-byte (the section is not even
    // rendered, so the drafts hold their initial values).
    let chosenRoom: { name: string; password?: string; sealed?: boolean } | null = null
    if (linkedRoom === null) {
      // R4 + review, corrected by issue #396 — the "no choice" rule keys on
      // the PICKERS, not the name alone: a mode pick (Private/Sealed) or a
      // typed password IS a choice even when the name is left as the default
      // draft (or emptied). The old name-only guard silently discarded such
      // a pick on the prefilled `lobby` — the branch never ran, the
      // mode/password evaporated (the empty-secret refusal included) and
      // Enter fell through to a PUBLIC lobby join. Day-one behavior survives
      // ONLY for the fully untouched section (default draft AND Public AND
      // empty password): no room branch at all, lobby per `autoJoinLobby`,
      // nothing flipped.
      const trimmedRoom = roomName.trim()
      const typedName = trimmedRoom !== '' && !isDefaultRoomDraft(roomName)
      if (roomMode !== 'public' || roomPassword !== '' || typedName) {
        // RF-02 normalization (trim → lowercase → whitespace runs '-') for
        // a user-typed name; a choice made on the default draft (or on an
        // emptied field, issue #396) resolves to the normalized DEFAULT name
        // itself (`DEFAULT_ROOM_NAME` is already normalized — same
        // normalization, so the swarm id matches the public lobby's).
        const normalizedRoom = typedName
          ? trimmedRoom.toLowerCase().replace(/\s+/g, '-')
          : DEFAULT_ROOM_NAME
        // The manager's own pattern; an invalid name blocks Enter
        // with the join popover's inline error (the default name passes
        // it by construction).
        if (!ROOM_NAME_PATTERN.test(normalizedRoom)) {
          setRoomError(t('settings.invalidRoomName'))
          return
        }
        // R2 — both secret modes (Private the §9.3/§9.4 password room,
        // issue #294 task 8: Sealed the §9.7 passphrase room) require a
        // non-empty secret: the empty-passphrase refusal reuses the
        // popover's exact inline error — no join, no half-entered state.
        // Issue #396 — this now fires for a secret mode on the default
        // draft too (it previously sat behind the name-only guard and
        // never ran there).
        if (roomMode !== 'public' && roomPassword === '') {
          setRoomError(t('settings.emptyRoomPassword'))
          return
        }
        // Decision 1b — choosing a room flips the session's lobby
        // auto-join off ONCE, BEFORE any join: ChatLayout's own boot
        // auto-join reads this same setting, so the flip is what keeps
        // the chosen room from being joined alongside `#lobby` now and on
        // every later visit (R6). No new settings field, no ChatLayout
        // change, and the password never persists (R8; #31 keeps private
        // AND sealed names out of Recents — the manager's purge). Issue
        // #396 — a pick on the default draft flips it like any choice.
        chosenRoom = {
          name: normalizedRoom,
          password: roomMode === 'public' ? undefined : roomPassword,
          sealed: roomMode === 'sealed',
        }
        setSettings({ autoJoinLobby: false })
      }
    }

    // Issue #279 — pressing Enter directly without clicking Apply leaves
    // settings untouched (zero silent writes), dismisses the disclosure and
    // consumes the hash BEFORE `enterWithNickname` mounts ChatLayout so the
    // chat shell never re-prompts on the same setup link.
    if (pendingSetup !== null) {
      setPendingSetup(null)
      clearRoomHash()
    }

    busyRef.current = true
    setEntering(true)
    try {
      await enterWithNickname(nickname)
      if (chosenRoom !== null) {
        // R5 — the chosen room INSTEAD of the lobby (the secret modes' PBKDF2
        // passes ride the existing 'Entering…' busy state; a sealed join
        // costs one, the §9.7 key derivation). Issue #294 task 8 — the
        // sealed mode goes out as the manager's options object (the popover's
        // `joinSecretOf` recipe verbatim), so the id and the content key
        // derive under the sealed prefixes; the legacy positional password
        // serves Private, and Public joins bare.
        // `joinRoomFocused` resolves `{ error }` instead of rejecting, so
        // a failed join degrades exactly like today's lobby failure: the
        // identity stays, the chat opens and the no-room empty state
        // offers the join form.
        await joinRoomFocused(
          chosenRoom.name,
          chosenRoom.sealed
            ? { mode: 'sealed', passphrase: chosenRoom.password ?? '' }
            : chosenRoom.password,
        )
      } else if (useSettingsStore.getState().settings.autoJoinLobby) {
        await joinRoomFocused('lobby')
      }
      // Issue #41 — a '#room' deep link survives onboarding: the linked
      // room is joined and focused after the nickname is chosen (the lobby
      // above may still join per settings; the link wins the focus). The
      // hash is consumed so a reload never re-triggers the join. A failed
      // join (cap) degrades to the lobby default.
      // Issue #294 — the flagged link joins SEALED, carrying the passphrase
      // collected in the form (the options-object join).
      if (linked !== null) {
        clearRoomHash()
        const joined = await joinRoomFocused(
          linked.name,
          linked.sealed ? { mode: 'sealed', passphrase: linkedPassphrase } : undefined,
        )
        // Issue #386 (task 4) — GAP B: an unflagged link is a name-only
        // join (the password never rides the URL, RF-05), so it may have
        // landed in the public branch of a room the sender meant as
        // private. Arm the disclosure seam only on a successful join; the
        // store is module-level, so the flag survives this screen's
        // unmount and ChatLayout discloses it on mount. A sealed link
        // never arms it — the sealed flow speaks for itself.
        if (!linked.sealed && joined.error === null) {
          useUiStore.getState().armLinkedPublicJoin(linked.name)
        }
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
    <main className="relative flex min-h-dvh flex-col items-center justify-center gap-6 px-4 pt-safe-12 pb-12 sm:px-6">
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

      <div className="flex flex-col items-center gap-2.5">
        <BrandMark />
        <h1 className="text-4xl font-bold tracking-tight sm:text-5xl">gritos</h1>
      </div>

      {/* Issue #279 (task 3) — confirm-to-apply disclosure for `#setup=` deep
          links. Rendered OUTSIDE `<form>` so Apply / Not now never submit
          onboarding; buttons disable while Entering… just like RelayPicker. */}
      {pendingSetup !== null && (
        <section
          aria-label={t('setupQr.disclosureTitle')}
          className="w-full max-w-sm rounded-xl border border-border-strong bg-surface p-4 shadow-elevated-sm"
        >
          <SetupLinkDisclosure
            payload={pendingSetup}
            onApply={applySetup}
            onDismiss={dismissSetup}
            disabled={entering}
          />
        </section>
      )}
      {setupApplied && (
        <p
          role="status"
          className="w-full max-w-sm rounded-xl border border-border border-l-4 border-l-accent bg-surface px-3.5 py-2.5 text-xs text-muted shadow-elevated-sm"
        >
          {t('setupQr.appliedNotice')}
        </p>
      )}

      {/* Issue #313, task 14 — responsive two-column container: on desktop
          (`md:`) the minimalist live configuration summary rides beside the
          hero entry card; on narrow mobile viewports it stacks cleanly below
          with zero horizontal overflow. */}
      <div className="flex w-full max-w-3xl flex-col items-center gap-6 md:flex-row md:items-start md:justify-center md:gap-8">
        {/* Issue #425, task 7 — focused hero entry card: Nickname + live
            destination chip + primary "Enter →" CTA sit front-and-center;
            RoomPicker (inside `<form>`) and RelayPicker (immediately after
            `</form>`, keeping its manual-entry form unnested) tuck into a
            quiet secondary customization section below the CTA. */}
        <div className="flex w-full max-w-sm flex-col gap-1.5 rounded-2xl border border-border bg-surface p-5 shadow-elevated-md sm:p-6">
          <form
            id={ENTER_FORM_ID}
            aria-label={t('onboarding.formAria')}
            onSubmit={(event) => void enter(event)}
            className="flex flex-col gap-4"
          >
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              {t('common.yourNickname')}
              <NicknameInput
                value={value}
                onValueChange={(next) => {
                  setValue(next)
                  setError(null)
                }}
                error={error}
                disabled={entering}
                onSurprise={surprise}
              />
            </label>

            {linkedRoom !== null ? (
              <div className="flex flex-col gap-2.5 rounded-xl border border-border bg-bg/70 px-3.5 py-2.5">
                <p className="text-center text-xs text-muted">
                  {t('onboarding.linkedRoomPrefix')}{' '}
                  <span className="font-mono text-text">#{linkedRoom.name}</span>{' '}
                  {t('onboarding.linkedRoomSuffix')}
                </p>
                <div className="flex justify-center">
                  <span className="inline-flex items-center rounded-full border border-border bg-surface px-2.5 py-0.5 text-[11px] font-medium text-muted">
                    {linkedRoom.sealed
                      ? t('sidebar.sealedRoomLabel')
                      : t('onboarding.roomModePublic')}
                  </span>
                </div>
                {/* Issue #294 — the sealed deep-link prompt (the enter-form
                    shape of SealedJoinPrompt): the BEFORE-join passphrase
                    collection. The reused password row (the popover's G8 recipe:
                    sidebar.roomPassword* keys, the show/hide eye with accessible
                    names stating the ACTION, the A5 40 px floor) under the
                    Task-3 prompt line; plain fields only — no nested form inside
                    the enter form (the RoomPicker discipline). Typing clears a
                    stale refusal like every other draft here. */}
                {linkedRoom.sealed && (
                  <>
                    <p className="text-center text-xs text-muted">
                      {t('chat.sealedDeepLinkPrompt')}
                    </p>
                    <div className="flex min-h-10 items-center gap-1">
                      <input
                        aria-label={t('sidebar.roomPasswordAria')}
                        type={showLinkedPassphrase ? 'text' : 'password'}
                        placeholder={t('sidebar.roomPasswordPlaceholder')}
                        spellCheck={false}
                        value={linkedPassphrase}
                        onChange={(event) => {
                          setLinkedPassphrase(event.target.value)
                          setRoomError(null)
                        }}
                        className="min-w-0 flex-1 rounded-lg border border-border-strong bg-surface px-3 py-2 text-base focus:border-accent"
                      />
                      <button
                        type="button"
                        onClick={() => setShowLinkedPassphrase((shown) => !shown)}
                        aria-label={
                          showLinkedPassphrase
                            ? t('sidebar.hidePasswordAria')
                            : t('sidebar.showPasswordAria')
                        }
                        title={
                          showLinkedPassphrase
                            ? t('sidebar.hidePasswordAria')
                            : t('sidebar.showPasswordAria')
                        }
                        className={
                          buttonStyle('ghost', 'rounded-lg px-2 text-muted hover:text-text') +
                          ` ${HIT_AREA}`
                        }
                      >
                        {showLinkedPassphrase ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
                      </button>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-bg/70 px-3 py-2 text-xs">
                <span className="shrink-0 text-muted">{t('onboarding.summaryRoom')}</span>
                <span
                  className={
                    destinationValid
                      ? 'min-w-0 truncate font-mono text-text'
                      : 'min-w-0 truncate font-mono text-danger'
                  }
                >
                  {destinationBadge}
                </span>
              </div>
            )}

            {/* The enter-time refusal (invalid name / empty Private password /
                issue #294: empty sealed deep-link passphrase) — the parent's OWN
                alert line, distinct from the picker's per-keystroke invalid-name
                feedback. Rendered on deep-link screens too: a flagged link's
                empty-passphrase refusal must be visible there. */}
            {roomError !== null && (
              <p role="alert" className="text-xs text-danger">
                {roomError}
              </p>
            )}

            {/* Audit A5 — the ACTION_AREA floor stays on the primary CTA. */}
            <button
              type="submit"
              form={ENTER_FORM_ID}
              disabled={entering}
              className={
                buttonStyle('primary', 'w-full justify-center rounded-lg py-2.5 text-sm') +
                ` ${ACTION_AREA}`
              }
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

            {/* Issue #292 — the room section, INSIDE the enter form in the
                secondary customization section below the primary CTA: plain
                fields only, so the nested-form hazard that keeps RelayPicker
                outside does not apply. R1 — with a deep link the section does
                not render at all: the linked-room hint stands alone and `enter`
                ignores the choice. */}
            {linkedRoom === null && (
              <div className="flex flex-col gap-1 border-t border-border pt-3">
                <p className="px-2 text-xs font-medium text-muted">
                  {t('onboarding.customizeHeading')}
                </p>
                <RoomPicker
                  name={roomName}
                  onNameChange={(next) => {
                    setRoomName(next)
                    setRoomError(null)
                  }}
                  mode={roomMode}
                  onModeChange={(mode) => {
                    setRoomMode(mode)
                    setRoomError(null)
                  }}
                  password={roomPassword}
                  onPasswordChange={(next) => {
                    setRoomPassword(next)
                    setRoomError(null)
                  }}
                  surprise={surpriseRoom}
                  hasError={roomError !== null}
                  disabled={entering}
                />
              </div>
            )}
          </form>

          {/* Issue #288 — the relay picker lives OUTSIDE the enter form on
              purpose: it embeds its own manual-entry form, and a nested form
              would bubble the relay submits up to the enter form (adding a relay
              must never enter a room). */}
          <div
            className={
              linkedRoom !== null ? 'flex flex-col gap-1 border-t border-border pt-3' : undefined
            }
          >
            {linkedRoom !== null && (
              <p className="px-2 text-xs font-medium text-muted">
                {t('onboarding.customizeHeading')}
              </p>
            )}
            <RelayPicker disabled={entering} />
          </div>
        </div>

        <OnboardingSummary
          nickname={value}
          roomName={roomName}
          roomMode={roomMode}
          linkedRoom={linkedRoom}
        />
      </div>

      {/* Issue #414 — the baked version + commit in the bottom-left corner:
          the pre-identity screens otherwise have no version surface at all
          (the sidebar footer stamp only exists inside the chat shell).
          Non-interactive plain text (no focus stops in the onboarding
          keyboard order); renders nothing when the build had no facts. */}
      <BuildStamp className="absolute bottom-safe-4 left-4" />
    </main>
  )
}
