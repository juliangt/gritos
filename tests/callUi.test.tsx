// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { ChatLayout } from '../src/components/chat/ChatLayout'
import { FeedbackToast } from '../src/components/common/FeedbackToast'
import { useToastStore } from '../src/components/common/toastStore'
import { InboundCallCard } from '../src/components/call/InboundCallCard'
import { CallBar } from '../src/components/call/CallBar'
import { CallControls } from '../src/components/call/CallControls'
import { CallOverlay } from '../src/components/call/CallOverlay'
import * as manager from '../src/lib/p2p/roomManager'
import type { CallEngineSnapshot } from '../src/lib/p2p/roomManager'
import type { CallSession } from '../src/lib/p2p/call'
import { en } from '../src/i18n/en'
import { es } from '../src/i18n/es'
import { pt } from '../src/i18n/pt'
import { setLocale } from '../src/i18n/index'
import {
  INITIAL_APP_STATE,
  useAppStore,
  type Identity,
  type Peer,
  type Room,
} from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { useUiStore } from '../src/stores/useUiStore'
import { canonicalFingerprint } from '../src/lib/crypto/dm'
import { installFakeTrystero } from './fakeTrystero'

/**
 * Issue #320 (task 4) — the call UI. Layered like the statsHudUi/dmView
 * molds:
 *
 *  - the component tests render the card / bar / overlay against a
 *    CONTROLLED snapshot (`getCallSnapshot`/`onCallChange` are the mock
 *    seams) and pin: the inbound ring's wording + consent wiring + live
 *    region + hit areas + the hidden-tab notification (the RF-09 gate and
 *    the programmatic close), the bar's live state lines, the mm:ss
 *    duration ticker, the measured-only quality indicator (tier label per
 *    tier, the parked/strain reasons, NOTHING without evidence), the
 *    honest ended lines per reason + the timeout hint, the toggle labels
 *    calling the engine seams, the TURN line only on unanimous relay
 *    evidence, and the overlay's video/audio binding + focus trap + Esc
 *    collapse with focus return;
 *  - the entry-point tests render ChatLayout (+ the shared toast renderer)
 *    and pin the DmHeader call button, the peer menu's call items (place +
 *    openDm, refusals on the honest toast), the signal-channel transport
 *    resolution and the global inbound card visible from a ROOM view;
 *  - the i18n tests pin every `call.*` key in BOTH dictionaries (compile
 *    parity plus runtime resolution) and the tuteo register (no 'usted').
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
    placeCall: vi.fn(),
    acceptCall: vi.fn(),
    declineCall: vi.fn(),
    hangupCall: vi.fn(),
    toggleCamera: vi.fn(async () => true),
    toggleMicrophone: vi.fn(() => true),
    startScreenShare: vi.fn(async () => true),
    stopScreenShare: vi.fn(() => true),
    switchCallDevice: vi.fn(async () => true),
    getCallSnapshot: vi.fn(),
    onCallChange: vi.fn(() => () => {}),
  }
})

const { signalDmTransportMock, getSignalPresenceMock } = vi.hoisted(() => ({
  signalDmTransportMock: vi.fn<(fp: string) => unknown>(() => null),
  getSignalPresenceMock: vi.fn<() => Array<{ fp: string; nick: string }>>(() => []),
}))
vi.mock('../src/lib/p2p/signalChannel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/p2p/signalChannel')>()
  return {
    ...actual,
    signalDmTransport: signalDmTransportMock,
    getSignalPresence: getSignalPresenceMock,
  }
})

const placeCall = vi.mocked(manager.placeCall)
const acceptCall = vi.mocked(manager.acceptCall)
const declineCall = vi.mocked(manager.declineCall)
const hangupCall = vi.mocked(manager.hangupCall)
const toggleCamera = vi.mocked(manager.toggleCamera)
const toggleMicrophone = vi.mocked(manager.toggleMicrophone)
const startScreenShare = vi.mocked(manager.startScreenShare)
const stopScreenShare = vi.mocked(manager.stopScreenShare)
const switchCallDevice = vi.mocked(manager.switchCallDevice)
const getCallSnapshot = vi.mocked(manager.getCallSnapshot)

const IDENTITY: Identity = {
  nickname: 'luna-cauta',
  fingerprint: 'B31F 09BC 77D2 4E5A',
  createdAt: 1_700_000_000_000,
}

// ---------------------------------------------------------------------------
// Controlled snapshot + store fixtures
// ---------------------------------------------------------------------------

let currentSnapshot: CallEngineSnapshot
let notifyEngine: (() => void) | null = null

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

function fakeStream(kinds: ('audio' | 'video')[]): MediaStream {
  const track = (kind: 'audio' | 'video') => ({ kind, enabled: true, stop: vi.fn() })
  return {
    getVideoTracks: () => kinds.filter((kind) => kind === 'video').map(() => track('video')),
    getAudioTracks: () => kinds.filter((kind) => kind === 'audio').map(() => track('audio')),
  } as unknown as MediaStream
}

/** A raw MediaDeviceInfo exactly as the enumeration seam produces them. */
function fakeDevice(kind: string, deviceId: string, label: string): MediaDeviceInfo {
  return { deviceId, kind, label, groupId: 'g', toJSON: () => null } as unknown as MediaDeviceInfo
}

/**
 * Installs the engine's REAL enumeration seam (issue #400 task 3 — not a
 * vi.mock: the component's `listMediaDevices`/`onMediaDevicesChanged` path
 * runs for real against the engine module, and the tests drive the seam
 * directly). The device list stays mutable mid-test (a device plugged in
 * while the popover is open); the recorded relay callbacks + the detach
 * spy pin the devicechange lifecycle.
 */
function installDeviceSeam(initial: MediaDeviceInfo[]) {
  let devices = initial
  const relayListeners: (() => void)[] = []
  let detachCalls = 0
  manager.setMediaDeviceEnumerationSeam({
    listDevices: async () => devices,
    onDeviceChange: (cb) => {
      relayListeners.push(cb)
      return () => {
        detachCalls += 1
      }
    },
  })
  return {
    fire: () => {
      for (const listener of [...relayListeners]) listener()
    },
    setDevices: (next: MediaDeviceInfo[]) => {
      devices = next
    },
    getDetachCalls: () => detachCalls,
  }
}

function peer(id: string, nickname: string): Peer {
  return { id, nickname, fingerprint: null, latencyMs: null, degraded: false }
}

function roomWith(
  peers: Peer[],
  linkPaths?: Record<string, 'direct' | 'relay' | 'unknown'>,
): Room {
  return {
    id: 'room-lobby-id',
    name: 'lobby',
    hasPassword: false,
    status: 'connected',
    peers,
    messages: [],
    typing: {},
    unread: 0,
    fifoTrimmed: false,
    expiredCount: 0,
    recoveredCount: 0,
    historyAskDismissed: false,
    ...(linkPaths !== undefined ? { linkPaths } : {}),
  }
}

/** Seeds the room-backed DM channel + its shared room (the dmView mold). */
function seedRoomDm(): void {
  const store = useAppStore.getState()
  store.setIdentity(IDENTITY)
  store.ensureDmChannel('peer-9', 'zorro-bravo', 'A31F 09BC 77D2 4E5A')
  store.setDmAvailable('peer-9', true)
}

function activeQuality(
  tier: CallEngineSnapshot['quality'][string]['tier'],
  overrides: Partial<CallEngineSnapshot['quality'][string]> = {},
): CallEngineSnapshot['quality'][string] {
  return { tier, pref: 'auto', verdict: null, parked: false, nudged: false, ...overrides }
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  useAppStore.setState({ ...INITIAL_APP_STATE })
  useSettingsStore.getState().resetSettings()
  useUiStore.setState({ callOverlayOpen: false })
  // The toast store is module-global and its auto-dismiss timer is frozen
  // by the fake timers: dismiss any leftover from a previous test here.
  useToastStore.getState().dismiss()
  installFakeTrystero()
  setLocale('en')
  currentSnapshot = emptySnapshot()
  getCallSnapshot.mockImplementation(() => currentSnapshot)
  vi.mocked(manager.onCallChange).mockImplementation((listener) => {
    notifyEngine = listener
    return () => {
      notifyEngine = null
    }
  })
  placeCall.mockResolvedValue({ ok: true })
  acceptCall.mockResolvedValue(true)
  startScreenShare.mockResolvedValue(true)
  stopScreenShare.mockReturnValue(true)
  switchCallDevice.mockResolvedValue(true)
  signalDmTransportMock.mockReturnValue(null)
  getSignalPresenceMock.mockReturnValue([])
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
  Object.defineProperty(document, 'hidden', { value: false, configurable: true })
})

// ---------------------------------------------------------------------------
// InboundCallCard — the consent card
// ---------------------------------------------------------------------------

describe('InboundCallCard (issue #320, task 4)', () => {
  function ringingSnapshot(media: 'audio' | 'av'): CallEngineSnapshot {
    return snapshotWith({
      sessions: {
        'peer-9': sessionWith({ peerId: 'peer-9', direction: 'in', phase: 'ringing-in', requestedMedia: media, grantedMedia: null, activeAt: null }),
      },
      livePeerId: 'peer-9',
    })
  }

  it('renders the video wording, the live region, the fingerprint and the consent pair', () => {
    seedRoomDm()
    currentSnapshot = ringingSnapshot('av')
    const { container } = render(<InboundCallCard />)

    const alert = screen.getByRole('alert')
    expect(alert).toHaveAttribute(
      'aria-label',
      'Incoming video call from zorro-bravo',
    )
    expect(screen.getByText('zorro-bravo is calling you — video call')).toBeInTheDocument()
    // The icon rides the text (iconography AND wording — never one alone):
    // the card's svg glyph is aria-hidden decoration next to the sentence.
    expect(alert.querySelector('svg')).not.toBeNull()
    // The resolvable fingerprint shows in the display form (R7 honesty:
    // resolved from the DM channel row, never the engine).
    expect(screen.getByText('A31F 09BC 77D2 4E5A')).toBeInTheDocument()
    // The consent pair, hit-floored.
    const accept = screen.getByRole('button', { name: 'Accept' })
    const decline = screen.getByRole('button', { name: 'Decline' })
    expect(accept).toHaveClass('min-h-10')
    expect(decline).toHaveClass('min-h-10')
    expect(container.querySelector('.gritos-call-ring')).not.toBeNull()
  })

  it('uses the voice wording for an audio ask', () => {
    seedRoomDm()
    currentSnapshot = ringingSnapshot('audio')
    render(<InboundCallCard />)
    expect(screen.getByRole('alert')).toHaveAttribute(
      'aria-label',
      'Incoming voice call from zorro-bravo',
    )
    expect(screen.getByText('zorro-bravo is calling you — voice call')).toBeInTheDocument()
  })

  it('omits the fingerprint honestly when no seam resolves one', () => {
    seedRoomDm()
    getSignalPresenceMock.mockReturnValue([])
    currentSnapshot = snapshotWith({
      sessions: {
        'signal-peer-7': sessionWith({
          peerId: 'signal-peer-7',
          direction: 'in',
          phase: 'ringing-in',
          requestedMedia: 'audio',
          grantedMedia: null,
          activeAt: null,
        }),
      },
      livePeerId: 'signal-peer-7',
    })
    render(<InboundCallCard />)
    // No nickname resolution either — the wording renders without the name
    // rather than guessing one, and no fingerprint line renders at all.
    expect(screen.getByText('is calling you — voice call')).toBeInTheDocument()
    expect(screen.queryByText(/·/)).not.toBeInTheDocument()
  })

  it('accept triggers the engine seam; decline sends the typed declined reason', () => {
    seedRoomDm()
    currentSnapshot = ringingSnapshot('av')
    render(<InboundCallCard />)
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }))
    expect(acceptCall).toHaveBeenCalledWith('peer-9')
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }))
    expect(declineCall).toHaveBeenCalledWith('peer-9', 'declined')
  })

  it('renders nothing without a ringing-in session', () => {
    seedRoomDm()
    currentSnapshot = snapshotWith({
      sessions: { 'peer-9': sessionWith({ phase: 'active' }) },
      livePeerId: 'peer-9',
    })
    const { container } = render(<InboundCallCard />)
    expect(container).toBeEmptyDOMElement()
  })
})

// ---------------------------------------------------------------------------
// The hidden-tab notification (decision 3, the RF-09 mold)
// ---------------------------------------------------------------------------

class FakeNotification {
  static permission = 'granted'
  static instances: FakeNotification[] = []
  static closed: FakeNotification[] = []
  onclick: (() => void) | null = null
  title: string
  options?: NotificationOptions
  private closedFlag = false

  constructor(title: string, options?: NotificationOptions) {
    this.title = title
    this.options = options
    FakeNotification.instances.push(this)
  }

  close(): void {
    this.closedFlag = true
    FakeNotification.closed.push(this)
  }

  get isClosed(): boolean {
    return this.closedFlag
  }
}

function stubNotifications(permission = 'granted'): void {
  FakeNotification.permission = permission
  FakeNotification.instances = []
  FakeNotification.closed = []
  vi.stubGlobal('Notification', FakeNotification)
}

describe('the inbound-call notification (RF-09 gate, task 4 decision 3)', () => {
  beforeEach(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    useSettingsStore.getState().setSettings({ notifications: true })
  })

  it('fires while the tab is hidden and closes when the ring resolves', async () => {
    seedRoomDm()
    stubNotifications()
    currentSnapshot = ringingSnapshotFixup()
    render(<InboundCallCard />)

    expect(FakeNotification.instances).toHaveLength(1)
    const notification = FakeNotification.instances[0]
    expect(notification.title).toBe('gritos — incoming call')
    expect(notification.options?.body).toBe('zorro-bravo is calling you — voice call')
    expect(notification.options?.tag).toBe('call:peer-9')
    expect((notification.options as { renotify?: boolean } | undefined)?.renotify).toBe(true)

    // The ring resolves (accept/decline/expiry all remove the session):
    // the OS alert is dismissed programmatically.
    await act(async () => {
      currentSnapshot = emptySnapshot()
      notifyEngine?.()
    })
    expect(notification.isClosed).toBe(true)
  })

  it('does not fire when the settings toggle is off (never a new prompt)', () => {
    seedRoomDm()
    stubNotifications()
    useSettingsStore.getState().setSettings({ notifications: false })
    currentSnapshot = ringingSnapshotFixup()
    render(<InboundCallCard />)
    expect(FakeNotification.instances).toHaveLength(0)
  })

  it('does not fire for a visible tab', () => {
    seedRoomDm()
    stubNotifications()
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    currentSnapshot = ringingSnapshotFixup()
    render(<InboundCallCard />)
    expect(FakeNotification.instances).toHaveLength(0)
  })
})

function ringingSnapshotFixup(): CallEngineSnapshot {
  seedRoomDm()
  return snapshotWith({
    sessions: {
      'peer-9': sessionWith({
        peerId: 'peer-9',
        direction: 'in',
        phase: 'ringing-in',
        requestedMedia: 'audio',
        grantedMedia: null,
        activeAt: null,
      }),
    },
    livePeerId: 'peer-9',
  })
}

// ---------------------------------------------------------------------------
// CallBar — the per-conversation strip
// ---------------------------------------------------------------------------

describe('CallBar (issue #320, task 4)', () => {
  function activeSnapshot(
    overrides: Partial<CallEngineSnapshot> = {},
    session: Partial<CallSession> = {},
  ): CallEngineSnapshot {
    return snapshotWith({
      sessions: { 'peer-9': sessionWith({ peerId: 'peer-9', ...session }) },
      livePeerId: 'peer-9',
      micEnabled: true,
      cameraEnabled: true,
      media: {
        'peer-9': {
          local: fakeStream(['audio', 'video']),
          remote: null,
          localScreen: null,
          screenSharing: false,
          remoteScreen: null,
        },
      },
      ...overrides,
    })
  }

  it.each([
    ['high', 'High'],
    ['medium', 'Medium'],
    ['low', 'Low'],
    ['audio-only', 'Audio-only'],
  ] as const)('labels the measured tier (%s)', (tier, label) => {
    seedRoomDm()
    currentSnapshot = activeSnapshot({ quality: { 'peer-9': activeQuality(tier) } })
    render(<CallBar peerId="peer-9" />)
    expect(screen.getByText(label)).toBeInTheDocument()
    // Shape + text together: the 3-segment glyph rides the label (never
    // color alone), with exactly the tier's filled segments.
    const glyph = screen.getByText(label).previousElementSibling
    expect(glyph?.querySelectorAll('span')).toHaveLength(3)
  })

  it('ticks the active duration every second (the ONLY call-UI timer)', () => {
    seedRoomDm()
    currentSnapshot = activeSnapshot()
    render(<CallBar peerId="peer-9" />)
    // The activation render shows the clamped 00:00 until the first tick.
    expect(screen.getByText('00:00')).toBeInTheDocument()
    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    expect(screen.getByText('01:06')).toBeInTheDocument()
    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    expect(screen.getByText('01:07')).toBeInTheDocument()
  })

  it('shows the honest reasons: parked beats strain, unknown verdict renders the tier only', () => {
    seedRoomDm()
    // Parked at the audio-only floor: the honest weak-connection line.
    currentSnapshot = activeSnapshot({
      quality: { 'peer-9': activeQuality('audio-only', { parked: true, verdict: 'bad' }) },
    })
    const { unmount } = render(<CallBar peerId="peer-9" />)
    expect(screen.getByText('Their connection is weak — switched to audio-only')).toBeInTheDocument()
    expect(screen.queryByText('High packet loss or latency')).not.toBeInTheDocument()
    unmount()

    // A 'bad' verdict without parking: the generic strain wording.
    currentSnapshot = activeSnapshot({
      quality: { 'peer-9': activeQuality('medium', { verdict: 'bad' }) },
    })
    render(<CallBar peerId="peer-9" />)
    expect(screen.getByText('High packet loss or latency')).toBeInTheDocument()
    // No color-only indicator: the label is always the text next to the glyph.
    expect(screen.getByText('Medium')).toBeInTheDocument()
  })

  it('renders NO reason when no evidence exists', () => {
    seedRoomDm()
    currentSnapshot = activeSnapshot()
    render(<CallBar peerId="peer-9" />)
    expect(screen.queryByText('High packet loss or latency')).not.toBeInTheDocument()
    expect(
      screen.queryByText('Their connection is weak — switched to audio-only'),
    ).not.toBeInTheDocument()
    expect(screen.queryByText("You're on TURN")).not.toBeInTheDocument()
    // No ladder row at all → the whole indicator is absent.
    expect(screen.queryByText('High')).not.toBeInTheDocument()
  })

  it('renders the offline hint for a live call during an outage (issue #320, task 5)', () => {
    seedRoomDm()
    currentSnapshot = activeSnapshot({ hints: { 'peer-9': 'offline' } })
    render(<CallBar peerId="peer-9" />)
    expect(screen.getByText("You're offline — the call may drop")).toBeInTheDocument()
    // The warning is a live region (visible degradation, announced).
    expect(screen.getByText("You're offline — the call may drop")).toHaveAttribute(
      'role',
      'status',
    )
    // A warning, never an auto-cancel: the call stays rendered and live —
    // the active duration ticker still runs.
    expect(screen.getByText('00:00')).toBeInTheDocument()

    // No offline hint → no line (omit, not guess).
    cleanup()
    currentSnapshot = activeSnapshot()
    render(<CallBar peerId="peer-9" />)
    expect(screen.queryByText("You're offline — the call may drop")).not.toBeInTheDocument()
  })

  it('names the TURN path only when every shared room determinably relays', () => {
    seedRoomDm()
    useAppStore.getState().upsertRoom(roomWith([peer('peer-9', 'zorro-bravo')], { 'peer-9': 'relay' }))
    currentSnapshot = activeSnapshot()
    const { unmount } = render(<CallBar peerId="peer-9" />)
    expect(screen.getByText("You're on TURN")).toBeInTheDocument()
    unmount()

    // A single direct reading poisons the claim — omitted, not guessed.
    useAppStore.getState().upsertRoom(
      roomWith([peer('peer-9', 'zorro-bravo')], { 'peer-9': 'direct' }),
    )
    render(<CallBar peerId="peer-9" />)
    expect(screen.queryByText("You're on TURN")).not.toBeInTheDocument()
  })

  it('shows the phase lines for ringing-out and connecting', () => {
    seedRoomDm()
    currentSnapshot = activeSnapshot(
      {},
      { phase: 'ringing-out', grantedMedia: null, activeAt: null },
    )
    const { unmount } = render(<CallBar peerId="peer-9" />)
    expect(screen.getByText('Ringing…')).toBeInTheDocument()
    unmount()
    currentSnapshot = activeSnapshot({}, { phase: 'connecting', activeAt: null })
    render(<CallBar peerId="peer-9" />)
    expect(screen.getByText('Connecting…')).toBeInTheDocument()
  })

  it('renders nothing for a ringing-in session (the global card owns it) or without a row', () => {
    seedRoomDm()
    currentSnapshot = activeSnapshot(
      {},
      { phase: 'ringing-in', direction: 'in', grantedMedia: null, activeAt: null },
    )
    const { container, unmount } = render(<CallBar peerId="peer-9" />)
    expect(container).toBeEmptyDOMElement()
    unmount()
    currentSnapshot = emptySnapshot()
    const empty = render(<CallBar peerId="peer-9" />)
    expect(empty.container).toBeEmptyDOMElement()
  })

  it('wires the toggles and the hang-up to the engine seams with next-state labels', async () => {
    seedRoomDm()
    currentSnapshot = activeSnapshot({ micEnabled: true, cameraEnabled: false })
    render(<CallBar peerId="peer-9" />)
    // Mic ON → the label offers Mute; camera OFF → Turn camera on (null and
    // false render the same honest upgrade/enable affordance).
    expect(screen.getByRole('button', { name: 'Mute' })).toHaveTextContent('Mute')
    expect(screen.getByRole('button', { name: 'Turn camera on' })).toHaveTextContent(
      'Turn camera on',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }))
    expect(toggleMicrophone).toHaveBeenCalledWith('peer-9')
    fireEvent.click(screen.getByRole('button', { name: 'Turn camera on' }))
    await act(async () => {})
    expect(toggleCamera).toHaveBeenCalledWith('peer-9')
    fireEvent.click(screen.getByRole('button', { name: 'Hang up' }))
    expect(hangupCall).toHaveBeenCalledWith('peer-9')

    // The flipped states swap the labels (mic off → Unmute; camera on →
    // Turn camera off).
    currentSnapshot = activeSnapshot({ micEnabled: false, cameraEnabled: true })
    render(<CallBar peerId="peer-9" />)
    expect(screen.getByRole('button', { name: 'Unmute' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Turn camera off' })).toBeInTheDocument()
  })

  it('wires the share control through the engine seams (issue #395): start idle, stop while sharing', async () => {
    seedRoomDm()
    currentSnapshot = activeSnapshot()
    render(<CallBar peerId="peer-9" />)
    fireEvent.click(screen.getByRole('button', { name: 'Share screen' }))
    await act(async () => {})
    expect(startScreenShare).toHaveBeenCalledWith('peer-9')

    // A live share flips the SAME row control to the prominent stop and
    // renders the honest live one-liner; the stop still routes through the
    // one seam to the engine's stop.
    cleanup()
    currentSnapshot = activeSnapshot({
      media: {
        'peer-9': {
          local: fakeStream(['audio', 'video']),
          remote: null,
          localScreen: fakeStream(['video']),
          screenSharing: true,
          remoteScreen: null,
        },
      },
    })
    render(<CallBar peerId="peer-9" />)
    expect(
      screen.getByText(
        'You are sharing your screen — visible live to your peer; nothing is recorded.',
      ),
    ).toBeInTheDocument()
    const stop = screen.getByRole('button', { name: 'Stop sharing' })
    expect(stop).toHaveClass('bg-danger')
    fireEvent.click(stop)
    expect(stopScreenShare).toHaveBeenCalledWith('peer-9')
  })

  it.each([
    ['hung-up', 'Call ended · 01:05'],
    ['declined', 'Call declined'],
    ['busy', 'Busy'],
    ['failed', 'Call failed'],
    ['unsupported', 'Their device could not share audio or video'],
  ] as const)('renders the ended line for %s', (endReason, line) => {
    seedRoomDm()
    currentSnapshot = snapshotWith({
      sessions: {
        'peer-9': sessionWith({
          phase: 'ended',
          endReason,
          activeAt: endReason === 'hung-up' ? Date.now() - 65_000 : null,
          endedAt: endReason === 'hung-up' ? Date.now() : null,
        }),
      },
    })
    render(<CallBar peerId="peer-9" />)
    expect(screen.getByText(line)).toBeInTheDocument()
  })

  it('renders the timeout hint line for an unanswered ring', () => {
    seedRoomDm()
    currentSnapshot = snapshotWith({
      sessions: {
        'peer-9': sessionWith({ phase: 'ended', endReason: 'timeout', activeAt: null, endedAt: Date.now() }),
      },
      hints: { 'peer-9': 'timeout' },
    })
    render(<CallBar peerId="peer-9" />)
    expect(
      screen.getByText('No answer — the call was not accepted'),
    ).toBeInTheDocument()
  })

  it('renders the plain ended line when no duration is determinable', () => {
    seedRoomDm()
    currentSnapshot = snapshotWith({
      sessions: {
        'peer-9': sessionWith({ phase: 'ended', endReason: 'hung-up', activeAt: null, endedAt: Date.now() }),
      },
    })
    render(<CallBar peerId="peer-9" />)
    expect(screen.getByText('Call ended')).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// The bar's expand control (issue #333, task 2)
// ---------------------------------------------------------------------------

describe('the bar expand control (issue #333, task 2)', () => {
  /** A live-row snapshot with the granted media under test. */
  function barSnapshot(granted: CallSession['grantedMedia']): CallEngineSnapshot {
    return snapshotWith({
      sessions: {
        'peer-9': sessionWith({ peerId: 'peer-9', grantedMedia: granted }),
      },
      livePeerId: 'peer-9',
      micEnabled: true,
      cameraEnabled: true,
      media: {
        'peer-9': {
          local: fakeStream(['audio', 'video']),
          remote: null,
          localScreen: null,
          screenSharing: false,
          remoteScreen: null,
        },
      },
    })
  }

  it.each([
    ['av', 'Show video'],
    ['audio', 'Expand call'],
    [null, 'Expand call'],
  ] as ReadonlyArray<[CallSession['grantedMedia'], string]>)(
    'labels the control honestly from the granted media (%s)',
    (granted, label) => {
      seedRoomDm()
      currentSnapshot = barSnapshot(granted)
      render(<CallBar peerId="peer-9" />)
      // `grantedMedia` is null until an accept lands: the generic wording
      // renders until the grant is a fact — never a guessed video promise.
      expect(screen.getByRole('button', { name: label })).toBeInTheDocument()
    },
  )

  it('renders a visible labeled sibling of the row, not the old icon-only ghost', () => {
    seedRoomDm()
    currentSnapshot = barSnapshot('av')
    render(<CallBar peerId="peer-9" />)
    const expand = screen.getByRole('button', { name: 'Show video' })
    // The row's secondary variant + ACTION_AREA floor — a visible outlined
    // control carrying its meaning in text, not the muted ghost glyph.
    expect(expand).toHaveTextContent('Show video')
    expect(expand).toHaveClass('border', 'bg-surface', 'min-h-10')
    expect(expand).not.toHaveClass('text-muted')
    // The visible text IS the accessible name (no aria-label override —
    // the row's documented pattern) and the popup semantics stay.
    expect(expand).not.toHaveAttribute('aria-label')
    expect(expand).toHaveAttribute('aria-haspopup', 'dialog')
  })

  it('the click focuses the trigger first, then opens the overlay (the handoff intact)', () => {
    seedRoomDm()
    currentSnapshot = barSnapshot('av')
    render(<CallBar peerId="peer-9" />)
    const expand = screen.getByRole('button', { name: 'Show video' })
    fireEvent.click(expand)
    // Focus FIRST (the overlay's focus trap hands the focus back HERE on
    // collapse — the deterministic handoff), then the store seam opens.
    expect(document.activeElement).toBe(expand)
    expect(useUiStore.getState().callOverlayOpen).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// CallControls — the share control, the live indicator and the stop (issue #395)
// ---------------------------------------------------------------------------

describe('CallControls screen share (issue #395, task 3)', () => {
  /** The row's stub seams — the share stub is the ONE toggle prop. */
  function controlStubs() {
    return {
      onToggleMicrophone: vi.fn((_peerId: string) => true),
      onToggleCamera: vi.fn((_peerId: string) => Promise.resolve(true)),
      onToggleScreenShare: vi.fn((_peerId: string) => Promise.resolve(true)),
      onSwitchDevice: vi.fn((_peerId: string, _kind: 'audio' | 'video') => Promise.resolve(true)),
      onHangup: vi.fn((_peerId: string) => true),
    }
  }

  /** A live-call snapshot whose peer media row reads exactly `sharing`. */
  function controlsSnapshot(sharing: boolean): CallEngineSnapshot {
    return snapshotWith({
      sessions: { 'peer-9': sessionWith({ peerId: 'peer-9' }) },
      livePeerId: 'peer-9',
      micEnabled: true,
      cameraEnabled: true,
      media: {
        'peer-9': {
          local: fakeStream(['audio', 'video']),
          remote: fakeStream(['audio', 'video']),
          localScreen: sharing ? fakeStream(['video']) : null,
          screenSharing: sharing,
          remoteScreen: null,
        },
      },
    })
  }

  it('renders the Share control while idle; the click invokes the one toggle seam', () => {
    const props = controlStubs()
    render(<CallControls peerId="peer-9" snapshot={controlsSnapshot(false)} {...props} />)
    const share = screen.getByRole('button', { name: 'Share screen' })
    // The visible text IS the accessible name (the row's documented
    // pattern — no aria-label override); the title names the ACTION and
    // the styling is the camera toggle's secondary.
    expect(share).not.toHaveAttribute('aria-label')
    expect(share).toHaveAttribute('title', 'Share your screen')
    expect(share).toHaveClass('border', 'bg-surface')
    expect(share).toHaveClass('min-h-10') // the row's ACTION_AREA hit floor
    fireEvent.click(share)
    expect(props.onToggleScreenShare).toHaveBeenCalledWith('peer-9')
    // No live state anywhere while idle.
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('while sharing: the prominent Stop replaces it and the honest live indicator renders', () => {
    const props = controlStubs()
    render(<CallControls peerId="peer-9" snapshot={controlsSnapshot(true)} {...props} />)
    expect(screen.queryByRole('button', { name: 'Share screen' })).not.toBeInTheDocument()
    const stop = screen.getByRole('button', { name: 'Stop sharing' })
    expect(stop).not.toHaveAttribute('aria-label')
    expect(stop).toHaveAttribute('title', 'Stop sharing your screen')
    // Prominent: the danger fill (the hang-up's house styling) — the row's
    // one out-of-secondary voice for the state that must stay visible.
    expect(stop).toHaveClass('bg-danger', 'font-semibold')
    // The honest live one-liner — LIVE, OUTBOUND, nothing recorded — as a
    // live region, always visible while the share runs (AC4).
    const live = screen.getByText(
      'You are sharing your screen — visible live to your peer; nothing is recorded.',
    )
    expect(live).toHaveAttribute('role', 'status')
    // The stop rides the SAME one seam.
    fireEvent.click(stop)
    expect(props.onToggleScreenShare).toHaveBeenCalledWith('peer-9')
  })

  it('a denied capture resolves false and the control just returns to rest (D17 mold)', async () => {
    const props = controlStubs()
    props.onToggleScreenShare.mockResolvedValue(false)
    render(<CallControls peerId="peer-9" snapshot={controlsSnapshot(false)} {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Share screen' }))
    await act(async () => {})
    // Still the start affordance — no error modal, no live state: the
    // engine's honest false is the whole story.
    expect(screen.getByRole('button', { name: 'Share screen' })).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// The Devices affordance + popover (issue #400, task 3)
// ---------------------------------------------------------------------------

describe('the Devices affordance (issue #400, task 3)', () => {
  /** A live-call snapshot with the media row up (the bar/overlay mold). */
  function liveSnapshot(): CallEngineSnapshot {
    return snapshotWith({
      sessions: { 'peer-9': sessionWith({ peerId: 'peer-9' }) },
      livePeerId: 'peer-9',
      micEnabled: true,
      cameraEnabled: true,
      media: {
        'peer-9': {
          local: fakeStream(['audio', 'video']),
          remote: fakeStream(['audio', 'video']),
          localScreen: null,
          screenSharing: false,
          remoteScreen: null,
        },
      },
    })
  }

  it('renders on a live call in BOTH surfaces from the one CallControls wiring', () => {
    seedRoomDm()
    currentSnapshot = liveSnapshot()
    // The compact bar: the ghost labeled trigger — visible text IS the
    // accessible name (no aria-label override), the title names the ACTION,
    // the row's ACTION_AREA hit floor.
    const { unmount } = render(<CallBar peerId="peer-9" />)
    const trigger = screen.getByRole('button', { name: 'Devices' })
    expect(trigger).toHaveAttribute('title', 'Choose camera and microphone')
    expect(trigger).not.toHaveAttribute('aria-label')
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(trigger).toHaveClass('min-h-10')
    expect(trigger).toHaveClass('hover:bg-bg') // the ghost identity
    expect(trigger).not.toHaveClass('text-muted') // the #333 discoverability lesson
    unmount()

    // The expanded overlay: the SAME row mount renders it inside the dialog.
    useUiStore.setState({ callOverlayOpen: true })
    render(<CallOverlay />)
    const dialog = screen.getByRole('dialog', { name: 'Call with zorro-bravo, active' })
    expect(within(dialog).getByRole('button', { name: 'Devices' })).toBeInTheDocument()
  })

  it('opens the popover in the overlay through the portal, outside the dialog', async () => {
    seedRoomDm()
    installDeviceSeam([fakeDevice('videoinput', 'cam-1', 'External Camera')])
    currentSnapshot = liveSnapshot()
    useUiStore.setState({ callOverlayOpen: true })
    render(<CallOverlay />)
    const overlay = screen.getByRole('dialog', { name: 'Call with zorro-bravo, active' })
    fireEvent.click(within(overlay).getByRole('button', { name: 'Devices' }))
    await act(async () => {})
    const surface = screen.getByRole('dialog', { name: 'Call devices' })
    // Portaled to body — the z-40 overlay backdrop never paints over it.
    expect(overlay.contains(surface)).toBe(false)
    expect(within(surface).getByRole('combobox', { name: 'Camera' })).toBeInTheDocument()
  })
})

describe('the devices popover (issue #400, task 3)', () => {
  const SWITCH_FAILED = 'The device could not be switched — the call continues on the previous one.'

  /** The popover testbed: a live call in the bar + the shared toast
   * renderer, with the enumeration seam installed. Returns the seam handle. */
  function renderPopoverTestbed(devices: MediaDeviceInfo[]) {
    seedRoomDm()
    const seam = installDeviceSeam(devices)
    currentSnapshot = snapshotWith({
      sessions: { 'peer-9': sessionWith({ peerId: 'peer-9' }) },
      livePeerId: 'peer-9',
      micEnabled: true,
      cameraEnabled: true,
      media: {
        'peer-9': {
          local: fakeStream(['audio', 'video']),
          remote: null,
          localScreen: null,
          screenSharing: false,
          remoteScreen: null,
        },
      },
    })
    render(
      <>
        <CallBar peerId="peer-9" />
        <FeedbackToast />
      </>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Devices' }))
    return seam
  }

  it('lists Default FIRST plus the fake-enumerated devices, split by kind', async () => {
    renderPopoverTestbed([
      fakeDevice('videoinput', 'cam-1', 'External Camera'),
      fakeDevice('videoinput', 'cam-2', ''),
      fakeDevice('audioinput', 'mic-1', 'Built-in Microphone'),
      fakeDevice('audioinput', 'mic-2', ''),
      fakeDevice('audiooutput', 'spk-1', 'Speakers'),
    ])
    expect(screen.getByRole('dialog', { name: 'Call devices' })).toBeInTheDocument()
    await act(async () => {}) // the enumeration lands
    const cameraOptions = within(
      screen.getByRole('combobox', { name: 'Camera' }),
    )
      .getAllByRole('option')
      .map((option) => ({ value: (option as HTMLOptionElement).value, text: option.textContent }))
    // Default leads (value ''), the labeled device renders verbatim, and the
    // label-less one renders numbered by its list position — honest, never
    // an invented brand. The audiooutput device is out of scope (no setSinkId).
    expect(cameraOptions).toEqual([
      { value: '', text: 'Default' },
      { value: 'cam-1', text: 'External Camera' },
      { value: 'cam-2', text: 'Camera 2' },
    ])
    const micOptions = within(screen.getByRole('combobox', { name: 'Microphone' }))
      .getAllByRole('option')
      .map((option) => option.textContent)
    expect(micOptions).toEqual(['Default', 'Built-in Microphone', 'Microphone 2'])
    expect(micOptions.join(' ')).not.toContain('Speakers')
  })

  it('selecting a camera writes the preference FIRST, then switches live with the id', async () => {
    renderPopoverTestbed([fakeDevice('videoinput', 'cam-1', 'External Camera')])
    await act(async () => {})
    // The switch reads the CURRENT preference (the engine re-reads it at
    // switch time): capture what the store holds at the exact moment the
    // seam is invoked — the write must have landed BEFORE the call.
    let preferenceAtSwitch: string | null | undefined
    switchCallDevice.mockImplementation(async (_peerId, kind) => {
      preferenceAtSwitch = useSettingsStore.getState().settings.preferredCameraId
      expect(kind).toBe('video')
      return true
    })
    fireEvent.change(screen.getByRole('combobox', { name: 'Camera' }), {
      target: { value: 'cam-1' },
    })
    await act(async () => {})
    expect(preferenceAtSwitch).toBe('cam-1') // write-first sequencing
    expect(switchCallDevice).toHaveBeenCalledWith('peer-9', 'video')
    expect(useSettingsStore.getState().settings.preferredCameraId).toBe('cam-1')
    // Success keeps everything: the select holds the choice, no toast.
    expect(
      (screen.getByRole('combobox', { name: 'Camera' }) as HTMLSelectElement).value,
    ).toBe('cam-1')
    expect(screen.queryByText(SWITCH_FAILED)).not.toBeInTheDocument()
  })

  it('a failed switch reverts the preference AND the select, and toasts honestly', async () => {
    renderPopoverTestbed([
      fakeDevice('videoinput', 'cam-1', 'External Camera'),
      fakeDevice('videoinput', 'cam-2', 'Other Camera'),
    ])
    await act(async () => {})
    switchCallDevice.mockResolvedValue(false) // the engine's honest refusal
    fireEvent.change(screen.getByRole('combobox', { name: 'Camera' }), {
      target: { value: 'cam-2' },
    })
    await act(async () => {})
    // The preference went back to null (the call continues on the old
    // device) and the select — whose value IS the store — reverted with it.
    expect(useSettingsStore.getState().settings.preferredCameraId).toBeNull()
    expect(
      (screen.getByRole('combobox', { name: 'Camera' }) as HTMLSelectElement).value,
    ).toBe('')
    // The honest warning toast on the shared feedback store.
    expect(screen.getByText(SWITCH_FAILED)).toBeInTheDocument()
    expect(screen.getByText(SWITCH_FAILED).closest('[data-kind]')).toHaveAttribute(
      'data-kind',
      'warning',
    )
  })

  it('a REJECTED switch folds into the same honest revert and toast', async () => {
    renderPopoverTestbed([fakeDevice('videoinput', 'cam-1', 'External Camera')])
    await act(async () => {})
    switchCallDevice.mockRejectedValueOnce(new Error('dead call'))
    fireEvent.change(screen.getByRole('combobox', { name: 'Camera' }), {
      target: { value: 'cam-1' },
    })
    await act(async () => {})
    expect(useSettingsStore.getState().settings.preferredCameraId).toBeNull()
    expect(
      (screen.getByRole('combobox', { name: 'Camera' }) as HTMLSelectElement).value,
    ).toBe('')
    expect(screen.getByText(SWITCH_FAILED)).toBeInTheDocument()
  })

  it('selecting Default clears the preference (null) and still switches live', async () => {
    renderPopoverTestbed([fakeDevice('audioinput', 'mic-1', 'Built-in Microphone')])
    await act(async () => {})
    act(() => {
      useSettingsStore.getState().setSettings({ preferredMicId: 'mic-1' })
    })
    expect(
      (screen.getByRole('combobox', { name: 'Microphone' }) as HTMLSelectElement).value,
    ).toBe('mic-1')
    fireEvent.change(screen.getByRole('combobox', { name: 'Microphone' }), {
      target: { value: '' },
    })
    await act(async () => {})
    expect(useSettingsStore.getState().settings.preferredMicId).toBeNull()
    expect(switchCallDevice).toHaveBeenCalledWith('peer-9', 'audio')
  })

  it('re-selecting the already-active device rides the engine no-op: no toast, no revert (AC6)', async () => {
    renderPopoverTestbed([fakeDevice('videoinput', 'cam-1', 'External Camera')])
    await act(async () => {})
    // The capture already comes from cam-1 (preference null, the select on
    // Default): the engine's AC6 no-op resolves true without capturing.
    fireEvent.change(screen.getByRole('combobox', { name: 'Camera' }), {
      target: { value: 'cam-1' },
    })
    await act(async () => {})
    expect(switchCallDevice).toHaveBeenCalledWith('peer-9', 'video')
    // The preference write stands, the select stays, nothing is toasted.
    expect(useSettingsStore.getState().settings.preferredCameraId).toBe('cam-1')
    expect(
      (screen.getByRole('combobox', { name: 'Camera' }) as HTMLSelectElement).value,
    ).toBe('cam-1')
    expect(screen.queryByText(SWITCH_FAILED)).not.toBeInTheDocument()
  })

  it('marks the preferred device the enumeration no longer shows as (unavailable) (AC2)', async () => {
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-gone' })
    renderPopoverTestbed([fakeDevice('videoinput', 'cam-1', 'External Camera')])
    await act(async () => {})
    const select = screen.getByRole('combobox', { name: 'Camera' }) as HTMLSelectElement
    const options = within(select)
      .getAllByRole('option')
      .map((option) => ({ value: (option as HTMLOptionElement).value, text: option.textContent }))
    // The gone device stays in the select — the current preference remains
    // visible and revertible — honestly marked, never silently vanished.
    expect(options).toEqual([
      { value: '', text: 'Default' },
      { value: 'cam-1', text: 'External Camera' },
      { value: 'cam-gone', text: 'Camera (unavailable)' },
    ])
    expect(select.value).toBe('cam-gone')
  })

  it('refreshes the lists on devicechange while open; closing unsubscribes (the seam spy)', async () => {
    const seam = renderPopoverTestbed([fakeDevice('videoinput', 'cam-1', 'External Camera')])
    await act(async () => {})
    expect(within(screen.getByRole('combobox', { name: 'Camera' })).getAllByRole('option')).toHaveLength(2)

    // A camera is plugged in while the popover is open: the list refreshes.
    seam.setDevices([
      fakeDevice('videoinput', 'cam-1', 'External Camera'),
      fakeDevice('videoinput', 'cam-2', 'New Camera'),
    ])
    act(() => {
      seam.fire()
    })
    await act(async () => {})
    const refreshed = screen.getByRole('combobox', { name: 'Camera' })
    expect(within(refreshed).getAllByRole('option')).toHaveLength(3)
    expect(within(refreshed).getByRole('option', { name: 'New Camera' })).toBeInTheDocument()

    // Esc closes; the one devicechange subscription is released — the
    // engine's relay detach hits the seam's unsubscribe spy exactly once.
    expect(seam.getDetachCalls()).toBe(0)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Call devices' })).not.toBeInTheDocument()
    expect(seam.getDetachCalls()).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// CallOverlay — the expanded view
// ---------------------------------------------------------------------------

describe('CallOverlay (issue #320, task 4)', () => {
  function renderBarAndOverlay(remoteKinds: ('audio' | 'video')[], session: Partial<CallSession> = {}) {
    seedRoomDm()
    const remote = fakeStream(remoteKinds)
    currentSnapshot = snapshotWith({
      sessions: { 'peer-9': sessionWith({ peerId: 'peer-9', ...session }) },
      livePeerId: 'peer-9',
      micEnabled: true,
      cameraEnabled: true,
      media: {
        'peer-9': {
          local: fakeStream(['audio', 'video']),
          remote,
          localScreen: null,
          screenSharing: false,
          remoteScreen: null,
        },
      },
      quality: { 'peer-9': activeQuality('high') },
    })
    render(
      <>
        <CallBar peerId="peer-9" />
        <CallOverlay />
      </>,
    )
    return { remote }
  }

  it('binds the video/audio elements to the engine streams, traps the focus and collapses on Esc with focus return', () => {
    // Media not live yet (issue #333's auto-expand must not have fired).
    const { remote } = renderBarAndOverlay(['audio', 'video'], {
      phase: 'connecting',
      grantedMedia: null,
      activeAt: null,
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    const expand = screen.getByRole('button', { name: 'Expand call' })
    fireEvent.click(expand)

    const dialog = screen.getByRole('dialog', { name: 'Call with zorro-bravo, active' })
    // Media goes live with a granted 'av' WHILE expanded: the auto-expand
    // (issue #333) is then a no-op — the flag never flips again, so the
    // trap's opener (the expand trigger) stays latched for the Esc return.
    act(() => {
      currentSnapshot = snapshotWith({
        sessions: { 'peer-9': sessionWith({ peerId: 'peer-9' }) },
        livePeerId: 'peer-9',
        micEnabled: true,
        cameraEnabled: true,
        media: {
        'peer-9': {
          local: fakeStream(['audio', 'video']),
          remote,
          localScreen: null,
          screenSharing: false,
          remoteScreen: null,
        },
      },
        quality: { 'peer-9': activeQuality('high') },
      })
      notifyEngine?.()
    })
    expect(screen.getByRole('dialog', { name: 'Call with zorro-bravo, active' })).toBe(dialog)

    // The remote video (the remote stream HAS video tracks) + the local PiP.
    const videos = dialog.querySelectorAll('video')
    expect(videos).toHaveLength(2)
    expect(videos[0]?.srcObject).toBe(remote)
    expect(videos[1]?.srcObject).not.toBeNull()
    // The remote <audio> is ALWAYS rendered, autoplaying and NOT muted.
    const audio = dialog.querySelector('audio')
    expect(audio).not.toBeNull()
    expect(audio?.srcObject).toBe(remote)
    expect(audio?.hasAttribute('autoplay')).toBe(true)
    expect(audio?.muted).toBe(false)
    // The shared controls render inside the dialog (one wiring, two mounts).
    expect(within(dialog).getByRole('button', { name: 'Hang up' })).toBeInTheDocument()

    // The focus trap holds the initial focus inside the panel and cycles.
    expect(dialog.contains(document.activeElement)).toBe(true)
    const focusables = dialog.querySelectorAll(
      'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )
    ;(focusables[0] as HTMLElement).focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe(focusables[focusables.length - 1])

    // Esc collapses (the call itself keeps running — the bar is still there).
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByText('High')).toBeInTheDocument() // the bar survived
    // The focus returned to the expand trigger (the deterministic handoff).
    expect(document.activeElement).toBe(expand)
  })

  it('omits the remote video element honestly for an audio-only remote', () => {
    renderBarAndOverlay(['audio'])
    // The fixture's granted-'av' session labels the expand control "Show
    // video" (issue #333, task 2) — the overlay opens through it all the same.
    fireEvent.click(screen.getByRole('button', { name: 'Show video' }))
    const dialog = screen.getByRole('dialog')
    const videos = dialog.querySelectorAll('video')
    // Only the local PiP video renders; the audio leg remains.
    expect(videos).toHaveLength(1)
    expect(dialog.querySelector('audio')).not.toBeNull()
  })
})

// ---------------------------------------------------------------------------
// CallOverlay screen-forward layout (issue #395, task 3)
// ---------------------------------------------------------------------------

describe('CallOverlay screen-forward layout (issue #395, task 3)', () => {
  /** Renders the overlay opened, with the peer's media row as given. */
  function renderOverlay(mediaRow: CallEngineSnapshot['media'][string]) {
    seedRoomDm()
    currentSnapshot = snapshotWith({
      sessions: { 'peer-9': sessionWith({ peerId: 'peer-9' }) },
      livePeerId: 'peer-9',
      micEnabled: true,
      cameraEnabled: true,
      media: { 'peer-9': mediaRow },
      quality: { 'peer-9': activeQuality('high') },
    })
    useUiStore.setState({ callOverlayOpen: true })
    render(<CallOverlay />)
  }

  it('binds the peer screen to the MAIN video, demotes the camera to the thumbnail and keeps the PiP', () => {
    const local = fakeStream(['audio', 'video'])
    const remote = fakeStream(['audio', 'video'])
    const peerScreen = fakeStream(['video'])
    renderOverlay({
      local,
      remote,
      localScreen: null,
      screenSharing: false,
      remoteScreen: peerScreen,
    })
    const dialog = screen.getByRole('dialog', { name: 'Call with zorro-bravo, active' })
    const videos = dialog.querySelectorAll('video')
    expect(videos).toHaveLength(3)
    // MAIN = the thing being looked at (the peer's screen)…
    expect(videos[0]?.srcObject).toBe(peerScreen)
    // …the camera steps down to the corner thumbnail (the PiP's mold)…
    expect(videos[1]?.srcObject).toBe(remote)
    // …and the local PiP stays on the local camera.
    expect(videos[2]?.srcObject).toBe(local)
    // The audio leg is unchanged: still the remote stream.
    expect(dialog.querySelector('audio')?.srcObject).toBe(remote)
    // The honest viewer-side marker — the videos are decorative, so the
    // state renders as an sr-only live region.
    expect(screen.getByText('zorro-bravo is sharing their screen')).toHaveAttribute(
      'role',
      'status',
    )
  })

  it('while the LOCAL side shares, the PiP binds the local screen and the stop routes to the engine', () => {
    const local = fakeStream(['audio', 'video'])
    const localScreen = fakeStream(['video'])
    const remote = fakeStream(['audio', 'video'])
    renderOverlay({
      local,
      remote,
      localScreen,
      screenSharing: true,
      remoteScreen: null,
    })
    const dialog = screen.getByRole('dialog')
    const videos = dialog.querySelectorAll('video')
    expect(videos).toHaveLength(2)
    // Main stays the peer's camera (they share nothing)…
    expect(videos[0]?.srcObject).toBe(remote)
    // …the PiP turns honest: this is what the peer sees.
    expect(videos[1]?.srcObject).toBe(localScreen)
    // The viewer-side marker is the PEER's state only — the local share's
    // state lives in the control row's indicator.
    expect(screen.queryByText('zorro-bravo is sharing their screen')).not.toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'You are sharing your screen — visible live to your peer; nothing is recorded.',
      ),
    ).toBeInTheDocument()
    // The overlay's own toggle wiring: the stop hits the engine seam.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop sharing' }))
    expect(stopScreenShare).toHaveBeenCalledWith('peer-9')
  })

  it('with neither screen live, the bindings are exactly the pre-share ones', () => {
    const local = fakeStream(['audio', 'video'])
    const remote = fakeStream(['audio', 'video'])
    renderOverlay({ local, remote, localScreen: null, screenSharing: false, remoteScreen: null })
    const dialog = screen.getByRole('dialog')
    const videos = dialog.querySelectorAll('video')
    expect(videos).toHaveLength(2)
    expect(videos[0]?.srcObject).toBe(remote)
    expect(videos[1]?.srcObject).toBe(local)
    expect(dialog.querySelector('audio')?.srcObject).toBe(remote)
    expect(screen.queryByText(/is sharing/)).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// CallOverlay auto-expand (issue #333, task 1)
// ---------------------------------------------------------------------------

describe('CallOverlay auto-expand (issue #333, task 1)', () => {
  // Behavior-faithful fakes of the store seams (the same zustand store the
  // component subscribes): each fake flips the real flag AND records the
  // flip, so call-count assertions read the component's actual seam use.
  const openOverlay = vi.fn(() => useUiStore.setState({ callOverlayOpen: true }))
  const closeOverlay = vi.fn(() => useUiStore.setState({ callOverlayOpen: false }))
  const realOpen = useUiStore.getState().openCallOverlay
  const realClose = useUiStore.getState().closeCallOverlay

  beforeEach(() => {
    openOverlay.mockClear()
    closeOverlay.mockClear()
    useUiStore.setState({ openCallOverlay: openOverlay, closeCallOverlay: closeOverlay })
  })

  afterEach(() => {
    useUiStore.setState({
      openCallOverlay: realOpen,
      closeCallOverlay: realClose,
      callOverlayOpen: false,
    })
  })

  /** A live-call snapshot for the session row, media up both ways. */
  function liveSnapshot(session: CallSession): CallEngineSnapshot {
    return snapshotWith({
      sessions: { [session.peerId]: session },
      livePeerId: session.peerId,
      micEnabled: true,
      cameraEnabled: true,
      media: {
        [session.peerId]: {
          local: fakeStream(['audio', 'video']),
          remote: fakeStream(['audio', 'video']),
          localScreen: null,
          screenSharing: false,
          remoteScreen: null,
        },
      },
      quality: { [session.peerId]: activeQuality('high') },
    })
  }

  function renderOverlay(session: CallSession) {
    seedRoomDm()
    currentSnapshot = liveSnapshot(session)
    render(<CallOverlay />)
  }

  /** Swaps the live session row and fires one engine notify. */
  function notifyWith(session: CallSession) {
    act(() => {
      currentSnapshot = liveSnapshot(session)
      notifyEngine?.()
    })
  }

  it('auto-opens exactly once when a granted-video call goes active (AC1)', () => {
    // Pre-active (connecting): no auto-expand yet — nothing is live.
    renderOverlay(
      sessionWith({ callId: 'call-1', phase: 'connecting', grantedMedia: null, activeAt: null }),
    )
    expect(openOverlay).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // Media goes live with a granted 'av': the one auto-open fires.
    notifyWith(sessionWith({ callId: 'call-1', phase: 'active', grantedMedia: 'av' }))
    expect(openOverlay).toHaveBeenCalledTimes(1)
    expect(useUiStore.getState().callOverlayOpen).toBe(true)
    expect(screen.getByRole('dialog', { name: 'Call with zorro-bravo, active' })).toBeInTheDocument()

    // Further engine notifies for the SAME call (quality jitter, mic flips)
    // stay silent — the auto-open is once per call, never a repeating drum.
    notifyWith(sessionWith({ callId: 'call-1', phase: 'active', grantedMedia: 'av' }))
    notifyWith(sessionWith({ callId: 'call-1', phase: 'active', grantedMedia: 'av' }))
    expect(openOverlay).toHaveBeenCalledTimes(1)
  })

  it('respects a mid-call collapse: the SAME call never re-opens (AC2)', () => {
    renderOverlay(sessionWith({ callId: 'call-1', phase: 'active', grantedMedia: 'av' }))
    expect(openOverlay).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    // The user collapses (the overlay's own path through the store seam).
    act(() => {
      closeOverlay()
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // Further notifies for the SAME call keep the collapse respected.
    notifyWith(sessionWith({ callId: 'call-1', phase: 'active', grantedMedia: 'av' }))
    expect(openOverlay).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('a NEW call (new callId) to the same peer auto-opens again (AC3)', () => {
    renderOverlay(sessionWith({ callId: 'call-1', phase: 'active', grantedMedia: 'av' }))
    expect(openOverlay).toHaveBeenCalledTimes(1)
    act(() => {
      closeOverlay()
    })

    // Call 1 ends collapsed; a fresh call to the same peer rings first.
    notifyWith(
      sessionWith({
        callId: 'call-1',
        phase: 'ended',
        endReason: 'hung-up',
        endedAt: Date.now(),
      }),
    )
    notifyWith(
      sessionWith({
        callId: 'call-2',
        phase: 'ringing-out',
        grantedMedia: null,
        ringStartedAt: Date.now(),
        activeAt: null,
      }),
    )
    // The new ring alone still does not expand (pre-active honesty).
    expect(openOverlay).toHaveBeenCalledTimes(1)

    // The new call goes live with a granted 'av': auto-opens AGAIN.
    notifyWith(sessionWith({ callId: 'call-2', phase: 'active', grantedMedia: 'av' }))
    expect(openOverlay).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('dialog', { name: 'Call with zorro-bravo, active' })).toBeInTheDocument()
  })

  it('never auto-opens an audio-only grant, at any phase (AC4)', () => {
    renderOverlay(
      sessionWith({ callId: 'call-1', phase: 'connecting', grantedMedia: null, activeAt: null }),
    )
    notifyWith(sessionWith({ callId: 'call-1', phase: 'active', grantedMedia: 'audio' }))
    expect(openOverlay).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // Later notifies of the same audio-only call stay silent too.
    notifyWith(sessionWith({ callId: 'call-1', phase: 'active', grantedMedia: 'audio' }))
    expect(openOverlay).not.toHaveBeenCalled()
    expect(useUiStore.getState().callOverlayOpen).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Entry points — DmHeader button, PeerList menu, ChatLayout mounts
// ---------------------------------------------------------------------------

describe('call entry points (issue #320, task 4 decision 1b)', () => {
  it('the DmHeader call button places a voice call to the room channel peer', () => {
    seedRoomDm()
    useAppStore.getState().setActiveView({ kind: 'dm', peerId: 'peer-9' })
    render(<ChatLayout />)
    const button = screen.getByRole('button', { name: 'Start voice call with zorro-bravo' })
    fireEvent.click(button)
    expect(placeCall).toHaveBeenCalledWith('peer-9', 'audio')
  })

  it('the signal channel resolves its transport peer through the swarm seam', () => {
    const FP = canonicalFingerprint('C31F 09BC 77D2 4E5A 51C0 FFEE 1234 5678')
    const store = useAppStore.getState()
    store.setIdentity(IDENTITY)
    store.ensureGlobalDmChannel(FP, 'luna-signal', FP)
    store.setDmAvailable(FP, true)
    store.setActiveView({ kind: 'dm', peerId: FP })
    signalDmTransportMock.mockImplementation(
      (fp: string) => (fp === FP ? { peerId: 'signal-peer-1' } as never : null),
    )
    render(<ChatLayout />)
    fireEvent.click(screen.getByRole('button', { name: 'Start voice call with luna-signal' }))
    expect(placeCall).toHaveBeenCalledWith('signal-peer-1', 'audio')
  })

  it('an unreachable transport and every typed refusal surface on the honest toast', async () => {
    seedRoomDm()
    useAppStore.getState().setActiveView({ kind: 'dm', peerId: 'peer-9' })
    placeCall.mockResolvedValue({ ok: false, reason: 'no-peer' })
    render(
      <>
        <ChatLayout />
        <FeedbackToast />
      </>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Start voice call with zorro-bravo' }))
    await act(async () => {})
    expect(screen.getByText('Peer unavailable right now')).toBeInTheDocument()
  })

  it('the peer menu gains the call items: place + openDm (one call surface)', async () => {
    const store = useAppStore.getState()
    store.setIdentity(IDENTITY)
    store.upsertRoom(roomWith([peer('peer-9', 'zorro-bravo')]))
    store.setActiveView({ kind: 'room', id: 'room-lobby-id' })
    render(
      <>
        <ChatLayout />
        <FeedbackToast />
      </>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Participants (1)' }))
    fireEvent.click(screen.getAllByText('zorro-bravo')[0]?.closest('button') as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Voice call' }))
    expect(placeCall).toHaveBeenCalledWith('peer-9', 'audio')
    await act(async () => {})
    expect(openDm).toHaveBeenCalledWith('peer-9')

    // Reopen the Participants panel (successful call placement closed it via
    // onViewOpened) and exercise the video entry the same way.
    fireEvent.click(screen.getByRole('button', { name: 'Participants (1)' }))
    fireEvent.click(screen.getAllByText('zorro-bravo')[0]?.closest('button') as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Video call' }))
    expect(placeCall).toHaveBeenCalledWith('peer-9', 'av')
  })

  it('the peer menu surfaces a typed refusal on the honest toast', async () => {
    const store = useAppStore.getState()
    store.setIdentity(IDENTITY)
    store.upsertRoom(roomWith([peer('peer-9', 'zorro-bravo')]))
    store.setActiveView({ kind: 'room', id: 'room-lobby-id' })
    placeCall.mockResolvedValue({ ok: false, reason: 'in-call' })
    render(
      <>
        <ChatLayout />
        <FeedbackToast />
      </>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Participants (1)' }))
    fireEvent.click(screen.getAllByText('zorro-bravo')[0]?.closest('button') as HTMLElement)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Voice call' }))
    await act(async () => {})
    expect(screen.getByText('You are already in a call')).toBeInTheDocument()
    // A refusal opens NO DM context.
    expect(openDm).not.toHaveBeenCalled()
  })

  it('an inbound ring is answerable from a ROOM view (the global card)', () => {
    const store = useAppStore.getState()
    store.setIdentity(IDENTITY)
    // The caller is a room peer with NO DM channel open yet — the identity
    // resolves through the room peer list (the honest-resolution mold).
    store.upsertRoom(roomWith([peer('peer-1', 'otro-peer'), peer('peer-9', 'zorro-bravo')]))
    store.setActiveView({ kind: 'room', id: 'room-lobby-id' })
    currentSnapshot = snapshotWith({
      sessions: {
        'peer-9': sessionWith({
          peerId: 'peer-9',
          direction: 'in',
          phase: 'ringing-in',
          requestedMedia: 'av',
          grantedMedia: null,
          activeAt: null,
        }),
      },
      livePeerId: 'peer-9',
    })
    render(<ChatLayout />)
    // The ring card renders above the ROOM view (no DM view is active).
    expect(screen.getByRole('alert')).toHaveAttribute(
      'aria-label',
      'Incoming video call from zorro-bravo',
    )
    expect(screen.getByRole('button', { name: 'Accept' })).toBeInTheDocument()
  })

  it('the DM view mounts the call strip keyed to the conversation transport peer', () => {
    seedRoomDm()
    useAppStore.getState().setActiveView({ kind: 'dm', peerId: 'peer-9' })
    // An audio grant (issue #333) never auto-expands, so the strip's manual
    // expand affordance stays the test's path into the overlay.
    currentSnapshot = snapshotWith({
      sessions: {
        'peer-9': sessionWith({ peerId: 'peer-9', requestedMedia: 'audio', grantedMedia: 'audio' }),
      },
      livePeerId: 'peer-9',
      micEnabled: true,
      cameraEnabled: true,
      quality: { 'peer-9': activeQuality('high') },
    })
    render(<ChatLayout />)
    // The bar renders inside the DM view (state line + shared controls).
    expect(screen.getByText('High')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Hang up' })).toBeInTheDocument()
    // The expand affordance opens the overlay at the layout root.
    fireEvent.click(screen.getByRole('button', { name: 'Expand call' }))
    expect(screen.getByRole('dialog', { name: 'Call with zorro-bravo, active' })).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// i18n — every call.* key resolves in both dictionaries (tuteo)
// ---------------------------------------------------------------------------

describe('call i18n (issue #320, task 4)', () => {
  const callKeys = Object.keys(en).filter((key) => key.startsWith('call.')) as Array<
    keyof typeof en
  >

  it('resolves every call.* key in en and es (compile parity + runtime truth)', () => {
    expect(callKeys.length).toBeGreaterThanOrEqual(30)
    for (const key of callKeys) {
      expect(typeof en[key]).toBe('string')
      expect((en[key] as string).length).toBeGreaterThan(0)
      expect(es[key]).toBeDefined()
      expect(typeof es[key]).toBe('string')
      expect((es[key] as string).length).toBeGreaterThan(0)
      // The {placeholder} sets stay in lockstep across locales.
      const enTokens = (en[key] as string).match(/\{[a-z]+\}/gu) ?? []
      const esTokens = (es[key] as string).match(/\{[a-z]+\}/gu) ?? []
      expect(esTokens.sort()).toEqual(enTokens.sort())
    }
  })

  it('keeps the tuteo register (no usted) and the glossary pairings', () => {
    for (const key of callKeys) {
      expect((es[key] as string).toLowerCase()).not.toContain('usted')
    }
    expect(es['call.hangup']).toBe('Colgar')
    expect(es['call.quality.audioOnly']).toBe('Solo audio')
    expect(es['call.action.videoCall']).toBe('Videollamada')
    expect(es['call.action.voiceCall']).toBe('Llamada de voz')
    expect(es['call.state.incomingVoice']).toContain('te está llamando')
  })
})

// ---------------------------------------------------------------------------
// devices i18n (issue #400, task 3) — the device vocabulary verbatim in all
// three dictionaries (one sweep: affordance label/title, popover label,
// group labels, Default, the fallback naming, the unavailable marker, the
// failed-switch toast). Compile parity rides the Translations type; these
// pins freeze the copy the behavior tests assert.
// ---------------------------------------------------------------------------

describe('devices i18n (issue #400, task 3)', () => {
  const DEVICE_KEYS = [
    'call.device.button',
    'call.device.title',
    'call.device.popoverAria',
    'call.device.camera',
    'call.device.microphone',
    'call.device.default',
    'call.device.cameraFallback',
    'call.device.micFallback',
    'call.device.unavailable',
    'call.device.switchFailed',
  ] as const

  it('resolves every call.device.* key in en, es and pt (compile parity + runtime truth)', () => {
    for (const key of DEVICE_KEYS) {
      for (const dictionary of [en, es, pt]) {
        expect(typeof dictionary[key]).toBe('string')
        expect((dictionary[key] as string).length).toBeGreaterThan(0)
      }
      // The {position} placeholder stays in lockstep across locales.
      const enTokens = (en[key] as string).match(/\{[a-z]+\}/gu) ?? []
      for (const dictionary of [es, pt]) {
        const tokens = (dictionary[key] as string).match(/\{[a-z]+\}/gu) ?? []
        expect(tokens.sort()).toEqual(enTokens.sort())
      }
    }
  })

  it('pins the exact copy the tests and components rely on', () => {
    expect(en['call.device.button']).toBe('Devices')
    expect(en['call.device.title']).toBe('Choose camera and microphone')
    expect(en['call.device.popoverAria']).toBe('Call devices')
    expect(en['call.device.camera']).toBe('Camera')
    expect(en['call.device.microphone']).toBe('Microphone')
    expect(en['call.device.default']).toBe('Default')
    expect(en['call.device.cameraFallback']).toBe('Camera {position}')
    expect(en['call.device.micFallback']).toBe('Microphone {position}')
    expect(en['call.device.unavailable']).toBe('(unavailable)')
    expect(en['call.device.switchFailed']).toBe(
      'The device could not be switched — the call continues on the previous one.',
    )
    expect(es['call.device.button']).toBe('Dispositivos')
    expect(es['call.device.default']).toBe('Predeterminado')
    expect(es['call.device.camera']).toBe('Cámara')
    expect(es['call.device.microphone']).toBe('Micrófono')
    expect(es['call.device.unavailable']).toBe('(no disponible)')
    expect(es['call.device.switchFailed']).toBe(
      'No se pudo cambiar el dispositivo — la llamada continúa en el anterior.',
    )
    expect(pt['call.device.button']).toBe('Dispositivos')
    expect(pt['call.device.default']).toBe('Padrão')
    expect(pt['call.device.camera']).toBe('Câmera')
    expect(pt['call.device.microphone']).toBe('Microfone')
    expect(pt['call.device.unavailable']).toBe('(indisponível)')
    expect(pt['call.device.switchFailed']).toBe(
      'Não foi possível trocar o dispositivo — a chamada continua no anterior.',
    )
  })
})
