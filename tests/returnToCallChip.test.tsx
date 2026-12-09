// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ReturnToCallChip } from '../src/components/call/ReturnToCallChip'
import * as manager from '../src/lib/p2p/roomManager'
import type { CallEngineSnapshot } from '../src/lib/p2p/roomManager'
import type { CallSession } from '../src/lib/p2p/call'
import { en } from '../src/i18n/en'
import { es } from '../src/i18n/es'
import { setLocale } from '../src/i18n/index'
import { INITIAL_APP_STATE, useAppStore, type Identity } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { useUiStore } from '../src/stores/useUiStore'

/**
 * Issue #327 (task 4) — the return-to-call chip (task 2), on the callUi
 * harness mold: the components render against a CONTROLLED snapshot
 * (`getCallSnapshot`/`onCallChange` are the mock seams) with fake timers.
 * The pins:
 *
 *  - the visibility contract — the chip renders only when a live call's
 *    controls are NOT already in view (task 1's derivation): its own DM
 *    never shows it ("same view ⇒ no chip"), a room containing the live
 *    peer never shows it (the task-3 parity clause), and a ringing-in
 *    session never shows it (the global InboundCallCard owns rings — the
 *    task-2 deviation); a no-view state (activeView null) honestly counts
 *    as "controls not visible", so the chip shows there;
 *  - the content honesty — the resolved nick (or the honest unknown-nick
 *    fallback, never an invented name) and the 1 s duration ticker, armed
 *    strictly while visible AND active, cleared on unmount, never armed
 *    while hidden;
 *  - the ONE activation — `openDm(livePeerId)` (the peer-row entry's exact
 *    call), falling back to `openCallOverlay()` when openDm's boolean
 *    contract returns false (the peer shares no active room), so the
 *    affordance never dead-ends;
 *  - the a11y — the i18n'd accessible name ({nick} / the unknown fallback),
 *    a real `<button>` (Enter/Space natively) with the ACTION_AREA 40 px
 *    floor, and the exact en/es copy of the two new aria keys pinned
 *    verbatim (tuteo es).
 */

const { openDm } = vi.hoisted(() => ({ openDm: vi.fn() }))

vi.mock('../src/hooks/useRoomManager', () => ({
  useRoomManager: () => ({
    joinRoom: vi.fn(async () => null),
    joinRoomFocused: vi.fn(async () => ({ roomId: null, error: null })),
    leaveRoom: vi.fn(),
    sendChat: vi.fn(),
    sendTyping: vi.fn(),
    sendDm: vi.fn(async () => true),
    sendDmTyping: vi.fn(),
    openDm,
    changeNickname: vi.fn(),
    reconnectAll: vi.fn(),
    enterWithNickname: vi.fn(async () => {}),
  }),
}))

vi.mock('../src/lib/p2p/roomManager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/p2p/roomManager')>()
  return {
    ...actual,
    getCallSnapshot: vi.fn(),
    onCallChange: vi.fn(() => () => {}),
  }
})

const getCallSnapshot = vi.mocked(manager.getCallSnapshot)

// The overlay fallback seam: the chip reads the action off the ui store,
// so the test swaps the store's action for this mock (zustand setState).
const openOverlay = vi.fn()

const IDENTITY: Identity = {
  nickname: 'luna-cauta',
  fingerprint: 'B31F 09BC 77D2 4E5A',
  createdAt: 1_700_000_000_000,
}

// ---------------------------------------------------------------------------
// Controlled snapshot + store fixtures (the callUi mold)
// ---------------------------------------------------------------------------

let currentSnapshot: CallEngineSnapshot

function emptySnapshot(): CallEngineSnapshot {
  return {
    sessions: {},
    livePeerId: null,
    media: {},
    micEnabled: null,
    cameraEnabled: null,
    quality: {},
    hints: {},
  }
}

function sessionWith(overrides: Partial<CallSession> & { peerId?: string }): CallSession {
  return {
    callId: 'call-1',
    peerId: 'peer-9',
    direction: 'out',
    requestedMedia: 'av',
    grantedMedia: 'av',
    phase: 'active',
    endReason: null,
    ringStartedAt: null,
    activeAt: Date.now() - 65_000,
    endedAt: null,
    ...overrides,
  }
}

function snapshotWith(
  overrides: Partial<CallEngineSnapshot> & {
    sessions?: Record<string, CallSession>
  },
): CallEngineSnapshot {
  return { ...emptySnapshot(), ...overrides }
}

/** The live active call to peer-9 (the chip's one live-call fixture). */
function activeSnapshot(): CallEngineSnapshot {
  return snapshotWith({
    sessions: { 'peer-9': sessionWith({ peerId: 'peer-9' }) },
    livePeerId: 'peer-9',
  })
}

function ringingInSnapshot(): CallEngineSnapshot {
  return snapshotWith({
    sessions: {
      'peer-9': sessionWith({
        peerId: 'peer-9',
        direction: 'in',
        phase: 'ringing-in',
        grantedMedia: null,
        activeAt: null,
      }),
    },
    livePeerId: 'peer-9',
  })
}

/** Seeds the room-backed DM channel for peer-9 (the identity seam). */
function seedRoomDm(): void {
  const store = useAppStore.getState()
  store.setIdentity(IDENTITY)
  store.ensureDmChannel('peer-9', 'zorro-bravo', 'A31F 09BC 77D2 4E5A')
  store.setDmAvailable('peer-9', true)
}

function setActiveViewDm(peerId: string): void {
  useAppStore.getState().setActiveView({ kind: 'dm', peerId })
}

function setActiveViewRoom(id: string): void {
  useAppStore.getState().setActiveView({ kind: 'room', id })
}

// ---------------------------------------------------------------------------
// Setup (the callUi mold)
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  useAppStore.setState({ ...INITIAL_APP_STATE })
  useSettingsStore.getState().resetSettings()
  useUiStore.setState({ callOverlayOpen: false, openCallOverlay: openOverlay })
  setLocale('en')
  currentSnapshot = emptySnapshot()
  getCallSnapshot.mockImplementation(() => currentSnapshot)
  vi.mocked(manager.onCallChange).mockImplementation(() => () => {})
})

afterEach(() => {
  cleanup()
  setLocale('en')
  manager.resetManagerForTests()
  useAppStore.setState({ ...INITIAL_APP_STATE })
  useUiStore.setState({ callOverlayOpen: false })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
  localStorage.clear()
})

// ---------------------------------------------------------------------------
// Visibility — the chip shows only where the controls are NOT already shown
// ---------------------------------------------------------------------------

describe('ReturnToCallChip visibility (issue #327, task 4)', () => {
  it('renders the nick and the live duration from another DM view', () => {
    seedRoomDm()
    setActiveViewDm('peer-8')
    currentSnapshot = activeSnapshot()
    render(<ReturnToCallChip activeCallTarget="peer-8" activeRoomPeerIds={null} />)
    expect(
      screen.getByRole('button', { name: 'Return to the call with zorro-bravo' }),
    ).toBeInTheDocument()
    expect(screen.getByText('zorro-bravo')).toBeInTheDocument()
    // The activation render shows the clamped 00:00 until the first tick.
    expect(screen.getByText('00:00')).toBeInTheDocument()
  })

  it('renders from a room view that excludes the live peer', () => {
    seedRoomDm()
    setActiveViewRoom('room-lobby')
    currentSnapshot = activeSnapshot()
    render(<ReturnToCallChip activeCallTarget={null} activeRoomPeerIds={['peer-1', 'peer-3']} />)
    expect(
      screen.getByRole('button', { name: 'Return to the call with zorro-bravo' }),
    ).toBeInTheDocument()
  })

  it('renders nothing without a live call', () => {
    seedRoomDm()
    setActiveViewDm('peer-8')
    currentSnapshot = emptySnapshot()
    const { container } = render(
      <ReturnToCallChip activeCallTarget="peer-8" activeRoomPeerIds={null} />,
    )
    expect(container).toBeEmptyDOMElement()
    // Hidden means no timer (see the ticker discipline below).
    expect(vi.getTimerCount()).toBe(0)
  })

  it('renders nothing when the view IS the call DM (same view ⇒ no chip)', () => {
    seedRoomDm()
    setActiveViewDm('peer-9')
    currentSnapshot = activeSnapshot()
    const { container } = render(
      <ReturnToCallChip activeCallTarget="peer-9" activeRoomPeerIds={null} />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing when the room view contains the live peer (the task-3 parity clause)', () => {
    seedRoomDm()
    setActiveViewRoom('room-lobby')
    currentSnapshot = activeSnapshot()
    const { container } = render(
      <ReturnToCallChip activeCallTarget={null} activeRoomPeerIds={['peer-9']} />,
    )
    // The room strip slot mounts the SAME CallBar there (task 3), so the
    // chip never duplicates the surface.
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing while the session is only ringing-in — the global card owns rings', () => {
    seedRoomDm()
    setActiveViewDm('peer-8')
    currentSnapshot = ringingInSnapshot()
    const { container } = render(
      <ReturnToCallChip activeCallTarget="peer-8" activeRoomPeerIds={null} />,
    )
    // The task-2 deviation: an unanswered ring's everywhere-visible surface
    // already exists (InboundCallCard), and the DM strip's bar renders
    // nothing for that phase — a chip would point back to controls that do
    // not exist yet. The ticker is not armed either.
    expect(container).toBeEmptyDOMElement()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('shows the chip in the no-view empty state (activeView null counts as controls-not-visible)', () => {
    seedRoomDm()
    // No setActiveView: the store's initial activeView is null (the
    // pre-entry empty state). The chip's guard short-circuits
    // `liveCallVisibleInView` — it only ever answers from a concrete
    // dm/room view — so the no-view state is honestly counted as "the
    // controls are NOT visible" and the one global affordance keeps the
    // call reachable there too.
    currentSnapshot = activeSnapshot()
    render(<ReturnToCallChip activeCallTarget={null} activeRoomPeerIds={null} />)
    expect(
      screen.getByRole('button', { name: 'Return to the call with zorro-bravo' }),
    ).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Content honesty — the nick and the 1 s ticker
// ---------------------------------------------------------------------------

describe('ReturnToCallChip content (issue #327, task 4)', () => {
  it('renders the honest unknown-nick fallback when no seam resolves a name', () => {
    // No identity seam: no DM channel row, no room peer list, no signal
    // presence. The chip renders without the name rather than guessing one.
    setActiveViewDm('peer-8')
    currentSnapshot = activeSnapshot()
    render(<ReturnToCallChip activeCallTarget="peer-8" activeRoomPeerIds={null} />)
    expect(screen.getByRole('button', { name: 'Return to the active call' })).toBeInTheDocument()
    expect(screen.getByText('Return to the active call')).toBeInTheDocument()
    expect(screen.queryByText('zorro-bravo')).not.toBeInTheDocument()
  })

  it('ticks the duration every second while visible and clears the interval on unmount', () => {
    seedRoomDm()
    setActiveViewDm('peer-8')
    currentSnapshot = activeSnapshot()
    const { unmount } = render(
      <ReturnToCallChip activeCallTarget="peer-8" activeRoomPeerIds={null} />,
    )
    // The ONLY timer of the chip: the 1 s duration interval, armed because
    // the chip is visible AND the session is active.
    expect(vi.getTimerCount()).toBe(1)
    expect(screen.getByText('00:00')).toBeInTheDocument()
    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    expect(screen.getByText('01:06')).toBeInTheDocument()
    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    expect(screen.getByText('01:07')).toBeInTheDocument()
    // Unmount clears the interval — no orphaned timer.
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Activation — one seam, with the overlay fallback (never a dead-end)
// ---------------------------------------------------------------------------

describe('ReturnToCallChip activation (issue #327, task 4)', () => {
  it('navigates back through openDm(livePeerId) and never opens the overlay on success', () => {
    seedRoomDm()
    setActiveViewDm('peer-8')
    currentSnapshot = activeSnapshot()
    openDm.mockReturnValue(true)
    render(<ReturnToCallChip activeCallTarget="peer-8" activeRoomPeerIds={null} />)
    fireEvent.click(screen.getByRole('button', { name: 'Return to the call with zorro-bravo' }))
    expect(openDm).toHaveBeenCalledTimes(1)
    expect(openDm).toHaveBeenCalledWith('peer-9')
    expect(openOverlay).not.toHaveBeenCalled()
  })

  it('falls back to the expanded overlay when openDm returns false (never dead-ends)', () => {
    seedRoomDm()
    setActiveViewDm('peer-8')
    currentSnapshot = activeSnapshot()
    // false = the peer shares no active room (signal-swarm calls included):
    // the honest boolean seam decides the fallback, not a guess.
    openDm.mockReturnValue(false)
    render(<ReturnToCallChip activeCallTarget="peer-8" activeRoomPeerIds={null} />)
    fireEvent.click(screen.getByRole('button', { name: 'Return to the call with zorro-bravo' }))
    expect(openDm).toHaveBeenCalledWith('peer-9')
    expect(openOverlay).toHaveBeenCalledTimes(1)
  })
})

// ---------------------------------------------------------------------------
// A11y — the accessible name, the real button, the ACTION_AREA floor
// ---------------------------------------------------------------------------

describe('ReturnToCallChip a11y (issue #327, task 4)', () => {
  it('names the peer through the i18n aria key, or the honest fallback', () => {
    seedRoomDm()
    setActiveViewDm('peer-8')
    currentSnapshot = activeSnapshot()
    const { unmount } = render(
      <ReturnToCallChip activeCallTarget="peer-8" activeRoomPeerIds={null} />,
    )
    expect(
      screen.getByRole('button', { name: 'Return to the call with zorro-bravo' }),
    ).toHaveAttribute('aria-label', 'Return to the call with zorro-bravo')
    unmount()

    // Unresolvable identity → the unknown-nick key, never an invented name.
    // A fresh store: no DM channel row, no room peers, no signal presence.
    useAppStore.setState({ ...INITIAL_APP_STATE })
    setActiveViewDm('peer-8')
    currentSnapshot = activeSnapshot()
    render(<ReturnToCallChip activeCallTarget="peer-8" activeRoomPeerIds={null} />)
    expect(screen.getByRole('button', { name: 'Return to the active call' })).toHaveAttribute(
      'aria-label',
      'Return to the active call',
    )
  })

  it('is a real button with the ACTION_AREA 40 px floor (Enter/Space activation is native)', () => {
    seedRoomDm()
    setActiveViewDm('peer-8')
    currentSnapshot = activeSnapshot()
    render(<ReturnToCallChip activeCallTarget="peer-8" activeRoomPeerIds={null} />)
    const chip = screen.getByRole('button', { name: 'Return to the call with zorro-bravo' })
    // A real <button>: keyboard Enter/Space activation needs no extra wiring.
    expect(chip.tagName).toBe('BUTTON')
    expect(chip).toHaveAttribute('type', 'button')
    // The hit-area floor, mirrored from hitArea.test.ts: ACTION_AREA carries
    // the ≥40 px height (min-h-10).
    expect(chip).toHaveClass('min-h-10')
  })
})

// ---------------------------------------------------------------------------
// i18n — the two new aria keys pinned verbatim (tuteo es)
// ---------------------------------------------------------------------------

describe('return-to-call i18n copy (issue #327, task 4)', () => {
  it('pins the exact en and es strings of the two aria keys (tuteo es)', () => {
    expect(en['call.aria.returnToCall']).toBe('Return to the call with {nick}')
    expect(es['call.aria.returnToCall']).toBe('Volver a la llamada con {nick}')
    expect(en['call.aria.returnToCallUnknown']).toBe('Return to the active call')
    expect(es['call.aria.returnToCallUnknown']).toBe('Volver a la llamada activa')
    // The register stays tuteo everywhere (the suite-wide rule).
    expect(es['call.aria.returnToCall'].toLowerCase()).not.toContain('usted')
    expect(es['call.aria.returnToCallUnknown'].toLowerCase()).not.toContain('usted')
  })
})
