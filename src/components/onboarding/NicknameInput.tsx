import { HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { RefreshIcon } from '../common/icons'
import { NICKNAME_MAX_LENGTH } from '../../lib/nickname'
import { useT } from '../../i18n/index'

/**
 * Onboarding nickname field (RF-01): keeps the raw text (trim/collapse
 * happens at validation), reports the inline validation error and surfaces
 * the 2–24 character limit to assistive tech. The placeholder's
 * 'zorro-bravo' example is DATA (an English-wordlist pair, like anything
 * `generateNickname` may produce) — only the surrounding 'e.g.' translates
 * (issue #119).
 *
 * Audit G1 — the input's `maxLength` is the RF-01 limit itself (was
 * MAX+16, which let 40 raw characters in before validation complained):
 * the browser now stops typing at 24, aligning the field with
 * `normalizeNickname`'s cap. Under it, a live length counter aligned
 * right (`tabular-nums` keeps it from wobbling). Issue #313 — the old
 * 'leave empty for a random nickname' hint is gone: the field arrives
 * preloaded with a drawn nickname, and the 'leave empty' path itself
 * lives in the parent's enter fallback (an empty submit still generates
 * there), so the hint was dead copy.
 *
 * Issue #292 review — the generator control moved INTO the field row (it
 * used to be a text button in the action row, visually detached from the
 * input it feeds): a glyph-only die button rides the row's end. The glyph
 * is decoration (`aria-hidden`); the accessible name — and tooltip — stays
 * the shared `onboarding.surpriseButton` string, so screen readers hear
 * exactly what the old button said and the identically-glyphed room-name
 * control stays distinguishable by its own name (roomSurpriseAria).
 */
export function NicknameInput(props: {
  value: string
  onValueChange: (value: string) => void
  error: string | null
  disabled?: boolean
  /** The generator callback; the button renders only when provided. */
  onSurprise?: () => void
}) {
  const t = useT()
  const disabled = props.disabled === true
  return (
    <div className="flex flex-col gap-1">
      {/* The field row: input plus the inline generator (the join popover's
          password-row recipe — input flex-1, glyph button with the shared
          HIT_AREA box on its end). */}
      <div className="flex min-h-10 items-center gap-1">
        <input
          aria-label={t('common.yourNickname')}
          name="nickname"
          autoComplete="off"
          spellCheck={false}
          maxLength={NICKNAME_MAX_LENGTH}
          placeholder={t('onboarding.nicknamePlaceholder')}
          value={props.value}
          disabled={disabled}
          aria-invalid={props.error !== null}
          onChange={(event) => props.onValueChange(event.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-border-strong bg-bg px-3 py-2 text-base focus:border-accent"
        />
        {props.onSurprise !== undefined && (
          <button
            type="button"
            onClick={props.onSurprise}
            disabled={disabled}
            aria-label={t('onboarding.surpriseButton')}
            title={t('onboarding.surpriseButton')}
            className={
              buttonStyle('ghost', 'rounded-lg px-2 text-muted hover:text-text') + ` ${HIT_AREA}`
            }
          >
            {/* Decoration only — the accessible name states the action. */}
            <RefreshIcon size={16} />
          </button>
        )}
      </div>
      <div className="flex items-baseline justify-end">
        <span className="text-xs text-muted tabular-nums" aria-hidden="true">
          {props.value.length}/{NICKNAME_MAX_LENGTH}
        </span>
      </div>
      {props.error !== null && (
        <p role="alert" className="text-xs text-danger">
          {props.error}
        </p>
      )}
    </div>
  )
}
