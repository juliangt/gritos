// @vitest-environment jsdom
import './dom-setup'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import App from '../src/App'
import {
  STATS_READ_THROTTLE_MS,
  STATS_SAMPLE_INTERVAL_MS,
  createStatsHudReader,
  type StatsHudDeps,
  type StatsHudState,
} from '../src/hooks/useStatsHud'
import { StatsHud } from '../src/components/stats/StatsHud'
import * as manager from '../src/lib/p2p/roomManager'
import type { CallEngineSnapshot } from '../src/lib/p2p/roomManager'
import type { CallSession } from '../src/lib/p2p/call'
import {
  aggregateStats,
  emptyStatsCounters,
  type RoomStatsFold,
  type StatsHudSnapshot,
} from '../src/lib/p2p/statsHud'
import { en, type TranslationKey } from '../src/i18n/en'
import { es } from '../src/i18n/es'
import { setLocale } from '../src/i18n/index'
import {
  INITIAL_APP_STATE,
  useAppStore,
  type Identity,
  type Peer,
  type Room,
} from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { installFakeTrystero } from './fakeTrystero'

/**
 * Issue #321 (task 4) — the stats HUD UI. Layered like the
 * useTransportSample/settingsModal molds:
 *
 *  - the engine-gate tests render App (the conditional mount IS the off
 *    switch, R4) against the MOCKED roomManager seam and pin that the HUD
 *    only exists while `settings.statsHud` is on, flipping
 *    `setStatsHudEnabled` on mount and on unmount and never touching the
 *    engine while off;
 *  - the component tests render the widget against a CONTROLLED snapshot
 *    (getStatsSnapshot/onStatsChange are the mock seams) and pin the chip
 *    summary, the panel rows, the honesty rules (undeterminable sections
 *    render NOTHING, 'unknown' link path omitted, reset note rendered, the
 *    `signal` pseudo-room never a room row, offline note, handshake
 *    failures above zero), Esc + focus return, the hit-area floor and the
 *    a11y wiring (aria-expanded/aria-controls, no aria-live);
 *  - issue #342 (task 4): the call counters and the live-call section ride
 *    the same pattern over the call seam (getCallSnapshot/onCallChange, the
 *    second pair of mock seams): counters render at zero, talk time in the
 *    uptime format, the live section appears/disappears with the call, and
 *    the honesty rules (granted media never the request, duration only
 *    from activeAt, the tier label alone on an unknown verdict);
 *  - the reader tests drive `createStatsHudReader` with plain fake deps
 *    (no React) and pin the bridge, the immediate first read, the
 *    coalescing ≤ 1 Hz throttle (both seams through it), the 10 s sampling
 *    cadence and the total stop;
 *  - the i18n tests pin the en/es `stats.*` keys (parity + verbatim
 *    tuteo pins, the i18nSpanish mold).
 */

vi.mock('../src/lib/p2p/roomManager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/p2p/roomManager')>()
  return {
    ...actual,
    setStatsHudEnabled: vi.fn(),
    sampleStatsWireBytes: vi.fn(async () => {}),
    getStatsSnapshot: vi.fn(),
    onStatsChange: vi.fn(() => () => {}),
    // Issue #342 (task 4): the call seam rides the same bridge, so the
    // component tests drive it through the same mock seams.
    getCallSnapshot: vi.fn(),
    onCallChange: vi.fn(() => () => {}),
  }
})

const setStatsHudEnabled = vi.mocked(manager.setStatsHudEnabled)
const sampleStatsWireBytes = vi.mocked(manager.sampleStatsWireBytes)
const getStatsSnapshot = vi.mocked(manager.getStatsSnapshot)
const onStatsChange = vi.mocked(manager.onStatsChange)
const getCallSnapshot = vi.mocked(manager.getCallSnapshot)
const onCallChange = vi.mocked(manager.onCallChange)

const IDENTITY: Identity = {
  nickname: 'zorro-bravo',
  fingerprint: 'A31F 09BC 77D2 4E5A',
  createdAt: 1_700_000_000_000,
}

let notifyStats: (() => void) | null = null
let notifyCall: (() => void) | null = null

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  useAppStore.setState({ ...INITIAL_APP_STATE })
  useSettingsStore.getState().resetSettings()
  installFakeTrystero()
  currentSnapshot = emptySessionSnapshot()
  getStatsSnapshot.mockImplementation(() => currentSnapshot)
  onStatsChange.mockImplementation((listener) => {
    notifyStats = listener
    return () => {
      notifyStats = null
    }
  })
  currentCallSnapshot = emptyCallSnapshot()
  getCallSnapshot.mockImplementation(() => currentCallSnapshot)
  onCallChange.mockImplementation((listener) => {
    notifyCall = listener
    return () => {
      notifyCall = null
    }
  })
  setStatsHudEnabled.mockClear()
  sampleStatsWireBytes.mockClear()
  getStatsSnapshot.mockClear()
  onStatsChange.mockClear()
  getCallSnapshot.mockClear()
  onCallChange.mockClear()
})

afterEach(() => {
  cleanup()
  setLocale('en')
  manager.resetManagerForTests()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
})

// ---------------------------------------------------------------------------
// Controlled snapshot + store fixtures
// ---------------------------------------------------------------------------

let currentSnapshot: StatsHudSnapshot

/** A quiet session: honest zero counters, no wire readings, online. */
function emptySessionSnapshot(): StatsHudSnapshot {
  return {
    ...aggregateStats(1_000, 61_000, {}),
    handshakeFailures: 0,
    roomsJoined: 0,
    dmsOpen: 0,
    online: true,
  }
}

function snapshotWith(
  overrides: Partial<StatsHudSnapshot>,
  rooms: Record<string, RoomStatsFold> = {},
): StatsHudSnapshot {
  return {
    ...emptySessionSnapshot(),
    ...aggregateStats(1_000, 61_000, rooms),
    ...overrides,
  }
}

// Issue #342 (task 4) — the call seam's controlled fixtures (the same
// pattern as the stats snapshot: the mock seams deliver plain data).

let currentCallSnapshot: CallEngineSnapshot

/** A quiet call engine: no sessions, no live call. */
function emptyCallSnapshot(): CallEngineSnapshot {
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

/** One session row; the fixture defaults model an ACTIVE granted-'av' call. */
function sessionWith(overrides: Partial<CallSession>): CallSession {
  return {
    callId: 'call-1',
    peerId: 'p1',
    direction: 'out',
    requestedMedia: 'av',
    grantedMedia: 'av',
    phase: 'active',
    endReason: null,
    ringStartedAt: 1_000,
    activeAt: 1_000,
    endedAt: null,
    ...overrides,
  }
}

function callSnapshotWith(
  sessions: Record<string, CallSession>,
  livePeerId: string | null,
  quality: CallEngineSnapshot['quality'] = {},
): CallEngineSnapshot {
  return { ...emptyCallSnapshot(), sessions, livePeerId, quality }
}

function peer(id: string, nickname: string, latencyMs: number | null = null, degraded = false): Peer {
  return { id, nickname, fingerprint: null, latencyMs, degraded }
}

function roomWith(peers: Peer[], linkPaths?: Record<string, 'direct' | 'relay' | 'unknown'>): Room {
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

function seedRoom(room: Room): void {
  useAppStore.getState().upsertRoom(room)
}

function expandPanel(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Show session statistics' }))
}

/** The chip toggle, whichever aria-label the expand state currently gives it
 * (the accessible name flips between Show/Hide; aria-controls is stable). */
function toggle(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[aria-controls="stats-hud-panel"]')
  if (el === null) throw new Error('stats HUD toggle not found')
  return el
}

// ---------------------------------------------------------------------------
// The App gate (R4 — off means nothing mounts at all)
// ---------------------------------------------------------------------------

describe('stats HUD App gate (issue #321 R4)', () => {
  it('renders nothing while the setting is off, and never touches the engine', () => {
    useAppStore.getState().setIdentity(IDENTITY)
    useSettingsStore.getState().setSettings({ autoJoinLobby: false })
    expect(useSettingsStore.getState().settings.statsHud).toBe(false)
    render(<App />)
    expect(screen.queryByRole('button', { name: 'Show session statistics' })).not.toBeInTheDocument()
    expect(setStatsHudEnabled).not.toHaveBeenCalled()
    expect(onStatsChange).not.toHaveBeenCalled()
    expect(sampleStatsWireBytes).not.toHaveBeenCalled()
  })

  it('mounts the chip when the flag turns on and flips the engine gate; unmount flips it back', () => {
    useAppStore.getState().setIdentity(IDENTITY)
    useSettingsStore.getState().setSettings({ autoJoinLobby: false, statsHud: true })
    const { unmount } = render(<App />)

    expect(screen.getByRole('button', { name: 'Show session statistics' })).toBeInTheDocument()
    expect(setStatsHudEnabled).toHaveBeenCalledWith(true)
    // The read subscription and the sampling cadence exist exactly while mounted.
    expect(onStatsChange).toHaveBeenCalledTimes(1)
    expect(sampleStatsWireBytes).toHaveBeenCalledTimes(1)

    unmount()
    expect(setStatsHudEnabled).toHaveBeenLastCalledWith(false)
  })

  it('the toggle unmounts the whole widget live (no hook, no engine work left)', () => {
    useAppStore.getState().setIdentity(IDENTITY)
    act(() => {
      useSettingsStore.getState().setSettings({ autoJoinLobby: false, statsHud: true })
    })
    const { unmount } = render(<App />)
    expect(screen.getByRole('button', { name: 'Show session statistics' })).toBeInTheDocument()

    act(() => {
      useSettingsStore.getState().setSettings({ statsHud: false })
    })
    expect(screen.queryByRole('button', { name: 'Show session statistics' })).not.toBeInTheDocument()
    expect(setStatsHudEnabled).toHaveBeenLastCalledWith(false)

    unmount()
  })
})

// ---------------------------------------------------------------------------
// Chip + panel over a controlled snapshot
// ---------------------------------------------------------------------------

describe('stats HUD chip and panel (issue #321 task 4)', () => {
  it('the collapsed chip renders peers + aggregate latency when known', () => {
    seedRoom(
      roomWith([peer('p1', 'luna-cauta', 40), peer('p2', 'zorro-claro', 80)], {
        p1: 'direct',
        p2: 'relay',
      }),
    )
    render(<StatsHud />)

    const chip = toggle()
    expect(chip).toHaveAttribute('aria-expanded', 'false')
    // Text + shape, no color alone: the summary is readable text.
    expect(screen.getByText('Stats')).toBeInTheDocument()
    expect(screen.getByText('2 peers')).toBeInTheDocument()
    expect(screen.getByText('avg 60 ms')).toBeInTheDocument()
    // Panel closed: nothing of it exists yet.
    expect(screen.queryByRole('region', { name: 'Session statistics' })).not.toBeInTheDocument()
  })

  it('the chip omits the latency fragment when no peer RTT is measured', () => {
    seedRoom(roomWith([peer('p1', 'luna-cauta', null)]))
    render(<StatsHud />)
    expect(toggle()).toBeInTheDocument()
    expect(screen.queryByText(/avg/)).not.toBeInTheDocument()
  })

  it('expanding renders the panel rows from the controlled snapshot', () => {
    seedRoom(roomWith([peer('p1', 'luna-cauta', 42)], { p1: 'direct' }))
    currentSnapshot = snapshotWith(
      {
        counters: { ...emptyStatsCounters(), messagesIn: 5, messagesOut: 3, dmMessagesIn: 2, dmMessagesOut: 1, controlIn: 7, controlOut: 6 },
        roomsJoined: 1,
        dmsOpen: 2,
      },
      {
        'room-lobby-id': {
          counters: emptyStatsCounters(),
          peers: { p1: { bytesSent: 5_000, bytesReceived: 9_000 } },
        },
      },
    )
    render(<StatsHud />)
    expandPanel()

    const panel = screen.getByRole('region', { name: 'Session statistics' })
    expect(panel).toBeInTheDocument()
    expect(within(panel).getByText('Session uptime')).toBeInTheDocument()
    expect(within(panel).getByText('1m 0s')).toBeInTheDocument()
    expect(within(panel).getByText('1 room joined')).toBeInTheDocument()
    expect(within(panel).getByText('2 DMs open')).toBeInTheDocument()
    expect(within(panel).getByText('Messages in')).toBeInTheDocument()
    expect(within(panel).getByText('5')).toBeInTheDocument()
    expect(within(panel).getByText('Messages out')).toBeInTheDocument()
    expect(within(panel).getByText('DMs in')).toBeInTheDocument()
    expect(within(panel).getByText('Control in')).toBeInTheDocument()
    // Wire bytes with the aggregate value (formatFileSize glue).
    expect(within(panel).getByText('Bytes out')).toBeInTheDocument()
    expect(within(panel).getByText('4.9 KB')).toBeInTheDocument()
    expect(within(panel).getByText('Bytes in')).toBeInTheDocument()
    expect(within(panel).getByText('8.8 KB')).toBeInTheDocument()
    // Zeros are honest facts for the event-driven counters; the count-only
    // endings render above zero only.
    expect(within(panel).getByText('Files sent')).toBeInTheDocument()
    expect(within(panel).queryByText('Transfers aborted')).not.toBeInTheDocument()
    expect(within(panel).queryByText('Transfers failed')).not.toBeInTheDocument()
    expect(within(panel).queryByText(/handshake failure/)).not.toBeInTheDocument()
  })

  it('an undeterminable wire total renders NOTHING (no zero-that-lies)', () => {
    seedRoom(roomWith([peer('p1', 'luna-cauta')]))
    currentSnapshot = snapshotWith(
      {},
      // The room fold holds counters but NO determinable peer reading.
      { 'room-lobby-id': { counters: emptyStatsCounters(), peers: {} } },
    )
    render(<StatsHud />)
    expandPanel()
    expect(screen.queryByText('Bytes out')).not.toBeInTheDocument()
    expect(screen.queryByText('Bytes in')).not.toBeInTheDocument()
    expect(screen.queryByText('reset on reconnect')).not.toBeInTheDocument()
  })

  it('the throttled subscription refreshes the panel (one read per window)', async () => {
    render(<StatsHud />)
    expandPanel()
    expect(screen.queryByText('Bytes out')).not.toBeInTheDocument()

    currentSnapshot = snapshotWith({ wireBytes: { bytesSent: 1_024, bytesReceived: 2_048, reset: false } })
    // A notification storm coalesces into ONE read (≤ 1 Hz, R6).
    act(() => {
      notifyStats?.()
      notifyStats?.()
      notifyStats?.()
    })
    const readsBefore = getStatsSnapshot.mock.calls.length
    await act(() => vi.advanceTimersByTimeAsync(STATS_READ_THROTTLE_MS))
    expect(getStatsSnapshot.mock.calls.length).toBe(readsBefore + 1)
    expect(screen.getByText('Bytes out')).toBeInTheDocument()
    expect(screen.getByText('1.0 KB')).toBeInTheDocument()

    // A second window delivers exactly one more read.
    await act(() => vi.advanceTimersByTimeAsync(STATS_READ_THROTTLE_MS))
    expect(getStatsSnapshot.mock.calls.length).toBe(readsBefore + 1)
  })

  it('per-peer rows expand to measured facts: known path renders, unknown omits, reset shows', () => {
    seedRoom(
      roomWith([peer('p1', 'luna-cauta', 42), peer('p2', 'zorro-claro', null)], {
        p1: 'direct',
        p2: 'unknown',
      }),
    )
    currentSnapshot = snapshotWith(
      {},
      {
        'room-lobby-id': {
          counters: emptyStatsCounters(),
          peers: { p1: { bytesSent: 700, bytesReceived: 1_100, reset: true } },
        },
      },
    )
    render(<StatsHud />)
    expandPanel()

    const panel = screen.getByRole('region', { name: 'Session statistics' })
    expect(within(panel).getByText('#lobby')).toBeInTheDocument()

    // Peer 1: determinable path + wire bytes + the visible reset note (the
    // reconnect is shown, never smoothed over).
    fireEvent.click(within(panel).getByRole('button', { name: /luna-cauta/ }))
    const p1Detail = document.getElementById('stats-hud-peer-0')
    expect(p1Detail).not.toBeNull()
    expect(p1Detail).toHaveTextContent('direct P2P')
    expect(p1Detail).toHaveTextContent('700 B out')
    expect(p1Detail).toHaveTextContent('1.1 KB in')
    expect(p1Detail).toHaveTextContent('reset on reconnect')
    expect(within(p1Detail as HTMLElement).getByText('42 ms')).toBeInTheDocument()

    // Peer 2: 'unknown' path renders NOTHING and there is no wire reading —
    // only the hollow latency mark (no measurement) speaks.
    fireEvent.click(within(panel).getByRole('button', { name: /zorro-claro/ }))
    const p2Detail = document.getElementById('stats-hud-peer-1')
    expect(p2Detail).not.toBeNull()
    expect(p2Detail).not.toHaveTextContent('direct P2P')
    expect(p2Detail).not.toHaveTextContent('via TURN')
    expect(p2Detail).not.toHaveTextContent('reset on reconnect')
    expect(within(p2Detail as HTMLElement).getByRole('img')).toHaveAttribute(
      'aria-label',
      'no latency data',
    )
  })

  it('the signal pseudo-room fold never renders as a room row', () => {
    seedRoom(roomWith([]))
    currentSnapshot = snapshotWith(
      {},
      {
        signal: {
          counters: { ...emptyStatsCounters(), messagesIn: 3 },
          peers: {},
        },
      },
    )
    render(<StatsHud />)
    expandPanel()
    // The fold's traffic counts in the totals...
    expect(screen.getByText('Messages in')).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument()
    // ...but 'signal' is never a room name.
    expect(screen.queryByText('#signal')).not.toBeInTheDocument()
  })

  it('the offline note renders when netWatch reports offline', () => {
    currentSnapshot = snapshotWith({ online: false })
    render(<StatsHud />)
    expandPanel()
    expect(screen.getByText('Offline — counters pause until the connection returns.')).toBeInTheDocument()
  })

  it('handshake failures render above zero only', () => {
    currentSnapshot = snapshotWith({ handshakeFailures: 2 })
    render(<StatsHud />)
    expandPanel()
    expect(screen.getByText('2 handshake failures')).toBeInTheDocument()
  })

  it('empty relay state reuses the defaults hint verbatim; relays render the live-status vocabulary', () => {
    // No relays configured and none pooled (real getRelaySocketStates, empty
    // pool): the settings.emptyTrackersHint branch.
    render(<StatsHud />)
    expandPanel()
    expect(screen.getByText(en['settings.emptyTrackersHint'])).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Call counters + the live-call section (issue #342 task 4)
// ---------------------------------------------------------------------------

describe('stats HUD call counters and live call (issue #342 task 4)', () => {
  it('the call counter rows render at all zero (zeros are facts, like every counter)', () => {
    render(<StatsHud />)
    expandPanel()
    const panel = screen.getByRole('region', { name: 'Session statistics' })
    expect(within(panel).getByText('Calls placed')).toBeInTheDocument()
    expect(within(panel).getByText('Calls answered')).toBeInTheDocument()
    expect(within(panel).getByText('Calls declined')).toBeInTheDocument()
    expect(within(panel).getByText('Calls missed')).toBeInTheDocument()
    expect(within(panel).getByText('Calls failed')).toBeInTheDocument()
    expect(within(panel).getByText('Total talk time')).toBeInTheDocument()
  })

  it('the call counters render their measured values; talk time in the uptime format', () => {
    currentSnapshot = snapshotWith({
      counters: {
        ...emptyStatsCounters(),
        callsPlaced: 3,
        callsAnswered: 5,
        callsDeclined: 1,
        callsMissed: 2,
        callsFailed: 4,
        callsTalkMs: 95_000,
      },
    })
    render(<StatsHud />)
    expandPanel()
    const panel = screen.getByRole('region', { name: 'Session statistics' })
    expect(within(panel).getByText('3')).toBeInTheDocument()
    expect(within(panel).getByText('5')).toBeInTheDocument()
    expect(within(panel).getByText('1')).toBeInTheDocument()
    expect(within(panel).getByText('2')).toBeInTheDocument()
    expect(within(panel).getByText('4')).toBeInTheDocument()
    // 95 000 ms renders like the uptime row (two most significant units).
    expect(within(panel).getByText('1m 35s')).toBeInTheDocument()
  })

  it('the live section renders granted media, duration and the tier label while active', () => {
    vi.setSystemTime(61_000)
    currentCallSnapshot = callSnapshotWith(
      { p1: sessionWith({ requestedMedia: 'av', grantedMedia: 'audio', activeAt: 55_000 }) },
      'p1',
      { p1: { tier: 'medium', pref: 'auto', verdict: 'unknown', parked: false, nudged: false } },
    )
    const { container } = render(<StatsHud />)
    expandPanel()
    const panel = screen.getByRole('region', { name: 'Session statistics' })
    expect(within(panel).getByText('Live call')).toBeInTheDocument()
    expect(within(panel).getByText('Direction')).toBeInTheDocument()
    expect(within(panel).getByText('Outgoing')).toBeInTheDocument()
    // Honesty: the GRANTED media is the truth — an audio grant on an 'av'
    // invite renders Voice call, never the invite's request.
    expect(within(panel).getByText('Media')).toBeInTheDocument()
    expect(within(panel).getByText('Voice call')).toBeInTheDocument()
    expect(within(panel).queryByText('Video call')).not.toBeInTheDocument()
    // Duration computed from activeAt at the read instant (61 000 − 55 000).
    expect(within(panel).getByText('Duration')).toBeInTheDocument()
    expect(within(panel).getByText('6s')).toBeInTheDocument()
    // The applied tier with CallBar's exact label; an 'unknown' verdict
    // renders the tier ALONE — no verdict line is fabricated.
    expect(within(panel).getByText('Quality')).toBeInTheDocument()
    expect(within(panel).getByText('Medium')).toBeInTheDocument()
    expect(within(panel).queryByText('High packet loss or latency')).not.toBeInTheDocument()
    expect(
      within(panel).queryByText('Their connection is weak — switched to audio-only'),
    ).not.toBeInTheDocument()
    // a11y: plain rows — the live section adds no aria-live/status churn.
    expect(container.querySelector('[aria-live]')).toBeNull()
    expect(container.querySelector('[role="status"]')).toBeNull()
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('an inbound ring renders the direction only — media and duration wait for measured facts', () => {
    currentCallSnapshot = callSnapshotWith(
      { p1: sessionWith({ direction: 'in', phase: 'ringing-in', grantedMedia: null, activeAt: null }) },
      'p1',
    )
    render(<StatsHud />)
    expandPanel()
    const panel = screen.getByRole('region', { name: 'Session statistics' })
    expect(within(panel).getByText('Live call')).toBeInTheDocument()
    expect(within(panel).getByText('Incoming')).toBeInTheDocument()
    // grantedMedia is null before an accept — no media row, never the
    // invite's request.
    expect(within(panel).queryByText('Media')).not.toBeInTheDocument()
    expect(within(panel).queryByText('Voice call')).not.toBeInTheDocument()
    expect(within(panel).queryByText('Video call')).not.toBeInTheDocument()
    // No activeAt stamp — no duration row (duration only from activeAt).
    expect(within(panel).queryByText('Duration')).not.toBeInTheDocument()
    // The ladder opens at accept — no quality evidence, no tier row.
    expect(within(panel).queryByText('Quality')).not.toBeInTheDocument()
  })

  it('the live section appears with the call and disappears when it ends', async () => {
    vi.setSystemTime(61_000)
    render(<StatsHud />)
    expandPanel()
    expect(screen.queryByText('Live call')).not.toBeInTheDocument()

    // A call goes live: the call seam notifies, the SAME throttle delivers
    // one read, the section appears.
    currentCallSnapshot = callSnapshotWith(
      { p1: sessionWith({ activeAt: 55_000 }) },
      'p1',
      { p1: { tier: 'low', pref: 'auto', verdict: null, parked: false, nudged: false } },
    )
    act(() => {
      notifyCall?.()
    })
    await act(() => vi.advanceTimersByTimeAsync(STATS_READ_THROTTLE_MS))
    expect(screen.getByText('Live call')).toBeInTheDocument()
    expect(screen.getByText('Low')).toBeInTheDocument()
    // A null verdict renders the tier label alone — nothing fabricated.
    expect(screen.queryByText('High packet loss or latency')).not.toBeInTheDocument()

    // The call ends (the engine keeps the ended row, the live peer is gone):
    // the section disappears with the call.
    currentCallSnapshot = callSnapshotWith(
      { p1: sessionWith({ phase: 'ended', endReason: 'hung-up', endedAt: 61_000 }) },
      null,
    )
    act(() => {
      notifyCall?.()
    })
    await act(() => vi.advanceTimersByTimeAsync(STATS_READ_THROTTLE_MS))
    expect(screen.queryByText('Live call')).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// a11y: disclosure wiring, Esc + focus return, hit area, no aria-live churn
// ---------------------------------------------------------------------------

describe('stats HUD a11y (issue #321 R7)', () => {
  it('the toggle wires aria-expanded/aria-controls to the panel region', () => {
    render(<StatsHud />)
    const chip = toggle()
    expect(chip).toHaveAttribute('aria-controls', 'stats-hud-panel')
    fireEvent.click(chip)
    expect(chip).toHaveAttribute('aria-expanded', 'true')
    expect(document.getElementById('stats-hud-panel')).toBeInTheDocument()
    fireEvent.click(chip)
    expect(chip).toHaveAttribute('aria-expanded', 'false')
    expect(document.getElementById('stats-hud-panel')).toBeNull()
  })

  it('Esc collapses the panel and returns focus to the chip toggle', () => {
    seedRoom(roomWith([peer('p1', 'luna-cauta', 42)]))
    render(<StatsHud />)
    expandPanel()
    // Move focus into the panel first: expand the peer row (its button holds
    // focus where a keyboard user left it).
    fireEvent.click(screen.getByRole('button', { name: /luna-cauta/ }))
    expect(document.activeElement).not.toBe(toggle())
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(document.getElementById('stats-hud-panel')).toBeNull()
    expect(document.activeElement).toBe(toggle())
  })

  it('Esc yields to a modal dialog layered above the widget (z-order contract)', () => {
    render(<StatsHud />)
    expandPanel()
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-modal', 'true')
    document.body.appendChild(dialog)
    try {
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    } finally {
      dialog.remove()
    }
  })

  it('Esc while an editable field holds focus leaves the widget alone', () => {
    render(<StatsHud />)
    expandPanel()
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    try {
      fireEvent.keyDown(input, { key: 'Escape' })
      expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    } finally {
      input.remove()
    }
  })

  it('the chip toggle keeps the ≥40 px hit-area floor', () => {
    render(<StatsHud />)
    const chip = toggle()
    expect(chip.className).toContain('min-h-10')
    expect(chip.className).toContain('min-w-10')
  })

  it('the widget announces nothing per tick (no aria-live churn)', () => {
    const { container } = render(<StatsHud />)
    expandPanel()
    expect(container.querySelector('[aria-live]')).toBeNull()
    expect(container.querySelector('[role="status"]')).toBeNull()
    // The panel is a plain region that reads on focus, and per-peer detail
    // rows are disclosures, not dialogs.
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('the wrapper never blocks the UI underneath (pointer-events confined)', () => {
    const { container } = render(<StatsHud />)
    const wrapper = container.firstElementChild as HTMLElement
    expect(wrapper.className).toContain('pointer-events-none')
    // Only the widget itself re-enables pointer events.
    expect(wrapper.querySelector('.pointer-events-auto')).not.toBeNull()
  })

  it('compact viewports start collapsed (chip by default on mobile)', () => {
    const realMatchMedia = window.matchMedia.bind(window)
    vi.stubGlobal('matchMedia', (query: string) => ({
      ...realMatchMedia(query),
      matches: query === '(max-width: 960px), (max-height: 500px)',
    }))
    render(<StatsHud />)
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('region', { name: 'Session statistics' })).not.toBeInTheDocument()
  })

  it('crossing into the compact viewport re-collapses an open panel', () => {
    const realMatchMedia = window.matchMedia.bind(window)
    const listeners = new Set<() => void>()
    let compact = false
    vi.stubGlobal('matchMedia', (query: string) => ({
      ...realMatchMedia(query),
      get matches() {
        return query === '(max-width: 960px), (max-height: 500px)' ? compact : false
      },
      addEventListener: (_type: string, listener: () => void) => {
        listeners.add(listener)
      },
      removeEventListener: (_type: string, listener: () => void) => {
        listeners.delete(listener)
      },
    }))
    render(<StatsHud />)
    expandPanel()
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')

    act(() => {
      compact = true
      for (const listener of listeners) listener()
    })
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('region', { name: 'Session statistics' })).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// The reader engine (no React — the factory over deps, the mold)
// ---------------------------------------------------------------------------

interface ReaderHarness {
  calls: { enabled: boolean[]; reads: number; callReads: number; samples: number }
  deps: StatsHudDeps
  notify(): void
  notifyCall(): void
  dropListener(): void
}

function makeReaderHarness(): ReaderHarness {
  const calls = { enabled: [] as boolean[], reads: 0, callReads: 0, samples: 0 }
  let listener: (() => void) | null = null
  let callListener: (() => void) | null = null
  return {
    calls,
    deps: {
      setEnabled: (enabled) => {
        calls.enabled.push(enabled)
      },
      sample: async () => {
        calls.samples += 1
      },
      read: () => {
        calls.reads += 1
        return currentSnapshot
      },
      readCall: () => {
        calls.callReads += 1
        return currentCallSnapshot
      },
      onStatsChange: (listener2) => {
        listener = listener2
        return () => {
          listener = null
        }
      },
      onCallChange: (listener2) => {
        callListener = listener2
        return () => {
          callListener = null
        }
      },
    },
    notify: () => listener?.(),
    notifyCall: () => callListener?.(),
    dropListener: () => {
      listener = null
    },
  }
}

describe('createStatsHudReader (issue #321 R4/R6, no React)', () => {
  it('bridges the gate on, reads immediately, subscribes and starts the cadence', async () => {
    const harness = makeReaderHarness()
    const reader = createStatsHudReader(harness.deps)
    const delivered: StatsHudState[] = []
    reader.start((state) => delivered.push(state))

    expect(harness.calls.enabled).toEqual([true])
    // Immediate first read — the widget never mounts empty, and one read
    // delivers BOTH plain snapshots beside the read instant.
    expect(harness.calls.reads).toBe(1)
    expect(harness.calls.callReads).toBe(1)
    expect(delivered).toEqual([
      { stats: currentSnapshot, call: currentCallSnapshot, readAt: expect.any(Number) },
    ])
    // Sampling: once on mount...
    expect(harness.calls.samples).toBe(1)

    // ...then on the #295 light cadence, never faster.
    await vi.advanceTimersByTimeAsync(STATS_SAMPLE_INTERVAL_MS - 1)
    expect(harness.calls.samples).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(harness.calls.samples).toBe(2)

    reader.stop()
  })

  it('coalesces a notification storm into one throttled read (≤ 1 Hz, R6)', async () => {
    const harness = makeReaderHarness()
    const reader = createStatsHudReader(harness.deps)
    const delivered: StatsHudState[] = []
    reader.start((state) => delivered.push(state))
    expect(delivered).toHaveLength(1)

    harness.notify()
    harness.notify()
    harness.notify()
    // Nothing lands inside the window before the trailing edge.
    await vi.advanceTimersByTimeAsync(STATS_READ_THROTTLE_MS - 1)
    expect(delivered).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(delivered).toHaveLength(2)
    expect(harness.calls.reads).toBe(2)

    // The next window delivers exactly one more read, even with more churn.
    harness.notify()
    harness.notify()
    await vi.advanceTimersByTimeAsync(STATS_READ_THROTTLE_MS)
    expect(delivered).toHaveLength(3)
    expect(harness.calls.reads).toBe(3)

    reader.stop()
  })

  it('a call-engine notification funnels through the same throttled read (issue #342, one budget)', async () => {
    const harness = makeReaderHarness()
    const reader = createStatsHudReader(harness.deps)
    const delivered: StatsHudState[] = []
    reader.start((state) => delivered.push(state))
    expect(delivered).toHaveLength(1)

    // A burst of call folds lands as ONE read inside the window — the call
    // seam rides the stats seam's throttle, never its own cadence.
    harness.notifyCall()
    harness.notifyCall()
    await vi.advanceTimersByTimeAsync(STATS_READ_THROTTLE_MS - 1)
    expect(delivered).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(delivered).toHaveLength(2)
    expect(harness.calls.reads).toBe(2)
    expect(harness.calls.callReads).toBe(2)

    reader.stop()
  })

  it('stop is total: cadence cleared, pending read cancelled, gate closed', async () => {
    const harness = makeReaderHarness()
    const reader = createStatsHudReader(harness.deps)
    const delivered: StatsHudState[] = []
    reader.start((state) => delivered.push(state))

    // A notification lands, then the HUD unmounts before the trailing read.
    harness.notify()
    reader.stop()
    expect(harness.calls.enabled).toEqual([true, false])
    expect(harness.calls.reads).toBe(1)
    await vi.advanceTimersByTimeAsync(STATS_READ_THROTTLE_MS * 2)
    expect(delivered).toHaveLength(1)
    expect(harness.calls.reads).toBe(1)

    // No sampling survives the stop either.
    const samplesAtStop = harness.calls.samples
    await vi.advanceTimersByTimeAsync(STATS_SAMPLE_INTERVAL_MS * 2)
    expect(harness.calls.samples).toBe(samplesAtStop)
  })

  it('a second start on the same reader is a wiring bug and throws', () => {
    const harness = makeReaderHarness()
    const reader = createStatsHudReader(harness.deps)
    reader.start(() => {})
    expect(() => reader.start(() => {})).toThrow()
    reader.stop()
  })
})

// ---------------------------------------------------------------------------
// i18n: en/es key parity + verbatim pins (the i18nSpanish mold)
// ---------------------------------------------------------------------------

describe('stats.* i18n (issue #321 R7)', () => {
  const statsKeys = Object.keys(en).filter((key) => key.startsWith('stats.'))

  it('the namespace exists on both sides with full parity (compile-enforced, pinned here)', () => {
    expect(statsKeys.length).toBeGreaterThanOrEqual(24)
    for (const key of statsKeys as TranslationKey[]) {
      expect(typeof es[key]).toBe('string')
      expect(es[key].length).toBeGreaterThan(0)
    }
  })

  it('pins the load-bearing English copy verbatim (the exact-text contract)', () => {
    expect(en['stats.chipTitle']).toBe('Stats')
    expect(en['stats.expandTitle']).toBe('Show session statistics')
    expect(en['stats.collapseTitle']).toBe('Hide session statistics')
    expect(en['stats.panelLabel']).toBe('Session statistics')
    expect(en['stats.chipLatency']).toBe('avg {ms} ms')
    expect(en['stats.offlineNote']).toBe('Offline — counters pause until the connection returns.')
    expect(en['stats.wireResetNote']).toBe('reset on reconnect')
    expect(en['stats.roomsCountOne']).toBe('{count} room joined')
    expect(en['stats.roomsCountOther']).toBe('{count} rooms joined')
    expect(en['stats.dmsCountOne']).toBe('{count} DM open')
    expect(en['stats.dmsCountOther']).toBe('{count} DMs open')
    expect(en['stats.wireOutFragment']).toBe('{bytes} out')
    expect(en['stats.wireInFragment']).toBe('{bytes} in')
    // Issue #342 (task 4): the call rows and the live-call section.
    expect(en['stats.callPlacedLabel']).toBe('Calls placed')
    expect(en['stats.callAnsweredLabel']).toBe('Calls answered')
    expect(en['stats.callDeclinedLabel']).toBe('Calls declined')
    expect(en['stats.callMissedLabel']).toBe('Calls missed')
    expect(en['stats.callFailedLabel']).toBe('Calls failed')
    expect(en['stats.callTalkLabel']).toBe('Total talk time')
    expect(en['stats.callLiveHeading']).toBe('Live call')
    expect(en['stats.callDirectionLabel']).toBe('Direction')
    expect(en['stats.callDirectionOut']).toBe('Outgoing')
    expect(en['stats.callDirectionIn']).toBe('Incoming')
    expect(en['stats.callMediaLabel']).toBe('Media')
    expect(en['stats.callDurationLabel']).toBe('Duration')
    expect(en['stats.callQualityLabel']).toBe('Quality')
  })

  it('pins the Spanish tuteo verbatim (the i18nSpanish mold)', () => {
    expect(es['stats.chipTitle']).toBe('Estadísticas')
    expect(es['stats.expandTitle']).toBe('Mostrar las estadísticas de la sesión')
    expect(es['stats.collapseTitle']).toBe('Ocultar las estadísticas de la sesión')
    expect(es['stats.panelLabel']).toBe('Estadísticas de la sesión')
    expect(es['stats.chipLatency']).toBe('media {ms} ms')
    expect(es['stats.offlineNote']).toBe(
      'Sin conexión — los recuentos se pausan hasta que vuelva la conexión.',
    )
    expect(es['stats.wireResetNote']).toBe('reiniciado al reconectar')
    expect(es['stats.roomsCountOne']).toBe('{count} sala unida')
    expect(es['stats.roomsCountOther']).toBe('{count} salas unidas')
    expect(es['stats.dmsCountOne']).toBe('{count} DM abierta')
    expect(es['stats.dmsCountOther']).toBe('{count} DMs abiertas')
    expect(es['stats.peersHeading']).toBe('Pares')
    expect(es['stats.wireOutFragment']).toBe('{bytes} enviados')
    expect(es['stats.wireInFragment']).toBe('{bytes} recibidos')
    // Issue #342 (task 4): the call rows and the live-call section (tuteo).
    expect(es['stats.callPlacedLabel']).toBe('Llamadas realizadas')
    expect(es['stats.callAnsweredLabel']).toBe('Llamadas contestadas')
    expect(es['stats.callDeclinedLabel']).toBe('Llamadas rechazadas')
    expect(es['stats.callMissedLabel']).toBe('Llamadas perdidas')
    expect(es['stats.callFailedLabel']).toBe('Llamadas fallidas')
    expect(es['stats.callTalkLabel']).toBe('Tiempo total en llamadas')
    expect(es['stats.callLiveHeading']).toBe('Llamada en curso')
    expect(es['stats.callDirectionLabel']).toBe('Dirección')
    expect(es['stats.callDirectionOut']).toBe('Saliente')
    expect(es['stats.callDirectionIn']).toBe('Entrante')
    expect(es['stats.callMediaLabel']).toBe('Medio')
    expect(es['stats.callDurationLabel']).toBe('Duración')
    expect(es['stats.callQualityLabel']).toBe('Calidad')
    // The media and quality VALUES reuse the call.* vocabulary verbatim —
    // CallBar's naming, never a fork.
    expect(es['call.action.voiceCall']).toBe('Llamada de voz')
    expect(es['call.action.videoCall']).toBe('Videollamada')
    expect(es['call.quality.medium']).toBe('Media')
  })

  it('keeps the placeholder tokens through the Spanish reflow', () => {
    for (const key of statsKeys as TranslationKey[]) {
      const enTokens = [...en[key].matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()
      const esTokens = [...es[key].matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()
      expect(esTokens).toEqual(enTokens)
    }
  })
})
