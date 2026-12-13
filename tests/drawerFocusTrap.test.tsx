// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import App from '../src/App'
import { placeCall, resetManagerForTests } from '../src/lib/p2p/roomManager'
import { INITIAL_APP_STATE, useAppStore, type Identity } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { installFakeTrystero } from './fakeTrystero'

/**
 * Issue #48 (RNF-05): the mobile drawer is `role="dialog" aria-modal="true"`,
 * so while it is open keyboard focus must stay trapped inside it (Tab and
 * Shift+Tab cycle through its focusables) and return to the ☰ toggle on
 * close — the same contract `tests/modal.test.tsx` covers for Modal.
 */

const TOGGLE_NAME = 'Show or hide the sidebar'
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

// Issue #343 (task 1) — the drawer-close suite below needs a controlled
// call-placement outcome. The mock replaces ONLY `placeCall` and delegates
// to the real implementation by default, so the boot joins and every
// pre-existing test here keep exercising the real manager against the fake
// swarm.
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
  window.history.pushState({}, '', '/')
  useSettingsStore.getState().resetSettings()
  installFakeTrystero()
  // Force the drawer breakpoint for useMediaQuery (audit B8).
  const realMatchMedia = window.matchMedia.bind(window)
  vi.stubGlobal('matchMedia', (query: string) => ({
    ...realMatchMedia(query),
    matches: query === '(max-width: 960px), (max-height: 500px)',
  }))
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

async function renderMobileApp() {
  useAppStore.getState().setIdentity(IDENTITY)
  render(<App />)
  await waitFor(() => {
    expect(useAppStore.getState().activeView).not.toBeNull()
  })
}

/** Opens the drawer from the toggle, focusing it first like a keyboard user. */
function openDrawerFromToggle() {
  const toggle = screen.getAllByRole('button', { name: TOGGLE_NAME })[0]
  toggle.focus()
  fireEvent.click(toggle)
  return { toggle, drawer: screen.getByRole('dialog', { name: 'Sidebar' }) }
}

function drawerFocusables(drawer: HTMLElement) {
  return Array.from(drawer.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
}

async function expectDrawerClosed() {
  await waitFor(() => {
    expect(screen.queryByRole('dialog', { name: 'Sidebar' })).not.toBeInTheDocument()
  })
}

describe('Mobile drawer focus trap (issue #48, RNF-05)', () => {
  it('moves the focus into the drawer when it opens', async () => {
    await renderMobileApp()
    const { drawer } = openDrawerFromToggle()

    expect(document.activeElement).not.toBe(document.body)
    expect(drawer.contains(document.activeElement)).toBe(true)
  })

  it('wraps Tab at both ends of the drawer focusables', async () => {
    await renderMobileApp()
    const { drawer } = openDrawerFromToggle()
    const focusables = drawerFocusables(drawer)
    expect(focusables.length).toBeGreaterThan(0)

    // Tab on the last focusable wraps to the first.
    focusables[focusables.length - 1].focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(focusables[0])

    // Shift+Tab on the first focusable wraps to the last.
    focusables[0].focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(focusables[focusables.length - 1])
  })

  it('never lets Tab reach the chat content behind the open drawer', async () => {
    await renderMobileApp()
    const { drawer } = openDrawerFromToggle()
    const focusables = drawerFocusables(drawer)
    expect(focusables.length).toBeGreaterThan(0)

    // The composer sits behind the drawer, outside the trap surface.
    const composer = screen.getByLabelText('Write a message')
    expect(drawer.contains(composer)).toBe(false)

    // Tab from every focusable position: the focus must stay in the drawer.
    for (const element of focusables) {
      element.focus()
      fireEvent.keyDown(document, { key: 'Tab' })
      expect(drawer.contains(document.activeElement)).toBe(true)
      expect(document.activeElement).not.toBe(composer)
    }

    // Even with the focus escaped to <body>, Tab pulls it back inside.
    ;(document.activeElement as HTMLElement).blur()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(drawer.contains(document.activeElement)).toBe(true)
  })

  it('returns the focus to the toggle when the drawer closes with Esc', async () => {
    await renderMobileApp()
    const { toggle } = openDrawerFromToggle()

    fireEvent.keyDown(window, { key: 'Escape' })
    await expectDrawerClosed()
    expect(document.activeElement).toBe(toggle)
  })

  it('returns the focus to the toggle when the drawer closes from the backdrop', async () => {
    await renderMobileApp()
    const { toggle, drawer } = openDrawerFromToggle()

    // The backdrop is the first child of the overlay (issue: aria-hidden).
    fireEvent.click(drawer.firstElementChild as HTMLElement)
    await expectDrawerClosed()
    expect(document.activeElement).toBe(toggle)
  })

  it('returns the focus to the toggle when the drawer is toggled closed', async () => {
    await renderMobileApp()
    const { toggle } = openDrawerFromToggle()

    // The header ☰ is the same button that opened the drawer.
    fireEvent.click(toggle)
    await expectDrawerClosed()
    expect(document.activeElement).toBe(toggle)
  })
})

describe('Drawer close affordance (audit B6)', () => {
  const CLOSE_NAME = 'Close sidebar'

  it('renders a named ✕ button inside the drawer panel', async () => {
    await renderMobileApp()
    const { drawer } = openDrawerFromToggle()

    // Audit B6's core gap: the panel itself must carry a close control —
    // the backdrop tap and the room pick are no longer the only ways out.
    const close = within(drawer).getByRole('button', { name: CLOSE_NAME })
    expect(drawer.contains(close)).toBe(true)
  })

  it('closes the drawer when the ✕ is clicked and refocuses the toggle', async () => {
    await renderMobileApp()
    const { toggle, drawer } = openDrawerFromToggle()

    // Same close handler contract as the backdrop: the drawer unmounts and
    // the opener gets the focus back.
    fireEvent.click(within(drawer).getByRole('button', { name: CLOSE_NAME }))
    await expectDrawerClosed()
    expect(document.activeElement).toBe(toggle)
  })

  it('keeps the trap holding with the header: the ✕ is the first focusable and stays in the cycle', async () => {
    await renderMobileApp()
    const { drawer } = openDrawerFromToggle()

    const close = within(drawer).getByRole('button', { name: CLOSE_NAME })
    // The header row sits first in the panel, so the trap's initial focus
    // lands on the ✕.
    expect(document.activeElement).toBe(close)

    const focusables = drawerFocusables(drawer)
    expect(focusables[0]).toBe(close)
    // Shift+Tab from the first focusable wraps to the last...
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(focusables[focusables.length - 1])
    // ...and Tab from the last wraps back into the header row.
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(close)
  })
})

describe('Drawer identity footer (audit E4)', () => {
  const TRIGGER_NAME = 'Account and settings'

  it('the sidebar footer renders in the drawer and stays inside the trap cycle', async () => {
    await renderMobileApp()
    const { drawer } = openDrawerFromToggle()

    // The footer (own nickname + account trigger) is the sidebar's pinned
    // last row, so the drawer picks it up automatically.
    const trigger = within(drawer).getByRole('button', { name: TRIGGER_NAME })
    expect(within(drawer).getByText('zorro-bravo')).toBeInTheDocument()
    expect(drawer.contains(trigger)).toBe(true)

    // It is part of the focusables the trap cycles through (the pinned last
    // row), and Tab/Shift+Tab from it never escape the drawer.
    const focusables = drawerFocusables(drawer)
    expect(focusables).toContain(trigger)
    trigger.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(drawer.contains(document.activeElement)).toBe(true)
    trigger.focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(drawer.contains(document.activeElement)).toBe(true)
  })

  it('the footer rides the sidebar padding, never the drawer safe-area insets (audit B5)', async () => {
    await renderMobileApp()
    const { drawer } = openDrawerFromToggle()

    // B5's pl-safe/pr-safe live on the fixed overlay framing the whole panel;
    // the pinned footer adds no inset/scroll classes of its own, so the
    // notch clearance is untouched (motion-safe: is the audit C6 guard, not an inset).
    expect(drawer).toHaveClass('pl-safe', 'pr-safe')
    const trigger = within(drawer).getByRole('button', { name: TRIGGER_NAME })
    expect(trigger.className).not.toMatch(/(?:^|\s)[pm][trblxy]?-safe|absolute inset/)
  })
})

describe('Participants drawer focus trap and close on view-opening peer-menu actions (issue #343 / #425, task 5)', () => {
  /**
   * Issue #343 / #425 (task 5) — PeerList now lives in a contextual
   * Participants panel (desktop aside) / slide-over modal drawer (mobile)
   * opened from the ChatHeader Participants toggle. On mobile the drawer is
   * a `role="dialog" aria-modal="true"` with `useFocusTrap` (initial focus,
   * Tab wrapping, Esc + focus restoration to the toggle, backdrop and close
   * button) and closes when view-opening peer-menu entries fire `onViewOpened`
   * (Direct message, or Voice/Video call on success — refusals keep it open).
   */

  const PEER_FP = 'A31F 09BC 77D2 4E5A 0F1E 2D3C 4B5A 6978'

  beforeEach(() => {
    useAppStore.setState({ ...INITIAL_APP_STATE })
    // Each test resolves its own placement outcome; between tests the mock
    // goes back to delegating to the real implementation.
    vi.mocked(placeCall).mockReset()
  })

  afterEach(() => {
    vi.mocked(placeCall).mockReset()
  })

  /** Adds a room peer to the boot-joined lobby, so the Participants drawer's
      Peers section has a row whose menu the test can act on. */
  function seedDrawerPeer(): string {
    const lobby = Object.values(useAppStore.getState().rooms).find(
      (room) => room.name === 'lobby',
    )
    expect(lobby).toBeDefined()
    act(() => {
      useAppStore.getState().addPeer(lobby!.id, {
        id: 'drawer-peer-1',
        nickname: 'luna-cauta',
        fingerprint: PEER_FP,
        latencyMs: null,
        degraded: false,
      })
    })
    return lobby!.id
  }

  function openParticipantsDrawer() {
    const toggle = screen.getByRole('button', { name: /^Participants \(/ })
    toggle.focus()
    fireEvent.click(toggle)
    return { toggle, drawer: screen.getByRole('dialog', { name: 'Participants' }) }
  }

  async function expectParticipantsClosed() {
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Participants' })).not.toBeInTheDocument()
    })
  }

  function openPeerMenuInDrawer(drawer: HTMLElement): void {
    const pares = within(drawer).getByRole('region', { name: 'Peers' })
    fireEvent.click(within(pares).getByText('luna-cauta').closest('button') as HTMLElement)
  }

  it('traps focus, slides in from the right, and returns focus to the toggle on Esc/close/backdrop', async () => {
    await renderMobileApp()
    seedDrawerPeer()
    const { toggle, drawer } = openParticipantsDrawer()

    expect(drawer).toHaveClass('pl-safe', 'pr-safe', 'justify-end')
    const panel = drawer.querySelector('.gritos-drawer-right-in') as HTMLElement | null
    expect(panel).not.toBeNull()
    const close = within(drawer).getByRole('button', { name: 'Close participants' })
    expect(document.activeElement).toBe(close)

    const focusables = drawerFocusables(drawer)
    expect(focusables.length).toBeGreaterThan(1)
    focusables[focusables.length - 1].focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(focusables[0])

    fireEvent.keyDown(document, { key: 'Escape' })
    await expectParticipantsClosed()
    expect(document.activeElement).toBe(toggle)

    // Reopen and close via Close button
    const reopened = openParticipantsDrawer()
    fireEvent.click(within(reopened.drawer).getByRole('button', { name: 'Close participants' }))
    await expectParticipantsClosed()
    expect(document.activeElement).toBe(reopened.toggle)
  })

  it('a voice call from the peer menu closes the Participants drawer and opens the DM view', async () => {
    await renderMobileApp()
    seedDrawerPeer()
    vi.mocked(placeCall).mockResolvedValue({ ok: true })
    const { drawer } = openParticipantsDrawer()
    openPeerMenuInDrawer(drawer)

    fireEvent.click(within(drawer).getByRole('menuitem', { name: 'Voice call' }))
    expect(placeCall).toHaveBeenCalledWith('drawer-peer-1', 'audio')

    await expectParticipantsClosed()
    expect(useAppStore.getState().activeView).toEqual({ kind: 'dm', peerId: 'drawer-peer-1' })
  })

  it('a video call from the peer menu closes the Participants drawer the same way', async () => {
    await renderMobileApp()
    seedDrawerPeer()
    vi.mocked(placeCall).mockResolvedValue({ ok: true })
    const { drawer } = openParticipantsDrawer()
    openPeerMenuInDrawer(drawer)

    fireEvent.click(within(drawer).getByRole('menuitem', { name: 'Video call' }))
    await expectParticipantsClosed()
    expect(placeCall).toHaveBeenCalledWith('drawer-peer-1', 'av')
    expect(useAppStore.getState().activeView).toEqual({ kind: 'dm', peerId: 'drawer-peer-1' })
  })

  it('Direct message from the peer menu closes the Participants drawer', async () => {
    await renderMobileApp()
    seedDrawerPeer()
    const { drawer } = openParticipantsDrawer()
    openPeerMenuInDrawer(drawer)

    fireEvent.click(within(drawer).getByRole('menuitem', { name: 'Direct message' }))

    await expectParticipantsClosed()
    expect(useAppStore.getState().activeView).toEqual({ kind: 'dm', peerId: 'drawer-peer-1' })
  })

  it('a refused call keeps the Participants drawer open with the room view unchanged', async () => {
    await renderMobileApp()
    const lobbyId = seedDrawerPeer()
    vi.mocked(placeCall).mockResolvedValue({ ok: false, reason: 'in-call' })
    const { drawer } = openParticipantsDrawer()
    openPeerMenuInDrawer(drawer)

    fireEvent.click(within(drawer).getByRole('menuitem', { name: 'Voice call' }))
    // Flush the refusal branch (the honest warning toast; nothing navigates).
    await act(async () => {})

    expect(screen.getByRole('dialog', { name: 'Participants' })).toBeInTheDocument()
    expect(useAppStore.getState().activeView).toEqual({ kind: 'room', id: lobbyId })
  })
})
