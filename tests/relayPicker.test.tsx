// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { RelayPicker } from '../src/components/onboarding/RelayPicker'
import { relayEntryErrorText } from '../src/components/settings/messages'
import { en } from '../src/i18n/en'
import { es } from '../src/i18n/es'
import { t, setLocale } from '../src/i18n/index'
import {
  DEFAULT_RELAY_URLS,
  resetManagerForTests,
  setJoinRoomFactory,
} from '../src/lib/p2p/roomManager'
import {
  LEGACY_WEBTORRENT_TRACKERS,
  MAX_RELAYS,
  type RelayEntryReason,
} from '../src/lib/validateSettings'
import { SETTINGS_STORAGE_KEY, useSettingsStore } from '../src/stores/useSettingsStore'
import { installFakeTrystero } from './fakeTrystero'

/**
 * Issue #288 — the onboarding RelayPicker: an APG disclosure whose button
 * text is the storage-derived summary, a Default/Choose-relays mode pick
 * (R4: the mode derives from storage; R5: emptying falls back visibly and
 * custom never seeds), the identity-keyed catalog + manual entry writing
 * `setSettings({ trackers })` on EVERY change (RF-07), the MAX_RELAYS cap
 * and the R1 guarantee that the picker never joins a room.
 *
 * Real timers: vitest fake timers swallow Node's webcrypto resolution under
 * jsdom (the onboarding suite's note) — nothing here needs fake time anyway.
 */

let fake: ReturnType<typeof installFakeTrystero>

beforeEach(() => {
  localStorage.clear()
  useSettingsStore.getState().resetSettings()
  fake = installFakeTrystero()
})

afterEach(() => {
  cleanup()
  // R1 — no interaction of this picker may ever reach the transport: the
  // fake Trystero's joinRoom must stay call-free across EVERY test here.
  expect(fake.joinRoomFn).not.toHaveBeenCalled()
  setLocale('en')
  resetManagerForTests()
  setJoinRoomFactory(null)
})

/** The persisted relay list, read back from `gritos:settings` itself. */
function storedTrackers(): string[] {
  const raw = localStorage.getItem(SETTINGS_STORAGE_KEY)
  expect(raw).not.toBeNull()
  return (JSON.parse(raw as string) as { trackers: string[] }).trackers
}

/** The disclosure toggle, addressed by its visible summary text. */
function summaryButton(): HTMLElement {
  return screen.getByRole('button', { name: /^Relays:/ })
}

function openPicker(): void {
  fireEvent.click(summaryButton())
}

function customRadio(): HTMLElement {
  return screen.getByRole('radio', { name: en['onboarding.relaysModeCustom'] })
}

function addInput(): HTMLInputElement {
  return screen.getByLabelText(en['onboarding.relaysAddLabel']) as HTMLInputElement
}

function addButton(): HTMLElement {
  return screen.getByRole('button', { name: en['onboarding.relaysAddButton'] })
}

/** The fieldset grouping the user's own relay list (its legend names it). */
function yoursFieldset(): HTMLElement {
  const fieldset = screen.getByText(en['onboarding.relaysYoursLegend']).closest('fieldset')
  expect(fieldset).not.toBeNull()
  return fieldset as HTMLElement
}

/** The five-relay seed for the cap tests (synthetic, not catalog entries). */
function fullSeed(): string[] {
  return Array.from({ length: MAX_RELAYS }, (_, index) => `wss://relay-${index + 1}.example`)
}

describe('RelayPicker disclosure (issue #288)', () => {
  it('starts collapsed with the Default summary; clicking the toggle opens the panel and flips aria-expanded', () => {
    render(<RelayPicker />)

    const toggle = screen.getByRole('button', { name: en['onboarding.relaysSummaryDefault'] })
    // The APG pattern: the button lives inside the h2 and its accessible
    // name IS the visible summary (no aria-label override).
    expect(toggle.closest('h2')).not.toBeNull()
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveAttribute('aria-controls', 'onboarding-relay-body')
    // Collapsed: none of the panel content is present.
    expect(screen.queryByText(en['onboarding.relaysLegend'])).toBeNull()
    expect(screen.queryByLabelText(en['onboarding.relaysAddLabel'])).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()

    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText(en['onboarding.relaysLegend'])).toBeInTheDocument()
  })

  it('switching to Choose relays shows the your-relays area, the catalog and the form, without seeding the list (R5)', () => {
    render(<RelayPicker />)
    openPicker()

    fireEvent.click(customRadio())

    // The custom panel's three areas, with the empty fallback (R5).
    expect(screen.getByText(en['onboarding.relaysYoursLegend'])).toBeInTheDocument()
    expect(screen.getByText(en['onboarding.relaysEmptyHint'])).toBeInTheDocument()
    expect(screen.getByText(en['onboarding.relaysCatalogLegend'])).toBeInTheDocument()
    expect(addInput()).toBeInTheDocument()
    expect(addButton()).toBeInTheDocument()

    // The catalog: one real checkbox per bundled relay, in library order.
    const boxes = screen.getAllByRole('checkbox')
    expect(boxes).toHaveLength(DEFAULT_RELAY_URLS.length)
    expect(boxes.map((box) => box.closest('label')?.textContent)).toEqual([
      ...DEFAULT_RELAY_URLS,
    ])

    // R5 — picking custom NEVER seeds storage.
    expect(useSettingsStore.getState().settings.trackers).toEqual([])
    expect(storedTrackers()).toEqual([])
  })
})

describe('RelayPicker streamlined layout (issue #313, task 8)', () => {
  it('the collapsed toggle announces the terse default summary and the mode-group legend stays sr-only when expanded', () => {
    render(<RelayPicker />)

    expect(screen.getByRole('button', { name: 'Relays: default' })).toBeInTheDocument()
    openPicker()
    // The group name survives for screen readers only — the toggle above
    // already names the group visually, so the visible repeat is gone.
    expect(screen.getByText(en['onboarding.relaysLegend'])).toHaveClass('sr-only')
  })

  it('two added relays flip the toggle to the 2-custom plural and the Your-relays legend shows the 2/5 count', () => {
    render(<RelayPicker />)
    openPicker()
    fireEvent.click(customRadio())

    fireEvent.change(addInput(), { target: { value: 'wss://one.example' } })
    fireEvent.click(addButton())
    fireEvent.change(addInput(), { target: { value: 'wss://two.example' } })
    fireEvent.click(addButton())

    expect(screen.getByRole('button', { name: 'Relays: 2 custom' })).toBeInTheDocument()
    expect(within(yoursFieldset()).getByText('2/5')).toBeInTheDocument()
  })
})

describe('RelayPicker catalog toggles (issue #288, RF-07)', () => {
  it('ticking a catalog relay persists it to the store AND gritos:settings; unticking removes it', () => {
    render(<RelayPicker />)
    openPicker()
    fireEvent.click(customRadio())

    const relay = DEFAULT_RELAY_URLS[0] as string
    const box = () => screen.getByRole('checkbox', { name: relay })

    fireEvent.click(box())
    expect(box()).toBeChecked()
    expect(useSettingsStore.getState().settings.trackers).toEqual([relay])
    expect(storedTrackers()).toEqual([relay])
    // The relay joins the user's list under the stored spelling.
    expect(within(yoursFieldset()).getByText(relay)).toBeInTheDocument()

    fireEvent.click(box())
    expect(box()).not.toBeChecked()
    expect(useSettingsStore.getState().settings.trackers).toEqual([])
    expect(storedTrackers()).toEqual([])
    expect(within(yoursFieldset()).getByText(en['onboarding.relaysEmptyHint'])).toBeInTheDocument()
  })
})

describe('RelayPicker manual entry (issue #288)', () => {
  it('appends a valid URL, clears the field and keeps focus in it', () => {
    render(<RelayPicker />)
    openPicker()
    fireEvent.click(customRadio())

    fireEvent.change(addInput(), { target: { value: 'wss://custom.example' } })
    fireEvent.click(addButton())

    expect(useSettingsStore.getState().settings.trackers).toEqual(['wss://custom.example'])
    expect(storedTrackers()).toEqual(['wss://custom.example'])
    expect(addInput()).toHaveValue('')
    expect(addInput()).toHaveFocus()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('accepts a whitespace-padded valid URL, trimmed (the validator owns the trim)', () => {
    render(<RelayPicker />)
    openPicker()
    fireEvent.click(customRadio())

    fireEvent.change(addInput(), { target: { value: '  wss://padded.example  ' } })
    fireEvent.click(addButton())

    expect(useSettingsStore.getState().settings.trackers).toEqual(['wss://padded.example'])
    expect(storedTrackers()).toEqual(['wss://padded.example'])
  })

  it.each<{ title: string; candidate: string; reason: RelayEntryReason; seed?: string[] }>([
    { title: 'malformed', candidate: 'http://x.example', reason: 'malformed' },
    { title: 'not-allowed', candidate: 'wss://relay.example#frag', reason: 'not-allowed' },
    {
      title: 'legacy-tracker',
      candidate: LEGACY_WEBTORRENT_TRACKERS[0] ?? '',
      reason: 'legacy-tracker',
    },
    { title: 'duplicate', candidate: 'wss://relay.example', reason: 'duplicate', seed: ['wss://relay.example'] },
    {
      title: 'full',
      candidate: 'wss://one-more.example',
      reason: 'full',
      seed: fullSeed(),
    },
  ])(
    'refuses a $title candidate with its honest alert and aria-invalid, storing nothing',
    ({ candidate, reason, seed }) => {
      if (seed !== undefined) {
        useSettingsStore.getState().setSettings({ trackers: seed })
      }
      render(<RelayPicker />)
      openPicker()
      // A seeded list opens straight into custom mode; the empty-picker
      // refusal paths must switch over first.
      if (seed === undefined) fireEvent.click(customRadio())

      fireEvent.change(addInput(), { target: { value: candidate } })
      fireEvent.click(addButton())

      const alert = screen.getByRole('alert')
      expect(alert).toHaveTextContent(relayEntryErrorText(reason))
      // The alert is the aria-describedby target of the invalid field.
      expect(alert).toHaveAttribute('id', 'onboarding-relay-entry-error')
      expect(addInput()).toHaveAttribute('aria-invalid', 'true')
      expect(addInput()).toHaveAttribute('aria-describedby', 'onboarding-relay-entry-error')
      // The refusal leaves storage exactly as it was, and the draft stays.
      expect(useSettingsStore.getState().settings.trackers).toEqual(seed ?? [])
      expect(storedTrackers()).toEqual(seed ?? [])
      expect(addInput()).toHaveValue(candidate)
    },
  )

  it('refuses a differently spelled duplicate by identity key (WSS://RELAY.example vs wss://relay.example)', () => {
    useSettingsStore.getState().setSettings({ trackers: ['wss://relay.example'] })
    render(<RelayPicker />)
    openPicker()

    fireEvent.change(addInput(), { target: { value: 'WSS://RELAY.example' } })
    fireEvent.click(addButton())

    expect(screen.getByRole('alert')).toHaveTextContent(relayEntryErrorText('duplicate'))
    expect(useSettingsStore.getState().settings.trackers).toEqual(['wss://relay.example'])
    expect(storedTrackers()).toEqual(['wss://relay.example'])
  })
})

describe('RelayPicker cap (issue #288, MAX_RELAYS)', () => {
  it('at the cap: unchecked catalog boxes are disabled, a chosen one stays untick-able, and the cap hint shows', () => {
    const chosen = DEFAULT_RELAY_URLS[0] as string
    // Four synthetic relays + one catalog relay: at the cap, with a single
    // catalog box checked.
    useSettingsStore.getState().setSettings({
      trackers: [fullSeed()[0] ?? '', fullSeed()[1] ?? '', fullSeed()[2] ?? '', fullSeed()[3] ?? '', chosen],
    })
    render(<RelayPicker />)
    openPicker()

    const checkedBox = screen.getByRole('checkbox', { name: chosen })
    expect(checkedBox).toBeChecked()
    // The cap only blocks ADDING: the selected relay can still be removed.
    expect(checkedBox).toBeEnabled()
    for (const box of screen.getAllByRole('checkbox')) {
      if (box !== checkedBox) expect(box).toBeDisabled()
    }
    expect(
      screen.getByText(t('onboarding.relaysCapHint', { max: MAX_RELAYS })),
    ).toBeInTheDocument()
  })
})

describe('RelayPicker removal fallback (issue #288, rule R5)', () => {
  it('removing the last relay flips the summary back to the Default text and shows the empty hint', () => {
    const relay = 'wss://relay.example'
    useSettingsStore.getState().setSettings({ trackers: [relay] })
    render(<RelayPicker />)

    // Custom mode derived from storage: the custom-count summary.
    expect(screen.getByRole('button', { name: 'Relays: 1 custom' })).toBeInTheDocument()
    openPicker()

    fireEvent.click(screen.getByRole('button', { name: `Remove ${relay}` }))

    // Storage emptied (RF-07) and the summary — derived from storage, never
    // cached — flips to the defaults line even though the custom panel stays
    // open, now showing the empty hint.
    expect(useSettingsStore.getState().settings.trackers).toEqual([])
    expect(storedTrackers()).toEqual([])
    expect(
      screen.getByRole('button', { name: en['onboarding.relaysSummaryDefault'] }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Relays: 1 custom' })).toBeNull()
    expect(screen.getByText(en['onboarding.relaysEmptyHint'])).toBeInTheDocument()
  })

  it('switching the mode to Default empties the stored list (R5)', () => {
    const relay = 'wss://relay.example'
    useSettingsStore.getState().setSettings({ trackers: [relay] })
    render(<RelayPicker />)
    openPicker()

    fireEvent.click(screen.getByRole('radio', { name: en['onboarding.relaysModeDefault'] }))

    expect(useSettingsStore.getState().settings.trackers).toEqual([])
    expect(storedTrackers()).toEqual([])
    expect(
      screen.getByRole('button', { name: en['onboarding.relaysSummaryDefault'] }),
    ).toBeInTheDocument()
    // Back on Default the custom panel is gone (the defaults hint shows).
    expect(screen.queryByLabelText(en['onboarding.relaysAddLabel'])).toBeNull()
    expect(screen.getByText(en['onboarding.relaysDefaultHint'])).toBeInTheDocument()
  })
})

describe('RelayPicker disabled state (issue #288)', () => {
  it('disables every control: the disclosure toggle, mode radios, checkboxes, remove buttons, input and submit', () => {
    const relay = 'wss://relay.example'
    useSettingsStore.getState().setSettings({ trackers: [relay] })
    const view = render(<RelayPicker />)

    // Open the body while enabled (the toggle ignores clicks while
    // disabled, so the expansion happens first), then disable everything.
    openPicker()
    view.rerender(<RelayPicker disabled />)

    const toggle = screen.getByRole('button', { name: /^Relays:/ })
    expect(toggle).toBeDisabled()
    // The mode radios disable through the native disabled-fieldset floor.
    expect(screen.getByRole('radio', { name: en['onboarding.relaysModeDefault'] })).toBeDisabled()
    expect(customRadio()).toBeDisabled()
    for (const box of screen.getAllByRole('checkbox')) {
      expect(box).toBeDisabled()
    }
    expect(screen.getByRole('button', { name: `Remove ${relay}` })).toBeDisabled()
    expect(addInput()).toBeDisabled()
    expect(addButton()).toBeDisabled()
  })
})

describe('RelayPicker never joins a room (issue #288, rule R1)', () => {
  it('a full settings-only pass leaves the fake Trystero call-free', () => {
    const relay = 'wss://relay.example'
    useSettingsStore.getState().setSettings({ trackers: [relay] })
    render(<RelayPicker />)
    openPicker()
    fireEvent.click(screen.getByRole('checkbox', { name: DEFAULT_RELAY_URLS[1] as string }))
    fireEvent.click(screen.getByRole('button', { name: `Remove ${relay}` }))
    fireEvent.change(addInput(), { target: { value: 'wss://manual.example' } })
    fireEvent.click(addButton())

    expect(fake.joinRoomFn).not.toHaveBeenCalled()
    // The catalog tick and the manual add survived; the seeded relay left.
    expect(useSettingsStore.getState().settings.trackers).toEqual([
      DEFAULT_RELAY_URLS[1],
      'wss://manual.example',
    ])
    expect(storedTrackers()).toEqual([DEFAULT_RELAY_URLS[1], 'wss://manual.example'])
  })
})

describe('RelayPicker es locale (issue #119)', () => {
  it('flips the summary, the legends and the actions under the es locale', () => {
    setLocale('es')
    render(<RelayPicker />)

    expect(
      screen.getByRole('button', { name: es['onboarding.relaysSummaryDefault'] }),
    ).toBeInTheDocument()
    openPicker()
    expect(screen.getByText(es['onboarding.relaysLegend'])).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: es['onboarding.relaysModeCustom'] }))

    const relay = DEFAULT_RELAY_URLS[0] as string
    fireEvent.click(screen.getByRole('checkbox', { name: relay }))
    // The custom-count summary and the per-row remove action speak Spanish.
    expect(screen.getByRole('button', { name: 'Relays: 1 personalizado' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: `Quitar ${relay}` })).toBeInTheDocument()
    // And the manual-entry form: «Añadir relay».
    expect(screen.getByRole('button', { name: es['onboarding.relaysAddButton'] })).toBeInTheDocument()
    expect(
      useSettingsStore.getState().settings.trackers,
    ).toEqual([relay])
  })
})
