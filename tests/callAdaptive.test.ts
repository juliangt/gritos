import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as manager from '../src/lib/p2p/roomManager'
import { DEFAULT_SETTINGS, SETTINGS_STORAGE_KEY, useSettingsStore } from '../src/stores/useSettingsStore'
import { normalizeSettings } from '../src/lib/validateSettings'
import { CALL_SCREEN_MAX_BITRATE, CALL_TIERS } from '../src/lib/p2p/call'
import { CALL_STATS_INTERVAL_MS } from '../src/lib/p2p/roomManager'
import {
  installFakeTrystero,
  makeFakeRemotePeer,
  makeFakeRtcConnection,
  fakePeerJoins,
  type FakeRtcConnection,
  type FakeRtcSender,
  type FakeTrysteroRoom,
} from './fakeTrystero'

/**
 * Issue #320 task 5 — the adaptive policy wiring, end to end (the
 * callEngine.test.ts setup mold: node env, fake timers, fakeTrystero + a
 * fake media factory). The exit-criteria walk and the manual preference:
 *
 *  - the ladder starts at `medium` for a granted-av call (open decision 4),
 *    walks DOWN IN ORDER medium → low → audio-only on 2 bad samples each
 *    (~4 s at the 2 s cadence) with `parked` flipping on the floor, and
 *    recovers UP one tier at a time after 10 s of clean evidence, clearing
 *    `parked`;
 *  - a manual preference PINS the tier (ladder suspended): it applies
 *    instantly — from the Settings store (the §3 subscription) as well as
 *    from the engine seam — survives good AND bad evidence, disables the
 *    camera at the audio-only pin (the tri-state snapshot reads honestly),
 *    and 'auto' hands control back to the ladder;
 *  - the settings validation table (every valid pref survives verbatim,
 *    garbage falls back to 'auto'), the persistence round-trip through the
 *    `gritos:settings` record (no sixth `gritos:*` key), and the picker's
 *    render + persist + engine effect — that last one lives in the
 *    settingsModal.test.tsx mold (a DOM suite); this file pins its engine
 *    half.
 */

// ---------------------------------------------------------------------------
// Fake media layer (copied from callEngine.test.ts — the structural mold)
// ---------------------------------------------------------------------------

interface FakeTrack {
  kind: 'audio' | 'video'
  enabled: boolean
  stop: ReturnType<typeof vi.fn>
  applyConstraints: ReturnType<typeof vi.fn>
}

interface FakeStream {
  tracks: FakeTrack[]
  getTracks: () => FakeTrack[]
  getAudioTracks: () => FakeTrack[]
  getVideoTracks: () => FakeTrack[]
}

function makeFakeTrack(kind: 'audio' | 'video'): FakeTrack {
  return { kind, enabled: true, stop: vi.fn(), applyConstraints: vi.fn(async () => {}) }
}

function makeFakeStream(kinds: ('audio' | 'video')[]): FakeStream {
  const tracks = kinds.map(makeFakeTrack)
  return {
    tracks,
    getTracks: () => [...tracks],
    getAudioTracks: () => tracks.filter((track) => track.kind === 'audio'),
    getVideoTracks: () => tracks.filter((track) => track.kind === 'video'),
  }
}

/** Every stream the fake factory produced. */
const producedStreams: FakeStream[] = []

function installMediaFactory(): void {
  producedStreams.length = 0
  const factory = vi.fn(async (constraints: { audio: boolean; video: boolean }) => {
    const kinds: ('audio' | 'video')[] = []
    if (constraints.audio) kinds.push('audio')
    if (constraints.video) kinds.push('video')
    const stream = makeFakeStream(kinds)
    producedStreams.push(stream)
    return stream
  })
  manager.setCallMediaStreamFactory(factory as unknown as manager.CallMediaStreamFactory)
}

// ---------------------------------------------------------------------------
// Stats-report fixtures (the call.test.ts/callEngine mold)
// ---------------------------------------------------------------------------

function reportWithRtt(rtt: number): Record<string, Record<string, unknown>> {
  return {
    'pair-1': {
      type: 'candidate-pair',
      state: 'succeeded',
      selected: true,
      currentRoundTripTime: rtt,
      localCandidateId: 'local-cand',
      remoteCandidateId: 'remote-cand',
    },
    'local-cand': { type: 'local-candidate', candidateType: 'host', address: '10.0.0.1' },
    'remote-cand': { type: 'remote-candidate', candidateType: 'host', address: '10.0.0.2' },
  }
}

const BAD_REPORT = reportWithRtt(0.9)
const GOOD_REPORT = reportWithRtt(0.04)

// ---------------------------------------------------------------------------
// Setup and helpers
// ---------------------------------------------------------------------------

let fake: ReturnType<typeof installFakeTrystero>

beforeEach(() => {
  vi.useFakeTimers()
  fake = installFakeTrystero()
  installMediaFactory()
})

afterEach(() => {
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function joinRoom(name = 'lobby') {
  const connection = await manager.joinRoom(name)
  const room = fake.rooms[fake.rooms.length - 1]
  return { connection, room, roomId: connection.roomId }
}

async function introducePeer(room: FakeTrysteroRoom, id = 'peer-1', nick = 'peer') {
  const peer = await makeFakeRemotePeer(id)
  await fakePeerJoins(room, peer, { nick })
  await flushMicrotasks()
  await flushMicrotasks()
  return peer
}

async function flushMicrotasks(): Promise<void> {
  return vi.advanceTimersByTimeAsync(0).then(() => undefined)
}

function lastSend(room: FakeTrysteroRoom, name: string) {
  const sends = room.action(name).sends
  if (sends.length === 0) throw new Error(`no sends recorded for ${name}`)
  return sends[sends.length - 1]
}

function snapshot() {
  return manager.getCallSnapshot()
}

function liveVideoTrack(peerId: string): FakeTrack {
  const media = snapshot().media[peerId]
  if (media === undefined || media.local === null) throw new Error(`no media for ${peerId}`)
  const track = (media.local as unknown as FakeStream).getVideoTracks()[0]
  if (track === undefined) throw new Error(`no video track for ${peerId}`)
  return track
}

/** Places a call, drives the canned peer accept + remote stream → active. */
async function establishActiveCall(
  room: FakeTrysteroRoom,
  peerId = 'peer-1',
  media: 'audio' | 'av' = 'av',
  rtc: FakeRtcConnection = makeFakeRtcConnection(),
): Promise<{ callId: string; rtc: FakeRtcConnection }> {
  room.setPeerConnection(peerId, rtc)
  const outcome = await manager.placeCall(peerId, media)
  expect(outcome).toEqual({ ok: true })
  const invite = lastSend(room, 'call-invite')
  const callId = (invite.data as { callId: string }).callId
  room.receive('call-accept', { callId, media }, peerId)
  const remote = makeFakeStream(media === 'av' ? ['audio', 'video'] : ['audio'])
  room.peerStream(remote, peerId, { callId, kind: 'call' })
  return { callId, rtc }
}

async function tick(times = 1): Promise<void> {
  for (let i = 0; i < times; i++) {
    await vi.advanceTimersByTimeAsync(CALL_STATS_INTERVAL_MS)
  }
}

// ---------------------------------------------------------------------------
// The exit-criteria ladder walk
// ---------------------------------------------------------------------------

describe('the adaptive ladder walk (issue #320, task 5 exit criteria)', () => {
  it('starts at medium (open decision 4), walks down in order to audio-only, parks, then recovers up one tier at a time', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const rtc = makeFakeRtcConnection()
    await establishActiveCall(room, 'peer-1', 'av', rtc)

    // The DEFAULT STARTING TIER is 'medium' (issue-recommended, CONFIRMED —
    // open decision 4): the first application caps the sender at medium's
    // ceiling and the snapshot reads the tier, parked false.
    expect(rtc.parameterCalls[0]?.encodings[0]?.maxBitrate).toBe(CALL_TIERS.medium.maxVideoBitrate)
    expect(snapshot().quality['peer-1']).toMatchObject({ tier: 'medium', parked: false })

    // DOWN, in order, two bad samples (~4 s) per step: medium → low.
    rtc.stats = BAD_REPORT
    await tick(1)
    expect(snapshot().quality['peer-1']?.tier).toBe('medium') // one bad sample is not sustained
    await tick(1)
    expect(snapshot().quality['peer-1']).toMatchObject({ tier: 'low', parked: false })
    expect(rtc.parameterCalls.at(-1)?.encodings[0]?.maxBitrate).toBe(CALL_TIERS.low.maxVideoBitrate)

    // low → audio-only: the floor. `parked` flips TRUE on the drop, the
    // video track is disabled (zero bandwidth, no renegotiation) and the
    // sender keeps low's ceiling (audio-only touches no parameters).
    await tick(2)
    expect(snapshot().quality['peer-1']).toMatchObject({ tier: 'audio-only', parked: true })
    expect(liveVideoTrack('peer-1').enabled).toBe(false)
    expect(rtc.parameterCalls.at(-1)?.encodings[0]?.maxBitrate).toBe(CALL_TIERS.low.maxVideoBitrate)
    // The audio track was never touched (audio never drops).
    const audio = (snapshot().media['peer-1']?.local as unknown as FakeStream).getAudioTracks()[0]
    expect(audio?.enabled).toBe(true)

    // UP, one tier at a time, 10 s of clean evidence (streak AND dwell):
    // five good ticks (~10 s) are not yet enough; the sixth clears the
    // floor — `parked` clears with the rise, video comes back at low's
    // ceiling.
    rtc.stats = GOOD_REPORT
    await tick(5)
    expect(snapshot().quality['peer-1']).toMatchObject({ tier: 'audio-only', parked: true })
    await tick(1)
    expect(snapshot().quality['peer-1']).toMatchObject({ tier: 'low', parked: false })
    expect(liveVideoTrack('peer-1').enabled).toBe(true)
    expect(rtc.parameterCalls.at(-1)?.encodings[0]?.maxBitrate).toBe(CALL_TIERS.low.maxVideoBitrate)
    // The next rise needs another full clean dwell — never a skip to high.
    await tick(2)
    expect(snapshot().quality['peer-1']?.tier).toBe('low')
  })

  it('a granted-audio call opens the ladder at the audio-only grant (not parked)', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const rtc = makeFakeRtcConnection({ stats: GOOD_REPORT })
    await establishActiveCall(room, 'peer-1', 'audio', rtc)
    // Starting AT audio-only is the grant, not degradation: parked stays
    // false and good evidence eventually raises the tier (the ladder spans
    // the full range even for an audio grant).
    expect(snapshot().quality['peer-1']).toMatchObject({ tier: 'audio-only', parked: false })
    await tick(6) // 10 s clean: the first rise of this ladder
    expect(snapshot().quality['peer-1']?.tier).toBe('low')
    expect(snapshot().quality['peer-1']?.parked).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// The manual preference pins the tier (ladder suspended)
// ---------------------------------------------------------------------------

describe('manual quality preference (issue #320, task 5)', () => {
  it("the Settings store's picker propagates: 'low' pins the tier instantly, good or bad", async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const rtc = makeFakeRtcConnection({ stats: GOOD_REPORT })
    await establishActiveCall(room, 'peer-1', 'av', rtc)
    expect(snapshot().quality['peer-1']?.tier).toBe('medium')

    // The §3 subscription: writing the store re-applies the tier in the
    // SAME pass (no tick, no reload) — low's ceiling lands on the sender.
    useSettingsStore.getState().setSettings({ callQuality: 'low' })
    expect(snapshot().quality['peer-1']).toMatchObject({ tier: 'low', pref: 'low' })
    expect(rtc.parameterCalls.at(-1)?.encodings[0]?.maxBitrate).toBe(
      CALL_TIERS.low.maxVideoBitrate,
    )

    // BAD evidence: the ladder still steps internally, but the applied tier
    // is PINNED — the ladder is suspended, the ceiling never leaves low.
    rtc.stats = BAD_REPORT
    await tick(4)
    expect(snapshot().quality['peer-1']).toMatchObject({ tier: 'low', pref: 'low' })
    expect(rtc.parameterCalls.at(-1)?.encodings[0]?.maxBitrate).toBe(
      CALL_TIERS.low.maxVideoBitrate,
    )
    // GOOD evidence: equally pinned — no silent rise back to the ladder.
    rtc.stats = GOOD_REPORT
    await tick(6)
    expect(snapshot().quality['peer-1']).toMatchObject({ tier: 'low', pref: 'low' })
  })

  it("'audio-only' pins the floor: the video track is disabled and the snapshot's tri-state camera reads off", async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const rtc = makeFakeRtcConnection({ stats: GOOD_REPORT })
    await establishActiveCall(room, 'peer-1', 'av', rtc)
    expect(snapshot().cameraEnabled).toBe(true)

    useSettingsStore.getState().setSettings({ callQuality: 'audio-only' })
    // The zero-bandwidth disable happened in the same pass; the track
    // exists, so the tri-state cameraEnabled is honestly false (not null).
    expect(snapshot().quality['peer-1']).toMatchObject({ tier: 'audio-only', pref: 'audio-only' })
    expect(liveVideoTrack('peer-1').enabled).toBe(false)
    expect(snapshot().cameraEnabled).toBe(false)
    // Audio never drops (R9).
    const audio = (snapshot().media['peer-1']?.local as unknown as FakeStream).getAudioTracks()[0]
    expect(audio?.enabled).toBe(true)
  })

  it("'auto' hands control back to the ladder, which then adapts on evidence", async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const rtc = makeFakeRtcConnection({ stats: GOOD_REPORT })
    await establishActiveCall(room, 'peer-1', 'av', rtc)
    useSettingsStore.getState().setSettings({ callQuality: 'audio-only' })
    expect(liveVideoTrack('peer-1').enabled).toBe(false)

    // Back to auto: the pinned floor lifts at once (the ladder sits at
    // medium under good evidence, so video re-enables at medium's ceiling).
    useSettingsStore.getState().setSettings({ callQuality: 'auto' })
    expect(snapshot().quality['peer-1']).toMatchObject({ tier: 'medium', pref: 'auto' })
    expect(liveVideoTrack('peer-1').enabled).toBe(true)
    expect(rtc.parameterCalls.at(-1)?.encodings[0]?.maxBitrate).toBe(
      CALL_TIERS.medium.maxVideoBitrate,
    )

    // And auto ADAPTS: sustained bad evidence walks the tier down again.
    rtc.stats = BAD_REPORT
    await tick(2)
    expect(snapshot().quality['peer-1']?.tier).toBe('low')
    await tick(2)
    expect(snapshot().quality['peer-1']).toMatchObject({ tier: 'audio-only', parked: true })
  })

  it("the engine seam accepts the same pins (and 'auto') directly, unrelated settings writes are inert", async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const rtc = makeFakeRtcConnection({ stats: GOOD_REPORT })
    await establishActiveCall(room, 'peer-1', 'av', rtc)
    manager.setQualityPref('high')
    expect(snapshot().quality['peer-1']).toMatchObject({ tier: 'high', pref: 'high' })
    expect(rtc.parameterCalls.at(-1)?.encodings[0]?.maxBitrate).toBe(
      CALL_TIERS.high.maxVideoBitrate,
    )
    // (medium's application at active + high's pin: exactly two so far.)
    expect(rtc.parameterCalls).toHaveLength(2)
    // An unrelated settings write never re-applies (reference comparison in
    // the subscription) — the tier stays exactly where the pref put it.
    useSettingsStore.getState().setSettings({ theme: 'dark' })
    expect(rtc.parameterCalls).toHaveLength(2)
    manager.setQualityPref('auto')
    expect(snapshot().quality['peer-1']?.pref).toBe('auto')
  })
})

// ---------------------------------------------------------------------------
// Screen share vs the ladder (issue #395, task 4) — the policy half of the
// ceiling. With a live call AND an active share (started through the engine
// seam), a tier drop to the audio-only floor disables the CAMERA track (the
// ladder's first drop, as ever) while the SCREEN track stays enabled — the
// share is never ladder-blanked — and the applied-tier machinery (the
// `callAppliedTiers` pass, from ladder steps as well as from a manual pin)
// never sends a second `setParameters` at the screen sender: its ceiling was
// applied ONCE at attach (`CALL_SCREEN_MAX_BITRATE`, tier-independent) and
// stays untouched through drops, pins and recoveries. Tiers are driven the
// way every test above drives them: canned bad/good reports on the fake RTC
// leg, and the Settings-store pin.
// ---------------------------------------------------------------------------

/** A screen-share fake track that records its `ended` listeners (the callEngine mold). */
interface FakeScreenTrack extends FakeTrack {
  endedListeners: (() => void)[]
  addEventListener: (type: string, listener: () => void) => void
  removeEventListener: (type: string, listener: () => void) => void
  fireEnded: () => void
}

/** A screen-share fake stream: one video track with a listener surface. */
type FakeScreenStream = FakeStream & { videoTrack: FakeScreenTrack }

function makeFakeScreenStream(): FakeScreenStream {
  const track = makeFakeTrack('video') as FakeScreenTrack
  track.endedListeners = []
  track.addEventListener = (type, listener) => {
    if (type === 'ended') track.endedListeners.push(listener)
  }
  track.removeEventListener = (_type, listener) => {
    const index = track.endedListeners.indexOf(listener)
    if (index !== -1) track.endedListeners.splice(index, 1)
  }
  track.fireEnded = () => {
    for (const listener of [...track.endedListeners]) listener()
  }
  return {
    tracks: [track],
    getTracks: () => [track],
    getAudioTracks: () => [],
    getVideoTracks: () => [track],
    videoTrack: track,
  }
}

/** Installs the screen-capture seam (tests pin the returned stream per call). */
function installScreenFactory(): ReturnType<typeof vi.fn> {
  const factory = vi.fn(async () => makeFakeScreenStream() as unknown as MediaStream)
  manager.setCallScreenStreamFactory(factory as unknown as manager.CallScreenStreamFactory)
  return factory
}

/** Params recorded by the fake senders' `setParameters` (the applied ceilings). */
type FakeParameters = { encodings: { maxBitrate?: number }[] }

describe('screen share vs the ladder (issue #395, task 4)', () => {
  /**
   * A live av call on a peer connection exposing BOTH senders (camera first,
   * the real attach order) plus an ACTIVE screen share. The camera sender is
   * the ladder's (`resolveCallVideoSender` picks the first kind-'video'
   * sender); the screen sender is found by track identity and carries the
   * attach-time ceiling — asserted here before every scenario starts.
   */
  async function establishSharingCall(): Promise<{
    rtc: FakeRtcConnection
    screenStream: FakeScreenStream
    cameraCeilingCalls: FakeParameters[]
    screenCeilingCalls: FakeParameters[]
  }> {
    const screenStream = makeFakeScreenStream()
    const cameraCeilingCalls: FakeParameters[] = []
    const screenCeilingCalls: FakeParameters[] = []
    const recordingSender = (
      track: { kind: string } | null,
      calls: FakeParameters[],
    ): FakeRtcSender => ({
      track,
      getParameters: () => ({ encodings: [{}], degradationPreference: undefined }),
      setParameters: async (parameters) => {
        calls.push(parameters)
      },
    })
    const rtc = makeFakeRtcConnection({
      senders: [
        recordingSender({ kind: 'video' }, cameraCeilingCalls),
        recordingSender(screenStream.videoTrack, screenCeilingCalls),
      ],
    })
    const { room } = await joinRoom()
    await introducePeer(room)
    await establishActiveCall(room, 'peer-1', 'av', rtc)
    // Before the share: only the camera sender was ever touched, at the
    // starting tier's ceiling.
    expect(cameraCeilingCalls).toHaveLength(1)
    expect(cameraCeilingCalls[0]?.encodings[0]?.maxBitrate).toBe(CALL_TIERS.medium.maxVideoBitrate)
    expect(screenCeilingCalls).toHaveLength(0)
    // The share starts through the engine seam, pinned to the known stream.
    const screenFactory = installScreenFactory()
    screenFactory.mockImplementationOnce(async () => screenStream as unknown as MediaStream)
    expect(await manager.startScreenShare('peer-1')).toBe(true)
    // The attach-time ceiling: ONCE, the screen's own fixed value.
    expect(screenCeilingCalls).toHaveLength(1)
    expect(screenCeilingCalls[0]?.encodings[0]?.maxBitrate).toBe(CALL_SCREEN_MAX_BITRATE)
    expect(screenStream.videoTrack.enabled).toBe(true)
    return { rtc, screenStream, cameraCeilingCalls, screenCeilingCalls }
  }

  it('the floor drops the CAMERA track and never the screen; the rise re-enables the camera; the ceiling stays attach-once', async () => {
    const { rtc, screenStream, cameraCeilingCalls, screenCeilingCalls } =
      await establishSharingCall()

    // DOWN: two bad samples per step (the exit-criteria walk) — medium → low
    // → audio-only.
    rtc.stats = BAD_REPORT
    await tick(2)
    expect(snapshot().quality['peer-1']?.tier).toBe('low')
    await tick(2)
    expect(snapshot().quality['peer-1']).toMatchObject({ tier: 'audio-only', parked: true })
    // The camera is the ladder's first drop; the screen is NOT blanked.
    expect(liveVideoTrack('peer-1').enabled).toBe(false)
    expect(screenStream.videoTrack.enabled).toBe(true)
    // The ladder's ceiling work landed on the CAMERA sender (low's, from the
    // drop; the floor applies no parameters); the screen sender still carries
    // exactly its one attach-time application.
    expect(cameraCeilingCalls.at(-1)?.encodings[0]?.maxBitrate).toBe(CALL_TIERS.low.maxVideoBitrate)
    expect(screenCeilingCalls).toHaveLength(1)
    expect(screenCeilingCalls[0]?.encodings[0]?.maxBitrate).toBe(CALL_SCREEN_MAX_BITRATE)

    // UP: 10 s of clean evidence — the camera comes back at low's ceiling;
    // the screen track stays enabled and its sender stays untouched.
    rtc.stats = GOOD_REPORT
    await tick(6)
    expect(snapshot().quality['peer-1']?.tier).toBe('low')
    expect(liveVideoTrack('peer-1').enabled).toBe(true)
    expect(screenStream.videoTrack.enabled).toBe(true)
    expect(cameraCeilingCalls.at(-1)?.encodings[0]?.maxBitrate).toBe(CALL_TIERS.low.maxVideoBitrate)
    expect(screenCeilingCalls).toHaveLength(1)
  })

  it("the manual pin's applied-tier pass leaves the screen sender's parameters untouched (no second setParameters)", async () => {
    const { screenStream, cameraCeilingCalls, screenCeilingCalls } = await establishSharingCall()

    // Pin the floor (the §3 subscription → the callAppliedTiers pass): the
    // camera drops, the screen keeps playing.
    useSettingsStore.getState().setSettings({ callQuality: 'audio-only' })
    expect(snapshot().quality['peer-1']).toMatchObject({ tier: 'audio-only', pref: 'audio-only' })
    expect(liveVideoTrack('peer-1').enabled).toBe(false)
    expect(screenStream.videoTrack.enabled).toBe(true)
    expect(screenCeilingCalls).toHaveLength(1)

    // 'auto' hands control back to the ladder (medium under good evidence):
    // the camera re-enables at medium's ceiling — and the screen sender has
    // still seen exactly one setParameters, the attach-time ceiling.
    useSettingsStore.getState().setSettings({ callQuality: 'auto' })
    expect(snapshot().quality['peer-1']).toMatchObject({ tier: 'medium', pref: 'auto' })
    expect(liveVideoTrack('peer-1').enabled).toBe(true)
    expect(cameraCeilingCalls.at(-1)?.encodings[0]?.maxBitrate).toBe(CALL_TIERS.medium.maxVideoBitrate)
    expect(screenCeilingCalls).toHaveLength(1)
    expect(screenCeilingCalls[0]?.encodings[0]?.maxBitrate).toBe(CALL_SCREEN_MAX_BITRATE)
  })
})

// ---------------------------------------------------------------------------
// The settings validation table + persistence round-trip (node env — the
// DOM picker itself is pinned in settingsModal.test.tsx)
// ---------------------------------------------------------------------------

/** In-memory localStorage stub (node env has none; the persist middleware
 * guards on `typeof localStorage === 'undefined'`, so the stub receives
 * every write). */
function installMemoryLocalStorage(): Map<string, string> {
  const backing = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => {
      backing.set(key, value)
    },
    removeItem: (key: string) => {
      backing.delete(key)
    },
  })
  return backing
}

describe('callQuality in gritos:settings (issue #320, task 5)', () => {
  it('validation table: every valid pref survives verbatim, garbage falls back to auto', () => {
    for (const pref of ['auto', 'audio-only', 'low', 'medium', 'high'] as const) {
      expect(normalizeSettings({ callQuality: pref }, DEFAULT_SETTINGS).callQuality).toBe(pref)
    }
    // Unknown values are never promoted to a guessed neighbor: 'auto'.
    expect(normalizeSettings({ callQuality: 'ultra' }, DEFAULT_SETTINGS).callQuality).toBe('auto')
    expect(normalizeSettings({ callQuality: 42 }, DEFAULT_SETTINGS).callQuality).toBe('auto')
    expect(normalizeSettings({ callQuality: null }, DEFAULT_SETTINGS).callQuality).toBe('auto')
    expect(normalizeSettings({ callQuality: 'LOW' }, DEFAULT_SETTINGS).callQuality).toBe('auto')
    expect(normalizeSettings({}, DEFAULT_SETTINGS).callQuality).toBe('auto')
  })

  it('persistence round-trip: write low, read the raw record, rehydrate → low, and no sixth gritos:* key', () => {
    const backing = installMemoryLocalStorage()
    useSettingsStore.getState().setSettings({ callQuality: 'low' })

    // Exactly one gritos:* record appeared — the preference rides INSIDE
    // `gritos:settings` (spec §8.2: no sixth key).
    const gritosKeys = [...backing.keys()].filter((key) => key.startsWith('gritos:'))
    expect(gritosKeys).toEqual([SETTINGS_STORAGE_KEY])

    const raw = JSON.parse(backing.get(SETTINGS_STORAGE_KEY) as string) as Record<string, unknown>
    expect(raw.callQuality).toBe('low')
    // And the rehydration pass (normalizeSettings) accepts it verbatim —
    // a reload restores the pinned preference.
    expect(normalizeSettings(raw, DEFAULT_SETTINGS).callQuality).toBe('low')
  })

  it("the boot read + subscription wiring re-applies on every picker change (and the reset re-defaults both sides)", async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const rtc = makeFakeRtcConnection({ stats: GOOD_REPORT })
    await establishActiveCall(room, 'peer-1', 'av', rtc)

    // Two consecutive picker writes mid-call: each re-applies instantly.
    useSettingsStore.getState().setSettings({ callQuality: 'high' })
    expect(snapshot().quality['peer-1']?.tier).toBe('high')
    useSettingsStore.getState().setSettings({ callQuality: 'medium' })
    expect(snapshot().quality['peer-1']?.tier).toBe('medium')
    expect(rtc.parameterCalls.at(-1)?.encodings[0]?.maxBitrate).toBe(
      CALL_TIERS.medium.maxVideoBitrate,
    )

    // The test reset returns the whole policy to pristine: engine pref AND
    // the settings record back to 'auto' (they can never drift apart).
    manager.resetManagerForTests()
    expect(useSettingsStore.getState().settings.callQuality).toBe('auto')
  })
})
