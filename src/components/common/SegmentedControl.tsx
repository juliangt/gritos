import type { ReactElement } from 'react'

/**
 * Audit F5 (P3, umbrella #166) — ONE segmented control for the settings'
 * small-enumeration picks (theme, text-size, composer Enter key). Before
 * this component the Appearance tab spoke two vocabularies: vertical radio
 * rows for the three small pickers and a StyledSelect for language. The
 * segmented control replaces the rows' look while keeping their semantics
 * EXACTLY — the StyledSelect contract, restated for radios:
 *
 *  1. NATIVE SEMANTICS KEPT — every segment is a real `<input type="radio">`
 *     (never a button pretending to be one) inside its `<label>`, all
 *     sharing one `name`, so the browser owns the whole interaction model
 *     for free: click or label-press to select, Space on the focused
 *     segment, ArrowUp/Down/Left/Right roving selection+focus across the
 *     group, and the automatic roving tabindex (only the checked radio
 *     joins the Tab order). jsdom implements no default key actions, so the
 *     suites pin the CONTRACT (same-name real radios, no tabindex/disabled
 *     overrides) rather than re-enacting the browser's arrows.
 *  2. VISUALLY RE-STYLED, NOT HIDDEN FROM AT — the input is `sr-only`
 *     (visually clipped, still in the accessibility tree and focusable),
 *     so screen readers announce the same radio group as before. The RNF-05
 *     rule that a hidden native focus outline must be replaced applies:
 *     the visible segment carries the cue itself — an accent
 *     `peer-focus-visible` outline pulled INSIDE the segment
 *     (`-outline-offset-2`), the same 2 px accent indicator the global
 *     rule would have drawn around the invisible input.
 *  3. THE CALL SITE OWNS THE GROUP — group naming is the enclosing
 *     `<fieldset>`+`<legend>` (the markup the tab already had), so this
 *     component renders ONLY the connected segment row: no re-parented
 *     `role="radiogroup"`, no duplicated aria-label, zero net aria change.
 *     Active styling is pure CSS (`peer-checked:`): the checked segment is
 *     accent-filled with `text-accent-text` + `font-semibold` (the primary
 *     variant's identity, audit C4), unchecked segments keep the inherited
 *     text on the track's surface.
 *
 * The A5 40 px hit floor sits on each segment (`min-h-10`), and segments
 * share the track's width equally (`grow basis-0 min-w-0` — the basis
 * keeps equal sizing when a label could wrap). Labels are i18n'd at the
 * call site (resolved strings in, like Toggle's `label`); the persisted
 * VALUES stay data. `className` rides the track for call-site shaping
 * (buttonStyles' `extra` / StyledSelect's wrapper precedent). Store writes
 * are untouched: `onChange` hands over the picked value, the owner decides
 * what it means.
 */

/** One segment: the persisted value plus its already-translated label. */
export interface SegmentedOption<T extends string> {
  value: T
  label: string
}

export interface SegmentedControlProps<T extends string> {
  /** The native radio-group name — unique per control (one per screen is
   * safest); this is what makes the arrows rove natively. */
  name: string
  /** The checked value; the track renders exactly one. */
  value: T
  /** Called with the picked value on any native selection change. */
  onChange: (value: T) => void
  /** The segments, in display order. */
  options: readonly SegmentedOption<T>[]
  /** Call-site shaping classes, laid on the track (no base-class fights). */
  className?: string
}

export function SegmentedControl<T extends string>({
  name,
  value,
  onChange,
  options,
  className,
}: SegmentedControlProps<T>): ReactElement {
  return (
    <div
      className={
        'flex w-full overflow-hidden rounded-md border border-border-strong bg-surface' +
        (className === undefined ? '' : ` ${className}`)
      }
    >
      {options.map((option) => (
        // The whole label is the click target (audit A5), `min-h-10` keeps
        // the segment at the 40 px floor.
        <label key={option.value} className="flex min-h-10 min-w-0 grow basis-0">
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
            className="peer sr-only"
          />
          <span className="flex w-full items-center justify-center px-2 text-center text-sm peer-checked:bg-accent peer-checked:font-semibold peer-checked:text-accent-text peer-focus-visible:outline-2 peer-focus-visible:-outline-offset-2 peer-focus-visible:outline-accent">
            {option.label}
          </span>
        </label>
      ))}
    </div>
  )
}
