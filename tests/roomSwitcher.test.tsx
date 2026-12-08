// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { ChatHeader } from '../src/components/chat/ChatHeader'
import { ChatLayout } from '../src/components/chat/ChatLayout'
import { RoomSwitcher } from '../src/components/chat/RoomSwitcher'
import { switcherEntries } from '../src/lib/rooms'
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

/**
 * Audit item E2 (P1) — with the sidebar collapsed on desktop there is no
 * room switcher and no unread visibility outside the sidebar. The header
 * grows a compact room switcher: a '#'-motif trigger (rendered ONLY when
 * the persistent aside is hidden, i.e. desktop + collapsed — ChatLayout
 * scopes it) carrying the aggregated unread badge (H3's exported
 * `totalUnread` selector) and opening a role="menu" popover listing the
 * active rooms and DM channels with per-row unread badges; picking a row
 * fires the same store action the sidebar rows use (setActiveView, which
 * clears the target's badge) and closes. Keyboard: focusable trigger,
 * Esc/outside-pointer-down dismissal (PeerList menu precedent) and
 * ArrowDown/ArrowUp focus movement over the items.
 */

const TRIGGER_NAME = 'Switch room or direct message'
const MENU_NAME = 'Rooms and direct messages'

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

function openMenu(
  trigger: HTMLElement = screen.getByRole('button', { name: new RegExp(`^${TRIGGER_NAME}`) }),
): HTMLElement {
  fireEvent.click(trigger)
  return screen.getByRole('menu', { name: MENU_NAME })
}

describe('RoomSwitcher trigger (audit E2)', () => {
  it('shows the aggregated unread badge across rooms, DMs and manual DMs', () => {
    seedStore({
      rooms: [
        makeRoom({ id: 'room-lobby', unread: 2 }),
        makeRoom({ id: 'room-dev', name: 'dev', unread: 3 }),
      ],
      dms: [makeChannel({ peerId: 'dm-peer-1', unread: 1 })],
      manualDms: [
        makeChannel({ peerId: 'manual:nix', peerNick: 'nix-remota', unread: 4, manual: true }),
      ],
      activeView: { kind: 'room', id: 'room-lobby' },
    })
    render(<RoomSwitcher />)

    // H3's exported totalUnread: 2 + 3 + 1 + 4. The count rides the
    // accessible name (the shared plural pair) and the visible pill.
    const trigger = screen.getByRole('button', { name: `${TRIGGER_NAME} (10 unread)` })
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(within(trigger).getByText('10')).toBeInTheDocument()
    // The pill is decoration; the name already announces the count.
    expect(within(trigger).getByText('10')).toHaveAttribute('aria-hidden', 'true')
  })

  it('drops the count from the name and the pill when nothing is unread', () => {
    seedStore({ rooms: [makeRoom()] })
    render(<RoomSwitcher />)

    const trigger = screen.getByRole('button', { name: TRIGGER_NAME })
    expect(within(trigger).queryByText(/^0$/)).not.toBeInTheDocument()
  })
})

describe('RoomSwitcher menu (audit E2)', () => {
  const FULL_SEED: Seed = {
    rooms: [
      makeRoom({ id: 'room-lobby', unread: 2 }),
      makeRoom({ id: 'room-dev', name: 'dev', unread: 3, status: 'searching' }),
      makeRoom({ id: 'room-secret', name: 'secret', unread: 0, hasPassword: true }),
    ],
    dms: [
      makeChannel({ peerId: 'dm-peer-1', unread: 1 }),
      makeChannel({ peerId: 'global-peer', peerNick: 'vea-global', unread: 0, global: true }),
    ],
    manualDms: [
      makeChannel({
        peerId: 'manual:nix',
        peerNick: 'nix-remota',
        unread: 4,
        manual: true,
        available: false,
      }),
    ],
    activeView: { kind: 'room', id: 'room-lobby' },
  }

  it('lists active rooms and DM channels with per-row unread badges', () => {
    seedStore(FULL_SEED)
    render(<RoomSwitcher />)
    const menu = openMenu()

    // Rooms first, DMs after (the Sidebar/DmList order): the lobby row is
    // the active one and carries the badge; the searching room shows its
    // status; the password room shows the lock.
    const lobbyRow = within(menu).getByRole('menuitem', { name: /#lobby/ })
    expect(lobbyRow).toHaveAttribute('aria-current', 'true')
    expect(within(lobbyRow).getByText('2')).toBeInTheDocument()
    expect(within(lobbyRow).getByRole('img', { name: 'connected' })).toBeInTheDocument()

    const devRow = within(menu).getByRole('menuitem', { name: /#dev/ })
    expect(devRow).not.toHaveAttribute('aria-current')
    expect(within(devRow).getByText('3')).toBeInTheDocument()
    expect(within(devRow).getByRole('img', { name: 'looking for people' })).toBeInTheDocument()

    const secretRow = within(menu).getByRole('menuitem', { name: /#secret/ })
    expect(within(secretRow).getByRole('img', { name: 'Encrypted room' })).toBeInTheDocument()
    // Zero-unread rows render no badge pill (the shared Badge).
    expect(within(secretRow).queryByText(/^0$/)).not.toBeInTheDocument()

    // DM rows: room-backed, global-marked and manual-marked channels, the
    // disconnected manual one carrying the sidebar's marker vocabulary
    // (audit I3 — the shared DmChannelMark glyphs with translated names).
    const lunaRow = within(menu).getByRole('menuitem', { name: /luna-cauta/ })
    expect(within(lunaRow).getByText('1')).toBeInTheDocument()
    const globalRow = within(menu).getByRole('menuitem', { name: /vea-global/ })
    expect(within(globalRow).getByRole('img', { name: 'Global DM channel — no shared room' })).toBeInTheDocument()
    const nixRow = within(menu).getByRole('menuitem', { name: /nix-remota/ })
    expect(within(nixRow).getByRole('img', { name: 'Manual DM — no shared room' })).toBeInTheDocument()
    expect(within(nixRow).getByText('4')).toBeInTheDocument()
    expect(within(nixRow).getByRole('img', { name: 'peer disconnected' })).toBeInTheDocument()
  })

  it('switches to a DM on click (clearing its unread) and closes the menu', () => {
    seedStore(FULL_SEED)
    render(<RoomSwitcher />)
    const trigger = screen.getByRole('button', { name: `${TRIGGER_NAME} (10 unread)` })
    const menu = openMenu(trigger)

    fireEvent.click(within(menu).getByRole('menuitem', { name: /luna-cauta/ }))

    // The sidebar rows' own action: setActiveView switches AND clears the
    // target's unread badge (RF-04).
    expect(useAppStore.getState().activeView).toEqual({ kind: 'dm', peerId: 'dm-peer-1' })
    expect(useAppStore.getState().dms['dm-peer-1']?.unread).toBe(0)
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('menu', { name: MENU_NAME })).not.toBeInTheDocument()
  })

  it('switches to a room on click and closes the menu', () => {
    seedStore(FULL_SEED)
    render(<RoomSwitcher />)
    const trigger = screen.getByRole('button', { name: `${TRIGGER_NAME} (10 unread)` })
    const menu = openMenu(trigger)

    fireEvent.click(within(menu).getByRole('menuitem', { name: /#dev/ }))

    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: 'room-dev' })
    expect(useAppStore.getState().rooms['room-dev']?.unread).toBe(0)
    expect(screen.queryByRole('menu', { name: MENU_NAME })).not.toBeInTheDocument()
  })

  it('closes on Esc (PeerList menu contract)', () => {
    seedStore(FULL_SEED)
    render(<RoomSwitcher />)
    openMenu()

    fireEvent.keyDown(window, { key: 'Escape' })

    expect(screen.queryByRole('menu', { name: MENU_NAME })).not.toBeInTheDocument()
  })

  it('closes on a pointer-down outside the trigger + menu', () => {
    seedStore(FULL_SEED)
    render(<RoomSwitcher />)
    openMenu()

    fireEvent.mouseDown(document.body)

    expect(screen.queryByRole('menu', { name: MENU_NAME })).not.toBeInTheDocument()
  })

  it('moves the focus through the items with ArrowDown/ArrowUp, wrapping at both ends', () => {
    seedStore(FULL_SEED)
    render(<RoomSwitcher />)
    const trigger = screen.getByRole('button', { name: `${TRIGGER_NAME} (10 unread)` })
    const menu = openMenu(trigger)
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
    expect(items.length).toBe(6)

    // From the trigger, the first ArrowDown walks into the menu...
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[0])
    // ...then the focus cycles through the items.
    fireEvent.keyDown(items[0], { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[1])
    fireEvent.keyDown(items[1], { key: 'ArrowUp' })
    expect(document.activeElement).toBe(items[0])
    // Wrapping: ArrowUp from the first lands on the last, and back.
    fireEvent.keyDown(items[0], { key: 'ArrowUp' })
    expect(document.activeElement).toBe(items[items.length - 1])
    fireEvent.keyDown(items[items.length - 1], { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[0])
  })

  it('shows the empty state inside the menu when there is nothing to switch to', () => {
    seedStore({})
    render(<RoomSwitcher />)
    const menu = openMenu()

    expect(
      within(menu).getByText(
        'No open rooms or direct messages yet — join one from the sidebar (Ctrl/Cmd+B).',
      ),
    ).toBeInTheDocument()
    expect(within(menu).queryAllByRole('menuitem')).toHaveLength(0)
  })
})

describe('switcherEntries listing seam (audit E2, reusable by E3)', () => {
  it('lists every active room and the DM channels room-backed first, manual after', () => {
    const lobby = makeRoom({ id: 'room-lobby' })
    const dev = makeRoom({ id: 'room-dev', name: 'dev' })
    const roomDm = makeChannel({ peerId: 'dm-peer-1' })
    const manualDm = makeChannel({ peerId: 'manual:nix', peerNick: 'nix-remota', manual: true })

    expect(switcherEntries({ rooms: { 'room-dev': dev, 'room-lobby': lobby }, dms: { 'dm-peer-1': roomDm }, manualDms: { 'manual:nix': manualDm } })).toEqual({
      rooms: [dev, lobby],
      dms: [roomDm, manualDm],
    })
    expect(switcherEntries({ rooms: {}, dms: {}, manualDms: {} })).toEqual({ rooms: [], dms: [] })
  })
})

describe('switcher scope (audit E2): desktop collapsed-sidebar only', () => {
  it('does not render in the standalone header (mobile pins stay untouched)', () => {
    render(<ChatHeader room={makeRoom()} onToggleSidebar={vi.fn()} />)

    expect(screen.queryByRole('button', { name: TRIGGER_NAME })).not.toBeInTheDocument()
    expect(screen.queryByRole('menu', { name: MENU_NAME })).not.toBeInTheDocument()
  })

  it('renders right after the ☰ toggle when the caller scopes it in, keeping the B1 header rows', () => {
    render(<ChatHeader room={makeRoom()} onToggleSidebar={vi.fn()} showSwitcher />)

    const toggle = screen.getByRole('button', { name: 'Show or hide the sidebar' })
    const trigger = screen.getByRole('button', { name: TRIGGER_NAME })
    // DOM order: the switcher follows the ☰ toggle (audit E2's placement).
    expect(
      toggle.compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0)

    // Audit B1's two-row phone layout is unaffected by the extra control.
    const header = screen.getByRole('banner')
    expect(header).toHaveClass('flex-wrap')
    const statusGroup = screen.getByText('Connected · 0 people with you').closest('div')
    expect(statusGroup).toHaveClass('order-last', 'basis-full')
  })

  it('renders in ChatLayout only when the sidebar is collapsed on desktop', () => {
    seedStore({
      rooms: [makeRoom()],
      activeView: { kind: 'room', id: 'room-lobby' },
    })

    // Desktop, sidebar expanded: the persistent aside is visible, no switcher.
    const expanded = render(<ChatLayout />)
    expect(screen.queryByRole('button', { name: TRIGGER_NAME })).not.toBeInTheDocument()
    expanded.unmount()

    // Desktop, sidebar collapsed: the trigger closes the awareness gap.
    useUiStore.getState().setSidebarCollapsed(true)
    render(<ChatLayout />)
    expect(screen.getByRole('button', { name: TRIGGER_NAME })).toBeInTheDocument()
  })

  it('never renders on the drawer layout, even with the collapse state set', () => {
    const realMatchMedia = window.matchMedia.bind(window)
    vi.stubGlobal('matchMedia', (query: string) => ({
      ...realMatchMedia(query),
      matches: query === '(max-width: 960px), (max-height: 500px)',
    }))
    seedStore({
      rooms: [makeRoom()],
      activeView: { kind: 'room', id: 'room-lobby' },
    })
    useUiStore.getState().setSidebarCollapsed(true)

    render(<ChatLayout />)

    // Mobile: the ☰ opens the drawer, the B1 header stays two-row, and the
    // desktop-only trigger must not appear.
    expect(screen.queryByRole('button', { name: TRIGGER_NAME })).not.toBeInTheDocument()
    expect(screen.getByRole('banner')).toHaveClass('flex-wrap')
  })
})
