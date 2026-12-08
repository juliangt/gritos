// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { act, useState } from 'react'
import { RoomPicker, type RoomMode } from '../src/components/onboarding/RoomPicker'
import { en } from '../src/i18n/en'
import { es } from '../src/i18n/es'
import { setLocale } from '../src/i18n/index'
import { resetManagerForTests, setJoinRoomFactory } from '../src/lib/p2p/roomManager'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { installFakeTrystero } from './fakeTrystero'
import roomPickerRaw from '../src/components/onboarding/RoomPicker.tsx?raw'

// act() is used only to wrap the store-mutating autoJoinLobby flips (the
// chatLayoutLatency suite's note).
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/**
 * Issue #292 — the onboarding RoomPicker: a CONTROLLED section whose
 * name/mode/password state lives entirely in the parent harness below
 * (Task 4's enter form owns the enter-time checks — the empty-password
 * refusal included), the injected Surprise callback (the component never
 * draws a name — the generator stays with the parent, so every test here
 * is deterministic), the join popover's live normalization preview and
 * password row, the autoJoinLobby-gated skip hint and the R1 guarantee in
 * reverse: the picker renders and validates but never reaches the
 * transport (and the structural test pins that its source never even
 * imports the manager, the hooks folder or the room-name generator).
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

/** The parent stand-in (Task 4's enter form): the sole owner of the three
 * drafts, applying every reported change back through the props. */
function Harness(props: { initialMode?: RoomMode; disabled?: boolean; onSurprise?: () => void }) {
  const [name, setName] = useState('')
  const [mode, setMode] = useState<RoomMode>(props.initialMode ?? 'public')
  const [password, setPassword] = useState('')
  return (
    <RoomPicker
      name={name}
      onNameChange={setName}
      mode={mode}
      onModeChange={setMode}
      password={password}
      onPasswordChange={setPassword}
      surprise={props.onSurprise ?? (() => {})}
      disabled={props.disabled}
    />
  )
}

/** The room-name field, addressed by its aria-label (the visible label
 * deliberately does not carry the accessible name — two room-name inputs
 * exist in the app). */
function nameInput(): HTMLInputElement {
  return screen.getByLabelText(en['onboarding.roomNameAria']) as HTMLInputElement
}

/** The Surprise button, addressed by its own accessible name (two
 * identically-labeled 'Surprise me' buttons live on the real screen). */
function surpriseButton(): HTMLElement {
  return screen.getByRole('button', { name: en['onboarding.roomSurpriseAria'] })
}

function modeRadio(mode: RoomMode): HTMLElement {
  return screen.getByRole('radio', {
    name:
      mode === 'public'
        ? en['onboarding.roomModePublic']
        : mode === 'private'
          ? en['onboarding.roomModePrivate']
          : en['sidebar.sealedRoomLabel'],
  })
}

function passwordInput(): HTMLInputElement {
  return screen.getByLabelText(en['sidebar.roomPasswordAria']) as HTMLInputElement
}

describe('RoomPicker live preview (issue #292, RF-02)', () => {
  it('shows the normalized preview while typing (#my-room) and the em-dash when the rule refuses (no!!!)', () => {
    render(<Harness />)

    // Empty field: no preview at all (the popover's gate) — but the live
    // N/32 counter (issue #313, task 5) is always on, like NicknameInput's.
    expect(screen.queryByText('#my-room')).toBeNull()
    expect(screen.getByText('0/32')).toBeInTheDocument()
    // The browser cap is the RF-02 ceiling itself (the G1 precedent).
    expect(nameInput()).toHaveAttribute('maxlength', '32')

    fireEvent.change(nameInput(), { target: { value: 'my-room' } })
    expect(screen.getByText('#my-room')).toBeInTheDocument()
    expect(screen.getByText(en['sidebar.joinPreview'])).toBeInTheDocument()
    expect(screen.getByText('7/32')).toBeInTheDocument()

    // The popover's normalization recipe: lowercase + whitespace runs → '-'.
    fireEvent.change(nameInput(), { target: { value: 'My  Room' } })
    expect(nameInput()).toHaveValue('My  Room')
    expect(screen.getByText('#my-room')).toBeInTheDocument()
    // The counter counts the RAW draft (8 chars), not the normalized one
    // (7) — exactly the whitespace-collapse the preview demonstrates.
    expect(screen.getByText('8/32')).toBeInTheDocument()

    // Invalid: the '#' keeps its place, the name gives way to the dash.
    fireEvent.change(nameInput(), { target: { value: 'no!!!' } })
    expect(screen.getByText('#—')).toBeInTheDocument()
    expect(screen.queryByText('#my-room')).toBeNull()

    // Cleared: the counter returns to its 0/32 floor.
    fireEvent.change(nameInput(), { target: { value: '' } })
    expect(screen.getByText('0/32')).toBeInTheDocument()
  })

  it('is controlled: every keystroke reaches onNameChange and the re-render keeps the value', () => {
    const view = render(<Harness />)
    fireEvent.change(nameInput(), { target: { value: 'fox-den' } })
    expect(nameInput()).toHaveValue('fox-den')
    // And the value survives a plain re-render of the harness.
    view.rerender(<Harness />)
    expect(nameInput()).toHaveValue('fox-den')
  })
})

describe('RoomPicker invalid-name error (issue #292)', () => {
  it('raises the settings.invalidRoomName alert with the aria wiring for invalid non-empty input, and retracts it', () => {
    render(<Harness />)

    fireEvent.change(nameInput(), { target: { value: 'no!!!' } })
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent(en['settings.invalidRoomName'])
    expect(alert).toHaveAttribute('id', 'onboarding-room-name-error')
    expect(nameInput()).toHaveAttribute('aria-invalid', 'true')
    expect(nameInput()).toHaveAttribute('aria-describedby', 'onboarding-room-name-error')

    // Typing a valid name retracts the whole wiring.
    fireEvent.change(nameInput(), { target: { value: 'no' } })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(nameInput()).toHaveAttribute('aria-invalid', 'false')
    expect(nameInput()).not.toHaveAttribute('aria-describedby')

    // Empty (and whitespace-only) input is the SKIP path, not an error.
    fireEvent.change(nameInput(), { target: { value: '   ' } })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(nameInput()).toHaveAttribute('aria-invalid', 'false')
  })

  it('invents no empty-password error in Private mode — the parent owns the enter-time check', () => {
    render(<Harness initialMode="private" />)
    expect(passwordInput()).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()

    // But the field IS live: every keystroke reaches onPasswordChange.
    fireEvent.change(passwordInput(), { target: { value: 's3cret' } })
    expect(passwordInput()).toHaveValue('s3cret')
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('RoomPicker Surprise (issue #292, injected draw)', () => {
  it('invokes the injected callback exactly once per press', () => {
    const surprise = vi.fn()
    render(<Harness onSurprise={surprise} />)

    fireEvent.click(surpriseButton())
    expect(surprise).toHaveBeenCalledTimes(1)
    fireEvent.click(surpriseButton())
    expect(surprise).toHaveBeenCalledTimes(2)
  })

  it('the parent applies its draw through onNameChange — the component never generates a name itself', () => {
    // A harness standing in for the parent: the draw comes from OUTSIDE.
    function DrawHarness() {
      const [name, setName] = useState('')
      return (
        <RoomPicker
          name={name}
          onNameChange={setName}
          mode="public"
          onModeChange={() => {}}
          password=""
          onPasswordChange={() => {}}
          surprise={() => setName('fox-bold')}
        />
      )
    }
    render(<DrawHarness />)

    fireEvent.click(surpriseButton())
    expect(nameInput()).toHaveValue('fox-bold')
    expect(screen.getByText('#fox-bold')).toBeInTheDocument()
    // The counter follows the applied draw too (issue #313, task 5).
    expect(screen.getByText('8/32')).toBeInTheDocument()
  })
})

describe('RoomPicker mode pick (issue #292, R7)', () => {
  it('flipping to Private reveals the password row + the private hint and hides the public hint; flipping back reverses', () => {
    render(<Harness />)

    expect(modeRadio('public')).toBeChecked()
    expect(screen.getByText(en['onboarding.roomPublicHint'])).toBeInTheDocument()
    expect(screen.queryByLabelText(en['sidebar.roomPasswordAria'])).toBeNull()
    expect(screen.queryByText(en['settings.encryptedRoomHint'])).toBeNull()

    fireEvent.click(modeRadio('private'))

    expect(modeRadio('private')).toBeChecked()
    expect(modeRadio('public')).not.toBeChecked()
    expect(screen.getByText(en['onboarding.roomPrivateHint'])).toBeInTheDocument()
    expect(screen.queryByText(en['onboarding.roomPublicHint'])).toBeNull()
    expect(passwordInput()).toBeInTheDocument()
    expect(screen.getByText(en['settings.encryptedRoomHint'])).toBeInTheDocument()

    fireEvent.click(modeRadio('public'))

    expect(screen.getByText(en['onboarding.roomPublicHint'])).toBeInTheDocument()
    expect(screen.queryByText(en['onboarding.roomPrivateHint'])).toBeNull()
    expect(screen.queryByLabelText(en['sidebar.roomPasswordAria'])).toBeNull()
    expect(screen.queryByText(en['settings.encryptedRoomHint'])).toBeNull()
  })
})

describe('RoomPicker sealed segment (issue #294, task 8)', () => {
  it('renders the third segment with the popover\'s label, unchecked at rest, and selects it exclusively', () => {
    render(<Harness />)

    // Three segments, the third named by the popover's own key (one
    // concept, one word, both surfaces); Public stays the resting pick.
    expect(modeRadio('public')).toBeChecked()
    expect(modeRadio('private')).not.toBeChecked()
    expect(modeRadio('sealed')).not.toBeChecked()

    fireEvent.click(modeRadio('sealed'))

    expect(modeRadio('sealed')).toBeChecked()
    expect(modeRadio('public')).not.toBeChecked()
    expect(modeRadio('private')).not.toBeChecked()

    // And the pick is exclusive against the other secret mode too.
    fireEvent.click(modeRadio('private'))
    expect(modeRadio('private')).toBeChecked()
    expect(modeRadio('sealed')).not.toBeChecked()
  })

  it('picking Sealed shows BOTH honest disclosures and the reused password row — without the password-room promise', () => {
    render(<Harness />)

    fireEvent.click(modeRadio('sealed'))

    // The Task-3 pair at pick time (the #292 disclosure presentation):
    // what the mode does, then the load-bearing sealed ≠ hidden note.
    expect(screen.getByText(en['sidebar.sealedRoomHint'])).toBeInTheDocument()
    expect(screen.getByText(en['sidebar.sealedMetadataNote'])).toBeInTheDocument()
    // Neither plain-mode hint stands next to them.
    expect(screen.queryByText(en['onboarding.roomPublicHint'])).toBeNull()
    expect(screen.queryByText(en['onboarding.roomPrivateHint'])).toBeNull()
    // The reused row (sidebar.roomPassword* keys verbatim), and the
    // popover's exact omission: settings.encryptedRoomHint is the password
    // room's promise (whoever lacks the password cannot find the room) and
    // is FALSE in this mode — never rendered on the sealed side.
    expect(passwordInput()).toBeInTheDocument()
    expect(screen.queryByText(en['settings.encryptedRoomHint'])).toBeNull()

    // Private keeps its own hint; the sealed pair yields.
    fireEvent.click(modeRadio('private'))
    expect(screen.getByText(en['settings.encryptedRoomHint'])).toBeInTheDocument()
    expect(screen.queryByText(en['sidebar.sealedRoomHint'])).toBeNull()
    expect(screen.queryByText(en['sidebar.sealedMetadataNote'])).toBeNull()
  })

  it('the sealed row is live and shares the eye contract: keystrokes reach onPasswordChange, the eye flips type and its name', () => {
    render(<Harness initialMode="sealed" />)

    // The row is live (the parent owns the enter-time checks — the picker
    // invents no empty-passphrase alert here, same split as Private).
    fireEvent.change(passwordInput(), { target: { value: 'frase' } })
    expect(passwordInput()).toHaveValue('frase')
    expect(screen.queryByRole('alert')).toBeNull()

    // The G8 eye: hidden at rest, type flips, the accessible name states
    // the ACTION, and a fresh sealed row starts hidden again after a flip
    // away and back (the mount-reset contract).
    expect(passwordInput()).toHaveAttribute('type', 'password')
    fireEvent.click(screen.getByRole('button', { name: en['sidebar.showPasswordAria'] }))
    expect(passwordInput()).toHaveAttribute('type', 'text')
    expect(
      screen.getByRole('button', { name: en['sidebar.hidePasswordAria'] }),
    ).toBeInTheDocument()

    fireEvent.click(modeRadio('public'))
    fireEvent.click(modeRadio('sealed'))
    expect(passwordInput()).toHaveAttribute('type', 'password')
    expect(screen.getByRole('button', { name: en['sidebar.showPasswordAria'] })).toBeInTheDocument()
  })

  it('keeps R1 in reverse: the picker renders and validates but never joins, sealed included', () => {
    // The suite-wide afterEach already asserts fake.joinRoomFn stayed
    // call-free across EVERY test here; this test exists so the sealed
    // interactions (segment pick, typing, the eye) are exercised under it.
    render(<Harness initialMode="sealed" />)
    fireEvent.click(modeRadio('sealed'))
    fireEvent.change(passwordInput(), { target: { value: 'frase' } })
    fireEvent.click(screen.getByRole('button', { name: en['sidebar.showPasswordAria'] }))
    fireEvent.change(nameInput(), { target: { value: 'sellada' } })
    expect(screen.getByText('#sellada')).toBeInTheDocument()
  })
})

describe('RoomPicker eye toggle (issue #292, audit G8 recipe)', () => {
  it('flips the input type between password and text and the accessible name between show/hide', () => {
    render(<Harness initialMode="private" />)

    expect(passwordInput()).toHaveAttribute('type', 'password')
    const showEye = screen.getByRole('button', { name: en['sidebar.showPasswordAria'] })
    expect(showEye).toHaveAttribute('title', en['sidebar.showPasswordAria'])

    fireEvent.click(showEye)
    expect(passwordInput()).toHaveAttribute('type', 'text')
    const hideEye = screen.getByRole('button', { name: en['sidebar.hidePasswordAria'] })
    expect(hideEye).toHaveAttribute('title', en['sidebar.hidePasswordAria'])
    expect(screen.queryByRole('button', { name: en['sidebar.showPasswordAria'] })).toBeNull()

    fireEvent.click(hideEye)
    expect(passwordInput()).toHaveAttribute('type', 'password')
    expect(screen.getByRole('button', { name: en['sidebar.showPasswordAria'] })).toBeInTheDocument()
  })

  it('resets to hidden when the mode flips away from Private and back', () => {
    render(<Harness />)

    fireEvent.click(modeRadio('private'))
    fireEvent.click(screen.getByRole('button', { name: en['sidebar.showPasswordAria'] }))
    expect(passwordInput()).toHaveAttribute('type', 'text')

    // A fresh Private row starts hidden again — no leaked "shown" state.
    fireEvent.click(modeRadio('public'))
    fireEvent.click(modeRadio('private'))
    expect(passwordInput()).toHaveAttribute('type', 'password')
    expect(screen.getByRole('button', { name: en['sidebar.showPasswordAria'] })).toBeInTheDocument()
  })
})

describe('RoomPicker disabled state (issue #292)', () => {
  it('disables every control: the name field, the Surprise button, the radios, the password field and the eye', () => {
    const view = render(<Harness initialMode="private" />)

    // Enabled sanity first: the fieldset floor is off.
    expect(nameInput()).toBeEnabled()
    expect(surpriseButton()).toBeEnabled()

    view.rerender(<Harness initialMode="private" disabled />)

    expect(nameInput()).toBeDisabled()
    expect(surpriseButton()).toBeDisabled()
    // The radios disable through the native disabled-fieldset floor.
    expect(modeRadio('public')).toBeDisabled()
    expect(modeRadio('private')).toBeDisabled()
    expect(modeRadio('sealed')).toBeDisabled()
    expect(passwordInput()).toBeDisabled()
    expect(screen.getByRole('button', { name: en['sidebar.showPasswordAria'] })).toBeDisabled()
  })
})

describe('RoomPicker skip hint (issue #292, autoJoinLobby)', () => {
  it('renders on the untouched default (lobby or empty) only while autoJoinLobby is on, and a real choice hides it', () => {
    render(<Harness />)
    expect(screen.getByText(en['onboarding.roomSkipHint'])).toBeInTheDocument()

    // The literal lobby default (any case) is as skippable as the empty
    // field — the ONE default predicate drives the hint.
    fireEvent.change(nameInput(), { target: { value: 'LOBBY' } })
    expect(screen.getByText(en['onboarding.roomSkipHint'])).toBeInTheDocument()

    // A real choice (a drawn or typed name): the section is no longer
    // skippable.
    fireEvent.change(nameInput(), { target: { value: 'x' } })
    expect(screen.queryByText(en['onboarding.roomSkipHint'])).toBeNull()

    // The setting off hides the hint even on an empty field — it must not
    // promise a lobby the enter form will not join. The store writes ride
    // in act() so the subscribed re-render flushes before the queries.
    act(() => {
      useSettingsStore.getState().setSettings({ autoJoinLobby: false })
    })
    fireEvent.change(nameInput(), { target: { value: '' } })
    expect(screen.queryByText(en['onboarding.roomSkipHint'])).toBeNull()

    // And back on restores it.
    act(() => {
      useSettingsStore.getState().setSettings({ autoJoinLobby: true })
    })
    expect(screen.getByText(en['onboarding.roomSkipHint'])).toBeInTheDocument()
  })
})

describe('RoomPicker es locale (issue #119)', () => {
  it('flips the field, the pick, the surprise action and the Private row under the es locale', () => {
    setLocale('es')
    render(<Harness initialMode="private" />)

    const field = screen.getByLabelText(es['onboarding.roomNameAria'])
    expect(field).toHaveAttribute('placeholder', es['onboarding.roomPlaceholder'])
    expect(screen.getByRole('radio', { name: es['onboarding.roomModePublic'] })).toBeInTheDocument()
    // Issue #294 task 8 — the third segment translates through the reused
    // sidebar.sealedRoomLabel (the popover's own es value).
    expect(screen.getByRole('radio', { name: es['sidebar.sealedRoomLabel'] })).toBeInTheDocument()
    expect(screen.getByText(es['onboarding.roomPrivateHint'])).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: es['onboarding.roomSurpriseAria'] }),
    ).toBeInTheDocument()
    expect(screen.getByLabelText(es['sidebar.roomPasswordAria'])).toBeInTheDocument()
    expect(screen.getByRole('button', { name: es['sidebar.showPasswordAria'] })).toBeInTheDocument()
  })
})

describe('RoomPicker structure (issue #292, static pins)', () => {
  it('imports nothing from the transport modules, the hooks folder or the generator, bans selects and keeps the retired viewport utility out', () => {
    // The #288 R1 discipline, pinned structurally: every module import of
    // the component source is scanned against the banned seams. This is
    // also what lets the section stay inside the enter form with no
    // manager access at all.
    const importLines = roomPickerRaw
      .split('\n')
      .filter((line) => /\bfrom\s+['"]/.test(line) || /^\s*import\s+['"]/.test(line))
    expect(importLines.length, 'the raw scan must see the real import list').toBeGreaterThan(0)
    for (const line of importLines) {
      expect(line, `banned module: ${line.trim()}`).not.toMatch(/lib\/p2p\/|hooks\//)
    }
    // The random draw is injected — the GENERATOR function is never named
    // in the picker (issue #292 review: the only roomNames import allowed
    // is the default-draft predicate the skip hint reads; drawing stays
    // with the parent).
    expect(roomPickerRaw).not.toContain('generateRoomName')
    expect(roomPickerRaw).toContain('isDefaultRoomDraft')
    // Audit D16 — no native select anywhere in the section.
    expect(roomPickerRaw).not.toMatch(/<select[\s>]/)
    // Audit B4 — the retired viewport-height utility must never appear,
    // classes or comments; the needle is assembled so THIS file cannot
    // become a live Tailwind candidate and defeat its own assertion.
    expect(roomPickerRaw).not.toContain(['min-h', '-screen'].join(''))
  })
})
