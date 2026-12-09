// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { RoomCallBar } from '../src/components/call/RoomCallBar'
import * as manager from '../src/lib/p2p/roomManager'
import type { CallEngineSnapshot } from '../src/lib/p2p/roomManager'
import type { CallSession } from '../src/lib/p2p/call'
import { setLocale } from '../src/i18n/index'
import { INITIAL_APP_STATE, useAppStore, type Identity } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { useUiStore } from '../src/stores/useUiStore'

/**
 * Issue #327 (task 4) — the room view's call strip (task 3), on the callUi
 * harness mold: the component renders against a CONTROLLED snapshot
 * (`getCallSnapshot`/`onCallChange` are the mock seams) with fake timers.
 * The pins:
 *
 *  - the mount condition — a live call whose TRANSPORT peerId is one of the
 *    CURRENT room's peer ids renders the SAME CallBar the DM strip renders
 *    (the parity clause: "Hang up" and the live state ride the shared
 *    component, keyed to the same engine snapshot);
 *  - everything else renders null — no live call, a call to a peer outside
 *    this room, a non-room view's null peer ids;
 *  - CallBar's own session gating is inherited unchanged: a `ringing-in`
 *    session renders null (the global InboundCallCard owns rings).
 */

vi.mock('../src/lib/p2p/roomManager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/p2p/roomManager')>()
  return {
    ...actual,
    getCallSnapshot: vi.fn(),
    onCallChange: vi.fn(() => () => {}),
  }
})

const getCallSnapshot = vi.mocked(manager.getCallSnapshot)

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

/** The live active call to peer-9 with its shared-control state flags. */
function activeSnapshot(): CallEngineSnapshot {
  return snapshotWith({
    sessions: { 'peer-9': sessionWith({ peerId: 'peer-9' }) },
    livePeerId: 'peer-9',
    micEnabled: true,
    cameraEnabled: true,
  })
}

/** Seeds the room-backed DM channel for peer-9 (the identity seam). */
function seedRoomDm(): void {
  const store = useAppStore.getState()
  store.setIdentity(IDENTITY)
  store.ensureDmChannel('peer-9', 'zorro-bravo', 'A31F 09BC 77D2 4E5A')
  store.setDmAvailable('peer-9', true)
}

// ---------------------------------------------------------------------------
// Setup (the callUi mold)
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  useAppStore.setState({ ...INITIAL_APP_STATE })
  useSettingsStore.getState().resetSettings()
  useUiStore.setState({ callOverlayOpen: false })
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
// The room parity mount
// ---------------------------------------------------------------------------

describe('RoomCallBar (issue #327, task 4)', () => {
  it('renders the same CallBar for a live call to a room peer (the DM-strip parity)', () => {
    seedRoomDm()
    currentSnapshot = activeSnapshot()
    render(<RoomCallBar activeRoomPeerIds={['peer-1', 'peer-9', 'peer-3']} />)
    // The shared control row is present — the exact bar the DM strip mounts
    // (same component, same engine snapshot, same transport peerId key).
    expect(screen.getByRole('button', { name: 'Hang up' })).toBeInTheDocument()
    expect(screen.getByText('zorro-bravo')).toBeInTheDocument()
    // The live state line rides along (00:00 until the first tick).
    expect(screen.getByText('00:00')).toBeInTheDocument()
  })

  it('renders nothing without a live call', () => {
    seedRoomDm()
    currentSnapshot = emptySnapshot()
    const { container } = render(<RoomCallBar activeRoomPeerIds={['peer-9']} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing when the live peer is not one of the room peers', () => {
    seedRoomDm()
    // A call to a peer outside THIS room: the room's strip slot stays empty
    // (the call's own conversation or the chip owns the affordance there).
    currentSnapshot = activeSnapshot()
    const { container } = render(<RoomCallBar activeRoomPeerIds={['peer-1', 'peer-3']} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing when the view is not a room (null peer ids)', () => {
    seedRoomDm()
    currentSnapshot = activeSnapshot()
    const { container } = render(<RoomCallBar activeRoomPeerIds={null} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing for a ringing-in session (the inherited CallBar gating — the global card owns rings)', () => {
    seedRoomDm()
    currentSnapshot = snapshotWith({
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
    const { container } = render(<RoomCallBar activeRoomPeerIds={['peer-9']} />)
    expect(container).toBeEmptyDOMElement()
  })
})
