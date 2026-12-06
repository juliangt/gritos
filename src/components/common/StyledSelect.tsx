import type { Ref, SelectHTMLAttributes } from 'react'
import { ChevronDownIcon } from './icons'

/**
 * Audit D16 (P3, umbrella #166) — ONE themed chrome for every native
 * `<select>` (composer expiry, language, onboarding quick pickers, ICE
 * row, file recipient). Until now each picker carried its own ad-hoc
 * class string, and none stripped the OS-native styling: the arrow and
 * popup button rendered with per-OS artwork that ignored both themes
 * (light/dark), while every other control spoke the C3/C4 vocabulary.
 *
 * The contract is NATIVE SEMANTICS KEPT, CHROME THEMED: this is a real
 * `<select>` — never a custom listbox — so keyboard operation, type-ahead,
 * screen-reader announcements (a combobox with options, by construction)
 * and the mobile OS picker sheet all come for free and stay pinned by the
 * existing suites (issue #96 TTL, #119 language). Only the surrounding
 * box is themed:
 *
 * - `appearance-none` strips the UA control so the themed box shows, and
 *   the drawn chevron (ChevronDownIcon, `currentColor` → themed
 *   `text-muted`) restores the "opens a list" cue the UA arrow carried.
 *   The icon is `pointer-events-none` (clicks hit the select) and sits in
 *   the reserved `pr-8` gutter, vertically centered.
 * - Themed surface + the A2 strong-border token (`bg-surface`,
 *   `border-border-strong`, C3 `rounded-md`) — the secondary-button
 *   border vocabulary — with `focus:border-accent` matching the inputs'
 *   opt-out cue; the RNF-05 global `:focus-visible` accent outline is
 *   NEVER suppressed, so keyboard focus stays visible.
 * - `min-h-10` keeps the A5 40 px hit floor under every select.
 * - Disabled state follows the C4 single-step convention
 *   (`disabled:opacity-50`, `disabled:cursor-not-allowed`), dimming the
 *   chevron with the box.
 *
 * Shaping stays per call site exactly like `buttonStyle`'s `extra`: the
 * text size (`text-xs`/`text-sm`) and layout classes (`mt-2`, `min-w-0
 * flex-1`…) ride `className` onto the sizing wrapper, so no utility
 * conflicts with the base box (Tailwind resolves same-group conflicts by
 * stylesheet order, not attribute order — the buttonStyles doc's radius
 * precedent). The select itself is `w-full` of that wrapper, so a content
 * row sizes the pair to the picker's intrinsic width and a stretched or
 * `w-full` wrapper makes it fill.
 *
 * Props pass straight through to the native `<select>` (`value`,
 * `onChange`, `disabled`, `aria-*`, `children` as the options); React 19
 * forwards `ref` as a plain prop. i18n needs no changes: the chevron is
 * decoration and the native select announces itself.
 */

/** The themed box: every select, no exceptions. Module-private — the
 * react-refresh contract keeps this file exporting only the component
 * (the suites pin the classes through the rendered DOM instead). */
const BOX_CLASSES =
  'min-h-10 w-full cursor-pointer appearance-none rounded-md border border-border-strong bg-surface py-1.5 pl-2 pr-8 focus:border-accent disabled:cursor-not-allowed disabled:opacity-50'

export interface StyledSelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  /** React 19 — refs are plain props; forwarded to the native `<select>`. */
  ref?: Ref<HTMLSelectElement>
}

export function StyledSelect({
  className,
  disabled,
  children,
  ref,
  ...selectProps
}: StyledSelectProps) {
  return (
    <span className={`relative inline-flex${className === undefined ? '' : ` ${className}`}`}>
      <select {...selectProps} ref={ref} disabled={disabled} className={BOX_CLASSES}>
        {children}
      </select>
      <ChevronDownIcon
        size={14}
        className={`pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-muted${disabled === true ? ' opacity-50' : ''}`}
      />
    </span>
  )
}
