import { useState } from 'react'
import { HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { SegmentedControl } from '../common/SegmentedControl'
import { ChevronDownIcon, EyeIcon, EyeOffIcon, RefreshIcon } from '../common/icons'
import { useT } from '../../i18n/index'

/**
 * Issue #292 — the room section of the onboarding enter form: the
 * destination room's name (with the join popover's live normalization
 * preview and the inline RF-02 validation), the Surprise-me rotator and
 * the visibility pick whose Private side reuses the popover's password
 * row (the eye toggle, the encrypted-room hint) verbatim. Issue #294,
 * task 8 — the pick gains the popover's THIRD segment, Sealed: the same
 * `sidebar.sealedRoomLabel` label and, at pick time, the popover's concise
 * `sidebar.sealedRoomHint` (issue #313, task 10 removed the second
 * metadata paragraph from this onboarding picker — only `sidebar.sealedRoomHint`
 * renders here, while `JoinRoomPopover` keeps the second paragraph) plus
 * the SAME reused passphrase row. The password-room promise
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
 * the transport modules (the room-manager seam), the shared hooks folder,
 * the settings store or the room-name helpers — tests/roomPicker.test.tsx
 * pins the absence structurally. The cost: `normalizeRoomName` and its
 * pattern cannot be read from the manager either, so the RF-02 rule is
 * mirrored LOCALLY below; the drift guard is the manager's own behavior
 * plus the docs, not a shared module: the manager is the app's single
 * Trystero surface, so reaching into it from here would drag trystero and
 * i18n into the onboarding bundle.
 *
 * Issue #313, task 6 — the whole configuration folds behind a
 * default-collapsed disclosure (the RelayPicker APG pattern): the heading
 * button IS the section's h2, `aria-expanded` + `aria-controls` carry the
 * state, and the body unmounts while collapsed. The parent's enter-time
 * room refusal arrives as `hasError` and forces the disclosure open —
 * DERIVED, no effect and no render-phase fixup: the body stands open for
 * as long as the refusal does, and collapses again as soon as the parent
 * clears the error on the next draft edit. Collapsing only unmounts the
 * body — the drafts (`roomName`/`roomMode`/`roomPassword`) are
 * parent-owned (the enter form), so they survive the round trip;
 * PasswordRow's eye visibility resets on collapse (the same mount-reset
 * contract as the mode flips, acceptable). The section's own #lobby skip
 * hint is deduped away: the form-level `onboarding.lobbyHint`
 * (OnboardingScreen) is the ONE #lobby promise, serving both the
 * untouched default and the deep-link screen — no second note to keep in
 * sync.
 *
 * Structure: one fieldset (the native disabled floor, the RelayPicker
 * mode-group idiom) inside the disclosure body — the name field with its
 * INLINE die rotator (the accessible name is roomNameAria: two
 * room-name inputs exist in the app, so the visible label deliberately
 * does NOT carry the name; the die carries roomSurpriseAria, its own name,
 * so the two identically-glyphed generator controls stay distinguishable —
 * issue #292 review: icon-only, riding the row's end), the
 * SegmentedControl mode pick (audit D16 — never a native select), the
 * honest-privacy hint (R7), the Private-only password row with the eye
 * toggle (audit G8's recipe: `type` flips password/text, the accessible
 * name states the ACTION) and the invalid-name alert wired to the field
 * via aria-invalid + aria-describedby. It renders NO form: the section
 * mounts INSIDE the enter form, and a nested form would bubble its
 * submits upward (the RelayPicker's outside-the-form precedent); the
 * disclosure toggle is `type="button"` for the same reason — pressing it
 * must never submit the enter form.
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

/** DOM id of the disclosure body (the heading button's `aria-controls`
 * target). Rendered once per screen, so a static id is safe. */
const ROOM_BODY_ID = 'onboarding-room-body'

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
 * and is false in a sealed room, whose concise `sidebar.sealedRoomHint`
 * renders above instead — the popover's exact omission, mirrored. The eye's visibility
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
  /** Private keeps the popover's encrypted-room hint; Sealed renders only
   * its concise `sidebar.sealedRoomHint` above the row instead (never both
   * promises). */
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
          className="min-w-0 flex-1 rounded-lg border border-border-strong bg-surface px-3 py-2 text-sm focus:border-accent"
        />
        <button
          type="button"
          onClick={() => setShowPassword((shown) => !shown)}
          aria-label={showPassword ? t('sidebar.hidePasswordAria') : t('sidebar.showPasswordAria')}
          title={showPassword ? t('sidebar.hidePasswordAria') : t('sidebar.showPasswordAria')}
          disabled={disabled}
          className={
            buttonStyle('ghost', 'rounded-lg px-2 text-muted hover:text-text') + ` ${HIT_AREA}`
          }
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
  hasError,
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
  /** The parent's enter-time room refusal (an invalid name, or an empty
   * password in a secret mode): while it stands the disclosure is forced
   * open, so the refusal's fix is reachable without a click; it collapses
   * again as soon as the parent clears the error on the next draft edit. */
  hasError?: boolean
  /** Disables the whole section (the enter sequence's busy flag). */
  disabled?: boolean
}) {
  const t = useT()
  // The disclosure starts collapsed (the APG pattern's default state).
  const [expanded, setExpanded] = useState(false)
  // The parent's enter-time room refusal forces the body open — derived,
  // so it collapses again the moment the parent clears the error (no
  // effect, no render-phase state fixup).
  const open = expanded || hasError === true

  // The RF-02 rule, inlined verbatim (trim + lowercase + whitespace runs
  // → '-'): the live preview, the error line and the field's invalid flag
  // all derive from this ONE local check.
  const normalized = name.trim().toLowerCase().replace(/\s+/g, '-')
  const validName = ROOM_NAME_PATTERN.test(normalized)
  const showNameFeedback = name.trim() !== ''
  const nameInvalid = showNameFeedback && !validName

  return (
    <section className="flex flex-col gap-2">
      {/* The heading IS the disclosure (the RelayPicker's ARIA APG pattern:
          a button inside the h2, `aria-expanded` + `aria-controls` carry
          the state). The visible `onboarding.roomConfigToggle` text is the
          button's accessible name — no aria-label override. type="button":
          the section mounts inside the enter form, and this press must
          never submit it (the RelayPicker's outside-the-form rationale,
          kept one level down). */}
      <h2>
        <button
          type="button"
          onClick={() => setExpanded((open) => !open)}
          disabled={disabled}
          aria-expanded={open}
          aria-controls={ROOM_BODY_ID}
          className={
            buttonStyle(
              'ghost',
              'w-full rounded-lg px-2 py-1.5 text-left text-sm font-medium text-muted hover:text-text',
            ) + ' flex items-center gap-2'
          }
        >
          <ChevronDownIcon
            size={12}
            className={open ? 'rotate-180 transition-transform' : 'transition-transform'}
          />
          {t('onboarding.roomConfigToggle')}
        </button>
      </h2>

      {/* The disabled floor natively (a disabled fieldset disables every
          form control inside it — inputs and the radio group alike); the
          glyph buttons (toggle, die, eye) still carry an explicit disabled,
          mirroring the RelayPicker's mixed usage. The body unmounts while
          collapsed; the drafts survive because the parent owns them. */}
      <fieldset disabled={disabled} className="flex flex-col gap-2">
        {open && (
          <div
            id={ROOM_BODY_ID}
            className="flex flex-col gap-3 rounded-xl border border-border bg-bg/60 p-3"
          >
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
                  className="min-w-0 flex-1 rounded-lg border border-border-strong bg-surface px-3 py-2 text-base focus:border-accent"
                />
                <button
                  type="button"
                  onClick={() => surprise()}
                  disabled={disabled}
                  aria-label={t('onboarding.roomSurpriseAria')}
                  title={t('onboarding.roomSurpriseAria')}
                  className={
                    buttonStyle('ghost', 'rounded-lg px-2 text-muted hover:text-text') +
                    ` ${HIT_AREA}`
                  }
                >
                  {/* Decoration only — the accessible name states the action. */}
                  <RefreshIcon size={16} />
                </button>
              </div>
              {/* Live normalization preview ('#' + normalized while typing,
                  '—' when the rule refuses) paired with the NicknameInput
                  counter idiom (issue #313, task 5): the live N/32 of the raw
                  draft anchored right. Issue #313 — the verbose "You will
                  join" prefix (`sidebar.joinPreview`) is omitted on onboarding
                  so only the compact `#normalized` token renders beside the
                  counter. */}
              <div className="flex items-baseline justify-between gap-2">
                {showNameFeedback && (
                  <p className="font-mono text-xs text-muted">
                    #{validName ? normalized : '—'}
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
              className="rounded-lg"
              options={[
                { value: 'public', label: t('onboarding.roomModePublic') },
                { value: 'private', label: t('onboarding.roomModePrivate') },
                { value: 'sealed', label: t('sidebar.sealedRoomLabel') },
              ]}
            />

            {/* R7 — the honest-privacy contract of the CURRENT pick, in plain
                language (a public room's name IS its address; Sealed renders
                only the single concise `sidebar.sealedRoomHint` at pick time —
                issue #313, task 10 removed the second metadata paragraph here
                while `JoinRoomPopover` keeps it). Issue #313, task 7 — Private
                has no dedicated paragraph: its whole contract is the
                single-sourced `settings.encryptedRoomHint` rendered by
                PasswordRow under the password row. */}
            {mode === 'public' && (
              <p className="text-xs text-muted">{t('onboarding.roomPublicHint')}</p>
            )}
            {mode === 'sealed' && (
              <p className="text-xs text-muted">{t('sidebar.sealedRoomHint')}</p>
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
          </div>
        )}
      </fieldset>
    </section>
  )
}
