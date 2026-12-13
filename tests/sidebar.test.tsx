// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { SelfInfo } from '@trystero-p2p/nostr'
import { Sidebar } from '../src/components/sidebar/Sidebar'
import { PeerList } from '../src/components/sidebar/PeerList'
import { RoomList } from '../src/components/sidebar/RoomList'
import { FeedbackToast } from '../src/components/common/FeedbackToast'
import { useToastStore } from '../src/components/common/toastStore'
import { SettingsModal } from '../src/components/settings/SettingsModal'
import { deriveRoomId } from '../src/lib/crypto/hashes'
import {
  joinRoom,
  placeCall,
  resetManagerForTests,
  setJoinRoomFactory,
  type TrysteroJoinRoom,
} from '../src/lib/p2p/roomManager'
import { ROOMS_STORAGE_KEY } from '../src/lib/recentRooms'
import { ROOM_SEARCH_THRESHOLD, ENCRYPTED_ROOM_HINT } from '../src/lib/rooms'
import { useAppStore, type Message, type Peer, type Room } from '../src/stores/useAppStore'
import { SETTINGS_STORAGE_KEY, useSettingsStore } from '../src/stores/useSettingsStore'
import { useUiStore } from '../src/stores/useUiStore'
import { FakeTrysteroRoom, installFakeTrystero } from './fakeTrystero'

// Real timers: vitest fake timers swallow Node's webcrypto under jsdom and
// several flows here create identities/join rooms.
let fake: ReturnType<typeof installFakeTrystero>

// Issue #343 (task 1) — the peer-menu drawer-close suite needs a controlled
// call-placement outcome. The mock replaces ONLY `placeCall` and delegates to
// the real implementation by default, so every other test in this file keeps
// exercising the real manager against the fake swarm.
vi.mock('../src/lib/p2p/roomManager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/p2p/roomManager')>()
  return {
    ...actual,
    placeCall: vi.fn(
      async (...args: Parameters<typeof actual.placeCall>) => actual.placeCall(...args),
    ),
  }
})

beforeEach(() => {
  localStorage.clear()
  useSettingsStore.getState().resetSettings()
  // Audit E4 — the shared settings seam is session-only store state: reset
  // it so a suite that opened settings cannot leak into the next one.
  useUiStore.setState({ settingsOpen: false })
  fake = installFakeTrystero()
})

afterEach(() => {
  cleanup()
  resetManagerForTests()
  setJoinRoomFactory(null)
  vi.useRealTimers()
})

function peer(id: string, nickname: string, latencyMs: number | null = 42): Peer {
  return { id, nickname, fingerprint: null, latencyMs, degraded: false }
}

function room(overrides: Partial<Room> = {}): Room {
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

function seedStore() {
  const store = useAppStore.getState()
  // Focus first: setActiveView clears the unread of the target room.
  store.setActiveView({ kind: 'room', id: 'room-lobby' })
  store.upsertRoom(
    room({
      unread: 2,
      peers: [peer('peer-aaaa3f1', 'luna-cauta'), peer('peer-bbbb9c2', 'luna-cauta')],
    }),
  )
  store.upsertRoom(room({ id: 'room-dev', name: 'dev', status: 'searching', hasPassword: true }))
  store.setRecentRooms(['antigua', 'dev'])
}

function activeLobby(): Room | null {
  return useAppStore.getState().rooms['room-lobby'] ?? null
}

describe('Sidebar (spec §10.1, RF-02, RF-06)', () => {
  it('renders Active with unread badges, status dots and the lock placeholder', () => {
    seedStore()
    render(<Sidebar />)

    expect(screen.getByText('#lobby')).toBeInTheDocument()
    expect(screen.getByLabelText('2 unread')).toBeInTheDocument()
    expect(screen.getByLabelText('connected')).toBeInTheDocument()
    expect(screen.getByText('#dev')).toBeInTheDocument()
    // Audit C1 — the lock is the shared LockIcon inside the role="img"
    // span; the glyph itself is aria-hidden decoration now.
    expect(screen.getByRole('img', { name: 'Encrypted room' })).toBeInTheDocument() // lock on dev
  })

  it('hides suggested rooms that are already active and shows the rest', () => {
    seedStore()
    render(<Sidebar />)
    const suggested = screen.getByRole('region', { name: 'Suggested rooms' })
    expect(suggested.textContent).not.toContain('#lobby')
    expect(suggested.textContent).not.toContain('#dev')
    expect(suggested.textContent).toContain('#general')
    expect(suggested.textContent).toContain('#random')
  })

  it('renders Recent only when rememberRooms is on, minus active rooms', () => {
    seedStore()
    const { rerender } = render(<Sidebar />)
    const recientes = screen.getByRole('region', { name: 'Recent rooms' })
    expect(recientes.textContent).toContain('#antigua')
    expect(recientes.textContent).not.toContain('#dev') // already active

    useSettingsStore.getState().setSettings({ rememberRooms: false })
    rerender(<Sidebar />)
    expect(screen.queryByRole('region', { name: 'Recent rooms' })).not.toBeInTheDocument()
  })

  it('omits PeerList so the navigation sidebar stays focused on rooms, DMs and identity (issue #425, task 5)', () => {
    seedStore()
    render(<Sidebar />)
    expect(screen.queryByRole('region', { name: 'Peers' })).not.toBeInTheDocument()
  })

  it('lists the peers of the active view with latency marks and dedup suffixes (audit A8)', () => {
    seedStore()
    render(<PeerList room={activeLobby()} />)
    const pares = screen.getByRole('region', { name: 'Peers' })
    // Audit A8 — the 🟢🟡🔴⚪ emoji scale is gone; every peer row carries a
    // shape-coded mark whose accessible name states the band AND the value.
    expect(pares.textContent).not.toContain('🟢')
    const marks = screen.getAllByRole('img', { name: 'good latency · 42 ms' })
    expect(marks).toHaveLength(2)
    for (const mark of marks) {
      expect(mark).toHaveClass('bg-success', 'rounded-full')
      // The plain value is the pointer/tooltip channel; the state text rides
      // the accessible name above.
      expect(mark).toHaveAttribute('title', '42 ms')
    }
    expect(pares.textContent).toContain('luna-cauta·a3f1')
    expect(pares.textContent).toContain('luna-cauta·b9c2')
  })

  it('makes the latency mark a keyboard-reachable tab stop carrying state + ms (audit A8)', () => {
    seedStore()
    // One peer without a measurement: the hollow 'none' mark — its state
    // text instead of a value, never a bare colored dot.
    useAppStore.getState().updatePeer('room-lobby', 'peer-aaaa3f1', { latencyMs: null })
    render(<PeerList room={activeLobby()} />)
    // tabIndex={0} on the role="img" mark: keyboard focus announces
    // 'good latency · 42 ms', the same information pointer users get.
    const measured = screen.getAllByRole('img', { name: 'good latency · 42 ms' })
    expect(measured).toHaveLength(1) // only peer-bbbb9c2 still measures
    expect(measured[0]).toHaveAttribute('tabindex', '0')
    expect(measured[0]).toHaveAttribute('title', '42 ms')
    // The no-data peer gets the hollow ring and its state text.
    const noData = screen.getByRole('img', { name: 'no latency data' })
    expect(noData).toHaveClass('border-muted', 'border-[1.5px]', 'rounded-full')
    expect(noData).not.toHaveClass('bg-success')
    expect(noData).toHaveAttribute('tabindex', '0')
    expect(noData).toHaveAttribute('title', 'no latency data')
  })

  it('shows a searching status dot for a disconnected room', () => {
    seedStore()
    render(<Sidebar />)
    expect(screen.getByLabelText('looking for people')).toBeInTheDocument()
  })

  it('opens the join popover with live normalization preview and the password behind the toggle', async () => {
    seedStore()
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: '+ Join' }))

    const nameField = screen.getByLabelText('Room name')
    fireEvent.change(nameField, { target: { value: 'Mi Sala' } })
    expect(screen.getByText(/You will join/)).toBeInTheDocument()
    expect(screen.getByText('#mi-sala')).toBeInTheDocument()
    // M4 (RF-05) via #294: the password field only exists once the Private
    // (password) segment of the 3-way mode picker is picked.
    expect(screen.queryByLabelText('Room password')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Private' }))
    expect(screen.getByLabelText('Room password')).toBeEnabled()
    // Issue #31 — the hint also discloses that the name is never saved here.
    expect(screen.getByText(ENCRYPTED_ROOM_HINT)).toHaveTextContent(
      'Only people with the password can find this room; messages travel encrypted, and its name is never saved in this browser.',
    )

    // Invalid names get the exact inline error, no network call.
    fireEvent.change(nameField, { target: { value: '!!' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Join by name' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Only lowercase letters, numbers, hyphens and underscores (1–32 characters)',
    )
    expect(fake.joinRoomFn).not.toHaveBeenCalled()
  })

  it('rejects joining over the cap with the exact message (RF-02)', async () => {
    useSettingsStore.getState().setSettings({ maxActiveRooms: 2 })
    await joinRoom('lobby')
    await joinRoom('dev')
    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: '+ Join' }))
    fireEvent.change(screen.getByLabelText('Room name'), {
      target: { value: 'tercera' },
    })
    fireEvent.submit(screen.getByRole('form', { name: 'Join by name' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Active room limit reached (2)')
    expect(Object.keys(useAppStore.getState().rooms)).toHaveLength(2)
  })

  it('shows the exact cap message in the popover when a suggested room is rejected (issue #87)', async () => {
    useSettingsStore.getState().setSettings({ maxActiveRooms: 2 })
    await joinRoom('lobby')
    await joinRoom('dev')
    render(<Sidebar />)

    // The suggested-room path runs through Sidebar.joinByName, not the
    // popover's own submit: the rejection must surface inside the popover
    // that opens, never in a hidden post-dismiss paragraph.
    fireEvent.click(screen.getByRole('button', { name: '#general' }))

    expect(await screen.findByText('Active room limit reached (2)')).toBeInTheDocument()
    expect(screen.getByRole('form', { name: 'Join by name' })).toBeInTheDocument()
    expect(Object.keys(useAppStore.getState().rooms)).toHaveLength(2)
  })

  it('clears the cap message when the popover is dismissed (issue #87)', async () => {
    useSettingsStore.getState().setSettings({ maxActiveRooms: 2 })
    await joinRoom('lobby')
    await joinRoom('dev')
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: '#general' }))
    expect(await screen.findByText('Active room limit reached (2)')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    // Deliberate UX (issue #87): the message lives inside the popover, so
    // dismissing it removes the message with it — nothing lingers outside.
    expect(screen.queryByRole('form', { name: 'Join by name' })).not.toBeInTheDocument()
    expect(screen.queryByText('Active room limit reached (2)')).not.toBeInTheDocument()
  })

  it('a successful join after a capped rejection clears the error (issue #87)', async () => {
    useSettingsStore.getState().setSettings({ maxActiveRooms: 2 })
    await joinRoom('lobby')
    await joinRoom('dev')
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: '#general' }))
    expect(await screen.findByText('Active room limit reached (2)')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    // Free a slot and retry the same suggested room: the join succeeds and
    // the stale cap message must not come back.
    fireEvent.click(screen.getByRole('button', { name: 'Leave dev' }))
    await waitFor(() => {
      expect(Object.keys(useAppStore.getState().rooms)).toHaveLength(1)
    })
    fireEvent.click(screen.getByRole('button', { name: '#general' }))

    await waitFor(() => {
      const state = useAppStore.getState()
      const joined = Object.values(state.rooms).find((roomEntry) => roomEntry.name === 'general')
      expect(joined).toBeDefined()
      expect(state.activeView).toEqual({ kind: 'room', id: joined?.id })
    })
    expect(screen.queryByText('Active room limit reached (2)')).not.toBeInTheDocument()
    expect(screen.queryByRole('form', { name: 'Join by name' })).not.toBeInTheDocument()
  })

  it('a password join shows the room under Active but never persists it (issue #31)', async () => {
    await joinRoom('secreta', 'clave-secreta')
    render(<Sidebar />)

    const activas = screen.getByRole('region', { name: 'Active rooms' })
    expect(activas.textContent).toContain('#secreta')
    expect(screen.getByRole('img', { name: 'Encrypted room' })).toBeInTheDocument()
    // The name is session-only: absent from Recent and from `gritos:rooms`
    // (the section only shows its empty state at this point).
    expect(screen.getByRole('region', { name: 'Recent rooms' }).textContent).not.toContain(
      '#secreta',
    )
    expect(useAppStore.getState().recentRooms).toEqual([])
    expect(localStorage.getItem(ROOMS_STORAGE_KEY)).toBeNull()
  })

  it('clicking a suggested room joins and focuses it', async () => {
    seedStore()
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: '#general' }))

    await waitFor(() => {
      expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
    })
    const state = useAppStore.getState()
    const joined = Object.values(state.rooms).find((roomEntry) => roomEntry.name === 'general')
    expect(joined).toBeDefined()
    expect(state.activeView).toEqual({ kind: 'room', id: joined?.id })
  })

  // The manual Leave button stays pinned here (audit B7's consent contract
  // lives on it); RF-02's at-cap OFFER to leave an active room and join the
  // new one SHIPS since audit E7 and is pinned by the suite below.
  it('leaves an active room via its own Leave button (RF-02)', async () => {
    const connection = await joinRoom('dev')
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: 'Leave dev' }))

    await waitFor(() => {
      expect(useAppStore.getState().rooms[connection.roomId]).toBeUndefined()
    })
  })

  it('peer menu opens the M3 DM view: Direct message focuses the channel (RF-04)', () => {
    seedStore()
    render(<PeerList room={activeLobby()} />)
    // The peer button carries the latency dot in its accessible name; find
    // it by its visible text.
    fireEvent.click(screen.getByText('luna-cauta·a3f1').closest('button') as HTMLElement)
    const menu = screen.getByRole('menu', { name: 'Actions for luna-cauta·a3f1' })
    expect(menu).toBeInTheDocument()
    // Audit C2 — the menu floats over the panel, so it carries the md
    // elevation token and the strong border token; the old hairline sat at
    // ≈1.15:1 against the surface it overlays.
    expect(menu).toHaveClass('shadow-elevated-md', 'border-border-strong')
    const directMessage = screen.getByRole('menuitem', { name: 'Direct message' })
    expect(directMessage).toBeEnabled()
    // Without a received fingerprint there is nothing to copy yet.
    expect(screen.getByRole('menuitem', { name: 'Copy fingerprint' })).toBeDisabled()

    fireEvent.click(directMessage)
    expect(useAppStore.getState().activeView).toEqual({ kind: 'dm', peerId: 'peer-aaaa3f1' })
    // The menu closed after the action.
    expect(
      screen.queryByRole('menu', { name: 'Actions for luna-cauta·a3f1' }),
    ).not.toBeInTheDocument()
  })

  it('peer menu closes on Escape and returns the focus to the trigger (§10.1, audit A7)', () => {
    seedStore()
    render(<PeerList room={activeLobby()} />)
    const trigger = screen.getByText('luna-cauta·a3f1').closest('button') as HTMLElement
    fireEvent.click(trigger)
    expect(screen.getByRole('menu', { name: 'Actions for luna-cauta·a3f1' })).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    // Audit A7 — the dismissal hands the focus back to the trigger instead
    // of letting it fall to <body>.
    expect(trigger).toHaveFocus()
  })

  it('peer menu closes on a pointer-down outside the section (§10.1)', () => {
    seedStore()
    render(<PeerList room={activeLobby()} />)
    const trigger = screen.getByText('luna-cauta·a3f1').closest('button') as HTMLElement
    fireEvent.click(trigger)
    expect(screen.getByRole('menu', { name: 'Actions for luna-cauta·a3f1' })).toBeInTheDocument()

    fireEvent.mouseDown(document.body)

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('the open peer menu is an in-flow collapsible inside the pressed row (issue #335)', () => {
    seedStore()
    render(
      <div className="overflow-y-auto">
        <PeerList room={activeLobby()} />
      </div>,
    )
    const trigger = screen.getByText('luna-cauta·a3f1').closest('button') as HTMLElement
    fireEvent.click(trigger)

    const menu = screen.getByRole('menu', { name: 'Actions for luna-cauta·a3f1' })
    // Issue #335 — the panel renders IN FLOW, inside its `overflow-y-auto`
    // scroll container.
    const scrollable = screen.getByRole('region', { name: 'Peers' }).closest('.overflow-y-auto')
    expect(scrollable).not.toBeNull()
    expect(scrollable?.contains(menu)).toBe(true)
    // It is a direct child of the pressed row's <li> — no fixed portal
    // wrapper sits between them.
    const row = trigger.closest('li')
    expect(row).not.toBeNull()
    expect(menu.parentElement).toBe(row)
    expect(menu.parentElement).not.toHaveStyle({ position: 'fixed' })
    // The trigger announces the panel it owns.
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    expect(trigger).toHaveAttribute('aria-controls', menu.id)
    // The in-flow panel cannot go stale: scrolling the container
    // does NOT close it (the old floating-anchor contract closed here).
    fireEvent.scroll(scrollable as HTMLElement)
    expect(screen.getByRole('menu', { name: 'Actions for luna-cauta·a3f1' })).toBeInTheDocument()
  })

  it('peer menu opens with the focus on its first item and cycles it with the arrow keys (audit A7)', () => {
    seedStore()
    // The peer under test gets a fingerprint so every one of its menu items
    // is enabled (the copy and mute entries disable without one) and the
    // cycle visits five actionable items: Direct message, Voice call, Video
    // call (issue #320, task 4), Copy fingerprint, Mute.
    const store = useAppStore.getState()
    store.updatePeer('room-lobby', 'peer-aaaa3f1', { fingerprint: 'A31F 09BC 77D2 4E5A' })
    render(<PeerList room={activeLobby()} />)
    const trigger = screen.getByText('luna-cauta·a3f1').closest('button') as HTMLElement
    // Audit A7 — the trigger announces the popover it owns, like the
    // account menu and the room switcher.
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    fireEvent.click(trigger)

    const menu = screen.getByRole('menu', { name: 'Actions for luna-cauta·a3f1' })
    const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
    expect(items).toHaveLength(5)
    // Opening moves the focus into the menu, to the first item.
    expect(document.activeElement).toBe(items[0])
    expect(items[0]).toHaveTextContent('Direct message')
    // Issue #320 — the call entries ride right after the DM one.
    expect(items[1]).toHaveTextContent('Voice call')
    expect(items[2]).toHaveTextContent('Video call')

    // ArrowDown walks forward, wrapping at the end; ArrowUp walks back,
    // wrapping at the start.
    fireEvent.keyDown(items[0], { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[1])
    fireEvent.keyDown(items[1], { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[2])
    fireEvent.keyDown(items[2], { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[3])
    fireEvent.keyDown(items[3], { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[4])
    fireEvent.keyDown(items[4], { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[0])
    fireEvent.keyDown(items[0], { key: 'ArrowUp' })
    expect(document.activeElement).toBe(items[4])
    fireEvent.keyDown(items[4], { key: 'ArrowUp' })
    expect(document.activeElement).toBe(items[3])
  })

  it('marks peers with a changed key and displays the pinned fingerprint (issue #22)', () => {
    seedStore()
    const store = useAppStore.getState()
    // The live (rotated) key sits on the peer entry; the flagged channel
    // keeps the pinned first-seen fingerprint.
    store.updatePeer('room-lobby', 'peer-aaaa3f1', { fingerprint: 'DEAD BEEF DEAD BEEF' })
    store.ensureDmChannel('peer-aaaa3f1', 'luna-cauta', 'A31F 09BC 77D2 4E5A')
    store.setDmKeyChanged('peer-aaaa3f1', true)
    render(<PeerList room={activeLobby()} />)

    // Visible ⚠ marker on the peer entry.
    expect(screen.getByLabelText('fingerprint changed')).toBeInTheDocument()
    // Audit A7 — the row tooltip reveals what truncates: the FULL nickname,
    // never the fingerprint. The pinned fingerprint keeps its own surfaces:
    // the DM header display (dmHeaderFingerprint/tofu suites) and the
    // menu's copy action.
    expect(screen.getByText('luna-cauta·a3f1').closest('button')).toHaveAttribute(
      'title',
      'luna-cauta·a3f1',
    )

    // The menu shows the rotation warning.
    fireEvent.click(screen.getByText('luna-cauta·a3f1').closest('button') as HTMLElement)
    expect(screen.getByRole('alert')).toHaveTextContent(
      '⚠ The fingerprint changed since your last verification',
    )
    // Only the flagged peer is marked; the clean one is untouched.
    expect(screen.getAllByLabelText('fingerprint changed')).toHaveLength(1)
  })

  it('lists open DM channels with unread badges and clears on open (RF-04)', () => {
    seedStore()
    const store = useAppStore.getState()
    store.ensureDmChannel('peer-aaaa3f1', 'luna-cauta', 'A31F 09BC 77D2 4E5A')
    store.setDmAvailable('peer-aaaa3f1', true)
    store.ensureDmChannel('peer-bbbb9c2', 'zorro-bravo', 'B31F 09BC 77D2 4E5A')
    store.appendDmMessage('peer-bbbb9c2', {
      id: 'dm-1',
      roomId: 'dm:peer-bbbb9c2',
      authorId: 'peer-bbbb9c2',
      authorNick: 'zorro-bravo',
      text: 'psst',
      ts: Date.now(),
      encrypted: false,
      status: 'delivered',
      kind: 'user',
    })
    render(<Sidebar />)

    const section = screen.getByRole('region', { name: 'Direct messages' })
    expect(section.textContent).toContain('luna-cauta')
    expect(section.textContent).toContain('zorro-bravo')
    expect(screen.getByLabelText('1 unread')).toBeInTheDocument()
    // Audit A8 — the unavailable channel's marker is the hollow LatencyMark
    // (the old ⚪ emoji is gone), same textual state as before.
    expect(section.textContent).not.toContain('⚪')
    const disconnected = screen.getByLabelText('peer disconnected') // unavailable channel
    expect(disconnected).toHaveClass('border-muted', 'rounded-full')
    expect(disconnected).toHaveAttribute('title', 'The peer has disconnected')

    fireEvent.click(screen.getByText('zorro-bravo'))
    expect(useAppStore.getState().activeView).toEqual({ kind: 'dm', peerId: 'peer-bbbb9c2' })
    expect(useAppStore.getState().dms['peer-bbbb9c2']?.unread).toBe(0)
  })

  // Audit A4 — hover and selected states used to be invisible: rows painted
  // themselves with the sidebar's own surface color (bg-surface on
  // bg-surface) and the active row was marked by font-weight only.
  it('rows hover on the page background and selected rows carry the accent bar (audit A4)', () => {
    seedStore()
    const store = useAppStore.getState()
    store.ensureDmChannel('peer-aaaa3f1', 'luna-cauta', 'A31F 09BC 77D2 4E5A')
    store.setDmAvailable('peer-aaaa3f1', true)
    render(
      <>
        <Sidebar />
        <PeerList room={activeLobby()} />
      </>,
    )

    // Audit A4 selected treatment: 3px accent bar on the leading edge.
    const accentBar = [
      'before:absolute',
      'before:inset-y-1',
      'before:left-0',
      'before:w-[3px]',
      'before:rounded-full',
      'before:bg-accent',
      'before:content-[""]',
    ]

    const roomRow = screen.getByText('#lobby').closest('button') as HTMLElement
    const peerRow = screen.getByText('luna-cauta·a3f1').closest('button') as HTMLElement
    const dmRow = screen.getByText('luna-cauta').closest('button') as HTMLElement

    // No row in any list paints itself with the sidebar's own color
    // anymore; hover uses the page-background token instead.
    for (const row of [roomRow, peerRow, dmRow]) {
      expect(row.className).not.toContain('hover:bg-surface')
      expect(row).toHaveClass('hover:bg-bg')
    }

    // The active room is selected: bold + leading accent bar.
    expect(roomRow).toHaveClass('font-semibold')
    expect(roomRow).toHaveClass(...accentBar)
    expect(dmRow).not.toHaveClass('before:bg-accent')

    // A peer row is selected while its action menu is open (same bar).
    fireEvent.click(peerRow)
    expect(peerRow).toHaveClass(...accentBar)
    expect(peerRow).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(peerRow)
    expect(peerRow).not.toHaveClass('before:bg-accent')

    // Focusing a DM selects its row the same way and unmarks the room.
    fireEvent.click(dmRow)
    expect(dmRow).toHaveClass('font-semibold')
    expect(dmRow).toHaveClass(...accentBar)
    expect(roomRow).not.toHaveClass('before:bg-accent')
  })
})

describe('At-cap leave & join offer (audit E7)', () => {
  /**
   * Audit E7 (umbrella #166, #286) — a capped join used to dead-end in the
   * "Active room limit reached (N)" string (RF-02's offer clause was marked
   * planned by K3). The popover now lists the active rooms under the notice
   * with a 'Leave & join' button each: leave that room, then join the
   * pending one sequentially — the typed name AND password carry through,
   * and a suggested/recents rejection carries the attempted name (issue #87
   * path). The B7 consent rides along (message-bearing rooms ask first),
   * the in-flight row reuses the D17 busy pattern (pinned while the leave
   * has already dropped the room from the store), and failure surfaces
   * through the same alert line, where the offer list yields — the slot is
   * free, so the typed join can simply be retried with Join.
   */

  /** Two real joins against the fake swarm, capped at two. */
  async function joinToCap(): Promise<{ lobby: string; dev: string }> {
    useSettingsStore.getState().setSettings({ maxActiveRooms: 2 })
    const lobby = await joinRoom('lobby')
    const dev = await joinRoom('dev')
    return { lobby: lobby.roomId, dev: dev.roomId }
  }

  /** Opens the popover, submits `name` (with the optional password) at the
   * cap and waits for the exact notice. */
  async function capSubmit(name: string, password?: string): Promise<void> {
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: '+ Join' }))
    fireEvent.change(screen.getByLabelText('Room name'), { target: { value: name } })
    if (password !== undefined) {
      fireEvent.click(screen.getByRole('radio', { name: 'Private' }))
      fireEvent.change(screen.getByLabelText('Room password'), { target: { value: password } })
    }
    fireEvent.submit(screen.getByRole('form', { name: 'Join by name' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Active room limit reached (2)')
  }

  it('a capped submit shows the offer list naming every active room', async () => {
    await joinToCap()
    await capSubmit('tercera')

    expect(screen.getByText('Leave one of your active rooms to join #tercera:')).toBeInTheDocument()
    // One row per active room (scoped to the offer: the Active list renders
    // the same '#name' tokens), each button naming BOTH rooms.
    const offer = screen
      .getByText('Leave one of your active rooms to join #tercera:')
      .closest('div')
    expect(offer).not.toBeNull()
    expect(within(offer as HTMLElement).getByText('#lobby')).toBeInTheDocument()
    expect(within(offer as HTMLElement).getByText('#dev')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Leave lobby and join tercera' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Leave dev and join tercera' })).toBeEnabled()
    // The offer is an offer: nothing joined, nothing left.
    expect(Object.keys(useAppStore.getState().rooms)).toHaveLength(2)
  })

  it('Leave & join leaves the active room and joins the typed room in one step', async () => {
    const { lobby } = await joinToCap()
    await capSubmit('tercera')

    fireEvent.click(screen.getByRole('button', { name: 'Leave lobby and join tercera' }))

    await waitFor(() => {
      const state = useAppStore.getState()
      const joined = Object.values(state.rooms).find((roomEntry) => roomEntry.name === 'tercera')
      expect(joined).toBeDefined()
      expect(state.rooms[lobby]).toBeUndefined()
      expect(Object.keys(state.rooms)).toHaveLength(2) // the cap still holds
      expect(state.activeView).toEqual({ kind: 'room', id: joined?.id })
    })
    // Success closes the popover and clears the stale cap notice with it.
    expect(screen.queryByRole('form', { name: 'Join by name' })).not.toBeInTheDocument()
    expect(screen.queryByText('Active room limit reached (2)')).not.toBeInTheDocument()
  })

  it('the typed password carries through the swap (RF-05)', async () => {
    await joinToCap()
    await capSubmit('tercera', 'clave-secreta')

    fireEvent.click(screen.getByRole('button', { name: 'Leave lobby and join tercera' }))

    // The swap's swarm keyed on the password-derived roomId (third join:
    // the capped attempt never reached the factory) and the room is marked
    // hasPassword — the offer carried the typed password through.
    const expectedRoomId = await deriveRoomId('tercera', 'clave-secreta')
    await waitFor(() => {
      expect(useAppStore.getState().rooms[expectedRoomId]?.hasPassword).toBe(true)
    })
    expect(fake.configs[2]?.roomId).toBe(expectedRoomId)
  })

  it('a message-bearing room asks the B7 confirmation before the swap', async () => {
    const { lobby } = await joinToCap()
    useAppStore.getState().appendMessage(lobby, {
      id: 'm-1',
      roomId: lobby,
      authorId: 'peer-aaaa3f1',
      authorNick: 'luna-cauta',
      text: 'only copy lives in memory',
      ts: Date.now(),
      encrypted: false,
      status: 'delivered',
      kind: 'user',
    })
    await capSubmit('tercera')

    fireEvent.click(screen.getByRole('button', { name: 'Leave lobby and join tercera' }))
    // The B7 pair: history-loss consent BEFORE anything is left.
    expect(screen.getByRole('dialog', { name: 'Leave lobby?' })).toBeInTheDocument()
    expect(useAppStore.getState().rooms[lobby]).toBeDefined()

    // Cancel keeps everything: dialog closed, popover with its offer intact.
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Leave lobby?' })).getByRole('button', {
        name: 'Cancel',
      }),
    )
    expect(screen.queryByRole('dialog', { name: 'Leave lobby?' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Leave lobby and join tercera' })).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: 'Leave lobby and join tercera' }))
    expect(screen.getByRole('dialog', { name: 'Leave lobby?' })).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'))

    await waitFor(() => {
      const state = useAppStore.getState()
      expect(state.rooms[lobby]).toBeUndefined()
      expect(Object.values(state.rooms).some((roomEntry) => roomEntry.name === 'tercera')).toBe(
        true,
      )
    })
  })

  it('the consent dialog shields the portaled popover from the outside-close (audit G8)', async () => {
    const { lobby } = await joinToCap()
    useAppStore.getState().appendMessage(lobby, {
      id: 'm-1',
      roomId: lobby,
      authorId: 'peer-aaaa3f1',
      authorNick: 'luna-cauta',
      text: 'only copy lives in memory',
      ts: Date.now(),
      encrypted: false,
      status: 'delivered',
      kind: 'user',
    })
    await capSubmit('tercera')
    fireEvent.click(screen.getByRole('button', { name: 'Leave lobby and join tercera' }))
    const dialog = screen.getByRole('dialog', { name: 'Leave lobby?' })

    // Audit G8 — the popover now portals to body, and the dialog portals
    // there too. A pointer-down INSIDE the dialog flow (the modal overlay,
    // which covers the whole screen while it is up) belongs to that flow —
    // its own Esc/backdrop contract governs — never to an outside dismissal
    // of the popover underneath: the offer row stays live beneath it.
    fireEvent.mouseDown(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('dialog', { name: 'Leave lobby?' })).toBeInTheDocument()
    expect(screen.getByRole('form', { name: 'Join by name' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Leave lobby and join tercera' })).toBeEnabled()

    // The dialog's own backdrop contract keeps working WITH the popover up:
    // a backdrop press cancels the dialog and still spares the popover.
    fireEvent.mouseDown(screen.getByRole('dialog', { name: 'Leave lobby?' }).parentElement!)
    expect(screen.queryByRole('dialog', { name: 'Leave lobby?' })).not.toBeInTheDocument()
    expect(screen.getByRole('form', { name: 'Join by name' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Leave lobby and join tercera' })).toBeEnabled()
  })

  it('a failed swap surfaces the join error and the offer yields to it', async () => {
    const { lobby, dev } = await joinToCap()
    await capSubmit('tercera')
    setJoinRoomFactory(
      vi.fn((): FakeTrysteroRoom => {
        throw new Error('boom — the swarm refused the join')
      }) as unknown as TrysteroJoinRoom,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Leave lobby and join tercera' }))

    // The manager's error surfaces verbatim in the same alert line. Wait for
    // the TEXT (not the alert role, which the stale cap notice already
    // satisfies): the assertion must not resolve before the swap's async
    // chain has settled — an early abort here would let the swap's join
    // register its connection during the NEXT test and steal a cap slot.
    await screen.findByText('boom — the swarm refused the join')
    expect(screen.getByRole('alert')).toHaveTextContent('boom — the swarm refused the join')
    // ...the consented leave stands, the other room stays...
    expect(useAppStore.getState().rooms[lobby]).toBeUndefined()
    expect(useAppStore.getState().rooms[dev]).toBeDefined()
    // ...and the offer list yields to the non-cap error: the slot is free,
    // so the typed join can simply be retried with Join.
    expect(
      screen.queryByText('Leave one of your active rooms to join #tercera:'),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('form', { name: 'Join by name' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Join' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Leaving & joining…' })).not.toBeInTheDocument()
  })

  it('the swap gives busy feedback and cannot double-fire (D17 pattern)', async () => {
    await joinToCap()
    await capSubmit('tercera')
    // A room whose getSelf stays pending: holds the swap inside the join so
    // the in-flight row is observable (the passwordRoomsUi D17 helper).
    const room = new FakeTrysteroRoom('room-tercera')
    let release: () => void = () => {}
    const pendingSelf = new Promise<SelfInfo>((resolve) => {
      release = () => resolve(room.selfInfo)
    })
    vi.spyOn(room, 'getSelf').mockReturnValue(pendingSelf)
    const factory = vi.fn(() => room)
    setJoinRoomFactory(factory as unknown as TrysteroJoinRoom)

    fireEvent.click(screen.getByRole('button', { name: 'Leave lobby and join tercera' }))

    // The leave landed (the store dropped lobby) but the join holds: the
    // pinned busy row keeps the wait visible with the captured name.
    await waitFor(() => expect(factory).toHaveBeenCalledTimes(1))
    const busyRow = screen.getByRole('button', { name: 'Leaving & joining…' })
    expect(busyRow).toBeDisabled()
    // The G4 spinner rides as decoration; the label carries the state.
    expect(busyRow.querySelector('span[aria-hidden="true"]')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Leave dev and join tercera' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Join' })).toBeDisabled()
    // Double-fire is impossible while the sequence runs.
    fireEvent.click(screen.getByRole('button', { name: 'Leaving & joining…' }))
    expect(factory).toHaveBeenCalledTimes(1)

    release()
    await waitFor(() => {
      expect(
        Object.values(useAppStore.getState().rooms).some(
          (roomEntry) => roomEntry.name === 'tercera',
        ),
      ).toBe(true)
    })
    expect(screen.queryByRole('button', { name: 'Leaving & joining…' })).not.toBeInTheDocument()
  })

  it('a suggested-room rejection offers the swap with the attempted name', async () => {
    const { lobby } = await joinToCap()
    render(<Sidebar />)

    // The suggested-room path runs through Sidebar.joinByName (issue #87):
    // the popover opens with the cap notice AND the offer, and its rows
    // join the SUGGESTED room (a public join — no password exists there).
    fireEvent.click(screen.getByRole('button', { name: '#general' }))
    expect(await screen.findByText('Active room limit reached (2)')).toBeInTheDocument()
    expect(screen.getByText('Leave one of your active rooms to join #general:')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Leave lobby and join general' })).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: 'Leave lobby and join general' }))

    await waitFor(() => {
      const state = useAppStore.getState()
      const joined = Object.values(state.rooms).find((roomEntry) => roomEntry.name === 'general')
      expect(joined).toBeDefined()
      expect(state.rooms[lobby]).toBeUndefined()
      expect(state.activeView).toEqual({ kind: 'room', id: joined?.id })
    })
    expect(screen.queryByRole('form', { name: 'Join by name' })).not.toBeInTheDocument()
  })
})

describe('Unread row emphasis (audit E6)', () => {
  /**
   * Audit E6 (umbrella #166) — read vs unread rows used to differ only by
   * the count pill. The emphasis is class-level and derived: an unread row
   * carries `font-semibold text-text` (bold, the high-contrast text token —
   * never muted), a read row keeps the inherited 400 weight, and the A4
   * selected treatment (bold + 3px accent bar) layers on top without
   * clashing. A mention marker is deliberately absent: the store carries no
   * per-conversation mention flag (mention detection lives behind the
   * manager's RF-09 notification seam only), so there is nothing honest to
   * render — the marker stays documented as planned, not shipped.
   */
  it('an unread background room is bold full-contrast; read rows stay plain', () => {
    const store = useAppStore.getState()
    store.setActiveView({ kind: 'room', id: 'room-lobby' })
    store.upsertRoom(room({ unread: 0 })) // selected, fully read
    store.upsertRoom(room({ id: 'room-dev', name: 'dev', status: 'searching', unread: 3 }))
    store.upsertRoom(room({ id: 'room-general', name: 'general', unread: 0 })) // read, background
    render(<Sidebar />)

    const selectedRow = screen.getByText('#lobby').closest('button') as HTMLElement
    const unreadRow = screen.getByText('#dev').closest('button') as HTMLElement
    const readRow = screen.getByText('#general').closest('button') as HTMLElement

    // The pending conversation stands out beyond the pill: bold + the
    // high-contrast text token (the AA duty rides the existing tokens —
    // no new colors), without stealing the selection's accent bar.
    expect(unreadRow).toHaveClass('font-semibold')
    expect(unreadRow).toHaveClass('text-text')
    expect(unreadRow).not.toHaveClass('text-muted')
    expect(unreadRow).not.toHaveClass('before:bg-accent')

    // A read, unselected row stays at the inherited weight with no color
    // override at all.
    expect(readRow).not.toHaveClass('font-semibold')
    expect(readRow).not.toHaveClass('text-text')
    expect(readRow).not.toHaveClass('text-muted')
    expect(readRow).not.toHaveClass('before:bg-accent')

    // The selected row keeps its A4 treatment (bold + accent bar) — bold
    // alone no longer implies unread.
    expect(selectedRow).toHaveClass('font-semibold')
    expect(selectedRow).toHaveClass('before:bg-accent')
  })

  it('emphasis is derived from unread: opening the room un-bolds it in the same write', () => {
    const store = useAppStore.getState()
    store.setActiveView({ kind: 'room', id: 'room-lobby' })
    store.upsertRoom(room({ unread: 0 }))
    store.upsertRoom(room({ id: 'room-dev', name: 'dev', status: 'searching', unread: 3 }))
    render(<Sidebar />)

    const devRow = screen.getByText('#dev').closest('button') as HTMLElement
    expect(devRow).toHaveClass('font-semibold', 'text-text')
    expect(screen.getByLabelText('3 unread')).toBeInTheDocument()

    // Opening the room is ONE store write (setActiveView, RF-02): the badge
    // drains and the emphasis falls away with it — the pill, the H3 cues
    // and the bold text all read the same `unread`, so they cannot drift.
    fireEvent.click(devRow)
    expect(useAppStore.getState().rooms['room-dev']?.unread).toBe(0)
    expect(screen.queryByLabelText('3 unread')).not.toBeInTheDocument()
    // The A4 selected treatment takes over (bold + accent bar); the E6
    // explicit text token belongs to the unread branch alone.
    expect(devRow).toHaveClass('font-semibold')
    expect(devRow).toHaveClass('before:bg-accent')
    expect(devRow).not.toHaveClass('text-text')
  })

  it('an unread DM channel gets the same emphasis until it is opened', () => {
    seedStore()
    const store = useAppStore.getState()
    store.ensureDmChannel('peer-bbbb9c2', 'zorro-bravo', 'B31F 09BC 77D2 4E5A')
    store.appendDmMessage('peer-bbbb9c2', {
      id: 'dm-1',
      roomId: 'dm:peer-bbbb9c2',
      authorId: 'peer-bbbb9c2',
      authorNick: 'zorro-bravo',
      text: 'psst',
      ts: Date.now(),
      encrypted: false,
      status: 'delivered',
      kind: 'user',
    })
    render(<Sidebar />)

    const dmRow = screen.getByText('zorro-bravo').closest('button') as HTMLElement
    expect(dmRow).toHaveClass('font-semibold')
    expect(dmRow).toHaveClass('text-text')
    expect(dmRow).not.toHaveClass('before:bg-accent')

    fireEvent.click(dmRow)
    expect(useAppStore.getState().dms['peer-bbbb9c2']?.unread).toBe(0)
    // Selected now: the A4 pair (bold + accent bar) replaces the unread one.
    expect(dmRow).toHaveClass('font-semibold')
    expect(dmRow).toHaveClass('before:bg-accent')
  })

  it('suggested and recent rows keep the muted vocabulary — emphasis never leaks there', () => {
    seedStore()
    render(<Sidebar />)

    // Non-conversation rows (Suggested/Recents) are the muted tier by
    // design (A4); E6 only promotes real conversations.
    const suggestedRow = screen.getByRole('button', { name: '#general' })
    expect(suggestedRow).toHaveClass('text-muted')
    expect(suggestedRow).not.toHaveClass('font-semibold')
    expect(suggestedRow).not.toHaveClass('text-text')
  })
})

describe('Suggested rooms disclosure (audit E10)', () => {
  /**
   * Audit E10 (umbrella #166, #286) — the fixed `#lobby`-family rows sat
   * above Recents with no way to put them away. The section heading is now
   * a disclosure (the G7 pill's rotating-chevron idiom, ARIA APG pattern:
   * a button inside the h2, `aria-expanded` carries the state) whose
   * open/collapsed choice is the PERSISTED `showSuggestedRooms` setting —
   * one field inside `gritos:settings` (spec §8.2's single record), so it
   * survives reloads and dies with the panic wipe like every other
   * preference. The section only renders while at least one suggestion is
   * joinable (the pre-existing rule), so the disclosure exists only when
   * there is something to collapse.
   */
  const TOGGLE_NAME = 'Show or hide suggested rooms'

  beforeEach(() => {
    // The module-level app store has no reset helper (the emptyStates
    // precedent): clear it so earlier describes' joined rooms cannot
    // shrink the Suggested list this block asserts against.
    useAppStore.setState({ activeView: null, rooms: {}, dms: {}, manualDms: {}, recentRooms: [] })
  })

  it('the heading disclosure collapses the Suggested rows and persists the choice', () => {
    seedStore()
    render(<Sidebar />)

    const toggle = screen.getByRole('button', { name: TOGGLE_NAME })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('region', { name: 'Suggested rooms' }).textContent).toContain(
      '#general',
    )

    fireEvent.click(toggle)

    // Collapsed: the rows are gone, the heading stays re-openable with the
    // state flipped, and the write landed in the persisted record.
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('region', { name: 'Suggested rooms' }).textContent).not.toContain(
      '#general',
    )
    expect(useSettingsStore.getState().settings.showSuggestedRooms).toBe(false)
    const stored = JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) as string) as {
      showSuggestedRooms: boolean
    }
    expect(stored.showSuggestedRooms).toBe(false)
  })

  it('a persisted collapsed choice mounts the section already collapsed and re-opens', () => {
    seedStore()
    useSettingsStore.getState().setSettings({ showSuggestedRooms: false })
    render(<Sidebar />)

    expect(
      screen.getByRole('region', { name: 'Suggested rooms' }).textContent,
    ).not.toContain('#general')
    expect(screen.getByRole('button', { name: TOGGLE_NAME })).toHaveAttribute(
      'aria-expanded',
      'false',
    )

    // The disclosure is a toggle, not a one-way hide: clicking brings the
    // rows back and flips the persisted choice with it.
    fireEvent.click(screen.getByRole('button', { name: TOGGLE_NAME }))
    expect(screen.getByRole('region', { name: 'Suggested rooms' }).textContent).toContain(
      '#general',
    )
    expect(useSettingsStore.getState().settings.showSuggestedRooms).toBe(true)
  })

  it('the G7 idiom: the collapsed heading carries the plain chevron, expanded rotates it', () => {
    seedStore()
    render(<Sidebar />)

    const toggle = screen.getByRole('button', { name: TOGGLE_NAME })
    const chevron = toggle.querySelector('svg')
    expect(chevron).not.toBeNull()
    expect(chevron?.getAttribute('aria-hidden')).toBe('true')
    expect(toggle.querySelector('svg.transition-transform')).not.toBeNull()
    expect(toggle.querySelector('svg.rotate-180')).not.toBeNull() // expanded default

    fireEvent.click(toggle)
    expect(toggle.querySelector('svg.rotate-180')).toBeNull() // collapsed: plain chevron
  })

  it('no disclosure when every suggestion is already active', () => {
    const store = useAppStore.getState()
    for (const name of ['lobby', 'general', 'dev', 'random']) {
      store.upsertRoom(room({ id: `room-${name}`, name }))
    }
    render(<Sidebar />)

    // The pre-existing rule stands: nothing joinable → no section, and so
    // nothing to collapse either.
    expect(screen.queryByRole('region', { name: 'Suggested rooms' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: TOGGLE_NAME })).not.toBeInTheDocument()
  })
})

describe('Room search filter (audit E10)', () => {
  /**
   * Audit E10 (umbrella #166, #286) — the rooms section had no way to find
   * a row once the lists grew. A dumb client-side filter renders at the
   * top of the section ONLY when the user-grown rows (active + recents)
   * exceed `ROOM_SEARCH_THRESHOLD` (8, lib/rooms): below it the plain scan
   * beats typing and the input never renders. It filters Active, Suggested
   * and Recent rows by case-insensitive substring (one leading `#`
   * stripped — the E3 quick-switcher convention), Esc clears, sections
   * with zero matches stand down while a query is active, and a query
   * matching nothing gets one muted line (the quick-switcher wording,
   * scoped to rooms). The query is transient component state — never
   * persisted; a threshold crossing below clears it for free.
   */
  const SEARCH_ARIA = 'Filter rooms'

  beforeEach(() => {
    // Same store reset as the disclosure block: the row counts under the
    // threshold are exact assertions here, so earlier describes' leftover
    // joins must not count into them.
    useAppStore.setState({ activeView: null, rooms: {}, dms: {}, manualDms: {}, recentRooms: [] })
  })

  /** 5 active rooms + 5 visible recents = 10 user-grown rows (> 8). */
  function seedLongList(): void {
    const store = useAppStore.getState()
    const active = ['alpha', 'bravo', 'charlie', 'delta', 'lobby']
    store.setActiveView({ kind: 'room', id: 'room-alpha' })
    for (const name of active) {
      store.upsertRoom(room({ id: `room-${name}`, name }))
    }
    store.setRecentRooms(['eco', 'foxtrot', 'golf', 'hotel', 'india'])
  }

  it('never renders below the threshold — the short sidebar stays a plain scan', () => {
    seedStore() // 2 active + 1 visible recent = 3 rows
    render(<Sidebar />)
    expect(screen.queryByLabelText(SEARCH_ARIA)).not.toBeInTheDocument()
    expect(2 + 1).toBeLessThanOrEqual(ROOM_SEARCH_THRESHOLD)
  })

  it('renders past the threshold and filters every section by substring', () => {
    seedLongList()
    render(<Sidebar />)
    expect(screen.getByLabelText(SEARCH_ARIA)).toBeInTheDocument()

    // Case-insensitive substring over the room name: 'ALP' finds only
    // #alpha ('alp' is its prefix); every other section empties out.
    fireEvent.change(screen.getByLabelText(SEARCH_ARIA), { target: { value: 'ALP' } })

    expect(screen.getByText('#alpha')).toBeInTheDocument()
    expect(screen.queryByText('#bravo')).not.toBeInTheDocument()
    expect(screen.queryByText('#eco')).not.toBeInTheDocument()
    // Nothing suggested matches 'alp' → the whole Suggested section hides.
    expect(screen.queryByRole('region', { name: 'Suggested rooms' })).not.toBeInTheDocument()
    // No recent matches 'alp' → the section stands down with its rows.
    expect(screen.queryByRole('region', { name: 'Recent rooms' })).not.toBeInTheDocument()
  })

  it('a leading # in the query is stripped (the E3 quick-switcher convention)', () => {
    seedLongList()
    render(<Sidebar />)
    fireEvent.change(screen.getByLabelText(SEARCH_ARIA), { target: { value: '#golf' } })

    expect(screen.getByText('#golf')).toBeInTheDocument()
    expect(screen.queryByText('#alpha')).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Recent rooms' }).textContent).not.toContain('#eco')
  })

  it('Esc clears the query and restores every row', () => {
    seedLongList()
    render(<Sidebar />)
    const input = screen.getByLabelText(SEARCH_ARIA)
    fireEvent.change(input, { target: { value: 'bravo' } })
    expect(screen.queryByText('#alpha')).not.toBeInTheDocument()

    fireEvent.keyDown(input, { key: 'Escape' })

    expect(input).toHaveValue('')
    expect(screen.getByText('#alpha')).toBeInTheDocument()
    expect(screen.getByText('#india')).toBeInTheDocument()
  })

  it('a query matching nothing shows the single no-match line (the helpers stand down)', () => {
    seedLongList()
    render(<Sidebar />)
    fireEvent.change(screen.getByLabelText(SEARCH_ARIA), { target: { value: 'zzzz' } })

    expect(screen.getByText('No rooms match "zzzz"')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Active rooms' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Recent rooms' })).not.toBeInTheDocument()
    // The no-match line replaces, never stacks on, the empty-active helper.
    expect(screen.queryByText('No active rooms yet.')).not.toBeInTheDocument()
  })

  it('dropping under the threshold clears a stale query with the input', () => {
    seedLongList()
    render(<Sidebar />)
    const input = screen.getByLabelText(SEARCH_ARIA)
    fireEvent.change(input, { target: { value: 'bravo' } })
    expect(screen.queryByText('#alpha')).not.toBeInTheDocument()

    // Leave rooms down to 3 user-grown rows: the input unmounts and the
    // stale filter must not outlive it. The writes ride act() so the
    // store subscriptions flush before the assertions.
    act(() => {
      for (const name of ['charlie', 'delta']) {
        const target = Object.values(useAppStore.getState().rooms).find(
          (roomEntry) => roomEntry.name === name,
        )
        if (target !== undefined) useAppStore.getState().removeRoom(target.id)
      }
      useAppStore.getState().setRecentRooms([])
    })

    expect(screen.queryByLabelText(SEARCH_ARIA)).not.toBeInTheDocument()
    expect(screen.getByText('#alpha')).toBeInTheDocument()
  })
})

describe('PeerList local mute (issue #95)', () => {
  // 128-bit fingerprint in the spaced 8×4 display form, as announced/derived.
  const PEER_FP = 'A31F 09BC 77D2 4E5A 0F1E 2D3C 4B5A 6978'
  // Canonical form persisted by the settings store (issue #95 phase 1).
  const CANONICAL_FP = 'A31F09BC77D24E5A0F1E2D3C4B5A6978'

  function seedMutePeer(withFingerprint: boolean): void {
    const store = useAppStore.getState()
    // Focus first: the mute system line lands on the active room's feed.
    store.setActiveView({ kind: 'room', id: 'room-lobby' })
    store.upsertRoom(
      room({
        peers: [
          withFingerprint
            ? { ...peer('peer-aaaa3f1', 'luna-cauta'), fingerprint: PEER_FP }
            : peer('peer-aaaa3f1', 'luna-cauta'),
        ],
      }),
    )
  }

  function openPeerMenu(): void {
    // Scoped to the Pares section: an open DM channel would list the same
    // nickname under Direct messages.
    const pares = within(screen.getByRole('region', { name: 'Peers' }))
    fireEvent.click(pares.getByText('luna-cauta').closest('button') as HTMLElement)
  }

  function systemLines(): string[] {
    const stored = useAppStore.getState().rooms['room-lobby']
    if (stored === undefined) return []
    return stored.messages.filter((message) => message.kind === 'system').map((m) => m.text)
  }

  it('Mute mutes by canonical fingerprint and announces the local line (issue #95)', () => {
    seedMutePeer(true)
    render(<PeerList room={activeLobby()} />)
    openPeerMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mute' }))

    // The mute keys on the canonical fingerprint, never the nickname.
    expect(useSettingsStore.getState().settings.mutedFingerprints).toEqual([CANONICAL_FP])
    // Local-only line on the active room feed (RF-06 style).
    expect(systemLines()).toContain('@luna-cauta was muted')
  })

  it('muting a peer with an open DM channel confirms first; cancel keeps the list (issue #95)', () => {
    seedMutePeer(true)
    useAppStore.getState().ensureDmChannel('peer-aaaa3f1', 'luna-cauta', PEER_FP)
    render(<PeerList room={activeLobby()} />)
    openPeerMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mute' }))

    // The dialog discloses the DM loss; nothing is muted yet.
    expect(screen.getByRole('dialog', { name: 'Mute peer' })).toBeInTheDocument()
    expect(useSettingsStore.getState().settings.mutedFingerprints).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(useSettingsStore.getState().settings.mutedFingerprints).toEqual([])
    expect(systemLines()).not.toContain('@luna-cauta was muted')

    // Confirming the second attempt applies the mute.
    openPeerMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mute' }))
    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'))
    expect(useSettingsStore.getState().settings.mutedFingerprints).toEqual([CANONICAL_FP])
    expect(systemLines()).toContain('@luna-cauta was muted')
  })

  it('a muted peer offers Unmute and announces the local unmute line (issue #95)', () => {
    seedMutePeer(true)
    expect(useSettingsStore.getState().muteFingerprint(PEER_FP, 'luna-cauta')).toBe(true)
    render(<PeerList room={activeLobby()} />)
    openPeerMenu()
    expect(screen.queryByRole('menuitem', { name: 'Mute' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Unmute' }))

    expect(useSettingsStore.getState().settings.mutedFingerprints).toEqual([])
    expect(systemLines()).toContain('@luna-cauta is no longer muted')
  })

  it('Mute stays disabled until the peer announces a fingerprint (issue #95, #149)', () => {
    seedMutePeer(false)
    render(<PeerList room={activeLobby()} />)
    openPeerMenu()
    expect(screen.getByRole('menuitem', { name: 'Mute' })).toBeDisabled()
    // Same gate as Copy fingerprint: without an identity there is nothing
    // to key the mute on. Issue #149 — this is now the PERMANENT state of a
    // peer that withholds `keys` (its self-declared presence fp never lands
    // on the entry), so neither affordance can ever key on a declared value.
    expect(screen.getByRole('menuitem', { name: 'Copy fingerprint' })).toBeDisabled()
  })
})

describe('Peer-menu drawer-close seam (issue #343, task 1)', () => {
  /**
   * Issue #343 (task 1) — in the compact shell (viewport ≤ 960 px wide or
   * ≤ 500 px tall) the sidebar renders as a modal drawer whose ONLY close
   * seam was `onRoomOpened`, fired exclusively from the room/DM rows and the
   * join popover. The peer menu's view-opening actions bypassed it: the DM
   * view + call strip ended up rendered underneath the z-30 drawer,
   * invisible. Sidebar now feeds the same callback to PeerList as
   * `onViewOpened`, and these tests pin the contract through Sidebar's
   * wiring exactly the way ChatLayout feeds it (one `onRoomOpened` spy on
   * the sidebar root):
   * - Direct message and a SUCCESSFUL Voice/Video call fire the seam once
   *   (the drawer closes and the opened view becomes visible);
   * - a refused call (the user stays in the sidebar with the warning toast)
   *   and the non-navigating entries (Copy fingerprint, Mute/Unmute) never
   *   fire it (the drawer stays open).
   */
  const PEER_FP = 'A31F 09BC 77D2 4E5A 0F1E 2D3C 4B5A 6978'

  function seedSeamPeer(): void {
    const store = useAppStore.getState()
    store.setActiveView({ kind: 'room', id: 'room-lobby' })
    store.upsertRoom(
      room({ peers: [{ ...peer('peer-aaaa3f1', 'luna-cauta'), fingerprint: PEER_FP }] }),
    )
  }

  function openSeamMenu(): void {
    // Scoped to the Pares section: an open DM channel would list the same
    // nickname under Direct messages.
    const pares = within(screen.getByRole('region', { name: 'Peers' }))
    fireEvent.click(pares.getByText('luna-cauta').closest('button') as HTMLElement)
  }

  beforeEach(() => {
    // Each test resolves its own placement outcome; between tests the mock
    // goes back to delegating to the real implementation (mockReset restores
    // the implementation the vi.fn was created with).
    vi.mocked(placeCall).mockReset()
  })

  afterEach(() => {
    vi.mocked(placeCall).mockReset()
    Reflect.deleteProperty(window.navigator, 'clipboard')
  })

  it('Direct message fires the drawer-close seam and focuses the channel', () => {
    const onViewOpened = vi.fn()
    seedSeamPeer()
    render(<PeerList room={activeLobby()} onViewOpened={onViewOpened} />)
    openSeamMenu()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Direct message' }))

    // The seam fired exactly once (ChatLayout closes the panel/drawer with it)
    // and the DM view actually opened underneath.
    expect(onViewOpened).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().activeView).toEqual({ kind: 'dm', peerId: 'peer-aaaa3f1' })
  })

  it('a successful voice call fires the drawer-close seam only once placeCall resolves', async () => {
    const onViewOpened = vi.fn()
    seedSeamPeer()
    vi.mocked(placeCall).mockResolvedValue({ ok: true })
    render(<PeerList room={activeLobby()} onViewOpened={onViewOpened} />)
    openSeamMenu()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Voice call' }))
    // The seam lives in the SUCCESS branch only: before the placement
    // resolves nothing has left the panel yet.
    expect(onViewOpened).not.toHaveBeenCalled()
    await act(async () => {})

    expect(placeCall).toHaveBeenCalledWith('peer-aaaa3f1', 'audio')
    expect(onViewOpened).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().activeView).toEqual({ kind: 'dm', peerId: 'peer-aaaa3f1' })
  })

  it('a successful video call fires the drawer-close seam the same way', async () => {
    const onViewOpened = vi.fn()
    seedSeamPeer()
    vi.mocked(placeCall).mockResolvedValue({ ok: true })
    render(<PeerList room={activeLobby()} onViewOpened={onViewOpened} />)
    openSeamMenu()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Video call' }))
    await act(async () => {})

    expect(placeCall).toHaveBeenCalledWith('peer-aaaa3f1', 'av')
    expect(onViewOpened).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().activeView).toEqual({ kind: 'dm', peerId: 'peer-aaaa3f1' })
  })

  it('a refused call keeps the drawer open: the seam never fires', async () => {
    const onViewOpened = vi.fn()
    seedSeamPeer()
    vi.mocked(placeCall).mockResolvedValue({ ok: false, reason: 'in-call' })
    render(<PeerList room={activeLobby()} onViewOpened={onViewOpened} />)
    openSeamMenu()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Voice call' }))
    await act(async () => {})

    // A refusal keeps the user in the panel (the honest warning toast is
    // the callUi suite's seam) — no navigation, no drawer close.
    expect(onViewOpened).not.toHaveBeenCalled()
    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: 'room-lobby' })
  })

  it('Copy fingerprint never fires the seam (the user stays in the panel)', async () => {
    const onViewOpened = vi.fn()
    seedSeamPeer()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(window.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    render(<PeerList room={activeLobby()} onViewOpened={onViewOpened} />)
    openSeamMenu()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy fingerprint' }))
    await act(async () => {})

    // The copy itself ran (the clipboard stub got the spaced fingerprint);
    // the seam did not — a non-navigating action keeps the panel/drawer open.
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith(PEER_FP)
    expect(onViewOpened).not.toHaveBeenCalled()
  })

  it('Mute never fires the seam (the drawer stays open)', () => {
    const onViewOpened = vi.fn()
    seedSeamPeer()
    render(<PeerList room={activeLobby()} onViewOpened={onViewOpened} />)
    openSeamMenu()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Mute' }))

    expect(useSettingsStore.getState().settings.mutedFingerprints).toHaveLength(1)
    expect(onViewOpened).not.toHaveBeenCalled()
  })

  it('Unmute never fires the seam (the drawer stays open)', () => {
    const onViewOpened = vi.fn()
    seedSeamPeer()
    expect(useSettingsStore.getState().muteFingerprint(PEER_FP, 'luna-cauta')).toBe(true)
    render(<PeerList room={activeLobby()} onViewOpened={onViewOpened} />)
    openSeamMenu()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Unmute' }))

    expect(useSettingsStore.getState().settings.mutedFingerprints).toEqual([])
    expect(onViewOpened).not.toHaveBeenCalled()
  })
})

describe('RoomList leave ✕ hit area (audit A5)', () => {
  it('grows the leave ✕ to a 40×40 px hit area while the row stays compact', () => {
    seedStore()
    render(<Sidebar />)

    // The audit measured the ✕ at 18.7×20 px. HIT_AREA gives it a real
    // 40×40 px box (min-h-10/min-w-10 = 40 px) with the glyph centered.
    const leave = screen.getByRole('button', { name: 'Leave lobby' })
    expect(leave).toHaveClass(
      'min-h-10',
      'min-w-10',
      'inline-flex',
      'items-center',
      'justify-center',
    )

    // -my-1.5 gives the row height back (40 − 12 = 28 px): the compact
    // §10.1 rows don't grow — the extra hit box rides the 4 px inter-row
    // gap (the slight-overlap override WCAG 2.5.8 target-size allows).
    expect(leave).toHaveClass('-my-1.5')
  })

  it('the sidebar entry buttons clear the 40 px floor (audit A5)', () => {
    // The '+ Contact' entry rides the global-DM opt-in (Settings → Privacy).
    useSettingsStore.getState().setSettings({ globalDm: true })
    render(<Sidebar onOpenManualDm={vi.fn()} onOpenContact={vi.fn()} />)

    // The '+ Contact'/'+ Invite' entries measured ~20 px tall.
    for (const name of ['+ Contact', '+ Invite']) {
      expect(screen.getByRole('button', { name })).toHaveClass(
        'min-h-10',
        'inline-flex',
        'items-center',
      )
    }
    // The '+ Join' entry measured ~34 px tall.
    expect(screen.getByRole('button', { name: '+ Join' })).toHaveClass(
      'min-h-10',
      'inline-flex',
      'items-center',
    )
  })
})

describe('RoomList leave ✕ visibility and confirmation (audit B7)', () => {
  // Leaving destroys the room's in-memory history, so a room that still
  // holds messages must ask before acting; an empty room has nothing to
  // lose and leaves immediately.
  function roomMessage(roomId: string, id: string): Message {
    return {
      id,
      roomId,
      authorId: 'peer-aaaa3f1',
      authorNick: 'luna-cauta',
      text: 'only copy lives in memory',
      ts: Date.now(),
      encrypted: false,
      status: 'delivered',
      kind: 'user',
    }
  }

  it('pins the leave ✕ visible on coarse pointers while desktop keeps the hover-reveal', () => {
    seedStore()
    render(<Sidebar />)

    const leave = screen.getByRole('button', { name: 'Leave lobby' })
    // Audit B7 — `opacity-0` until hover/focus hides a still-tappable
    // destructive control on touch (no hover there): the v4 media-query
    // variant forces opacity 1 under `@media (pointer: coarse)`.
    expect(leave).toHaveClass('pointer-coarse:opacity-100')
    // Desktop may keep the hover-reveal: the base classes are untouched.
    expect(leave).toHaveClass('opacity-0', 'group-hover:opacity-100', 'focus-visible:opacity-100')
  })

  it('an empty room leaves immediately without any dialog', async () => {
    const connection = await joinRoom('dev')
    render(<Sidebar />)
    expect(useAppStore.getState().rooms[connection.roomId]?.messages).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: 'Leave dev' }))

    await waitFor(() => {
      expect(useAppStore.getState().rooms[connection.roomId]).toBeUndefined()
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('a room with messages asks for confirmation before anything is left', async () => {
    const connection = await joinRoom('dev')
    useAppStore.getState().appendMessage(connection.roomId, roomMessage(connection.roomId, 'm-1'))
    render(<Sidebar />)

    fireEvent.click(screen.getByRole('button', { name: 'Leave dev' }))

    // The dialog discloses the history loss; the room is untouched until it
    // resolves.
    expect(screen.getByRole('dialog', { name: 'Leave dev?' })).toBeInTheDocument()
    expect(useAppStore.getState().rooms[connection.roomId]).toBeDefined()
  })

  it('confirming the dialog leaves the room and closes it', async () => {
    const connection = await joinRoom('dev')
    useAppStore.getState().appendMessage(connection.roomId, roomMessage(connection.roomId, 'm-1'))
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: 'Leave dev' }))
    expect(screen.getByRole('dialog', { name: 'Leave dev?' })).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('confirm-dialog-confirm'))

    await waitFor(() => {
      expect(useAppStore.getState().rooms[connection.roomId]).toBeUndefined()
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('canceling keeps the room with its history intact', async () => {
    const connection = await joinRoom('dev')
    useAppStore.getState().appendMessage(connection.roomId, roomMessage(connection.roomId, 'm-1'))
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: 'Leave dev' }))
    expect(screen.getByRole('dialog', { name: 'Leave dev?' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(useAppStore.getState().rooms[connection.roomId]).toBeDefined()
    expect(useAppStore.getState().rooms[connection.roomId]?.messages).toHaveLength(1)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('Sidebar identity footer (audit E4)', () => {
  // 128-bit fingerprint in the spaced 8×4 display form, as the session
  // identity stores it (computeFingerprint's §9.1 format).
  const OWN_FP = 'A31F 09BC 77D2 4E5A 51C0 FFEE 1234 5678'
  const TRIGGER_NAME = 'Account and settings'

  beforeEach(() => {
    useToastStore.getState().dismiss()
  })

  afterEach(() => {
    useToastStore.getState().dismiss()
    Reflect.deleteProperty(window.navigator, 'clipboard')
  })

  function seedIdentity(): void {
    useAppStore.getState().setIdentity({
      nickname: 'zorro-bravo',
      fingerprint: OWN_FP,
      createdAt: 1_700_000_000_000,
    })
  }

  function stubClipboard(writeText: ReturnType<typeof vi.fn>): void {
    Object.defineProperty(window.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
  }

  /**
   * ChatLayout's exact pair (audit E4): the sidebar plus THE one shared
   * settings modal, driven by the `useUiStore.settingsOpen` seam.
   */
  function SidebarWithSharedSettings() {
    const settingsOpen = useUiStore((state) => state.settingsOpen)
    const closeSettings = useUiStore((state) => state.closeSettings)
    return (
      <>
        <Sidebar />
        <SettingsModal open={settingsOpen} onClose={closeSettings} />
      </>
    )
  }

  it('pins the own nickname and the account trigger below the lists', () => {
    seedStore()
    seedIdentity()
    render(<Sidebar />)

    const trigger = screen.getByRole('button', { name: TRIGGER_NAME })
    const footer = trigger.closest('footer')
    expect(footer).not.toBeNull()
    // Issue #425 (task 4) — circular monogram avatar with first grapheme + direct Settings button.
    const avatar = footer?.querySelector('span[aria-hidden="true"]') as HTMLElement | null
    expect(avatar).not.toBeNull()
    expect(avatar).toHaveTextContent('z')
    expect(avatar).toHaveClass('rounded-full', 'h-8', 'w-8')
    expect(avatar?.style.color).toMatch(/^var\(--gritos-author-\d+\)$/)

    const settingsBtn = within(footer as HTMLElement).getByRole('button', { name: 'Settings' })
    expect(settingsBtn).toHaveClass('min-h-10', 'min-w-10', 'inline-flex')

    // The nickname: bold, truncated, on the footer's left (C4-adjacent E4
    // compactness — no status line, just the name).
    const nickname = within(footer as HTMLElement).getByText('zorro-bravo')
    expect(nickname).toHaveClass('font-semibold', 'truncate')
    // The trigger rides the shared ghost style + ≥40 px hit area.
    expect(trigger).toHaveClass('min-h-10', 'min-w-10', 'inline-flex')
    // Pinned: the footer never scrolls away with the lists.
    expect(footer).toHaveClass('shrink-0')
  })

  it('direct Settings button opens THE one settings modal in one click (issue #425, task 4)', () => {
    seedStore()
    seedIdentity()
    render(<SidebarWithSharedSettings />)
    expect(useUiStore.getState().settingsOpen).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))

    expect(useUiStore.getState().settingsOpen).toBe(true)
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument()
    expect(screen.queryByRole('menu', { name: TRIGGER_NAME })).not.toBeInTheDocument()
  })

  it('renders no footer without an identity (standalone renders stay unchanged)', () => {
    seedStore()
    render(<Sidebar />)
    expect(screen.queryByRole('button', { name: TRIGGER_NAME })).not.toBeInTheDocument()
  })

  it('the menu opens with the Settings and Copy fingerprint entries and closes on Escape', () => {
    seedStore()
    seedIdentity()
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: TRIGGER_NAME }))

    const menu = screen.getByRole('menu', { name: TRIGGER_NAME })
    // Reused copy (no new keys): `common.settings` + `dm.copyFingerprint`.
    expect(within(menu).getByRole('menuitem', { name: 'Settings' })).toBeEnabled()
    expect(within(menu).getByRole('menuitem', { name: 'Copy fingerprint' })).toBeEnabled()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: TRIGGER_NAME })).not.toBeInTheDocument()
  })

  it('Settings flips the shared seam and opens THE one settings modal (no second instance)', () => {
    seedStore()
    seedIdentity()
    render(<SidebarWithSharedSettings />)
    expect(useUiStore.getState().settingsOpen).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: TRIGGER_NAME }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Settings' }))

    // The same seam the header ⚙ flips; ChatLayout's single instance opens.
    expect(useUiStore.getState().settingsOpen).toBe(true)
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument()
    // The menu closed after the action (PeerList menu contract).
    expect(screen.queryByRole('menu', { name: TRIGGER_NAME })).not.toBeInTheDocument()
  })

  it('Copy fingerprint copies the spaced own fingerprint and confirms on the success toast', async () => {
    seedStore()
    seedIdentity()
    const writeText = vi.fn().mockResolvedValue(undefined)
    stubClipboard(writeText)
    render(
      <>
        <Sidebar />
        <FeedbackToast />
      </>,
    )

    fireEvent.click(screen.getByRole('button', { name: TRIGGER_NAME }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy fingerprint' }))

    // Audit H2 contract, same as DmHeader/PeerList: success kind with the
    // pinned `dm.fingerprintCopied` wording, spaced 8×4 form copied.
    const toast = await screen.findByText('Fingerprint copied.')
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith(OWN_FP)
    expect(toast.closest('[data-kind]')).toHaveAttribute('data-kind', 'success')
    expect(screen.queryByRole('menu', { name: TRIGGER_NAME })).not.toBeInTheDocument()
  })

  it('a denied clipboard shows the honest warning toast (no crash, no success)', async () => {
    seedStore()
    seedIdentity()
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    stubClipboard(writeText)
    render(
      <>
        <Sidebar />
        <FeedbackToast />
      </>,
    )

    fireEvent.click(screen.getByRole('button', { name: TRIGGER_NAME }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy fingerprint' }))

    const toast = await screen.findByText('Copy failed — the browser blocked clipboard access.')
    expect(toast.closest('[data-kind]')).toHaveAttribute('data-kind', 'warning')
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Fingerprint copied.')).not.toBeInTheDocument()
  })
})

describe('Anchored join popover (audit G8)', () => {
  /**
   * Audit G8 (umbrella #166, #286) — the join popover used to expand INLINE
   * under the + Join trigger, pushing the whole sidebar content down. It now
   * renders through the E8 anchored-popover contract, extracted into
   * hooks/useAnchoredPopover and shared with the peer menu: portaled to
   * body, fixed under the trigger, closed by Esc (focus back to the
   * trigger, A7), by any scroll/resize while open, and by a pointer-down
   * beyond the trigger and the popover itself. Everything already pinned
   * keeps working unchanged: the trigger still toggles, the issue #99
   * executor seam still opens it prefilled, and the E7 offer, D17 busy and
   * error-alert behaviors live inside untouched (their suites run above and
   * in passwordRoomsUi.test.tsx).
   */

  it('the open popover portals out of the sidebar scroll container, anchored to the trigger', () => {
    seedStore()
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: '+ Join' }))

    const form = screen.getByRole('form', { name: 'Join by name' })
    // No longer a descendant of the sidebar's `overflow-y-auto` wrapper:
    // opening it cannot push the sidebar content down (the G8 complaint),
    // and no list growth can clip it.
    const scrollable = screen
      .getByRole('region', { name: 'Active rooms' })
      .closest('.overflow-y-auto')
    expect(scrollable).not.toBeNull()
    expect(scrollable?.contains(form)).toBe(false)
    // It lives directly under the portal target (body), floated by a fixed
    // wrapper — the E8 anchor discipline shared with the peer menu.
    expect(form.parentElement).toHaveStyle({ position: 'fixed' })
    expect(form.parentElement?.parentElement).toBe(document.body)
    // The trigger announces the popover it owns (the account-menu idiom).
    const trigger = screen.getByRole('button', { name: '+ Join' })
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
  })

  it('closes on Escape and hands the focus back to the + Join trigger (RNF-05, audit A7)', () => {
    seedStore()
    render(<Sidebar />)
    const trigger = screen.getByRole('button', { name: '+ Join' })
    fireEvent.click(trigger)
    expect(screen.getByRole('form', { name: 'Join by name' })).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'Escape' })

    expect(screen.queryByRole('form', { name: 'Join by name' })).not.toBeInTheDocument()
    // A7 — the dismissal hands the focus back to the trigger instead of
    // letting it fall to <body>.
    expect(trigger).toHaveFocus()
  })

  it('clicking + Join again toggles the popover closed (pre-G8 behavior)', () => {
    seedStore()
    render(<Sidebar />)
    const trigger = screen.getByRole('button', { name: '+ Join' })
    fireEvent.click(trigger)
    expect(screen.getByRole('form', { name: 'Join by name' })).toBeInTheDocument()

    fireEvent.click(trigger)

    expect(screen.queryByRole('form', { name: 'Join by name' })).not.toBeInTheDocument()
  })

  it('closes on a pointer-down outside the trigger and the popover, never on one inside', () => {
    seedStore()
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: '+ Join' }))
    const form = screen.getByRole('form', { name: 'Join by name' })

    // The popover counts as inside (typing, picking an offer row).
    fireEvent.mouseDown(form)
    expect(screen.getByRole('form', { name: 'Join by name' })).toBeInTheDocument()
    // The trigger counts as inside too: its own click toggle stays the one
    // handler for it (a mousedown-outside close would fight the toggle and
    // re-open the popover on every click).
    fireEvent.mouseDown(screen.getByRole('button', { name: '+ Join' }))
    expect(screen.getByRole('form', { name: 'Join by name' })).toBeInTheDocument()

    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('form', { name: 'Join by name' })).not.toBeInTheDocument()
  })

  it('closes when anything scrolls while open — the fixed anchor is stale (audit E8)', () => {
    seedStore()
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: '+ Join' }))
    expect(screen.getByRole('form', { name: 'Join by name' })).toBeInTheDocument()

    fireEvent.scroll(window)

    expect(screen.queryByRole('form', { name: 'Join by name' })).not.toBeInTheDocument()
  })

  it('a scroll scoped to the popover itself does not close it (the E7 list scrolls internally)', () => {
    seedStore()
    render(<Sidebar />)
    fireEvent.click(screen.getByRole('button', { name: '+ Join' }))
    const form = screen.getByRole('form', { name: 'Join by name' })

    // G8 — the offer list caps at a max-height and scrolls internally; a
    // scroll whose target lives inside the popover moves no anchor.
    fireEvent.scroll(form)
    expect(screen.getByRole('form', { name: 'Join by name' })).toBeInTheDocument()
  })

  it('still opens prefilled from the /room executor seam and clears it on close (issue #99)', () => {
    seedStore()
    render(<Sidebar />)

    // No click exists on this path — the anchor effect measures the trigger
    // whenever the seam opens the form.
    act(() => {
      useUiStore.getState().openJoinPopover('micasa')
    })
    expect(screen.getByLabelText('Room name')).toHaveValue('micasa')
    expect(screen.getByRole('form', { name: 'Join by name' })).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('form', { name: 'Join by name' })).not.toBeInTheDocument()
    expect(useUiStore.getState().joinPopoverName).toBeNull()
    expect(screen.getByRole('button', { name: '+ Join' })).toHaveFocus()
  })
})

describe('Sidebar quick switcher & inline join header (issue #425, task 4)', () => {
  it('renders a pinned Quick search button above the scroll container and invokes onOpenQuickSwitcher', () => {
    seedStore()
    const onOpenQuickSwitcher = vi.fn()
    render(<Sidebar onOpenQuickSwitcher={onOpenQuickSwitcher} />)

    const quickSearch = screen.getByRole('button', { name: 'Quick search…' })
    expect(quickSearch).toHaveClass('min-h-10', 'inline-flex', 'shrink-0')
    expect(quickSearch.querySelector('svg')).not.toBeNull()
    const kbd = quickSearch.querySelector('kbd')
    expect(kbd).not.toBeNull()
    expect(kbd).toHaveAttribute('aria-hidden', 'true')
    expect(kbd).toHaveTextContent('⌘K')

    const scrollable = screen
      .getByRole('region', { name: 'Active rooms' })
      .closest('.overflow-y-auto')
    expect(scrollable?.contains(quickSearch)).toBe(false)

    fireEvent.click(quickSearch)
    expect(onOpenQuickSwitcher).toHaveBeenCalledTimes(1)
  })

  it('omits the Quick search button when onOpenQuickSwitcher is omitted', () => {
    seedStore()
    render(<Sidebar />)
    expect(screen.queryByRole('button', { name: 'Quick search…' })).not.toBeInTheDocument()
  })

  it('places + Join inline inside the Active rooms section header and omits it when RoomList is standalone', () => {
    seedStore()
    render(<Sidebar />)

    const activeSection = screen.getByRole('region', { name: 'Active rooms' })
    const joinBtn = within(activeSection).getByRole('button', { name: '+ Join' })
    const heading = within(activeSection).getByRole('heading', { level: 2, name: 'Active' })
    expect(joinBtn.parentElement).toBe(heading.parentElement)
    expect(joinBtn).toHaveAttribute('aria-haspopup', 'dialog')

    cleanup()
    render(
      <RoomList
        rooms={[]}
        recentRooms={[]}
        showRecents={false}
        showSuggestions={false}
        activeRoomId={null}
        onOpenRoom={vi.fn()}
        onLeaveRoom={vi.fn()}
        onJoinByName={vi.fn()}
        onToggleSuggestions={vi.fn()}
      />,
    )
    expect(screen.queryByRole('button', { name: '+ Join' })).not.toBeInTheDocument()
  })
})
