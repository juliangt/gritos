// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { AppearanceTab } from '../src/components/settings/AppearanceTab'
import {
  applyTextSize,
  TEXT_SIZE_ATTRIBUTE,
  useTextSize,
} from '../src/hooks/useTextSize'
import { SETTINGS_STORAGE_KEY, useSettingsStore } from '../src/stores/useSettingsStore'

/**
 * Audit C10 (P3, umbrella #166) — the Settings → Appearance text-size
 * preference (S/M/L). Pins the three faces of the feature:
 *
 * 1. the write path — the tab's radio group persists the TextSizeChoice
 *    through the settings store (the theme pattern: the tab writes the
 *    store only) into `gritos:settings`;
 * 2. the apply path — `useTextSize` mirrors the choice onto the
 *    `data-textsize` attribute of <html> (removed on 'm', so a Medium
 *    user's DOM stays exactly the pre-C10 default) and follows live
 *    changes without a reload;
 * 3. the pure helper — `applyTextSize` is DOM-guarded and idempotent.
 *
 * The CSS half (the `--text-*` variable overrides under the attribute) is
 * build output, pinned by tests/buildOutput.test.ts's generated-CSS pin.
 */

beforeEach(() => {
  localStorage.clear()
  useSettingsStore.getState().resetSettings()
  document.documentElement.removeAttribute(TEXT_SIZE_ATTRIBUTE)
})

afterEach(() => {
  cleanup()
  useSettingsStore.getState().resetSettings()
  localStorage.clear()
  document.documentElement.removeAttribute(TEXT_SIZE_ATTRIBUTE)
})

describe('useTextSize — the apply path (audit C10)', () => {
  it("leaves <html> attribute-free on the default 'm'", () => {
    renderHook(() => useTextSize())
    expect(document.documentElement.hasAttribute(TEXT_SIZE_ATTRIBUTE)).toBe(false)
  })

  it("applies 'l' and 's' as data-textsize and drops the attribute back on 'm'", () => {
    const { rerender } = renderHook(() => useTextSize())

    act(() => useSettingsStore.getState().setSettings({ textSize: 'l' }))
    rerender()
    expect(document.documentElement.getAttribute(TEXT_SIZE_ATTRIBUTE)).toBe('l')

    act(() => useSettingsStore.getState().setSettings({ textSize: 's' }))
    rerender()
    expect(document.documentElement.getAttribute(TEXT_SIZE_ATTRIBUTE)).toBe('s')

    // Back to the default: the attribute is REMOVED, not set to 'm' —
    // Medium is the untouched Tailwind scale.
    act(() => useSettingsStore.getState().setSettings({ textSize: 'm' }))
    rerender()
    expect(document.documentElement.hasAttribute(TEXT_SIZE_ATTRIBUTE)).toBe(false)
  })

  it('applyTextSize is DOM-guarded and idempotent', () => {
    applyTextSize('s')
    applyTextSize('s')
    expect(document.documentElement.getAttribute(TEXT_SIZE_ATTRIBUTE)).toBe('s')
    applyTextSize('m')
    expect(document.documentElement.hasAttribute(TEXT_SIZE_ATTRIBUTE)).toBe(false)
  })
})

describe('text-size picker (Settings → Appearance, audit C10)', () => {
  it('renders the Small/Medium/Large segmented group with Medium selected by default', () => {
    render(<AppearanceTab />)

    const radios = screen.getByRole('radio', { name: 'Small' })
    expect(screen.getByRole('radio', { name: 'Medium' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Large' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Medium' })).toBeChecked()
    expect(radios).not.toBeChecked()
    expect(screen.getByRole('radio', { name: 'Large' })).not.toBeChecked()
  })

  it('selecting Large persists the choice and re-selects the radio without a reload', () => {
    render(<AppearanceTab />)

    fireEvent.click(screen.getByRole('radio', { name: 'Large' }))

    // The tab writes the settings store (the theme write path).
    expect(useSettingsStore.getState().settings.textSize).toBe('l')
    // …which lands in the persisted record like every other field.
    expect(
      (JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as { textSize: string })
        .textSize,
    ).toBe('l')
    expect(screen.getByRole('radio', { name: 'Large' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Medium' })).not.toBeChecked()
  })

  it('the persisted choice rides gritos:settings — no sixth localStorage key', () => {
    useSettingsStore.getState().setSettings({ textSize: 's' })
    render(<AppearanceTab />)

    expect(screen.getByRole('radio', { name: 'Small' })).toBeChecked()
    const keys = Object.keys(localStorage)
    expect(keys).toContain(SETTINGS_STORAGE_KEY)
    expect(keys.filter((key) => key.startsWith('gritos:'))).toHaveLength(1)
  })
})
