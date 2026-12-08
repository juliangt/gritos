import { useState } from 'react'
import { HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { SegmentedControl } from '../common/SegmentedControl'
import { EyeIcon, EyeOffIcon, RefreshIcon } from '../common/icons'
import { isDefaultRoomDraft } from '../../lib/roomNames'
import { useT } from '../../i18n/index'
import { useSettingsStore } from '../../stores/useSettingsStore'

/**
 * Issue #292 — the room section of the onboarding enter form: the
 * destination room's name (with the join popover's live normalization
 * preview and the inline RF-02 validation), the Surprise-me rotator and
 * the visibility pick whose Private side reuses the popover's password
 * row (the eye toggle, the encrypted-room hint) verbatim. Issue #294,
 * task 8 — the pick gains the popover's THIRD segment, Sealed: the same
 * `sidebar.sealedRoomLabel` label and, at pick time, the same honest
 * Task-3 pair the popover shows (`sidebar.sealedRoomHint` and the
 * load-bearing `sidebar.sealedMetadataNote`, the #292 presentation
 * pattern — disclosures visible while the mode is picked) plus the SAME
 * reused passphrase row. The password-room promise
 * (`settings.encryptedRoomHint`) is deliberately withheld on the sealed
 * side — its first clause (whoever lacks the password cannot find the
 * room) is false in this mode — exactly like the popover withholds it.
 * The mode travels as data only: the picker never joins (its R1), and
 * the enter path owns the sealed refusals and the options-object join.
 *
 * A CONTROLLED section: the name, the mode and the password all live in
 * the parent (Task 4's enter form), which also owns the enter-time checks
 * — an empty password in Private mode is refused THERE, never here. The
 * #288 R1 discipline, one step further: RelayPicker only edits settings
 * storage and never joins; this picker renders and validates and does not
 * even draw its own name — `surprise` is the INJECTED callback, so the
 * parent owns the random generator (tests inject a stub and stay
 * deterministic) and clearing any room error after a draw is the parent's
 * `onNameChange` job. Honoring that split, the module imports nothing from
 * the transport modules (the room-manager seam) or the shared hooks
 * folder — tests/roomPicker.test.tsx pins the absence structurally. The
 * cost: `normalizeRoomName` and its pattern cannot be read from the
 * manager either, so the RF-02 rule is mirrored LOCALLY below; the drift
 * guard is the manager's own behavior plus the docs, not a shared module:
 * the manager is the app's single Trystero surface, so reaching into it
 * from here would drag trystero and i18n into the onboarding bundle.
 *
 * Structure, per the issue: one fieldset (the native disabled floor, the
 * RelayPicker mode-group idiom) — the name field with its INLINE die
 * rotator (the accessible name is roomNameAria: two
 * room-name inputs exist in the app, so the visible label deliberately
 * does NOT carry the name; the die carries roomSurpriseAria, its own name,
 * so the two identically-glyphed generator controls stay distinguishable —
 * issue #292 review: icon-only, riding the row's end), the
 * SegmentedControl mode pick (audit D16 — never a native select), the
 * honest-privacy hint (R7), the Private-only password row with the eye
 * toggle (audit G8's recipe: `type` flips password/text, the accessible
 * name states the ACTION), the `autoJoinLobby`-gated skip hint (it
 * promises the lobby, so it must not render when the setting forbids it —
 * the same condition as onboarding.lobbyHint) and the invalid-name alert
 * wired to the field via aria-invalid + aria-describedby. It renders NO
 * form: the section mounts INSIDE the enter form, and a nested form would
 * bubble its submits upward (the RelayPicker's outside-the-form
 * precedent).
 */

/**
 * The RF-02 room-name rule, mirrored from the manager's own pattern (the
 * comment above explains why it is not read from there): 1–32 chars of
 * lowercase ascii letters, digits, hyphens and underscores.
 */
const ROOM_NAME_PATTERN = /^[a-z0-9_-]{1,32}$/

/** The pattern's length cap, surfaced as the field's own input ceiling. */
const NAME_MAX_LENGTH = 32

/** DOM id of the invalid-name alert line (the input's aria-describedby
 * target). Rendered once per screen, so a static id is safe. */
const NAME_ERROR_ID = 'onboarding-room-name-error'

/** The visibility pick's values — Public (today's plain named room),
 * Private (the existing §9.3/§9.4 password room) and Sealed (issue #294:
 * the §9.7 passphrase room whose link finds the swarm while only the
 * passphrase opens the messages). The labels: the two onboarding keys and
 * the popover's `sidebar.sealedRoomLabel` — one concept, one word, both
 * surfaces. */
export type RoomMode = 'public' | 'private' | 'sealed'

/**
 * Audit G8 — the secret-mode password row, copied from the join popover:
 * the field plus the show/hide eye toggle (the glyph swaps with the state
 * and is decoration; the accessible name — and tooltip — state the ACTION,
 * flipping with the visibility, and `type` flips password/text so the
 * browser never renders the secret unless asked). In Private mode the
 * popover's encrypted-room hint follows, byte-identical (load-bearing
 * privacy copy — no re-wording); the SAME row serves the Sealed segment
 * (issue #294, task 8 — the reused sidebar.roomPassword* keys verbatim)
 * with `showEncryptedRoomHint` false: that hint's first clause (whoever
 * lacks the password cannot find the room) is the password room's promise
 * and is false in a sealed room, whose honest disclosures render above
 * instead — the popover's exact omission, mirrored. The eye's visibility
 * flag is this row's OWN local state, so the reset-on-mode-flip contract
 * falls out of the MOUNT: the row exists only while a secret mode is
 * picked (the parent renders it conditionally), meaning every re-entry
 * starts hidden again — no effect, no render-phase state fixup. The row
 * holds the A5 40 px floor (min-h-10) with the toggle carrying the shared
 * HIT_AREA box.
 */
function PasswordRow({
  password,
  onPasswordChange,
  disabled,
  showEncryptedRoomHint,
}: {
  password: string
  onPasswordChange: (password: string) => void
  disabled: boolean
  /** Private keeps the popover's encrypted-room hint; Sealed renders its
   * own honest pair above the row instead (never both promises). */
  showEncryptedRoomHint: boolean
}) {
  const t = useT()
  const [showPassword, setShowPassword] = useState(false)
  return (
    <>
      <div className="flex min-h-10 items-center gap-1">
        <input
          aria-label={t('sidebar.roomPasswordAria')}
          type={showPassword ? 'text' : 'password'}
          placeholder={t('sidebar.roomPasswordPlaceholder')}
          spellCheck={false}
          value={password}
          onChange={(event) => onPasswordChange(event.target.value)}
          className="min-w-0 flex-1 rounded-md border border-border-strong bg-bg px-2 py-1.5 text-sm focus:border-accent"
        />
        <button
          type="button"
          onClick={() => setShowPassword((shown) => !shown)}
          aria-label={showPassword ? t('sidebar.hidePasswordAria') : t('sidebar.showPasswordAria')}
          title={showPassword ? t('sidebar.hidePasswordAria') : t('sidebar.showPasswordAria')}
          disabled={disabled}
          className={buttonStyle('ghost', 'px-1.5 text-muted hover:text-text') + ` ${HIT_AREA}`}
        >
          {showPassword ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
        </button>
      </div>
      {showEncryptedRoomHint && (
        <p className="text-xs text-muted">{t('settings.encryptedRoomHint')}</p>
      )}
    </>
  )
}

export function RoomPicker({
  name,
  onNameChange,
  mode,
  onModeChange,
  password,
  onPasswordChange,
  surprise,
  disabled = false,
}: {
  /** The parent-owned room-name draft, rendered verbatim (no local copy). */
  name: string
  /** Reports every keystroke; also how the parent applies a Surprise draw
   * and clears its own room error. */
  onNameChange: (name: string) => void
  /** The parent-owned visibility pick. */
  mode: RoomMode
  /** Reports the SegmentedControl's selection. */
  onModeChange: (mode: RoomMode) => void
  /** The parent-owned password draft (meaningful only in a secret mode —
   * Private and Sealed share it, the popover's precedent: a flip between
   * the two keeps what was typed, and the custody rule is the parent's
   * enter path: session memory only, never persisted anywhere). */
  password: string
  /** Reports every password keystroke. */
  onPasswordChange: (password: string) => void
  /** The INJECTED draw callback — the parent owns the random generator
   * (and the error-clearing through its own onNameChange handler). */
  surprise: () => void
  /** Disables the whole section (the enter sequence's busy flag). */
  disabled?: boolean
}) {
  const t = useT()
  // The skip hint promises the lobby, so it reads the same setting the
  // lobby hint on the enter form does (OnboardingScreen's condition).
  const autoJoinLobby = useSettingsStore((state) => state.settings.autoJoinLobby)

  // The RF-02 rule, inlined verbatim (trim + lowercase + whitespace runs
  // → '-'): the live preview, the error line and the field's invalid flag
  // all derive from this ONE local check.
  const normalized = name.trim().toLowerCase().replace(/\s+/g, '-')
  const validName = ROOM_NAME_PATTERN.test(normalized)
  const showNameFeedback = name.trim() !== ''
  const nameInvalid = showNameFeedback && !validName

  return (
    <section className="flex flex-col gap-2">
      {/* The disabled floor natively (a disabled fieldset disables every
          form control inside it — inputs and the radio group alike); the
          two glyph buttons (die, eye) still carry an explicit disabled,
          mirroring the RelayPicker's mixed usage. */}
      <fieldset disabled={disabled} className="flex flex-col gap-2">
        {/* The name field: the visible label keeps the plain wording, the
            aria-label carries the destination context (two room-name
            inputs exist in the app — the sidebar join form has the other).
            maxLength is the RF-02 cap itself, the NicknameInput G1
            precedent: the browser stops typing at the rule's edge.
            Issue #292 review — the rotator moved INLINE into the row's end
            (a glyph-only die, the join popover's password-row recipe: input
            flex-1, ghost button with the shared HIT_AREA box), so the
            control sits with the text it feeds instead of floating below
            the section. The die is decoration (aria-hidden); the accessible
            name — and tooltip — is roomSurpriseAria, which keeps this
            control distinct from the nickname field's identically-glyphed
            one. The draw itself is injected — the handler owns nothing but
            the call. */}
        <div className="flex flex-col gap-1">
          <label htmlFor="onboarding-room-name" className="text-sm font-medium">
            {t('onboarding.roomLabel')}
          </label>
          <div className="flex min-h-10 items-center gap-1">
            <input
              id="onboarding-room-name"
              type="text"
              autoComplete="off"
              spellCheck={false}
              aria-label={t('onboarding.roomNameAria')}
              maxLength={NAME_MAX_LENGTH}
              placeholder={t('onboarding.roomPlaceholder')}
              value={name}
              aria-invalid={nameInvalid}
              aria-describedby={nameInvalid ? NAME_ERROR_ID : undefined}
              onChange={(event) => onNameChange(event.target.value)}
              className="min-w-0 flex-1 rounded-md border border-border-strong bg-surface px-3 py-2 text-base focus:border-accent"
            />
            <button
              type="button"
              onClick={() => surprise()}
              disabled={disabled}
              aria-label={t('onboarding.roomSurpriseAria')}
              title={t('onboarding.roomSurpriseAria')}
              className={
                buttonStyle('ghost', 'px-1.5 text-muted hover:text-text') + ` ${HIT_AREA}`
              }
            >
              {/* Decoration only — the accessible name states the action. */}
              <RefreshIcon size={16} />
            </button>
          </div>
          {/* The join popover's live normalization preview, verbatim: the
              recipe '#' + normalized while typing, '—' when the rule
              refuses (its own inline of the same check feeds it). Issue
              #313, task 5 — the row gains the NicknameInput counter idiom:
              the live N/32 of the raw draft (the field's own maxLength
              ceiling), the same muted tabular-nums typography and
              aria-hidden decoration, anchored to the row's right whether
              or not the preview stands. */}
          <div className="flex items-baseline justify-between gap-2">
            {showNameFeedback && (
              <p className="text-xs text-muted">
                {t('sidebar.joinPreview')}{' '}
                <span className="font-mono text-text">#{validName ? normalized : '—'}</span>
              </p>
            )}
            <span className="ml-auto text-xs text-muted tabular-nums" aria-hidden="true">
              {name.length}/{NAME_MAX_LENGTH}
            </span>
          </div>
        </div>

        {/* The visibility pick: the shared SegmentedControl (audit D16 —
            no native select), named for the onboarding screen. Issue #294,
            task 8 — the third segment rides the popover's label key, so
            the mode is called the same thing on both surfaces. */}
        <SegmentedControl
          name="onboarding-room-mode"
          value={mode}
          onChange={onModeChange}
          options={[
            { value: 'public', label: t('onboarding.roomModePublic') },
            { value: 'private', label: t('onboarding.roomModePrivate') },
            { value: 'sealed', label: t('sidebar.sealedRoomLabel') },
          ]}
        />

        {/* R7 — the honest-privacy contract of the CURRENT pick, in plain
            language (a public room's name IS its address; Private the real
            isolation; Sealed the #294 pair — what the mode does, then the
            load-bearing sealed ≠ hidden disclosure, at pick time exactly
            like the popover renders them under its own control). */}
        {mode === 'public' && (
          <p className="text-xs text-muted">{t('onboarding.roomPublicHint')}</p>
        )}
        {mode === 'private' && (
          <p className="text-xs text-muted">{t('onboarding.roomPrivateHint')}</p>
        )}
        {mode === 'sealed' && (
          <>
            <p className="text-xs text-muted">{t('sidebar.sealedRoomHint')}</p>
            <p className="text-xs text-muted">{t('sidebar.sealedMetadataNote')}</p>
          </>
        )}

        {/* The secret-mode row (Private AND Sealed — the same reused keys);
            only Private keeps the encrypted-room hint (see PasswordRow). */}
        {mode !== 'public' && (
          <PasswordRow
            password={password}
            onPasswordChange={onPasswordChange}
            disabled={disabled}
            showEncryptedRoomHint={mode === 'private'}
          />
        )}

        {/* The skip hint, gated on the lobby setting: the UNTOUCHED default
            (the lobby name the field arrives written with, or an emptied
            field) means Enter behaves as today (join #lobby), so the hint
            must not promise that when autoJoinLobby forbids it. The ONE
            default predicate is shared with the screen's enter path, so
            field, hints and join can never disagree. */}
        {isDefaultRoomDraft(name) && autoJoinLobby && (
          <p className="text-xs text-muted">{t('onboarding.roomSkipHint')}</p>
        )}

        {/* The invalid-name alert: the honest refusal the manager would
            raise at join time, surfaced inline instead (the popover's
            settings.invalidRoomName line), wired to the field through
            aria-invalid + aria-describedby (the RelayPicker entry-error
            wiring). The parent still owns the enter-time refusal; this is
            the per-keystroke feedback. */}
        {nameInvalid && (
          <p id={NAME_ERROR_ID} role="alert" className="text-xs text-danger">
            {t('settings.invalidRoomName')}
          </p>
        )}
      </fieldset>
    </section>
  )
}
