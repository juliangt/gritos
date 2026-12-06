// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { StyledSelect } from '../src/components/common/StyledSelect'
import { AppearanceTab } from '../src/components/settings/AppearanceTab'
import { setLocale } from '../src/i18n/index'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import styledSelectTsx from '../src/components/common/StyledSelect.tsx?raw'
import chatInputTsx from '../src/components/chat/ChatInput.tsx?raw'
import appearanceTabTsx from '../src/components/settings/AppearanceTab.tsx?raw'
import onboardingTsx from '../src/components/onboarding/OnboardingScreen.tsx?raw'
import networkTabTsx from '../src/components/settings/NetworkTab.tsx?raw'
import fileSendDialogTsx from '../src/components/chat/FileSendDialog.tsx?raw'

/**
 * Audit D16 (P3, umbrella #166) — the expiry and language pickers rendered
 * with OS-native styling that ignored both themes. ONE shared component,
 * StyledSelect, now themes every native select's chrome. The contract the
 * suites pin:
 *
 *  1. NATIVE SEMANTICS KEPT — it stays a real `<select>` (never a custom
 *     listbox): a combobox with options by construction, so keyboard
 *     operation, type-ahead, screen-reader announcement and the mobile OS
 *     picker sheet are the platform's own. The drawn chevron is decoration
 *     (`aria-hidden` + `pointer-events-none`) — the select announces
 *     itself, unchanged aria.
 *  2. THEMED CHROME — `appearance-none` strips the UA control; the box
 *     speaks the app vocabulary (`bg-surface` + the A2 `border-border-strong`
 *     token, C3 `rounded-md`), keeps the A5 `min-h-10` floor, and never
 *     suppresses the RNF-05 `:focus-visible` outline (`focus:border-accent`
 *     only adds the inputs' cue).
 *  3. ONE COMPONENT EVERYWHERE — the five call sites (composer expiry,
 *     Settings language, onboarding language/theme quick pickers, ICE row,
 *     file recipient) render through it; the structural half reads the
 *     sources through vite's `?raw` transform (motion.test.ts precedent)
 *     so a raw `<select` cannot creep back into a call site silently.
 */

/** A minimal controlled harness: the shape every call site uses. */
function Harness() {
  const [value, setValue] = useState('a')
  return (
    <StyledSelect
      aria-label="Pick"
      value={value}
      onChange={(event) => setValue(event.target.value)}
      className="text-xs"
    >
      <option value="a">Alpha</option>
      <option value="b">Bravo</option>
    </StyledSelect>
  )
}

describe('shared styled select (audit D16)', () => {
  afterEach(cleanup)

  it('renders a native combobox with its options and fires value changes', () => {
    render(<Harness />)

    const select = screen.getByRole('combobox', { name: 'Pick' }) as HTMLSelectElement
    expect(select.tagName).toBe('SELECT')
    expect([...select.options].map((option) => option.textContent)).toEqual(['Alpha', 'Bravo'])
    expect(select).toHaveValue('a')

    // The native change event, unchanged: the wrapper never intercepts it.
    fireEvent.change(select, { target: { value: 'b' } })
    expect(select).toHaveValue('b')
  })

  it('themes the chrome: UA control stripped, app tokens on, 40 px floor kept', () => {
    render(<Harness />)

    const select = screen.getByRole('combobox', { name: 'Pick' })
    // OS artwork stripped; the drawn chevron replaces the UA arrow.
    expect(select).toHaveClass('appearance-none')
    // The A2 strong-border surface vocabulary + the C3 controls radius.
    expect(select).toHaveClass('border-border-strong', 'bg-surface', 'rounded-md')
    // A5 — the 40 px hit floor lives on the select itself.
    expect(select).toHaveClass('min-h-10')
    // The chevron gutter and the inputs' focus cue.
    expect(select).toHaveClass('pr-8', 'focus:border-accent')
    // RNF-05 — focus NEVER opts out of the global focus-visible outline.
    expect(select).not.toHaveClass('outline-none')
  })

  it('the chevron is decoration: aria-hidden, click-through, muted-themed', () => {
    render(<Harness />)

    const select = screen.getByRole('combobox', { name: 'Pick' })
    const chevron = select.closest('span')?.querySelector('svg')
    expect(chevron).not.toBeNull()
    // Out of the accessibility tree (IconBase) and transparent to pointers
    // (clicks open the native picker, not the icon).
    expect(chevron).toHaveAttribute('aria-hidden', 'true')
    expect(chevron).toHaveClass('pointer-events-none')
    // Themed through the shared currentColor vocabulary.
    expect(chevron).toHaveClass('text-muted')
  })

  it('disabled passes through to the native select and dims the chevron', () => {
    render(
      <StyledSelect aria-label="Blocked" disabled value="" onChange={() => {}}>
        <option value="">—</option>
      </StyledSelect>,
    )

    const select = screen.getByRole('combobox', { name: 'Blocked' })
    expect(select).toBeDisabled()
    // The C4 single disabled step, on box and chevron alike.
    expect(select).toHaveClass('disabled:opacity-50')
    expect(select.closest('span')?.querySelector('svg')).toHaveClass('opacity-50')
  })

  it('layout classes ride the sizing wrapper without touching the base box', () => {
    render(
      <StyledSelect aria-label="Laid out" className="mt-2 w-full text-sm" value="" onChange={() => {}}>
        <option value="">—</option>
      </StyledSelect>,
    )

    const select = screen.getByRole('combobox', { name: 'Laid out' })
    const wrapper = select.closest('span')
    // The call-site shaping lands on the wrapper (buttonStyles' `extra`
    // precedent: no same-group utility may fight the base box).
    expect(wrapper).toHaveClass('mt-2', 'w-full', 'text-sm')
    expect(select).not.toHaveClass('mt-2')
    expect(select).not.toHaveClass('text-sm')
  })
})

describe('styled-select call sites (audit D16)', () => {
  // The behavioral pin renders the real tab, which reads the settings
  // store and the i18n runtime — the languagePicker suite's restore
  // contract (locale re-pinned, settings reset, storage cleared).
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

  const CALL_SITES: Array<[string, string]> = [
    ['composer expiry', chatInputTsx],
    ['Settings language', appearanceTabTsx],
    ['onboarding quick pickers', onboardingTsx],
    ['ICE row kind', networkTabTsx],
    ['file recipient', fileSendDialogTsx],
  ]

  it('every select call site renders through the shared component', () => {
    for (const [name, source] of CALL_SITES) {
      expect(source, name).toContain('<StyledSelect')
      // No raw JSX select tag may creep back (the `>` discriminator keeps
      // the doc comments' `<select>` prose from false-failing).
      expect(source, name).not.toMatch(/<select[\s>]/)
    }
  })

  it('the shared component is the only `<select>` renderer, chevron included', () => {
    expect(styledSelectTsx).toMatch(/<select\s/)
    expect(styledSelectTsx).toContain('ChevronDownIcon')
  })

  it('Settings → Appearance: the language picker rides the shared chrome in place', () => {
    render(<AppearanceTab />)

    const select = screen.getByRole('combobox', { name: 'Language' })
    expect(select).toHaveClass('appearance-none', 'min-h-10', 'border-border-strong')
    // The wrapper carries the wrapper-only chevron next to the select.
    expect(select.closest('span')?.querySelector('svg[aria-hidden="true"]')).not.toBeNull()

    // The write invariant survives the chrome swap (issue #119): one change
    // still writes the settings store.
    fireEvent.change(select, { target: { value: 'es' } })
    expect(useSettingsStore.getState().settings.language).toBe('es')
  })
})
