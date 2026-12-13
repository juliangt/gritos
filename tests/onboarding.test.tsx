// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { OnboardingScreen } from '../src/components/onboarding/OnboardingScreen'
import { en } from '../src/i18n/en'
import { es } from '../src/i18n/es'
import { getLocale, setLocale } from '../src/i18n/index'
import {
  DEFAULT_RELAY_URLS,
  resetManagerForTests,
  setJoinRoomFactory,
  type TrysteroJoinRoom,
} from '../src/lib/p2p/roomManager'
import { deriveRoomId, deriveSealedRoomId } from '../src/lib/crypto/hashes'
import { useAppStore } from '../src/stores/useAppStore'
import { SETTINGS_STORAGE_KEY, useSettingsStore } from '../src/stores/useSettingsStore'
import { IDENTITY_STORAGE_KEY } from '../src/lib/crypto/identity'
import { installFakeTrystero, type FakeTrysteroRoom } from './fakeTrystero'
import faviconSvg from '../public/favicon.svg?raw'

// Real timers: vitest fake timers swallow Node's webcrypto resolution under
// jsdom, and entering the app creates an identity (ECDH keypair).
let fake: ReturnType<typeof installFakeTrystero>

beforeEach(() => {
  localStorage.clear()
  useSettingsStore.getState().resetSettings()
  fake = installFakeTrystero()
})

afterEach(() => {
  cleanup()
  // The G1 quick-pickers flip the live locale; restore the suite's pin.
  setLocale('en')
  resetManagerForTests()
  setJoinRoomFactory(null)
  vi.useRealTimers()
  // Issue #288 — the deep-link test routes through a '#room=' hash; drop
  // it so later tests mount with a clean URL.
  window.history.pushState({}, '', '/')
})

const input = () => screen.getByLabelText('Your nickname') as HTMLInputElement
const submitForm = () => fireEvent.submit(screen.getByRole('form', { name: 'Enter the room' }))

// Issue #288 — the relay picker's controls, addressed the way the
// RelayPicker suite addresses them (the en dictionary pins the strings).
const summaryButton = () =>
  screen.getByRole('button', { name: en['onboarding.relayConfigToggle'] })
const openPicker = () => fireEvent.click(summaryButton())
const customRadio = () => screen.getByRole('radio', { name: en['onboarding.relaysModeCustom'] })
const relayAddInput = () =>
  screen.getByLabelText(en['onboarding.relaysAddLabel']) as HTMLInputElement
const relayAddButton = () => screen.getByRole('button', { name: en['onboarding.relaysAddButton'] })

// Issue #292 — the room section's controls, addressed the way the
// RoomPicker suite addresses them (the en dictionary pins the strings; the
// accessible names distinguish them from the nickname field/button).
const roomInput = () =>
  screen.getByLabelText(en['onboarding.roomNameAria']) as HTMLInputElement
/** Empties the room name — with the pickers untouched (Public + empty
 * password, issue #396) this is still the skip path, so Enter behaves
 * exactly as day one (lobby per `autoJoinLobby`, nothing flipped). */
const clearRoomField = () => fireEvent.change(roomInput(), { target: { value: '' } })
const roomSurpriseButton = () =>
  screen.getByRole('button', { name: en['onboarding.roomSurpriseAria'] })
const privateRadio = () =>
  screen.getByRole('radio', { name: en['onboarding.roomModePrivate'] })
/** Issue #294 task 8 — the picker's third segment, named by the popover's
 * own key (one concept, one word, both surfaces). */
const sealedRadio = () =>
  screen.getByRole('radio', { name: en['sidebar.sealedRoomLabel'] })
const roomPasswordInput = () =>
  screen.getByLabelText(en['sidebar.roomPasswordAria']) as HTMLInputElement
/** Issue #313, task 6 — the room section folds behind a default-collapsed
 * disclosure; every test that touches the room controls opens it first
 * (the toggle is the section's visible title, the RelayPicker's APG
 * pattern). */
const openRoomConfig = () =>
  fireEvent.click(screen.getByRole('button', { name: en['onboarding.roomConfigToggle'] }))
/** The raw `gritos:settings` JSON (the persist middleware writes it
 * synchronously — the settingsPersistence suite's seam). */
const persistedSettings = () =>
  JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as Record<string, unknown>

describe('OnboardingScreen (RF-01, spec §10.2)', () => {
  it('renders the spec layout: mark, logo, field, Surprise me, Enter →', () => {
    render(<OnboardingScreen />)
    expect(screen.getByRole('heading', { level: 1, name: 'gritos' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Surprise me' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Enter →' })).toBeInTheDocument()
    // Issue #313 — the tagline under the logo is gone.
    expect(screen.queryByText(/No server, no accounts/)).not.toBeInTheDocument()
  })

  it('shows the app mark: the favicon artwork inlined at 48px, decorative (audit G1)', () => {
    const { container } = render(<OnboardingScreen />)
    // Audit D16 — the G1 quick pickers now render through StyledSelect,
    // whose decorative chevron svgs (20×20) sit BEFORE the brand column in
    // the DOM, so the mark is addressed by its own 48 px rendering instead
    // of document order.
    const mark = container.querySelector('main svg[width="48"]')
    expect(mark).not.toBeNull()
    expect(mark).toHaveAttribute('viewBox', '0 0 32 32')
    expect(mark).toHaveAttribute('width', '48')
    expect(mark).toHaveAttribute('height', '48')
    expect(mark).toHaveAttribute('aria-hidden', 'true')
    // The artwork must stay byte-faithful to the shipped favicon: the
    // bubble path (the first `d` attribute in the source file) matches
    // exactly (the raw import reads the file verbatim).
    const faviconBubble = /d="([^"]+)"/.exec(faviconSvg)?.[1] ?? ''
    expect(faviconBubble).not.toBe('')
    expect(mark?.querySelector('path')?.getAttribute('d')).toBe(faviconBubble)
  })

  it('offers quick language + theme pickers that apply before entering (audit G1)', () => {
    render(<OnboardingScreen />)
    const language = screen.getByRole('combobox', { name: 'Language' }) as HTMLSelectElement
    const theme = screen.getByRole('combobox', { name: 'Theme' }) as HTMLSelectElement
    // The exact Appearance-tab option lists, in the same order.
    expect([...language.options].map((option) => option.textContent)).toEqual([
      'Auto',
      'English',
      'Español',
      'Português',
    ])
    expect([...theme.options].map((option) => option.textContent)).toEqual([
      'Light',
      'Dark',
      'System',
    ])
    expect(language).toHaveValue('auto')
    expect(theme).toHaveValue('system')

    // Language: one change writes the persisted setting AND applies the
    // locale live (the issue #119 invariant) — the screen relabels in place.
    fireEvent.change(language, { target: { value: 'es' } })
    expect(useSettingsStore.getState().settings.language).toBe('es')
    expect(getLocale()).toBe('es')
    expect(document.documentElement.lang).toBe('es')
    expect(screen.getByRole('button', { name: 'Sorpréndeme' })).toBeInTheDocument()

    // Theme: the persisted store value flips; useTheme applies it at App
    // level (jsdom cannot observe the html class here — the store is the
    // single source of truth, per RF-07/RF-10).
    fireEvent.change(theme, { target: { value: 'dark' } })
    expect(useSettingsStore.getState().settings.theme).toBe('dark')
  })

  it('fills the dynamic viewport, not a fixed 100vh (audit B4)', () => {
    render(<OnboardingScreen />)
    // min-h-dvh, not a fixed 100vh floor: under collapsing mobile toolbars
    // 100vh is taller than the visible height, so the centered form could
    // sit partially under the browser chrome. (Class names kept out of
    // this comment: Tailwind's candidate scanner reads comments too, and
    // the buildOutput suite pins the old utility's absence.)
    expect(screen.getByRole('main')).toHaveClass('min-h-dvh')
  })

  it('grows its top padding to the notch inset in standalone mode (audit B5)', () => {
    render(<OnboardingScreen />)
    // The centered content must stay clear of the display cutout when the
    // PWA runs standalone with viewport-fit=cover (index.html): the top
    // padding keeps its previous floor and grows to env(safe-area-inset-
    // top) — a no-op on desktop and in a browser tab, where env() is 0
    // (index.css). Pinned as a class; jsdom cannot resolve env(). (Class
    // names kept out of this comment: see the B4 note above.)
    expect(screen.getByRole('main')).toHaveClass('pt-safe-12')
  })

  it('omits the P2P IP disclosure callout and the #lobby auto-join hint on onboarding (issue #313, task 12)', () => {
    render(<OnboardingScreen />)
    // Issue #313, task 12 — both the onboarding P2P IP callout and the
    // form-level #lobby auto-join hint were removed to keep the first-run
    // screen minimal (Settings → Privacy still renders the full P2P IP
    // exposure note `settings.p2pIpExposureNote`).
    expect(screen.queryByText(en['settings.p2pDisclosure'])).not.toBeInTheDocument()
    expect(screen.queryByText(/You will join #lobby/)).not.toBeInTheDocument()
  })

  it('preloads a random nickname on mount and keeps the live length counter capped at 24 (issue #313, audit G1)', () => {
    render(<OnboardingScreen />)
    // Issue #313 — the field arrives written with a drawn wordlist pair
    // (one draw per mount); the 'leave empty' hint is gone with it.
    const initial = input().value
    expect(initial).toMatch(/^[a-záéíóúñü]+-[a-záéíóúñü]+$/)
    expect(screen.getByText(`${initial.length}/24`)).toBeInTheDocument()
    // The preloaded draw is state, not a per-render redraw: a re-render
    // (the corner theme flip) must not replace it with a fresh draw.
    fireEvent.change(screen.getByRole('combobox', { name: 'Theme' }), {
      target: { value: 'dark' },
    })
    expect(input().value).toBe(initial)
    // The RF-01 limit enforced by the browser itself (was MAX+16 = 40).
    expect(input()).toHaveAttribute('maxlength', '24')
    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    expect(screen.getByText('11/24')).toBeInTheDocument()
    fireEvent.change(input(), { target: { value: '' } })
    expect(screen.getByText('0/24')).toBeInTheDocument()
  })

  it('Surprise me redraws over the preloaded nickname: the new value is valid and different (issue #313)', () => {
    render(<OnboardingScreen />)
    const preloaded = input().value
    fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }))
    // The field must hold a generator-valid nickname (sustantivo-adjetivo)
    // and a FRESH draw, not the mount-time one (the generator never repeats
    // its immediately previous draw, so the difference is deterministic).
    expect(input().value).toMatch(/^[a-záéíóúñü]+-[a-záéíóúñü]+$/)
    expect(input().value).not.toBe(preloaded)
  })

  it('Surprise me keeps yielding distinct valid nicknames across repeated clicks (issue #313)', () => {
    render(<OnboardingScreen />)
    fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }))
    const first = input().value
    expect(first).toMatch(/^[a-záéíóúñü]+-[a-záéíóúñü]+$/)
    fireEvent.click(screen.getByRole('button', { name: 'Surprise me' }))
    expect(input().value).toMatch(/^[a-záéíóúñü]+-[a-záéíóúñü]+$/)
    expect(input().value).not.toBe(first)
  })

  it('shows a disabled "Entering…" submit with the shared spinner while the identity generates, refusing double-submits (audits G1 + H5)', async () => {
    render(<OnboardingScreen />)
    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })

    // Stub the async generation: hold the FIRST keypair generation (the
    // ECDH `generateKey` call identity.ts starts with) open until the busy
    // assertions have run.
    const subtle = crypto.subtle
    const realGenerateKey = subtle.generateKey.bind(subtle)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const spy = vi
      .spyOn(subtle, 'generateKey')
      .mockImplementation(
        (...args: Parameters<typeof realGenerateKey>) =>
          realGenerateKey(...args).then((keypair) => gate.then(() => keypair)),
      )

    try {
      submitForm()

      // Synchronously busy: disabled, relabeled, and a second submit in the
      // same flush is a no-op (the ref guard backs the React state).
      const busy = screen.getByRole('button', { name: 'Entering…' })
      expect(busy).toBeDisabled()
      // Audit H5 — the D17 busy idiom: the shared G4 Spinner (aria-hidden)
      // rides the state label inside the disabled button.
      const spinner = busy.querySelector('span[aria-hidden="true"]')
      expect(spinner).not.toBeNull()
      expect(spinner).toHaveClass('motion-safe:animate-spin')
      submitForm()
      expect(screen.getByRole('button', { name: 'Entering…' })).toBeDisabled()
      expect(screen.queryByRole('button', { name: 'Enter →' })).not.toBeInTheDocument()

      release()
      await waitFor(() => {
        expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
      })
    } finally {
      spy.mockRestore()
    }
  })

  it('shows an inline error (no modal) for an invalid nickname', () => {
    render(<OnboardingScreen />)
    fireEvent.change(input(), { target: { value: 'no!!!' } })
    submitForm()
    expect(screen.getByRole('alert')).toHaveTextContent('Use 2 to 24 characters')
    // Identity untouched.
    expect(useAppStore.getState().identity).toBeNull()
    expect(localStorage.getItem(IDENTITY_STORAGE_KEY)).toBeNull()
  })

  it('empty field + Entrar generates a random valid nickname and enters', async () => {
    render(<OnboardingScreen />)
    // Issue #313 — the field arrives preloaded; emptying it first keeps
    // this the RF-01 fallback test (the parent's enter-time generate).
    fireEvent.change(input(), { target: { value: '' } })
    submitForm()

    await waitFor(() => {
      expect(useAppStore.getState().identity).not.toBeNull()
    })
    expect(useAppStore.getState().identity?.nickname ?? '').toMatch(/^[a-záéíóúñü]+-[a-záéíóúñü]+$/)
  })

  it('Entrar persists the identity profile and auto-joins #lobby', async () => {
    render(<OnboardingScreen />)
    // Issue #292 — the room field arrives prefilled; the EMPTY choice is
    // this test's subject (R4), so it is cleared first. Issue #313 — the
    // collapsed disclosure opens first.
    openRoomConfig()
    clearRoomField()
    fireEvent.change(input(), { target: { value: '  zorro   bravo ' } })
    submitForm()

    await waitFor(() => {
      // The nickname is normalized (trimmed, spaces collapsed).
      expect(useAppStore.getState().identity?.nickname).toBe('zorro bravo')
    })

    const persisted = localStorage.getItem(IDENTITY_STORAGE_KEY)
    expect(persisted).not.toBeNull()
    const parsed = JSON.parse(persisted as string) as Record<string, unknown>
    expect(parsed).toMatchObject({
      nickname: 'zorro bravo',
      fingerprint: useAppStore.getState().identity?.fingerprint,
    })
    expect(typeof parsed.createdAt).toBe('number')

    // autoJoinLobby default on → #lobby joined AND focused.
    await waitFor(() => {
      expect(useAppStore.getState().activeView?.kind).toBe('room')
    })
    const view = useAppStore.getState().activeView
    const room = view?.kind === 'room' ? useAppStore.getState().rooms[view.id] : null
    expect(room?.name).toBe('lobby')
  })

  it('does not join #lobby when autoJoinLobby is off', async () => {
    useSettingsStore.getState().setSettings({ autoJoinLobby: false })
    render(<OnboardingScreen />)
    // Issue #292 — the empty choice (R4): today's no-join behavior.
    openRoomConfig()
    clearRoomField()
    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    submitForm()

    await waitFor(() => {
      expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
    })
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(fake.joinRoomFn).not.toHaveBeenCalled()
    expect(useAppStore.getState().activeView).toBeNull()
  })

  // Issue #414 — the baked build stamp in the bottom-left corner: the
  // pre-identity screens otherwise have no version surface at all.
  it('shows the baked version stamp in the corner and stays non-interactive (issue #414)', () => {
    vi.stubGlobal('__GRITOS_BUILD_INFO__', {
      version: 'v1.2.0',
      commit: 'fa7a197a0fd62362a3a5195f19f601c30d60c8f7',
    })
    render(<OnboardingScreen />)

    const stamp = screen.getByText(/v1\.2\.0/)
    expect(stamp).toBeVisible()
    expect(stamp).toHaveTextContent('fa7a197')
    // Non-interactive: plain text, no button/link role, no focus stop.
    expect(stamp.closest('button')).toBeNull()

    // Honesty rule — with no baked facts the stamp renders NOTHING,
    // never an "unknown version" placeholder.
    cleanup()
    vi.stubGlobal('__GRITOS_BUILD_INFO__', { version: null, commit: null })
    render(<OnboardingScreen />)
    expect(screen.queryByText(/v1\.2\.0/)).not.toBeInTheDocument()
    vi.unstubAllGlobals()
  })
})

describe('OnboardingScreen relay picker (issue #288)', () => {
  it('joins with no relayConfig while the app defaults are in effect (untouched first visit)', async () => {
    render(<OnboardingScreen />)
    // Issue #292 — the lobby auto-join is the subject; clear the prefilled
    // room so the empty choice (R4) keeps today's sequence.
    openRoomConfig()
    clearRoomField()
    submitForm()

    // The lobby auto-join is the session's first connection; with no user
    // choice the config carries no relayConfig at all (`buildSwarmConfig`
    // only sets it for a non-empty stored list).
    await waitFor(() => {
      expect(fake.configs.length).toBeGreaterThan(0)
    })
    expect(fake.configs[0]?.config).not.toHaveProperty('relayConfig')
  })

  it('carries the chosen relays into the first connection: catalog picks in order, custom appended last', async () => {
    render(<OnboardingScreen />)
    openPicker()
    fireEvent.click(customRadio())

    // Two catalog relays, in library order...
    const first = DEFAULT_RELAY_URLS[0] as string
    const second = DEFAULT_RELAY_URLS[1] as string
    fireEvent.click(screen.getByRole('checkbox', { name: first }))
    fireEvent.click(screen.getByRole('checkbox', { name: second }))
    // ...then one custom relay through the manual-entry form.
    fireEvent.change(relayAddInput(), { target: { value: 'wss://custom.example' } })
    fireEvent.click(relayAddButton())

    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    submitForm()

    await waitFor(() => {
      expect(fake.configs.length).toBeGreaterThan(0)
    })
    const config = fake.configs[0]?.config as { relayConfig?: { urls?: string[] } }
    // Exactly the chosen three, in order: the two catalog ticks as ticked,
    // the custom entry last — no other bundled relay leaks in.
    expect(config.relayConfig?.urls).toEqual([first, second, 'wss://custom.example'])
    for (const url of DEFAULT_RELAY_URLS) {
      if (url !== first && url !== second) {
        expect(config.relayConfig?.urls).not.toContain(url)
      }
    }
  })

  it('never joins a room through the picker (R1): tick, add and remove leave the fake call-free', () => {
    render(<OnboardingScreen />)
    openPicker()
    fireEvent.click(customRadio())

    fireEvent.click(screen.getByRole('checkbox', { name: DEFAULT_RELAY_URLS[0] as string }))
    fireEvent.change(relayAddInput(), { target: { value: 'wss://custom.example' } })
    fireEvent.click(relayAddButton())
    fireEvent.click(screen.getByRole('button', { name: 'Remove wss://custom.example' }))

    expect(fake.joinRoomFn).not.toHaveBeenCalled()
    expect(fake.configs).toHaveLength(0)
  })

  it('with autoJoinLobby off, the chosen relays persist and nothing joins', async () => {
    useSettingsStore.getState().setSettings({ autoJoinLobby: false })
    render(<OnboardingScreen />)
    openPicker()
    fireEvent.click(customRadio())
    fireEvent.click(screen.getByRole('checkbox', { name: DEFAULT_RELAY_URLS[0] as string }))

    // Issue #292 — the empty room choice (R4): nothing may join at all.
    openRoomConfig()
    clearRoomField()
    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    submitForm()

    await waitFor(() => {
      expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
    })
    await new Promise((resolve) => setTimeout(resolve, 25))
    // No lobby join (the setting is off) and no picker-triggered join (R1).
    expect(fake.joinRoomFn).not.toHaveBeenCalled()
    // The choice survived the whole enter sequence.
    expect(useSettingsStore.getState().settings.trackers).toEqual([DEFAULT_RELAY_URLS[0]])
  })

  it('still joins the #room= deep-linked room, over the chosen relays (issue #41 x #288)', async () => {
    window.history.pushState({}, '', '/#room=enlace')
    render(<OnboardingScreen />)
    openPicker()
    fireEvent.click(customRadio())
    fireEvent.click(screen.getByRole('checkbox', { name: DEFAULT_RELAY_URLS[0] as string }))

    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    submitForm()

    await waitFor(() => {
      expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
    })
    // The linked room is joined AND focused (the lobby may also join per
    // settings; the link wins the focus) — the chosen relays ride its
    // join config, and the hash is consumed.
    const linkedRoomId = await deriveRoomId('enlace')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: linkedRoomId })
    })
    const linked = fake.configs.find((entry) => entry.roomId === linkedRoomId)
    expect(linked?.config).toMatchObject({ relayConfig: { urls: [DEFAULT_RELAY_URLS[0]] } })
    expect(window.location.hash).toBe('')
  })

  it('disables every picker control while Entering…, the disclosure toggle included', async () => {
    render(<OnboardingScreen />)
    // Expand BEFORE pressing Enter: the toggle will be disabled once busy,
    // so the inner controls must already be rendered to be asserted.
    openPicker()
    fireEvent.click(customRadio())

    // The busy test's gate: hold the FIRST keypair generation open so the
    // entering window is observable.
    const subtle = crypto.subtle
    const realGenerateKey = subtle.generateKey.bind(subtle)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const spy = vi
      .spyOn(subtle, 'generateKey')
      .mockImplementation(
        (...args: Parameters<typeof realGenerateKey>) =>
          realGenerateKey(...args).then((keypair) => gate.then(() => keypair)),
      )

    try {
      fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
      submitForm()

      expect(screen.getByRole('button', { name: 'Entering…' })).toBeDisabled()
      // The disclosure toggle sits under the screen's disabled fieldset;
      // the picker's inner controls under its own `disabled` plumbing.
      expect(summaryButton()).toBeDisabled()
      expect(customRadio()).toBeDisabled()
      expect(screen.getByRole('radio', { name: en['onboarding.relaysModeDefault'] })).toBeDisabled()
      for (const box of screen.getAllByRole('checkbox')) {
        expect(box).toBeDisabled()
      }
      expect(relayAddInput()).toBeDisabled()
      expect(relayAddButton()).toBeDisabled()

      release()
      await waitFor(() => {
        expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
      })
    } finally {
      spy.mockRestore()
    }
  })

  it('persists the chosen relay after unmount + remount (opens into custom mode with it checked)', () => {
    const first = DEFAULT_RELAY_URLS[0] as string
    const { unmount } = render(<OnboardingScreen />)
    openPicker()
    fireEvent.click(customRadio())
    fireEvent.click(screen.getByRole('checkbox', { name: first }))
    expect(useSettingsStore.getState().settings.trackers).toEqual([first])

    unmount()
    render(<OnboardingScreen />)
    // The mode derives from storage alone (R4): expanding the collapsed
    // disclosure on a fresh mount opens straight into custom mode with the
    // chosen relay listed and checked.
    expect(summaryButton()).toHaveAttribute('aria-expanded', 'false')
    openPicker()
    expect(customRadio()).toBeChecked()
    expect(screen.getByRole('checkbox', { name: first })).toBeChecked()
    expect(screen.getByRole('button', { name: `Remove ${first}` })).toBeInTheDocument()
  })
})

describe('OnboardingScreen room section (issue #292, decision 1b)', () => {
  it('arrives written with the lobby default: no #lobby auto-join hint renders, only the die redraws (R3)', () => {
    render(<OnboardingScreen />)
    // Issue #313, task 6 — the collapsed disclosure opens first.
    openRoomConfig()
    // The review's default: the field arrives written with the shared
    // lobby itself — today's destination, visible from the first paint.
    expect(roomInput().value).toBe('lobby')
    const roomBody = document.getElementById('onboarding-room-body') as HTMLElement
    expect(within(roomBody).getByText('#lobby')).toBeInTheDocument()
    // Issue #313, task 5 — the live N/32 counter rides the room field too:
    // the field arrives written with `lobby` (5 raw chars).
    expect(screen.getByText('5/32')).toBeInTheDocument()
    // Issue #313, task 12 — the form-level #lobby auto-join hint is gone.
    expect(screen.queryByText(/You will join #lobby/)).not.toBeInTheDocument()
    // R3 — a re-render (the mode flip) must not redraw the default: only
    // the die rotates it.
    fireEvent.click(privateRadio())
    expect(roomInput().value).toBe('lobby')
    fireEvent.click(screen.getByRole('radio', { name: en['onboarding.roomModePublic'] }))
    expect(roomInput().value).toBe('lobby')
    // A die press replaces the default with a real drawn name.
    fireEvent.click(roomSurpriseButton())
    expect(roomInput().value).toMatch(/^[a-z]+-[a-z]+-[a-z]+-[a-z]+$/)
    // The counter survives the draw, tracking the drawn length (issue #313,
    // task 5).
    expect(screen.getByText(`${roomInput().value.length}/32`)).toBeInTheDocument()
    expect(screen.queryByText(/You will join #lobby/)).not.toBeInTheDocument()
  })

  it('a fully untouched section keeps day-one behavior: #lobby joins bare, nothing flipped (issue #396 regression pin)', async () => {
    render(<OnboardingScreen />)
    expect(useSettingsStore.getState().settings.autoJoinLobby).toBe(true)
    openRoomConfig()
    // The FULLY untouched section: the default draft AND Public AND an
    // empty password (issue #396 — the only combination still on the
    // no-choice path; the pickers decide, not the name alone).
    expect(roomInput().value).toBe('lobby')

    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    submitForm()

    await waitFor(() => {
      expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
    })
    // Day-one destination: the public #lobby joined AND focused, the
    // single join (bare — no PBKDF2 pass, the public swarm id).
    const lobbyRoomId = await deriveRoomId('lobby')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: lobbyRoomId })
    })
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
    expect(fake.configs[0]?.roomId).toBe(lobbyRoomId)
    // Not a decision-1b choice, so the setting stays on (a wiped/second
    // visit still auto-joins the lobby) — in the store AND on disk.
    expect(useSettingsStore.getState().settings.autoJoinLobby).toBe(true)
    expect(persistedSettings().autoJoinLobby).toBe(true)
  })

  it('joins the drawn room INSTEAD of #lobby and flips autoJoinLobby off (decision 1b)', async () => {
    render(<OnboardingScreen />)
    openRoomConfig()
    fireEvent.click(roomSurpriseButton())
    const drawn = roomInput().value
    expect(drawn).not.toBe('lobby')
    expect(useSettingsStore.getState().settings.autoJoinLobby).toBe(true)

    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    submitForm()

    await waitFor(() => {
      expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
    })
    const roomId = await deriveRoomId(drawn)
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: roomId })
    })
    // Exactly the drawn room, focused; the single join of the sequence.
    expect(useAppStore.getState().rooms[roomId]).toMatchObject({ name: drawn })
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
    expect(fake.configs[0]?.roomId).toBe(roomId)
    // NO `#lobby` room exists — the choice replaced it.
    for (const room of Object.values(useAppStore.getState().rooms)) {
      expect(room.name).not.toBe('lobby')
    }
    // R5 public join → the name lands in Recents (rememberRooms default on).
    expect(useAppStore.getState().recentRooms).toContain(drawn)
    // Decision 1b — the flip in the store AND under `gritos:settings`.
    expect(useSettingsStore.getState().settings.autoJoinLobby).toBe(false)
    expect(persistedSettings().autoJoinLobby).toBe(false)
  })

  it('joins the Private room WITH the password: the §9.4 id derives from name+password and Recents stay clean', async () => {
    render(<OnboardingScreen />)
    openRoomConfig()
    // A typed name — since issue #396 the default draft takes the private
    // path too (its own tests below); the typed name keeps this test on
    // the typed-name path.
    const drawn = 'cueva-secreta'
    fireEvent.change(roomInput(), { target: { value: drawn } })
    fireEvent.click(privateRadio())
    fireEvent.change(roomPasswordInput(), { target: { value: 'clave-secreta' } })
    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    submitForm()

    await waitFor(() => {
      expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
    })
    // R2 — the ordinary §9.4 password-room path: the swarm id is a function
    // of (name, password) — a wrong password could never find this swarm.
    const passwordRoomId = await deriveRoomId(drawn, 'clave-secreta')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: passwordRoomId })
    })
    expect(fake.configs[0]?.roomId).toBe(passwordRoomId)
    expect(useAppStore.getState().rooms[passwordRoomId]).toMatchObject({
      name: drawn,
      hasPassword: true,
    })
    // Issue #31 — the password-room name never enters Recents.
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(useAppStore.getState().recentRooms).toEqual([])
    // R8 — the password itself never touches settings storage.
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).not.toContain('clave-secreta')
  })

  it('refuses Enter on a Private room with an empty password: the reused alert, no identity, no join', () => {
    render(<OnboardingScreen />)
    openRoomConfig()
    // A drawn name — since issue #396 the default draft hits the Private
    // checks too (its own refusal test below); the drawn name keeps this
    // test on the drawn-name path.
    fireEvent.click(roomSurpriseButton())
    fireEvent.click(privateRadio())
    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    submitForm()

    // The parent's enter-time refusal (the picker invents no empty-password
    // alert — the roomPicker suite pins that split).
    expect(screen.getByRole('alert')).toHaveTextContent(en['settings.emptyRoomPassword'])
    expect(useAppStore.getState().identity).toBeNull()
    expect(localStorage.getItem(IDENTITY_STORAGE_KEY)).toBeNull()
    expect(fake.joinRoomFn).not.toHaveBeenCalled()
    // No half-entered state: onboarding stands, nothing busy.
    expect(screen.getByRole('button', { name: 'Enter →' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Entering…' })).not.toBeInTheDocument()
  })

  it('Surprise rotates: the LAST drawn name is the room that gets joined', async () => {
    render(<OnboardingScreen />)
    openRoomConfig()
    const initial = roomInput().value
    fireEvent.click(roomSurpriseButton())
    const afterOne = roomInput().value
    expect(afterOne).not.toBe(initial)
    fireEvent.click(roomSurpriseButton())
    const final = roomInput().value
    expect(final).not.toBe(afterOne)

    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    submitForm()

    await waitFor(() => {
      expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
    })
    // The submitted room is derived from the field's value at submit time.
    const roomId = await deriveRoomId(final)
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: roomId })
    })
    expect(useAppStore.getState().rooms[roomId]?.name).toBe(final)
    expect(fake.configs[0]?.roomId).toBe(roomId)
  })

  it('blocks Enter on an invalid room name: the reused alert, no identity, no join', () => {
    render(<OnboardingScreen />)
    openRoomConfig()
    fireEvent.change(roomInput(), { target: { value: 'no!!!' } })
    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    submitForm()

    // Two alerts carry the same reused message: the picker's per-keystroke
    // feedback and the parent's enter-time refusal (R4's popover discipline).
    const alerts = screen.getAllByRole('alert')
    expect(alerts.length).toBeGreaterThan(0)
    for (const alert of alerts) {
      expect(alert).toHaveTextContent(en['settings.invalidRoomName'])
    }
    expect(useAppStore.getState().identity).toBeNull()
    expect(localStorage.getItem(IDENTITY_STORAGE_KEY)).toBeNull()
    expect(fake.joinRoomFn).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Enter →' })).toBeEnabled()
  })

  it('keeps the disabled "Entering…" busy state while the private join is pending', async () => {
    render(<OnboardingScreen />)
    openRoomConfig()
    // A typed name — since issue #396 the default draft takes the private
    // path too; the typed name keeps this test on the typed-name path.
    fireEvent.change(roomInput(), { target: { value: 'sala-lenta' } })
    fireEvent.click(privateRadio())
    fireEvent.change(roomPasswordInput(), { target: { value: 'clave-larga' } })
    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })

    // Hold the join INSIDE the fake room's getSelf — the manager awaits it
    // before registering the connection, so `joinRoomFocused` (and the busy
    // window with it) stays open. R5 — the two PBKDF2 passes ride this
    // state; the test's gate stands in for their wall time.
    let releaseJoin!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseJoin = resolve
    })
    setJoinRoomFactory(((config: unknown, roomId: string) => {
      const room = fake.joinRoomFn(config, roomId) as unknown as FakeTrysteroRoom
      const gated = Object.create(room) as FakeTrysteroRoom
      gated.getSelf = () => gate.then(() => room.getSelf())
      return gated as unknown as FakeTrysteroRoom
    }) as unknown as TrysteroJoinRoom)

    submitForm()

    // The join started (identity created, room id derived) but is held:
    // the busy state covers it.
    await waitFor(() => {
      expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
    })
    expect(screen.getByRole('button', { name: 'Entering…' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Enter →' })).not.toBeInTheDocument()

    releaseJoin()
    await waitFor(() => {
      expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
    })
    const drawn = roomInput().value
    const roomId = await deriveRoomId(drawn, 'clave-larga')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: roomId })
    })
  })

  it('R1: a #room= deep link hides the section and keeps today’s sequence — the choice ignored, nothing flipped', async () => {
    window.history.pushState({}, '', '/#room=enlace')
    render(<OnboardingScreen />)

    // The section does not render; the linked-room hint stands alone.
    expect(screen.queryByLabelText(en['onboarding.roomNameAria'])).toBeNull()
    expect(screen.queryByRole('button', { name: en['onboarding.roomSurpriseAria'] })).toBeNull()
    // Issue #313, task 6 — the disclosure toggle (the section's visible
    // title) is gone with the section.
    expect(
      screen.queryByRole('button', { name: en['onboarding.roomConfigToggle'] }),
    ).toBeNull()
    const enterForm = screen.getByRole('form', { name: en['onboarding.formAria'] })
    expect(within(enterForm).getByText('#enlace')).toBeInTheDocument()
    // Issue #313, task 12 — the #lobby auto-join hint is gone on deep-link
    // screens too; the linked-room hint stands alone.
    expect(screen.queryByText(/You will join #lobby/)).not.toBeInTheDocument()

    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    submitForm()

    await waitFor(() => {
      expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
    })
    // Today's sequence: lobby per the DEFAULT setting + the linked room.
    const lobbyRoomId = await deriveRoomId('lobby')
    const linkedRoomId = await deriveRoomId('enlace')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: linkedRoomId })
    })
    await waitFor(() => {
      expect(fake.joinRoomFn).toHaveBeenCalledTimes(2)
    })
    expect(useAppStore.getState().rooms[lobbyRoomId]?.name).toBe('lobby')
    // Nothing flipped — in the store or on disk.
    expect(useSettingsStore.getState().settings.autoJoinLobby).toBe(true)
    expect(persistedSettings().autoJoinLobby).toBe(true)
  })
})

describe('OnboardingScreen room section — the mode pick on the default draft (issue #396, task 1)', () => {
  it('picking Private on the default draft joins the PBKDF2 private swarm and flips autoJoinLobby off (issue #396)', async () => {
    render(<OnboardingScreen />)
    openRoomConfig()
    // The name stays the prefilled default: the PICK is the choice now
    // (issue #396 — the old name-only guard silently discarded it and
    // fell through to the public lobby swarm instead).
    expect(roomInput().value).toBe('lobby')
    fireEvent.click(privateRadio())
    fireEvent.change(roomPasswordInput(), { target: { value: '123' } })
    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    submitForm()

    await waitFor(() => {
      expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
    })
    // The §9.4 password-room id — NOT the public lobby swarm id the old
    // guard dialed (a wrong/absent password could never find this swarm).
    const publicLobbyId = await deriveRoomId('lobby')
    const privateLobbyId = await deriveRoomId('lobby', '123')
    expect(privateLobbyId).not.toEqual(publicLobbyId)
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: privateLobbyId })
    })
    // Exactly one join: the chosen room INSTEAD of the auto-join (R5/R6).
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
    expect(fake.configs[0]?.roomId).toBe(privateLobbyId)
    expect(useAppStore.getState().rooms[privateLobbyId]).toMatchObject({
      name: 'lobby',
      hasPassword: true,
    })
    // Decision 1b — the choice flips the auto-join off, in the store AND
    // under `gritos:settings`.
    expect(useSettingsStore.getState().settings.autoJoinLobby).toBe(false)
    expect(persistedSettings().autoJoinLobby).toBe(false)
    // R8 — the password never touches settings storage.
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).not.toContain('123')
  })

  it('picking Sealed on the default draft joins the sealed swarm via the options object (issue #396)', async () => {
    render(<OnboardingScreen />)
    openRoomConfig()
    expect(roomInput().value).toBe('lobby')
    fireEvent.click(sealedRadio())
    fireEvent.change(roomPasswordInput(), { target: { value: '456' } })
    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    submitForm()

    await waitFor(() => {
      expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
    })
    // The options-object join is observable through the id: the sealed
    // prefix — NOT the public lobby id and NOT the §9.4 password id (a
    // positional password would have dialed that swarm instead).
    const publicLobbyId = await deriveRoomId('lobby')
    const sealedLobbyId = await deriveSealedRoomId('lobby')
    expect(sealedLobbyId).not.toEqual(publicLobbyId)
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: sealedLobbyId })
    })
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
    expect(fake.configs[0]?.roomId).toBe(sealedLobbyId)
    expect(useAppStore.getState().rooms[sealedLobbyId]).toMatchObject({
      name: 'lobby',
      sealed: true,
      hasPassword: false,
    })
    // Decision 1b flips for a pick on the default draft too.
    expect(useSettingsStore.getState().settings.autoJoinLobby).toBe(false)
    expect(persistedSettings().autoJoinLobby).toBe(false)
  })

  it('a secret mode on the default draft with an empty password refuses Enter: the reused alert, no identity, no join, nothing flipped (issue #396)', async () => {
    render(<OnboardingScreen />)
    openRoomConfig()
    expect(roomInput().value).toBe('lobby')
    fireEvent.click(privateRadio())
    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    submitForm()

    // The parent's enter-time refusal now fires on the default draft too
    // (issue #396 — it previously sat behind the name-only guard and never
    // ran there): the reused settings.emptyRoomPassword inline error,
    // BEFORE the identity exists — the no-half-entered discipline.
    expect(screen.getByRole('alert')).toHaveTextContent(en['settings.emptyRoomPassword'])
    expect(useAppStore.getState().identity).toBeNull()
    expect(localStorage.getItem(IDENTITY_STORAGE_KEY)).toBeNull()
    expect(fake.joinRoomFn).not.toHaveBeenCalled()
    // Nothing flipped — the untouched-section behavior stays intact.
    expect(useSettingsStore.getState().settings.autoJoinLobby).toBe(true)
    expect(persistedSettings().autoJoinLobby).toBe(true)
    expect(screen.getByRole('button', { name: 'Enter →' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Entering…' })).not.toBeInTheDocument()

    // Sealed refuses the same way (the mode flip clears the stale refusal
    // first — the draft-handler contract, unchanged).
    fireEvent.click(sealedRadio())
    expect(screen.queryByRole('alert')).toBeNull()
    submitForm()
    expect(screen.getByRole('alert')).toHaveTextContent(en['settings.emptyRoomPassword'])
    expect(useAppStore.getState().identity).toBeNull()
    expect(fake.joinRoomFn).not.toHaveBeenCalled()
    expect(useSettingsStore.getState().settings.autoJoinLobby).toBe(true)
  })
})

describe('OnboardingScreen room section — the sealed segment (issue #294, task 8)', () => {
  it('picking Sealed shows only the single sealed hint and the reused passphrase row — never the metadata note or the password-room promise', () => {
    render(<OnboardingScreen />)
    openRoomConfig()

    // Issue #313, task 12 — no #lobby auto-join hint renders on onboarding.
    expect(screen.queryByText(/You will join #lobby/)).not.toBeInTheDocument()
    fireEvent.click(sealedRadio())

    expect(sealedRadio()).toBeChecked()
    // Issue #313, task 10 — only the single concise sealed hint renders in
    // RoomPicker; `sidebar.sealedMetadataNote` stays on JoinRoomPopover.
    expect(screen.getByText(en['sidebar.sealedRoomHint'])).toBeInTheDocument()
    expect(screen.queryByText(en['sidebar.sealedMetadataNote'])).toBeNull()
    expect(roomPasswordInput()).toBeInTheDocument()
    // The popover's exact omission, mirrored: the encrypted-room hint is
    // the password room's promise and is false in a sealed room.
    expect(screen.queryByText(en['settings.encryptedRoomHint'])).toBeNull()
    // The die still redraws under Sealed (name guessability = findability;
    // R3 unchanged).
    fireEvent.click(roomSurpriseButton())
    expect(roomInput().value).toMatch(/^[a-z]+-[a-z]+-[a-z]+-[a-z]+$/)
    expect(roomInput().value).not.toBe('lobby')
  })

  it('refuses Enter on a sealed room with an empty passphrase: the reused alert, no identity, no join', () => {
    render(<OnboardingScreen />)
    openRoomConfig()
    // A drawn name — since issue #396 the default draft hits the sealed
    // checks too (its own refusal test below); the drawn name keeps this
    // test on the drawn-name path.
    fireEvent.click(roomSurpriseButton())
    fireEvent.click(sealedRadio())
    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    submitForm()

    // The parent's enter-time refusal (the reused settings.emptyRoomPassword
    // inline error), BEFORE the identity exists — no half-entered state.
    expect(screen.getByRole('alert')).toHaveTextContent(en['settings.emptyRoomPassword'])
    expect(useAppStore.getState().identity).toBeNull()
    expect(localStorage.getItem(IDENTITY_STORAGE_KEY)).toBeNull()
    expect(fake.joinRoomFn).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Enter →' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Entering…' })).not.toBeInTheDocument()
  })

  it('joins the sealed room via the options object: the sealed-prefix swarm, the store flagged, Recents clean, nothing persisted', async () => {
    render(<OnboardingScreen />)
    openRoomConfig()
    const drawn = 'bodega-sellada'
    fireEvent.change(roomInput(), { target: { value: drawn } })
    fireEvent.click(sealedRadio())
    fireEvent.change(roomPasswordInput(), { target: { value: 'frase-secreta' } })
    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    submitForm()

    await waitFor(() => {
      expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
    })
    // The options-object join is observable through the id: the sealed
    // prefix — NOT the public id and NOT the §9.4 password id (a positional
    // password would have dialed that swarm instead).
    const sealedRoomId = await deriveSealedRoomId(drawn)
    const publicRoomId = await deriveRoomId(drawn)
    const passwordRoomId = await deriveRoomId(drawn, 'frase-secreta')
    expect(sealedRoomId).not.toEqual(publicRoomId)
    expect(sealedRoomId).not.toEqual(passwordRoomId)
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: sealedRoomId })
    })
    expect(fake.configs[0]?.roomId).toBe(sealedRoomId)
    expect(useAppStore.getState().rooms[sealedRoomId]).toMatchObject({
      name: drawn,
      sealed: true,
      hasPassword: false,
    })
    // Issue #31 — a sealed join's name never enters Recents (the manager's
    // purge; the same discipline as a private join).
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(useAppStore.getState().recentRooms).toEqual([])
    // R8 — the passphrase never lands anywhere: not in the settings store,
    // not in any localStorage key, not in the URL.
    expect(useSettingsStore.getState().settings.autoJoinLobby).toBe(false)
    expect(localStorage.getItem(SETTINGS_STORAGE_KEY)).not.toContain('frase-secreta')
    for (const key of Object.keys(localStorage)) {
      expect(localStorage.getItem(key)).not.toContain('frase-secreta')
    }
    expect(window.location.hash).not.toContain('frase-secreta')
  })

  it('the random generator works on sealed: the drawn name is the room that gets joined (sealed derivation)', async () => {
    render(<OnboardingScreen />)
    openRoomConfig()
    // Sealed FIRST, then the die — the draw must survive the mode.
    fireEvent.click(sealedRadio())
    fireEvent.click(roomSurpriseButton())
    const drawn = roomInput().value
    expect(drawn).not.toBe('lobby')
    fireEvent.change(roomPasswordInput(), { target: { value: 'frase' } })

    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    submitForm()

    await waitFor(() => {
      expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
    })
    const sealedRoomId = await deriveSealedRoomId(drawn)
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: sealedRoomId })
    })
    expect(useAppStore.getState().rooms[sealedRoomId]).toMatchObject({ name: drawn, sealed: true })
    expect(fake.configs[0]?.roomId).toBe(sealedRoomId)
  })

  it('R1 stays sealed-aware: a flagged link still owns the join — the picker never renders, nothing flipped', async () => {
    window.history.pushState({}, '', '/#room=enlace&s=1')
    render(<OnboardingScreen />)

    // The section (its three segments included) does not render; the
    // linked-room hint and the sealed prompt stand alone — the picker's
    // selection cannot fight the prompt flow (Task 5 owns the join).
    expect(screen.queryByLabelText(en['onboarding.roomNameAria'])).toBeNull()
    expect(screen.queryByRole('radio', { name: en['sidebar.sealedRoomLabel'] })).toBeNull()
    // Issue #313, task 6 — the disclosure toggle is gone with the section.
    expect(
      screen.queryByRole('button', { name: en['onboarding.roomConfigToggle'] }),
    ).toBeNull()
    const enterForm = screen.getByRole('form', { name: en['onboarding.formAria'] })
    expect(within(enterForm).getByText('#enlace')).toBeInTheDocument()
    expect(screen.getByText(en['chat.sealedDeepLinkPrompt'])).toBeInTheDocument()

    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    // Empty link passphrase: the reused refusal, before any join.
    submitForm()
    expect(screen.getByRole('alert')).toHaveTextContent(en['settings.emptyRoomPassword'])
    expect(fake.joinRoomFn).not.toHaveBeenCalled()

    fireEvent.change(roomPasswordInput(), { target: { value: 'frase' } })
    submitForm()

    await waitFor(() => {
      expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
    })
    // Today's sequence + the sealed carry-through: lobby per the DEFAULT
    // setting (nothing flipped — the link screen never makes a 1b choice)
    // and then the LINKED room joined SEALED.
    const lobbyRoomId = await deriveRoomId('lobby')
    const linkedSealedId = await deriveSealedRoomId('enlace')
    await waitFor(() => {
      expect(fake.joinRoomFn).toHaveBeenCalledTimes(2)
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: linkedSealedId })
    })
    expect(useAppStore.getState().rooms[lobbyRoomId]?.name).toBe('lobby')
    expect(useAppStore.getState().rooms[linkedSealedId]).toMatchObject({
      name: 'enlace',
      sealed: true,
    })
    expect(useSettingsStore.getState().settings.autoJoinLobby).toBe(true)
    expect(persistedSettings().autoJoinLobby).toBe(true)
    expect(window.location.hash).toBe('')
  })
})

describe('OnboardingScreen room section — the collapsed disclosure (issue #313, task 6)', () => {
  it('the room configuration arrives collapsed: the toggle carries the APG wiring and the body is absent on mount', () => {
    render(<OnboardingScreen />)

    const toggle = screen.getByRole('button', { name: en['onboarding.roomConfigToggle'] })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveAttribute('aria-controls', 'onboarding-room-body')
    // type="button": the section rides inside the enter form, and the
    // toggle must never submit it.
    expect(toggle).toHaveAttribute('type', 'button')
    // Nothing of the body leaks while collapsed (scoped to the enter form,
    // since the side OnboardingSummary always previews the active room).
    const enterForm = screen.getByRole('form', { name: en['onboarding.formAria'] })
    expect(document.getElementById('onboarding-room-body')).toBeNull()
    expect(screen.queryByLabelText(en['onboarding.roomNameAria'])).toBeNull()
    expect(screen.queryByText('5/32')).toBeNull()
    expect(within(enterForm).queryByText('#lobby')).toBeNull()
  })

  it('expanding reveals the prefilled lobby draft: the #lobby preview and the live 5/32 counter', () => {
    render(<OnboardingScreen />)
    openRoomConfig()

    const roomBody = document.getElementById('onboarding-room-body') as HTMLElement
    expect(screen.getByLabelText(en['onboarding.roomNameAria'])).toHaveValue('lobby')
    expect(within(roomBody).getByText('#lobby')).toBeInTheDocument()
    expect(within(roomBody).getByText('5/32')).toBeInTheDocument()
  })

  it('a refused enter re-opens the collapsed disclosure: the empty-password alert AND the password row are visible', () => {
    render(<OnboardingScreen />)
    openRoomConfig()
    // Draw a name (a real choice) and pick Private, then collapse again:
    // the empty password is a latent enter-time refusal behind the toggle.
    fireEvent.click(roomSurpriseButton())
    fireEvent.click(privateRadio())
    openRoomConfig() // collapse
    expect(screen.queryByLabelText(en['sidebar.roomPasswordAria'])).toBeNull()

    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
    submitForm()

    // The parent's enter-time refusal renders — and `hasError` forces the
    // disclosure back open, so the cause (the empty password row) is
    // reachable without a click.
    expect(screen.getByRole('alert')).toHaveTextContent(en['settings.emptyRoomPassword'])
    expect(screen.getByLabelText(en['sidebar.roomPasswordAria'])).toBeInTheDocument()
    expect(screen.getByRole('button', { name: en['onboarding.roomConfigToggle'] })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    // The no-half-entered discipline: identity untouched, nothing joined.
    expect(useAppStore.getState().identity).toBeNull()
    expect(localStorage.getItem(IDENTITY_STORAGE_KEY)).toBeNull()
    expect(fake.joinRoomFn).not.toHaveBeenCalled()
  })

  it('the disclosure toggle disables while "Entering…" (the enter sequence busy flag)', async () => {
    render(<OnboardingScreen />)

    // The busy test's gate: hold the FIRST keypair generation open so the
    // entering window is observable.
    const subtle = crypto.subtle
    const realGenerateKey = subtle.generateKey.bind(subtle)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const spy = vi
      .spyOn(subtle, 'generateKey')
      .mockImplementation(
        (...args: Parameters<typeof realGenerateKey>) =>
          realGenerateKey(...args).then((keypair) => gate.then(() => keypair)),
      )

    try {
      fireEvent.change(input(), { target: { value: 'zorro-bravo' } })
      submitForm()

      expect(screen.getByRole('button', { name: 'Entering…' })).toBeDisabled()
      expect(screen.getByRole('button', { name: en['onboarding.roomConfigToggle'] })).toBeDisabled()

      release()
      await waitFor(() => {
        expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
      })
    } finally {
      spy.mockRestore()
    }
  })
})

describe('OnboardingScreen column order and form-associated Enter button (issue #313, task 13 / #425, task 7)', () => {
  it('places primary Enter → right after Nickname and tucks Room/Relay configuration into the customization section below', () => {
    render(<OnboardingScreen />)

    const nicknameField = input()
    const roomToggle = screen.getByRole('button', { name: en['onboarding.roomConfigToggle'] })
    const relayToggle = summaryButton()
    const enterButton = screen.getByRole('button', { name: en['onboarding.enterButton'] })
    const enterForm = screen.getByRole('form', { name: en['onboarding.formAria'] })

    // Document order: Nickname → Enter → → Room configuration → Relay configuration.
    expect(nicknameField.compareDocumentPosition(enterButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    expect(enterButton.compareDocumentPosition(roomToggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    expect(roomToggle.compareDocumentPosition(relayToggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )

    // RelayPicker stays outside the enter form (no nested-form hazard), while
    // Enter → stays associated with the enter form via HTML5 `form="..."`.
    expect(enterForm.contains(relayToggle)).toBe(false)
    expect(enterForm.contains(enterButton)).toBe(true)
    expect(enterForm).toHaveAttribute('id', 'onboarding-enter-form')
    expect(enterButton).toHaveAttribute('type', 'submit')
    expect(enterButton).toHaveAttribute('form', 'onboarding-enter-form')
    expect((enterButton as HTMLButtonElement).form).toBe(enterForm)
  })

  it('frames the primary flow in a hero card with a live destination chip that tracks room and mode changes (issue #425, task 7)', () => {
    render(<OnboardingScreen />)
    const enterForm = screen.getByRole('form', { name: en['onboarding.formAria'] })
    const heroCard = enterForm.parentElement as HTMLElement

    expect(heroCard).toHaveClass('rounded-2xl', 'border', 'bg-surface', 'shadow-elevated-md')
    expect(within(enterForm).getByText(`#lobby · ${en['onboarding.roomModePublic']}`)).toBeInTheDocument()
    expect(within(heroCard).getByText(en['onboarding.customizeHeading'])).toBeInTheDocument()

    openRoomConfig()
    fireEvent.change(roomInput(), { target: { value: 'campfire' } })
    fireEvent.click(sealedRadio())
    expect(
      within(enterForm).getByText(`#campfire · ${en['sidebar.sealedRoomLabel']}`),
    ).toBeInTheDocument()
  })

  it('clicking Enter → submits the form via form="onboarding-enter-form", creating the identity and joining #lobby', async () => {
    render(<OnboardingScreen />)
    fireEvent.change(input(), { target: { value: 'zorro-bravo' } })

    fireEvent.click(screen.getByRole('button', { name: en['onboarding.enterButton'] }))

    await waitFor(() => {
      expect(useAppStore.getState().identity?.nickname).toBe('zorro-bravo')
    })
    const lobbyRoomId = await deriveRoomId('lobby')
    await waitFor(() => {
      expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: lobbyRoomId })
    })
    expect(useAppStore.getState().rooms[lobbyRoomId]?.name).toBe('lobby')
  })

  it('submitting a manual relay inside RelayPicker never submits onboarding or joins a room', () => {
    render(<OnboardingScreen />)
    const enterForm = screen.getByRole('form', { name: en['onboarding.formAria'] })
    openPicker()
    fireEvent.click(customRadio())

    const relayForm = relayAddInput().form
    expect(relayForm).not.toBeNull()
    expect(relayForm).not.toBe(enterForm)
    expect(enterForm.contains(relayForm)).toBe(false)

    // Submitting via the manual-entry Add button must not submit onboarding.
    fireEvent.change(relayAddInput(), { target: { value: 'wss://relay.example' } })
    fireEvent.click(relayAddButton())

    // Submitting RelayPicker's manual-entry form directly (e.g. pressing Enter
    // inside the relay URL input) must also never submit onboarding.
    fireEvent.change(relayAddInput(), { target: { value: 'wss://second.example' } })
    fireEvent.submit(relayForm as HTMLFormElement)

    expect(useSettingsStore.getState().settings.trackers).toEqual([
      'wss://relay.example',
      'wss://second.example',
    ])
    expect(useAppStore.getState().identity).toBeNull()
    expect(localStorage.getItem(IDENTITY_STORAGE_KEY)).toBeNull()
    expect(fake.joinRoomFn).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: en['onboarding.enterButton'] })).toBeEnabled()
  })
})

describe('OnboardingScreen configuration summary (issue #313, task 14)', () => {
  const summaryAside = (heading: string = en['onboarding.summaryHeading']) =>
    screen.getByRole('complementary', { name: heading })

  it('renders <aside aria-label="Summary"> with initial preloaded nickname, #lobby, Public, and Default relays', () => {
    render(<OnboardingScreen />)
    const initialNick = input().value
    const aside = summaryAside()
    const summary = within(aside)

    expect(summary.getByRole('heading', { level: 2, name: en['onboarding.summaryHeading'] })).toBeInTheDocument()
    expect(summary.getByText(en['onboarding.summaryNickname'])).toBeInTheDocument()
    expect(summary.getByText(initialNick)).toBeInTheDocument()
    expect(summary.getByText(en['onboarding.summaryRoom'])).toBeInTheDocument()
    expect(summary.getByText('#lobby')).toBeInTheDocument()
    expect(summary.getByText(en['onboarding.summaryMode'])).toBeInTheDocument()
    expect(summary.getByText(en['onboarding.roomModePublic'])).toBeInTheDocument()
    expect(summary.getByText(en['onboarding.summaryRelays'])).toBeInTheDocument()
    expect(summary.getByText(en['onboarding.relaysModeDefault'])).toBeInTheDocument()
    expect(summary.queryByText(en['onboarding.summaryIce'])).not.toBeInTheDocument()
    expect(summary.queryByRole('list')).not.toBeInTheDocument()
  })

  it('clearing nickname shows Random in the summary and typing updates it normalized', () => {
    render(<OnboardingScreen />)
    const summary = within(summaryAside())

    fireEvent.change(input(), { target: { value: '' } })
    expect(summary.getByText(en['onboarding.summaryRandom'])).toBeInTheDocument()

    fireEvent.change(input(), { target: { value: '   ' } })
    expect(summary.getByText(en['onboarding.summaryRandom'])).toBeInTheDocument()

    fireEvent.change(input(), { target: { value: '  zorro   bravo ' } })
    expect(summary.getByText('zorro bravo')).toBeInTheDocument()
    expect(summary.queryByText(en['onboarding.summaryRandom'])).not.toBeInTheDocument()
  })

  it('updates Room and Mode live for Private/Sealed rooms and never renders passwords or passphrases (R8)', () => {
    render(<OnboardingScreen />)
    const aside = summaryAside()
    const summary = within(aside)

    openRoomConfig()
    // The summary keeps its name-keyed display (unchanged by issue #396,
    // which corrected the ENTER guard only): an untouched lobby default
    // shows #lobby/Public even with a mode picked.
    fireEvent.click(privateRadio())
    expect(summary.getByText('#lobby')).toBeInTheDocument()
    expect(summary.getByText(en['onboarding.roomModePublic'])).toBeInTheDocument()

    // Editing room name + Private updates Room (normalized) and Mode live.
    fireEvent.change(roomInput(), { target: { value: ' My Secret Room ' } })
    fireEvent.change(roomPasswordInput(), { target: { value: 'super-secret-pass' } })
    expect(summary.getByText('#my-secret-room')).toBeInTheDocument()
    expect(summary.getByText(en['onboarding.roomModePrivate'])).toBeInTheDocument()
    expect(aside.textContent).not.toContain('super-secret-pass')

    // Switching to Sealed updates Mode live and never leaks the passphrase.
    fireEvent.click(sealedRadio())
    fireEvent.change(roomPasswordInput(), { target: { value: 'sealed-passphrase-99' } })
    expect(summary.getByText('#my-secret-room')).toBeInTheDocument()
    expect(summary.getByText(en['sidebar.sealedRoomLabel'])).toBeInTheDocument()
    expect(aside.textContent).not.toContain('sealed-passphrase-99')
  })

  it('renders an em dash (—) in the summary when the room name draft is invalid', () => {
    render(<OnboardingScreen />)
    const summary = within(summaryAside())

    openRoomConfig()
    fireEvent.change(roomInput(), { target: { value: 'no!!!' } })
    expect(summary.getByText('—')).toBeInTheDocument()
  })

  it('with autoJoinLobby off and the default room draft, shows None for Room and omits Mode', () => {
    useSettingsStore.getState().setSettings({ autoJoinLobby: false })
    render(<OnboardingScreen />)
    const summary = within(summaryAside())

    expect(summary.getByText(en['onboarding.summaryNone'])).toBeInTheDocument()
    expect(summary.queryByText('#lobby')).not.toBeInTheDocument()
    expect(summary.queryByText(en['onboarding.summaryMode'])).not.toBeInTheDocument()
  })

  it('updates Relays live as custom relays are added and restores Default when switching back', () => {
    render(<OnboardingScreen />)
    const summary = within(summaryAside())

    openPicker()
    fireEvent.click(customRadio())

    fireEvent.change(relayAddInput(), { target: { value: 'wss://relay-one.example' } })
    fireEvent.click(relayAddButton())
    expect(summary.getByText('1 custom')).toBeInTheDocument()
    expect(summary.getByText('relay-one.example')).toBeInTheDocument()

    fireEvent.change(relayAddInput(), { target: { value: 'wss://relay-two.example:8443/nostr' } })
    fireEvent.click(relayAddButton())
    expect(summary.getByText('2 custom')).toBeInTheDocument()
    expect(summary.getByText('relay-one.example')).toBeInTheDocument()
    expect(summary.getByText('relay-two.example:8443')).toBeInTheDocument()

    // Returning to Default clears the custom list and restores "Default".
    fireEvent.click(screen.getByRole('radio', { name: en['onboarding.relaysModeDefault'] }))
    expect(summary.getByText(en['onboarding.relaysModeDefault'])).toBeInTheDocument()
    expect(summary.queryByText('relay-one.example')).not.toBeInTheDocument()
    expect(summary.queryByRole('list')).not.toBeInTheDocument()
  })

  it('reflects #room=enlace (Public) and #room=enlace&s=1 (Sealed) deep links', () => {
    window.history.pushState({}, '', '/#room=enlace')
    const { unmount } = render(<OnboardingScreen />)
    const publicSummary = within(summaryAside())
    expect(publicSummary.getByText('#enlace')).toBeInTheDocument()
    expect(publicSummary.getByText(en['onboarding.roomModePublic'])).toBeInTheDocument()
    unmount()

    window.history.pushState({}, '', '/#room=enlace&s=1')
    render(<OnboardingScreen />)
    const sealedSummary = within(summaryAside())
    expect(sealedSummary.getByText('#enlace')).toBeInTheDocument()
    expect(sealedSummary.getByText(en['sidebar.sealedRoomLabel'])).toBeInTheDocument()
  })

  it('surfaces the ICE row when custom iceServers are configured in settings', () => {
    useSettingsStore.getState().setSettings({
      iceServers: [{ urls: 'stun:stun.custom.example:3478' }],
    })
    render(<OnboardingScreen />)
    const summary = within(summaryAside())

    expect(summary.getByText(en['onboarding.summaryIce'])).toBeInTheDocument()
    expect(summary.getByText('1 custom')).toBeInTheDocument()
  })

  it('translates the summary heading, labels, and values live when switching locale to es', () => {
    useSettingsStore.getState().setSettings({
      trackers: ['wss://relay-one.example', 'wss://relay-two.example'],
      iceServers: [{ urls: 'stun:stun.custom.example:3478' }],
    })
    render(<OnboardingScreen />)
    fireEvent.change(input(), { target: { value: '' } })

    fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), {
      target: { value: 'es' },
    })

    const summary = within(summaryAside(es['onboarding.summaryHeading']))
    expect(
      summary.getByRole('heading', { level: 2, name: es['onboarding.summaryHeading'] }),
    ).toBeInTheDocument()
    expect(summary.getByText(es['onboarding.summaryNickname'])).toBeInTheDocument()
    expect(summary.getByText(es['onboarding.summaryRandom'])).toBeInTheDocument()
    expect(summary.getByText(es['onboarding.summaryRoom'])).toBeInTheDocument()
    expect(summary.getByText('#lobby')).toBeInTheDocument()
    expect(summary.getByText(es['onboarding.summaryMode'])).toBeInTheDocument()
    expect(summary.getByText(es['onboarding.roomModePublic'])).toBeInTheDocument()
    expect(summary.getByText(es['onboarding.summaryRelays'])).toBeInTheDocument()
    expect(summary.getByText('2 personalizados')).toBeInTheDocument()
    expect(summary.getByText(es['onboarding.summaryIce'])).toBeInTheDocument()
    expect(summary.getByText('1 personalizado')).toBeInTheDocument()
  })

  it('renders a 32-character room name in full inside the summary without truncation (issue #313, task 16)', () => {
    render(<OnboardingScreen />)
    const summary = within(summaryAside())

    openRoomConfig()
    const maxLenRoom = 'abcdefghijklmnopqrstuvwxyz012345'
    fireEvent.change(roomInput(), { target: { value: maxLenRoom } })

    const roomValue = summary.getByText(`#${maxLenRoom}`)
    expect(roomValue).toBeInTheDocument()
    expect(roomValue).toHaveClass('break-all')
    expect(roomValue).not.toHaveClass('truncate')
  })

  it('bolds the summary heading without losing the rest of its classes (issue #350)', () => {
    render(<OnboardingScreen />)
    const summary = within(summaryAside())

    const heading = summary.getByRole('heading', {
      level: 2,
      name: en['onboarding.summaryHeading'],
    })
    expect(heading).toHaveClass('font-bold')
    expect(heading).not.toHaveClass('font-medium')
    expect(heading).toHaveClass('mb-2.5')
    expect(heading).toHaveClass('text-xs')
    expect(heading).toHaveClass('text-muted')
  })
})
