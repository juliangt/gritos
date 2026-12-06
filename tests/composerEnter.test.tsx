// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AppearanceTab } from '../src/components/settings/AppearanceTab'
import { SETTINGS_STORAGE_KEY, useSettingsStore } from '../src/stores/useSettingsStore'

/**
 * Audit D15 (P3, umbrella #166) — the Settings → Appearance composer
 * Enter-key preference ('send' / 'newline'). Pins the tab's control face
 * (since audit F5 the theme/text-size/Enter picks share the segmented
 * control — real same-name radios re-styled — with the tab writing the
 * settings store only) and its persistence into `gritos:settings` (no
 * sixth localStorage key).
 *
 * The apply path — ChatInput's keydown honoring the pick in both modes,
 * with the popup precedence and the helper-line swap — is pinned by
 * tests/chatInput.test.tsx's Enter-mode suite; the store-side
 * validation/rehydration faces by settingsValidation/settingsPersistence.
 */

beforeEach(() => {
  localStorage.clear()
  useSettingsStore.getState().resetSettings()
})

afterEach(() => {
  cleanup()
  useSettingsStore.getState().resetSettings()
  localStorage.clear()
})

describe('composer Enter-mode picker (Settings → Appearance, audit D15)', () => {
  it('renders the two segments with Send message selected by default', () => {
    render(<AppearanceTab />)

    expect(screen.getByRole('radio', { name: 'Send message' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Insert a line break' })).not.toBeChecked()
  })

  it('selecting "Insert a line break" persists the choice and re-selects the radio without a reload', () => {
    render(<AppearanceTab />)

    fireEvent.click(screen.getByRole('radio', { name: 'Insert a line break' }))

    // The tab writes the settings store (the theme write path)…
    expect(useSettingsStore.getState().settings.composerEnter).toBe('newline')
    // …which lands in the persisted record like every other field.
    expect(
      (
        JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as {
          composerEnter: string
        }
      ).composerEnter,
    ).toBe('newline')
    expect(screen.getByRole('radio', { name: 'Insert a line break' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Send message' })).not.toBeChecked()
  })

  it('switching back to "Send message" restores the default mode', () => {
    useSettingsStore.getState().setSettings({ composerEnter: 'newline' })
    render(<AppearanceTab />)
    expect(screen.getByRole('radio', { name: 'Insert a line break' })).toBeChecked()

    fireEvent.click(screen.getByRole('radio', { name: 'Send message' }))

    expect(useSettingsStore.getState().settings.composerEnter).toBe('send')
    expect(screen.getByRole('radio', { name: 'Send message' })).toBeChecked()
  })

  it('the persisted choice rides gritos:settings — no sixth localStorage key', () => {
    useSettingsStore.getState().setSettings({ composerEnter: 'newline' })
    render(<AppearanceTab />)

    expect(screen.getByRole('radio', { name: 'Insert a line break' })).toBeChecked()
    const keys = Object.keys(localStorage)
    expect(keys).toContain(SETTINGS_STORAGE_KEY)
    expect(keys.filter((key) => key.startsWith('gritos:'))).toHaveLength(1)
  })
})
