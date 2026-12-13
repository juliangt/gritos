import { useRef, useState, type FormEvent } from 'react'
import { ACTION_AREA, HIT_AREA } from '../common/hitArea'
import { buttonStyle } from '../common/buttonStyles'
import { SegmentedControl } from '../common/SegmentedControl'
import { ChevronDownIcon, CloseIcon } from '../common/icons'
import { useT } from '../../i18n/index'
import { DEFAULT_RELAY_URLS } from '../../lib/p2p/roomManager'
import { relayMode, removeRelay, toggleRelay, addRelay } from '../../lib/relays'
import { MAX_RELAYS, relayIdentityKey, type RelayEntryReason } from '../../lib/validateSettings'
import { relayEntryErrorText } from '../settings/messages'
import { useSettingsStore } from '../../stores/useSettingsStore'

/**
 * Issue #288 — the relay picker on the onboarding screen: a collapsed APG
 * disclosure expanding into a Default/Custom mode pick and — in custom mode —
 * the user's relay list, the bundled catalog, the manual-entry form and the
 * cap hint, with the privacy note at the bottom of the panel.
 *
 * Issue #313, task 8 — the layout is tightened without dropping anything:
 * the mode-group legend is screen-reader-only (the toggle above it already
 * names the group visually), the "Your relays" legend carries a live
 * `n/MAX_RELAYS` count, and the outer spacing steps down one gap.
 *
 * Issue #313, task 11 — the collapsed disclosure toggle reads
 * "Relay configuration" (`onboarding.relayConfigToggle`), matching
 * "Room configuration" (`onboarding.roomConfigToggle`).
 *
 * The rules it implements (docs/nostr-relay-plan.md, issue #288):
 *
 * - RF-07 — every change persists INSTANTLY: each mutation calls
 *   `setSettings({ trackers })` synchronously; there is no draft list and
 *   no explicit save.
 * - R1 — the picker only edits settings storage: it never joins a room
 *   (no room-manager calls anywhere; the transport re-reads the stored list
 *   when a join actually happens).
 * - R4 — the mode derives from storage on every render (`relayMode`): a
 *   non-empty stored list IS custom. The only piece of UI state is
 *   `customChosen`, which keeps the segmented control on "Custom"
 *   WHILE the list is still empty (storage cannot express that choice —
 *   an empty list means default).
 * - R5 — emptying falls back to the defaults VISIBLY: picking "Default"
 *   empties `trackers` and returns to the defaults hint, while a still-open
 *   custom panel emptied by removing its last relay shows the empty hint
 *   stating the app's defaults are used. Picking "Custom" on an empty list
 *   never seeds the list.
 * - R9 — catalog membership is a rendering fact only: membership and
 *   toggles run on `relayIdentityKey`, while the stored strings keep the
 *   user's own spelling (a stored relay the catalog no longer ships still
 *   renders in the user's list).
 * - Audit D16 — the picker renders NO `<select>` at all (the mode pick is
 *   the shared SegmentedControl), and audit B4's viewport rule holds: the
 *   catalog scrolls under a fixed ceiling, with no viewport-height utility.
 */

/** DOM id of the disclosure body (`aria-controls` target) and of the
 * manual-entry error line (`aria-describedby` target). Rendered once per
 * screen, so static ids are safe. */
const BODY_ID = 'onboarding-relay-body'
const ENTRY_ERROR_ID = 'onboarding-relay-entry-error'

/** Mode values of the segmented control, mirroring `relayMode`'s union. */
type RelayMode = 'default' | 'custom'

export function RelayPicker({ disabled = false }: { disabled?: boolean }) {
  const t = useT()
  const trackers = useSettingsStore((state) => state.settings.trackers)
  const setSettings = useSettingsStore((state) => state.setSettings)

  // The disclosure starts collapsed (the APG pattern's default state).
  const [expanded, setExpanded] = useState(false)
  // R4 — the only UI flag: keeps the segmented control on "Custom"
  // while the user builds an (initially empty) custom list. Storage stays
  // the single source of truth for the mode below.
  const [customChosen, setCustomChosen] = useState(false)
  // Manual-entry draft + the refusal reason of the last rejected submit.
  const [draft, setDraft] = useState('')
  const [entryError, setEntryError] = useState<RelayEntryReason | null>(null)
  const draftRef = useRef<HTMLInputElement>(null)

  // R4 — derived from storage on every render, never cached: a list emptied
  // underneath the UI (another tab, settings import) demotes the picker in
  // place. `customChosen` only matters while the stored list is empty.
  const storedMode = relayMode(trackers)
  const mode: RelayMode = storedMode === 'custom' || customChosen ? 'custom' : 'default'

  const selectedKeys = new Set(trackers.map((url) => relayIdentityKey(url)))
  const atCap = trackers.length >= MAX_RELAYS

  const pickMode = (next: RelayMode): void => {
    if (next === 'custom') {
      // R5 — no seeding: an empty list stays empty and the custom panel
      // shows the empty hint until a relay is added.
      setCustomChosen(true)
      return
    }
    // R5 — choosing the bundled defaults empties the list: the fallback is
    // visible (the panel switches back to the defaults hint).
    setCustomChosen(false)
    setSettings({ trackers: [] })
  }

  /**
   * Removes one relay (a "Your relays" row) or toggles one catalog box and
   * persists the result. A removal FROM INSIDE the custom panel that
   * empties the list raises the `customChosen` flag, so the panel stays
   * open showing the empty hint — R5's visible fallback — while storage
   * falls back to the defaults.
   */
  const removeFromPanel = (next: string[]): void => {
    if (next.length === 0) setCustomChosen(true)
    setSettings({ trackers: next })
  }

  const submitDraft = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (disabled) return
    const result = addRelay(trackers, draft)
    if ('error' in result) {
      setEntryError(result.error)
      return
    }
    // RF-07 — persisted instantly; the field clears and keeps focus so a
    // user filling several relays stays in place.
    setEntryError(null)
    setDraft('')
    setSettings({ trackers: result.next })
    draftRef.current?.focus()
  }

  return (
    <section className="flex flex-col gap-2">
      {/* The heading IS the disclosure (the ARIA APG pattern: a button
          inside the h2, `aria-expanded` + `aria-controls` carry the state).
          The visible `onboarding.relayConfigToggle` text is the button's
          accessible name — no aria-label override, matching RoomPicker. */}
      <h2>
        <button
          type="button"
          onClick={() => setExpanded((open) => !open)}
          disabled={disabled}
          aria-expanded={expanded}
          aria-controls={BODY_ID}
          className={
            buttonStyle(
              'ghost',
              'w-full rounded-lg px-2 py-1.5 text-left text-sm font-medium text-muted hover:text-text',
            ) + ' flex items-center gap-2'
          }
        >
          <ChevronDownIcon
            size={12}
            className={
              expanded ? 'rotate-180 transition-transform' : 'transition-transform'
            }
          />
          {t('onboarding.relayConfigToggle')}
        </button>
      </h2>

      {expanded && (
        <div
          id={BODY_ID}
          className="flex flex-col gap-3 rounded-xl border border-border bg-bg/60 p-3"
        >
          {/* The mode pick: the fieldset names the group through its legend
              AND carries the disabled floor natively (a disabled fieldset
              disables the radio group inside it). Issue #313, task 8 — the
              legend is sr-only: the toggle above already names the group
              visually ("Relay configuration"), so the visible repeat would
              duplicate it right under itself; screen readers keep the group
              name. */}
          <fieldset disabled={disabled} className="flex flex-col gap-1">
            <legend className="sr-only">{t('onboarding.relaysLegend')}</legend>
            <SegmentedControl
              name="onboarding-relay-mode"
              value={mode}
              onChange={pickMode}
              className="rounded-lg"
              options={[
                { value: 'default', label: t('onboarding.relaysModeDefault') },
                { value: 'custom', label: t('onboarding.relaysModeCustom') },
              ]}
            />
          </fieldset>

          {mode === 'default' ? (
            <p className="text-xs text-muted">{t('onboarding.relaysDefaultHint')}</p>
          ) : (
            <div className="flex flex-col gap-2">
              <p className="text-xs text-muted">{t('onboarding.relaysCustomHint')}</p>

              {/* The user's own list — the stored spelling, wrapping so no
                  URL overflows a phone-width column (audit I5). Issue #313,
                  task 8 — the legend rides a live n/cap count (the
                  tabular-nums span keeps the digits from jittering). */}
              <fieldset className="flex flex-col gap-1">
                <legend className="text-sm font-medium">
                  {t('onboarding.relaysYoursLegend')}{' '}
                  <span className="text-xs text-muted tabular-nums">
                    {trackers.length}/{MAX_RELAYS}
                  </span>
                </legend>
                {trackers.length === 0 ? (
                  // R5 — the visible fallback while the custom panel is
                  // open on an empty list.
                  <p className="text-xs text-muted">{t('onboarding.relaysEmptyHint')}</p>
                ) : (
                  <ul className="flex flex-col gap-1">
                    {trackers.map((url) => (
                      <li key={url} className="flex items-center gap-1">
                        <span className="min-w-0 flex-1 break-all text-xs">{url}</span>
                        <button
                          type="button"
                          aria-label={t('onboarding.relaysRemoveButton', { url })}
                          title={t('onboarding.relaysRemoveButton', { url })}
                          disabled={disabled}
                          onClick={() => removeFromPanel(removeRelay(trackers, url))}
                          className={
                            buttonStyle('ghost', 'rounded-lg px-1.5 py-1 text-muted hover:text-text') +
                            ` ${HIT_AREA}`
                          }
                        >
                          <CloseIcon size={14} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </fieldset>

              {/* The bundled catalog, in library order. Membership runs on
                  the identity key (R9); the cap disables the boxes that
                  would EXCEED it — a selected relay stays untick-able. */}
              <fieldset className="flex flex-col gap-1">
                <legend className="text-sm font-medium">{t('onboarding.relaysCatalogLegend')}</legend>
                <div className="flex max-h-40 flex-col gap-1 overflow-y-auto rounded-lg border border-border bg-surface p-2.5">
                  {DEFAULT_RELAY_URLS.map((url) => {
                    const checked = selectedKeys.has(relayIdentityKey(url))
                    return (
                      <label key={url} className="flex items-start gap-2 text-xs">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={disabled || (!checked && atCap)}
                          onChange={() => removeFromPanel(toggleRelay(trackers, url))}
                          className="mt-0.5"
                        />
                        <span className="break-all">{url}</span>
                      </label>
                    )
                  })}
                </div>
                {atCap && (
                  <p className="text-xs text-muted">
                    {t('onboarding.relaysCapHint', { max: MAX_RELAYS })}
                  </p>
                )}
              </fieldset>

              {/* Manual entry: one candidate through the `addRelay` gate;
                  refusals surface inline with their honest line. */}
              <form onSubmit={submitDraft} className="flex flex-col gap-1">
                <label htmlFor="onboarding-relay-input" className="text-sm font-medium">
                  {t('onboarding.relaysAddLabel')}
                </label>
                <div className="flex items-center gap-1">
                  <input
                    ref={draftRef}
                    id="onboarding-relay-input"
                    type="url"
                    value={draft}
                    placeholder={t('onboarding.relaysAddPlaceholder')}
                    disabled={disabled}
                    aria-invalid={entryError !== null}
                    aria-describedby={entryError === null ? undefined : ENTRY_ERROR_ID}
                    onChange={(event) => {
                      setDraft(event.target.value)
                      setEntryError(null)
                    }}
                    className="min-w-0 flex-1 rounded-lg border border-border-strong bg-surface px-2.5 py-1.5 text-xs focus:border-accent"
                  />
                  <button
                    type="submit"
                    disabled={disabled}
                    className={
                      buttonStyle('secondary', 'rounded-lg px-3 py-1.5 text-xs') + ` ${ACTION_AREA}`
                    }
                  >
                    {t('onboarding.relaysAddButton')}
                  </button>
                </div>
                {entryError !== null && (
                  <p id={ENTRY_ERROR_ID} role="alert" className="text-xs text-danger">
                    {relayEntryErrorText(entryError)}
                  </p>
                )}
              </form>
            </div>
          )}

          <p className="text-xs text-muted">{t('onboarding.relaysPrivacyNote')}</p>
        </div>
      )}
    </section>
  )
}
