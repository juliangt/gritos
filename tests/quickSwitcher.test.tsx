// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ChatLayout } from '../src/components/chat/ChatLayout'
import App from '../src/App'
import { resetManagerForTests } from '../src/lib/p2p/roomManager'
import {
  INITIAL_APP_STATE,
  useAppStore,
  type ActiveView,
  type DmChannel,
  type Identity,
  type Room,
} from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { useUiStore } from '../src/stores/useUiStore'
import { installFakeTrystero } from './fakeTrystero'

/**
 * Audit item E3 (P1) — the keyboard-first navigation layer: Ctrl/Cmd+K
 * opens the quick switcher (a type-to-filter Modal over `switcherEntries` —
 * rooms + DMs — with arrow-cycled highlight, Enter switching through the
 * same `setActiveView` action the sidebar rows use, Esc/backdrop close and
 * the focus on the filter input), Alt+↑/↓ cycles the active ROOMS (skipped
 * while typing in an input/textarea/select, never entering a DM channel),
 * the Ctrl/Cmd+B sidebar toggle keeps working next to them, and the
 * quick-switcher modal stacks over the mobile drawer with Esc closing
 * topmost-first.
 */

const DIALOG_NAME = 'Quick switcher'
const INPUT_NAME = 'Filter rooms and direct messages'
const TOGGLE_NAME = 'Show or hide the sidebar'

beforeEach(() => {
  localStorage.clear()
  useSettingsStore.getState().resetSettings()
  useSettingsStore.getState().setSettings({ autoJoinLobby: false })
  useAppStore.setState(useAppStore.getInitialState())
  useUiStore.setState({ sidebarCollapsed: false })
})

afterEach(() => {
  cleanup()
  resetManagerForTests()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const IDENTITY: Identity = {
  nickname: 'zorro-bravo',
  fingerprint: 'A31F 09BC 77D2 4E5A',
  createdAt: 1_700_000_000_000,
}

function makeRoom(overrides: Partial<Room> = {}): Room {
  return {
    id: 'room-lobby',
    name: 'lobby',
    hasPassword: false,
    status: 'connected',
    peers: [],
    messages: [],
    typing: {},
    unread: 0,
    fifoTrimmed: false,
    expiredCount: 0,
    recoveredCount: 0,
    historyAskDismissed: false,
    ...overrides,
  }
}

function makeChannel(overrides: Partial<DmChannel> = {}): DmChannel {
  return {
    peerId: 'dm-peer-1',
    peerNick: 'luna-cauta',
    peerFingerprint: null,
    messages: [],
    unread: 0,
    expiredCount: 0,
    available: true,
    typing: {},
    keyChanged: false,
    verified: false,
    compat: 'compatible',
    ...overrides,
  }
}

interface Seed {
  rooms?: Room[]
  dms?: DmChannel[]
  manualDms?: DmChannel[]
  activeView?: ActiveView | null
}

/** Replaces the whole app state with the given conversations. */
function seedStore(seed: Seed): void {
  useAppStore.setState({
    ...INITIAL_APP_STATE,
    identity: IDENTITY,
    rooms: Object.fromEntries((seed.rooms ?? []).map((room) => [room.id, room])),
    dms: Object.fromEntries((seed.dms ?? []).map((channel) => [channel.peerId, channel])),
    manualDms: Object.fromEntries(
      (seed.manualDms ?? []).map((channel) => [channel.peerId, channel]),
    ),
    activeView: seed.activeView ?? null,
  })
}

const FULL_SEED: Seed = {
  rooms: [
    makeRoom({ id: 'room-lobby', unread: 2 }),
    makeRoom({ id: 'room-dev', name: 'dev', unread: 3 }),
    makeRoom({ id: 'room-secret', name: 'secret', unread: 0, hasPassword: true }),
  ],
  dms: [makeChannel({ peerId: 'dm-peer-1', unread: 1 })],
  manualDms: [makeChannel({ peerId: 'manual:nix', peerNick: 'nix-remota', unread: 4, manual: true })],
  activeView: { kind: 'room', id: 'room-lobby' },
}

function pressCombo(
  key: string,
  modifiers: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean } = {},
) {
  fireEvent.keyDown(window, { key, ...modifiers })
}

function openWithCtrlK() {
  pressCombo('k', { ctrlKey: true })
  return screen.getByRole('dialog', { name: DIALOG_NAME })
}

/** The switcher's option rows (listbox options, rooms first, DMs after). */
function options(): HTMLElement[] {
  const listbox = screen.getByRole('listbox', { name: 'Rooms and direct messages' })
  return Array.from(within(listbox).getAllByRole('option'))
}

/** A row's conversation label — its first child span (the Badge rides after). */
function rowLabel(row: HTMLElement): string | null {
  return row.firstElementChild?.textContent ?? null
}

function listbox(): HTMLElement {
  return screen.getByRole('listbox', { name: 'Rooms and direct messages' })
}

/** The one highlighted row (scoped to the switcher listbox: the composer's
 * TTL <select> also exposes native role="option" nodes). */
function highlighted(): HTMLElement {
  const selected = within(listbox()).getAllByRole('option', { selected: true })
  expect(selected).toHaveLength(1)
  return selected[0] as HTMLElement
}

describe('Quick switcher: Ctrl/Cmd+K open + focus (audit E3)', () => {
  it('opens with Ctrl+K and puts the focus on the filter input', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)
    expect(screen.queryByRole('dialog', { name: DIALOG_NAME })).not.toBeInTheDocument()

    const dialog = openWithCtrlK()
    const input = screen.getByRole('combobox', { name: INPUT_NAME })
    // The Modal focus trap drops the initial focus on the panel's first
    // focusable element — the filter input — with no autoFocus needed.
    expect(document.activeElement).toBe(input)
    expect(input).toHaveAttribute('aria-controls', 'quick-switcher-listbox')
    expect(input).toHaveAttribute('aria-expanded', 'true')
    expect(dialog).toBeInTheDocument()
  })

  it('opens with Cmd+K too (the mac modifier)', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)
    pressCombo('k', { metaKey: true })
    expect(screen.getByRole('dialog', { name: DIALOG_NAME })).toBeInTheDocument()
  })

  it('opens when clicking the sidebar Quick search button (issue #425, task 4)', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)
    fireEvent.click(screen.getByRole('button', { name: 'Quick search…' }))
    expect(screen.getByRole('dialog', { name: DIALOG_NAME })).toBeInTheDocument()
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: INPUT_NAME }))
  })

  it('lists rooms first, DM channels after, highlighting the first row', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)
    openWithCtrlK()

    const rows = options()
    expect(rows.map(rowLabel)).toEqual(['#lobby', '#dev', '#secret', 'luna-cauta', 'nix-remota'])
    // The highlight starts at the first row and is announced through the
    // input's aria-activedescendant (the slash-popup combobox contract).
    expect(document.activeElement).toHaveAttribute('aria-activedescendant', 'quick-switcher-option-0')
    expect(rows[0]).toHaveAttribute('aria-selected', 'true')
  })

  it('carries the per-row unread badges', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)
    openWithCtrlK()

    const rows = options()
    expect(within(rows[0] as HTMLElement).getByText('2')).toBeInTheDocument()
    expect(within(rows[1] as HTMLElement).getByText('3')).toBeInTheDocument()
    expect(within(rows[3] as HTMLElement).getByText('1')).toBeInTheDocument()
  })
})

describe('Quick switcher: type-to-filter (audit E3)', () => {
  it('narrows the list case-insensitively over rooms and DMs', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)
    openWithCtrlK()
    const input = screen.getByRole('combobox', { name: INPUT_NAME })

    // Case-insensitive room-name substring.
    fireEvent.change(input, { target: { value: 'DEV' } })
    expect(options().map(rowLabel)).toEqual(['#dev'])
    // The '#' prefix matches too (the label embeds the name)…
    fireEvent.change(input, { target: { value: '#sec' } })
    expect(options().map(rowLabel)).toEqual(['#secret'])
    // …and DM nicks filter the same way.
    fireEvent.change(input, { target: { value: 'cauta' } })
    expect(options().map(rowLabel)).toEqual(['luna-cauta'])
    // The highlight restarts on the first row of every filter change.
    expect(document.activeElement).toHaveAttribute('aria-activedescendant', 'quick-switcher-option-0')
  })

  it('shows the no-match empty state and no options for a dead filter', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)
    openWithCtrlK()
    const input = screen.getByRole('combobox', { name: INPUT_NAME })

    fireEvent.change(input, { target: { value: 'zzz' } })

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(screen.getByText('No rooms or messages match "zzz"')).toBeInTheDocument()
    // With no listbox there is no activedescendant to announce.
    expect(input).toHaveAttribute('aria-expanded', 'false')
    expect(input).not.toHaveAttribute('aria-activedescendant')
  })

  it('reuses the header switcher wording when nothing is open at all', () => {
    seedStore({})
    render(<ChatLayout />)
    openWithCtrlK()

    expect(
      screen.getByText(
        'No open rooms or direct messages yet — join one from the sidebar (Ctrl/Cmd+B).',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByRole('option')).not.toBeInTheDocument()
  })

  it('starts a fresh query on every reopen (content unmounts while closed)', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)

    pressCombo('k', { ctrlKey: true })
    fireEvent.change(screen.getByRole('combobox', { name: INPUT_NAME }), {
      target: { value: 'dev' },
    })
    expect(options()).toHaveLength(1)
    fireEvent.keyDown(screen.getByRole('combobox', { name: INPUT_NAME }), { key: 'Escape' })

    expect(screen.queryByRole('dialog', { name: DIALOG_NAME })).not.toBeInTheDocument()
    pressCombo('k', { ctrlKey: true })
    const reopened = screen.getByRole('combobox', { name: INPUT_NAME })
    expect(reopened).toHaveValue('')
    expect(options()).toHaveLength(5)
  })
})

describe('Quick switcher: switching (audit E3)', () => {
  it('Enter switches to the highlighted room, clears its badge and closes', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)
    openWithCtrlK()
    const input = screen.getByRole('combobox', { name: INPUT_NAME })

    fireEvent.change(input, { target: { value: 'dev' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    // The sidebar rows' own action: setActiveView switches AND clears the
    // target's unread badge (RF-02/RF-04).
    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: 'room-dev' })
    expect(useAppStore.getState().rooms['room-dev']?.unread).toBe(0)
    expect(screen.queryByRole('dialog', { name: DIALOG_NAME })).not.toBeInTheDocument()
  })

  it('Enter on a DM row switches to the DM view', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)
    openWithCtrlK()
    const input = screen.getByRole('combobox', { name: INPUT_NAME })

    fireEvent.change(input, { target: { value: 'nix' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(useAppStore.getState().activeView).toEqual({ kind: 'dm', peerId: 'manual:nix' })
    expect(useAppStore.getState().manualDms['manual:nix']?.unread).toBe(0)
    expect(screen.queryByRole('dialog', { name: DIALOG_NAME })).not.toBeInTheDocument()
  })

  it('clicking a row switches without stealing the focus from the input', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)
    openWithCtrlK()

    const row = within(screen.getByRole('listbox', { name: 'Rooms and direct messages' })).getByRole(
      'option',
      { name: /#secret/ },
    )
    // The slash-popup contract: mousedown keeps the focus in the input…
    fireEvent.mouseDown(row)
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: INPUT_NAME }))
    // …and the click activates the row.
    fireEvent.click(row)
    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: 'room-secret' })
    expect(screen.queryByRole('dialog', { name: DIALOG_NAME })).not.toBeInTheDocument()
  })

  it('arrows move the highlight cyclically and Enter follows it', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)
    openWithCtrlK()
    const input = screen.getByRole('combobox', { name: INPUT_NAME })
    const rows = options()

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(highlighted()).toBe(rows[1])
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(highlighted()).toBe(rows[2])
    // Wrap at both ends.
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(highlighted()).toBe(rows[1])
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(highlighted()).toBe(rows[0])
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(highlighted()).toBe(rows[rows.length - 1])
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(highlighted()).toBe(rows[0])

    // Enter activates whatever row the highlight sits on.
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: 'room-secret' })
  })

  it('Esc closes through the Modal focus trap and restores the focus', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)
    // A keyboard user's focus rests on the composer before opening.
    const composer = screen.getByLabelText('Write a message')
    composer.focus()
    pressCombo('k', { ctrlKey: true })
    expect(screen.getByRole('dialog', { name: DIALOG_NAME })).toBeInTheDocument()

    // Esc from the focused input (the trap listens on document, capture).
    fireEvent.keyDown(screen.getByRole('combobox', { name: INPUT_NAME }), { key: 'Escape' })

    expect(screen.queryByRole('dialog', { name: DIALOG_NAME })).not.toBeInTheDocument()
    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: 'room-lobby' })
    // Focus returns to the opener (the composer), not the input.
    expect(document.activeElement).toBe(composer)
  })

  it('Enter with nothing to activate is a no-op (no crash, dialog stays)', () => {
    seedStore({})
    render(<ChatLayout />)
    openWithCtrlK()
    const input = screen.getByRole('combobox', { name: INPUT_NAME })

    fireEvent.keyDown(input, { key: 'Enter' })

    expect(screen.getByRole('dialog', { name: DIALOG_NAME })).toBeInTheDocument()
    expect(useAppStore.getState().activeView).toBeNull()
  })
})

describe('Alt+↑/↓ room cycling (audit E3)', () => {
  it('cycles the rooms in switcher order with wrap-around in both directions', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)

    pressCombo('ArrowDown', { altKey: true })
    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: 'room-dev' })
    pressCombo('ArrowDown', { altKey: true })
    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: 'room-secret' })
    // Wrap: past the last room lands on the first.
    pressCombo('ArrowDown', { altKey: true })
    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: 'room-lobby' })
    pressCombo('ArrowUp', { altKey: true })
    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: 'room-secret' })
    pressCombo('ArrowUp', { altKey: true })
    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: 'room-dev' })
  })

  it('from no active room view, ArrowDown enters at the first room and ArrowUp at the last', () => {
    seedStore({ rooms: [makeRoom({ id: 'room-lobby' }), makeRoom({ id: 'room-dev', name: 'dev' })] })
    render(<ChatLayout />)
    expect(useAppStore.getState().activeView).toBeNull()

    pressCombo('ArrowUp', { altKey: true })
    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: 'room-dev' })
    useAppStore.getState().setActiveView(null)
    pressCombo('ArrowDown', { altKey: true })
    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: 'room-lobby' })
  })

  it('never cycles into a DM channel (rooms only, by decision)', () => {
    seedStore({ dms: [makeChannel()], manualDms: [makeChannel({ peerId: 'manual:nix', peerNick: 'nix-remota', manual: true })] })
    render(<ChatLayout />)

    pressCombo('ArrowDown', { altKey: true })
    pressCombo('ArrowUp', { altKey: true })
    expect(useAppStore.getState().activeView).toBeNull()
  })

  it('is a no-op with no rooms at all', () => {
    seedStore({})
    render(<ChatLayout />)

    pressCombo('ArrowDown', { altKey: true })
    pressCombo('ArrowUp', { altKey: true })
    expect(useAppStore.getState().activeView).toBeNull()
  })

  it('skips while the event target is an input or textarea (composer owns the keys)', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)
    const composer = screen.getByLabelText('Write a message') as HTMLTextAreaElement
    composer.focus()

    fireEvent.keyDown(composer, { key: 'ArrowDown', altKey: true })
    fireEvent.keyDown(composer, { key: 'ArrowUp', altKey: true })
    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: 'room-lobby' })
    expect(document.activeElement).toBe(composer)
  })

  it('cycling clears the target room unread badge like any sidebar switch', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)

    pressCombo('ArrowDown', { altKey: true })
    expect(useAppStore.getState().rooms['room-dev']?.unread).toBe(0)
  })
})

describe('Shortcut interplay (audit E3)', () => {
  it('Ctrl/Cmd+B keeps toggling the sidebar next to the new shortcuts', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)
    expect(useUiStore.getState().sidebarCollapsed).toBe(false)

    pressCombo('b', { ctrlKey: true })
    expect(useUiStore.getState().sidebarCollapsed).toBe(true)
    pressCombo('b', { ctrlKey: true })
    expect(useUiStore.getState().sidebarCollapsed).toBe(false)
    pressCombo('b', { metaKey: true })
    expect(useUiStore.getState().sidebarCollapsed).toBe(true)

    // Both shortcuts stay live at once: Ctrl+K opens over the collapsed
    // sidebar, Ctrl+B still toggles behind the open modal.
    pressCombo('k', { ctrlKey: true })
    expect(screen.getByRole('dialog', { name: DIALOG_NAME })).toBeInTheDocument()
    pressCombo('b', { metaKey: true })
    expect(useUiStore.getState().sidebarCollapsed).toBe(false)
    expect(screen.getByRole('dialog', { name: DIALOG_NAME })).toBeInTheDocument()
  })

  it('plain k / ctrl+shift+k / ctrl+alt+k do NOT open the switcher', () => {
    seedStore(FULL_SEED)
    render(<ChatLayout />)

    pressCombo('k')
    pressCombo('k', { ctrlKey: true, shiftKey: true })
    pressCombo('k', { ctrlKey: true, altKey: true })
    expect(screen.queryByRole('dialog', { name: DIALOG_NAME })).not.toBeInTheDocument()
  })

  it('opening the switcher over the mobile drawer stacks the dialogs and Esc closes topmost-first', async () => {
    // Force the drawer breakpoint for useMediaQuery (audit B8) and let the
    // #lobby auto-join run against the fake transport (drawerFocusTrap
    // precedent).
    const realMatchMedia = window.matchMedia.bind(window)
    vi.stubGlobal('matchMedia', (query: string) => ({
      ...realMatchMedia(query),
      matches: query === '(max-width: 960px), (max-height: 500px)',
    }))
    installFakeTrystero()
    useSettingsStore.getState().setSettings({ autoJoinLobby: true })
    useAppStore.getState().setIdentity(IDENTITY)
    render(<App />)
    await waitFor(() => {
      expect(useAppStore.getState().activeView).not.toBeNull()
    })

    // Open the drawer from the ☰ toggle (focused, like a keyboard user).
    const toggle = screen.getAllByRole('button', { name: TOGGLE_NAME })[0]
    toggle.focus()
    fireEvent.click(toggle)
    const drawer = screen.getByRole('dialog', { name: 'Sidebar' })
    expect(drawer.contains(document.activeElement)).toBe(true)

    // A real Ctrl+K arrives in a fresh macrotask (the drawer-open flush's
    // microtask boundaries are long drained) — yield one tick so the trap
    // interplay below matches the runtime, not one synthetic batch.
    await new Promise((resolve) => setTimeout(resolve, 0))

    // Ctrl+K over the open drawer: the switcher mounts stacked (the drawer
    // keeps its own trap — the focus moves into the switcher's input).
    pressCombo('k', { ctrlKey: true })
    const switcher = screen.getByRole('dialog', { name: DIALOG_NAME })
    expect(switcher).toBeInTheDocument()
    expect(document.activeElement).toBe(screen.getByRole('combobox', { name: INPUT_NAME }))
    expect(screen.getByRole('dialog', { name: 'Sidebar' })).toBeInTheDocument()

    // First Esc (from the focused input): only the topmost dialog — the
    // switcher — closes; the drawer keeps the focus trapped inside itself.
    fireEvent.keyDown(screen.getByRole('combobox', { name: INPUT_NAME }), { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: DIALOG_NAME })).not.toBeInTheDocument()
    const stillDrawer = screen.getByRole('dialog', { name: 'Sidebar' })
    expect(stillDrawer.contains(document.activeElement)).toBe(true)

    // Second Esc: now the drawer closes and the ☰ toggle gets the focus back.
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' })
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Sidebar' })).not.toBeInTheDocument()
    })
    expect(document.activeElement).toBe(toggle)
  })
})
