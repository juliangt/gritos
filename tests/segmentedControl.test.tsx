// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { SegmentedControl } from '../src/components/common/SegmentedControl'
import { AppearanceTab } from '../src/components/settings/AppearanceTab'
import { setLocale } from '../src/i18n/index'
import { useSettingsStore } from '../src/stores/useSettingsStore'

/**
 * Audit F5 (P3, umbrella #166) — the shared segmented control for the
 * small-enumeration settings (theme, text-size, composer Enter key). The
 * StyledSelect contract (audit D16), restated for radios — the suites pin:
 *
 *  1. NATIVE SEMANTICS KEPT — every segment is a real `<input
 *     type="radio">` inside its `<label>`, all sharing one `name`, so the
 *     browser owns the interaction model: click to select, Arrow
 *     Up/Down/Left/Right roving selection+focus across the group, and the
 *     automatic roving tabindex (only the checked radio joins the Tab
 *     order). jsdom implements no default key actions — an ArrowRight
 *     keydown provably moves nothing even on bare native radios — so the
 *     suites pin the CONTRACT the arrows run on (same-name real radios,
 *     no tabindex/disabled overrides) instead of re-enacting the browser.
 *  2. ACTIVE STYLING — the checked segment is the primary identity
 *     (`bg-accent` + `text-accent-text` + `font-semibold`); unchecked
 *     segments stay on the track surface.
 *  3. THE FOCUS CUE MOVES TO THE VISIBLE BOX — the input is `sr-only`, so
 *     the RNF-05 accent focus indicator is carried by the segment itself
 *     (`peer-focus-visible` outline pulled inside it) and the input never
 *     opts out of the global rule.
 *  4. ONE CONTROL EVERYWHERE — the tab's three small pickers render
 *     through it, each with its own radio name; the store writes and the
 *     fieldset/legend group naming are untouched (presentation-only).
 */

/** The call-site shape: a named group under a fieldset/legend. */
function Harness() {
  const [value, setValue] = useState<'a' | 'b'>('a')
  return (
    <fieldset>
      <legend>Pick</legend>
      <SegmentedControl
        name="harness"
        value={value}
        onChange={setValue}
        options={[
          { value: 'a', label: 'Alpha' },
          { value: 'b', label: 'Bravo' },
        ]}
      />
    </fieldset>
  )
}

describe('shared segmented control (audit F5)', () => {
  afterEach(cleanup)

  it('renders a native radio group: real same-name radios behind their labels', () => {
    render(<Harness />)

    const radios = screen.getAllByRole('radio')
    expect(radios).toHaveLength(2)
    for (const radio of radios) {
      expect(radio).toHaveAttribute('type', 'radio')
      // The one attribute that makes the browser's arrow keys rove across
      // the segments (native radio-group membership).
      expect(radio).toHaveAttribute('name', 'harness')
      // The roving tabindex and the enabled state stay the browser's.
      expect(radio).not.toHaveAttribute('tabindex')
      expect(radio).not.toBeDisabled()
      // The whole label is the click target (audit A5).
      expect(radio.closest('label')).not.toBeNull()
    }
    expect(screen.getByRole('radio', { name: 'Alpha' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Bravo' })).not.toBeChecked()
  })

  it('selecting a segment hands the value over through the native change', () => {
    render(<Harness />)

    fireEvent.click(screen.getByRole('radio', { name: 'Bravo' }))
    expect(screen.getByRole('radio', { name: 'Bravo' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Alpha' })).not.toBeChecked()

    // And back — the label click target selects too.
    fireEvent.click(screen.getByText('Alpha').closest('label') as HTMLElement)
    expect(screen.getByRole('radio', { name: 'Alpha' })).toBeChecked()
  })

  it('styles the checked segment as accent-filled via peer-checked (active styling)', () => {
    render(<Harness />)

    // The active identity is pure CSS on the checked peer: the primary
    // variant's accent fill, its on-accent text and weight (audit C4) —
    // jsdom has no computed styles, so the producing classes are the pin.
    const box = (screen.getByRole('radio', { name: 'Alpha' }).closest('label') as HTMLElement)
      .querySelector('span') as HTMLElement
    expect(box).toHaveClass('peer-checked:bg-accent')
    expect(box).toHaveClass('peer-checked:text-accent-text')
    expect(box).toHaveClass('peer-checked:font-semibold')

    // The styling follows the value, not a snapshot: the checked flip is
    // the component's only stateful move.
    expect(screen.getByRole('radio', { name: 'Alpha' })).toBeChecked()
    fireEvent.click(screen.getByRole('radio', { name: 'Bravo' }))
    expect(screen.getByRole('radio', { name: 'Bravo' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Alpha' })).not.toBeChecked()
  })

  it('keeps the RNF-05 focus contract: the visible box carries the accent cue', () => {
    render(<Harness />)

    const box = (screen.getByRole('radio', { name: 'Alpha' }).closest('label') as HTMLElement)
      .querySelector('span') as HTMLElement
    // The segment draws the global indicator itself — 2 px accent outline,
    // pulled inside so the connected track stays intact.
    expect(box).toHaveClass('peer-focus-visible:outline-2', 'peer-focus-visible:outline-accent')
    expect(box).toHaveClass('peer-focus-visible:-outline-offset-2')

    // The hidden input never opts out of the global :focus-visible rule.
    const input = screen.getByRole('radio', { name: 'Alpha' })
    expect(input).not.toHaveClass('outline-none')
    // …and stays visually hidden only (the sr-only clip), not display:none.
    expect(input).toHaveClass('sr-only')
  })

  it('keeps the A5 floor and the track chrome', () => {
    render(<Harness />)

    // Each segment (the label click target) sits at the 40 px floor…
    for (const radio of screen.getAllByRole('radio')) {
      expect(radio.closest('label')).toHaveClass('min-h-10')
    }
    // …inside the one connected track: the controls radius (C3) and the A2
    // strong-border surface vocabulary, full width of its fieldset.
    const track = screen.getAllByRole('radio')[0]?.closest('label')?.parentElement
    expect(track).toHaveClass('w-full', 'rounded-md', 'border-border-strong', 'bg-surface')
  })

  it('call-site shaping classes ride the track without touching the segments', () => {
    render(
      <SegmentedControl
        name="shaped"
        value="x"
        onChange={() => {}}
        options={[{ value: 'x', label: 'X' }]}
        className="max-w-24"
      />,
    )

    const track = screen.getByRole('radio').closest('label')?.parentElement
    expect(track).toHaveClass('max-w-24')
    expect(screen.getByRole('radio').closest('label')).not.toHaveClass('max-w-24')
  })
})

describe('segmented-control call sites (audit F5)', () => {
  // The behavioral pin renders the real tab (settings store + i18n
  // runtime) — the languagePicker suite's restore contract.
  beforeEach(() => {
    localStorage.clear()
    useSettingsStore.getState().resetSettings()
    setLocale('en')
  })
  afterEach(() => {
    cleanup()
    setLocale('en')
    useSettingsStore.getState().resetSettings()
    localStorage.clear()
  })

  /** The segmented track under a settings fieldset, addressed by its legend. */
  function groupTrack(legend: string): HTMLElement {
    const fieldset = screen.getByText(legend).closest('fieldset')
    expect(fieldset).not.toBeNull()
    return fieldset as HTMLElement
  }

  it('the three small pickers render as segmented controls with distinct radio names', () => {
    render(<AppearanceTab />)

    for (const legend of ['Theme', 'Text size', 'Enter key']) {
      const fieldset = groupTrack(legend)
      const radios = within(fieldset).getAllByRole('radio')
      expect(radios.length).toBeGreaterThanOrEqual(2)
      for (const radio of radios) {
        expect(radio).toHaveAttribute('type', 'radio')
        expect(radio).toHaveClass('sr-only')
      }
      // One name per control — the groups must never share a radio group.
      const names = new Set(radios.map((radio) => radio.getAttribute('name')))
      expect(names.size).toBe(1)
    }

    // …and the three names differ across the groups.
    const groupName = (legend: string): string | null =>
      within(groupTrack(legend)).getAllByRole('radio')[0]?.getAttribute('name') ?? null
    const themeName = groupName('Theme')
    const textSizeName = groupName('Text size')
    const enterName = groupName('Enter key')
    expect(new Set([themeName, textSizeName, enterName]).size).toBe(3)

    // The language picker stays the StyledSelect vocabulary (D16).
    expect(screen.getByRole('combobox', { name: 'Language' })).toBeInTheDocument()
  })

  it('the theme write path is unchanged through the new chrome', () => {
    render(<AppearanceTab />)

    fireEvent.click(within(groupTrack('Theme')).getByRole('radio', { name: 'Dark' }))

    expect(useSettingsStore.getState().settings.theme).toBe('dark')
    expect(within(groupTrack('Theme')).getByRole('radio', { name: 'Dark' })).toBeChecked()
    expect(within(groupTrack('Theme')).getByRole('radio', { name: 'System' })).not.toBeChecked()
  })
})
