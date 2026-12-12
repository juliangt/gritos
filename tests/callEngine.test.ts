import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as manager from '../src/lib/p2p/roomManager'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { useAppStore } from '../src/stores/useAppStore'
import {
  CALL_INVITE_RATE_CAP,
  CALL_Q_RATE_CAP,
  CALL_SCREEN_MAX_BITRATE,
  CALL_TIERS,
  DECLINE_COOLDOWN_MS,
  RATE_WINDOW_MS,
  RING_TIMEOUT_MS,
} from '../src/lib/p2p/call'
import {
  installFakeTrystero,
  makeFakeRemotePeer,
  makeFakeRtcConnection,
  fakePeerJoins,
  type FakeRtcConnection,
  type FakeRtcSender,
  type FakeStreamAddRecord,
  type FakeTrysteroRoom,
} from './fakeTrystero'

/**
 * Issue #320 task 2 (spec §12.8) — the room-swarm call engine, driven over
 * the fakeTrystero layer + a fake media factory (the roomManager.test.ts
 * setup mold, node env, fake timers). The PEER side is simulated by the
 * fake's inbound drivers — `room.receive('call-*', payload, peerId)` and
 * `room.peerStream(...)` — with canned responses, exactly how the existing
 * dm/board tests simulate counterparties. Covers: the targeted wire sends
 * and their gates (mute → parse → cap → state machine), the media lifecycle
 * (addStream only AFTER an accept, R6; metadata-matched remote leg, R7), the
 * ~2 s stats loop walking the ladder from canned getStats reports, the
 * call-q ceiling, every ending (decline/timeout/busy/cancel/hangup/leave)
 * and the three sweep passes with zero live tracks left.
 */

// ---------------------------------------------------------------------------
// Fake media layer (structural — the engine touches only the pinned surface)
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

/** Every stream the fake factory produced (teardown assertions walk them). */
const producedStreams: FakeStream[] = []
let failMedia = false

function installMediaFactory(): void {
  producedStreams.length = 0
  failMedia = false
  const factory = vi.fn(async (constraints: { audio: boolean; video: boolean }) => {
    if (failMedia) throw new Error('fake capture denied')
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
// Stats-report fixtures (the call.test.ts mold)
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
  // The keys handler lands peerKeyFps through an async computeFingerprint
  // tail (real Web Crypto, resolved off the fake-timer clock): flushing
  // microtasks is not enough — under load the digest can still be pending,
  // and keys-derived reads like the mute gate would silently miss the peer.
  // The observable landing signal is the store's peer row, which carries
  // the fingerprint in the same `.then()` that fills peerKeyFps.
  await vi.waitFor(
    () =>
      expect(
        Object.values(useAppStore.getState().rooms)
          .flatMap((roomState) => roomState.peers)
          .find((stored) => stored.id === peer.id)?.fingerprint,
      ).toBe(peer.fingerprint),
    { timeout: 5_000 },
  )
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
): Promise<{ callId: string; rtc: FakeRtcConnection; localStream: FakeStream }> {
  room.setPeerConnection(peerId, rtc)
  const outcome = await manager.placeCall(peerId, media)
  expect(outcome).toEqual({ ok: true })
  const invite = lastSend(room, 'call-invite')
  const callId = (invite.data as { callId: string }).callId
  room.receive('call-accept', { callId, media }, peerId)
  const remote = makeFakeStream(media === 'av' ? ['audio', 'video'] : ['audio'])
  room.peerStream(remote, peerId, { callId, kind: 'call' })
  const local = snapshot().media[peerId]?.local
  if (local === undefined) throw new Error('no local media after accept')
  return { callId, rtc, localStream: local as unknown as FakeStream }
}

async function tick(times = 1): Promise<void> {
  for (let i = 0; i < times; i++) {
    await vi.advanceTimersByTimeAsync(manager.CALL_STATS_INTERVAL_MS)
  }
}

// ---------------------------------------------------------------------------
// Wire surface and caps
// ---------------------------------------------------------------------------

describe('call actions and caps (issue #320, pinned values)', () => {
  it('registers the six call-* actions directed behind the stats shim', async () => {
    const { room } = await joinRoom()
    for (const name of ['call-invite', 'call-accept', 'call-decline', 'call-cancel', 'call-hangup', 'call-q']) {
      expect(room.action(name).messageHandler).not.toBeNull()
    }
  })

  it('pins the receive caps and the loop cadence', () => {
    expect(CALL_INVITE_RATE_CAP).toBe(4)
    expect(CALL_Q_RATE_CAP).toBe(30)
    expect(RATE_WINDOW_MS).toBe(60_000)
    expect(RING_TIMEOUT_MS).toBe(30_000)
    expect(DECLINE_COOLDOWN_MS).toBe(60_000)
    expect(manager.CALL_STATS_INTERVAL_MS).toBe(2_000)
  })
})

// ---------------------------------------------------------------------------
// placeCall — guards, capture, the invite, the ring timeout
// ---------------------------------------------------------------------------

describe('placeCall (issue #320, task 2)', () => {
  it('captures media NOW (R8) and sends the invite targeted with the ask', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const outcome = await manager.placeCall('peer-1', 'av')
    expect(outcome).toEqual({ ok: true })
    expect(producedStreams).toHaveLength(1)
    expect(producedStreams[0]?.getVideoTracks()).toHaveLength(1)
    const invite = lastSend(room, 'call-invite')
    expect(invite.data).toMatchObject({ media: 'av' })
    expect((invite.data as { callId: string }).callId).toMatch(/^[0-9a-f-]{36}$/)
    expect(invite.options).toEqual({ target: 'peer-1' })
    expect(snapshot().livePeerId).toBe('peer-1')
    expect(snapshot().sessions['peer-1']?.phase).toBe('ringing-out')
  })

  it('asks audio-only media without a camera track', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    await manager.placeCall('peer-1', 'audio')
    expect(producedStreams[0]?.getVideoTracks()).toHaveLength(0)
    expect(lastSend(room, 'call-invite').data).toMatchObject({ media: 'audio' })
  })

  it('refuses with in-call while any live session exists (the ONE-call rule)', async () => {
    const { room } = await joinRoom()
    const peer1 = await introducePeer(room, 'peer-1')
    const peer2 = await introducePeer(room, 'peer-2')
    await manager.placeCall('peer-1', 'audio')
    // Same peer and any other peer both refuse while the ring is live.
    await expect(manager.placeCall('peer-1', 'audio')).resolves.toEqual({
      ok: false,
      reason: 'in-call',
    })
    await expect(manager.placeCall(peer2.id, 'audio')).resolves.toEqual({
      ok: false,
      reason: 'in-call',
    })
    expect(room.action('call-invite').sends).toHaveLength(1)
    void peer1
  })

  it('refuses with no-peer when the peer shares no connection', async () => {
    await joinRoom()
    await expect(manager.placeCall('unknown-peer', 'audio')).resolves.toEqual({
      ok: false,
      reason: 'no-peer',
    })
  })

  it('refuses with media-unavailable on a rejected capture (nothing sent, no session)', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    failMedia = true
    await expect(manager.placeCall('peer-1', 'av')).resolves.toEqual({
      ok: false,
      reason: 'media-unavailable',
    })
    expect(room.action('call-invite').sends).toHaveLength(0)
    expect(snapshot().sessions['peer-1']).toBeUndefined()
    expect(snapshot().livePeerId).toBeNull()
  })

  it('fires the 30 s ring timeout: call-cancel on the wire, honest timeout hint, ended row', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const { callId } = await establishActiveCallSetup(room)
    // Still ringing one millisecond before the deadline.
    await vi.advanceTimersByTimeAsync(RING_TIMEOUT_MS - 1)
    expect(snapshot().sessions['peer-1']?.phase).toBe('ringing-out')
    expect(room.action('call-cancel').sends).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(lastSend(room, 'call-cancel')).toMatchObject({
      data: { callId },
      options: { target: 'peer-1' },
    })
    const session = snapshot().sessions['peer-1']
    expect(session?.phase).toBe('ended')
    expect(session?.endReason).toBe('timeout')
    expect(snapshot().hints['peer-1']).toBe('timeout')
    expect(snapshot().livePeerId).toBeNull()
  })

  /** Places the call without the accept handshake (ring-out only). */
  async function establishActiveCallSetup(room: FakeTrysteroRoom): Promise<{ callId: string }> {
    const outcome = await manager.placeCall('peer-1', 'av')
    expect(outcome).toEqual({ ok: true })
    const invite = lastSend(room, 'call-invite')
    return { callId: (invite.data as { callId: string }).callId }
  }
})

// ---------------------------------------------------------------------------
// Accept and the media lifecycle
// ---------------------------------------------------------------------------

describe('accept and media lifecycle (issue #320, task 2)', () => {
  it('attaches the local stream only AFTER the accept, targeted with the call metadata (R6)', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const rtc = makeFakeRtcConnection()
    room.setPeerConnection('peer-1', rtc)
    await manager.placeCall('peer-1', 'av')
    const invite = lastSend(room, 'call-invite')
    const callId = (invite.data as { callId: string }).callId
    // Before the accept: no media negotiation ever started.
    expect(room.streamAdds).toHaveLength(0)
    room.receive('call-accept', { callId, media: 'av' }, 'peer-1')
    expect(room.streamAdds).toHaveLength(1)
    expect(room.streamAdds[0]?.options).toEqual({
      target: 'peer-1',
      metadata: { callId, kind: 'call' },
    })
    expect(room.streamAdds[0]?.stream).toBe(producedStreams[0])
    expect(snapshot().sessions['peer-1']?.phase).toBe('connecting')
    // The remote leg goes active on both directions' attachment.
    room.peerStream(makeFakeStream(['audio', 'video']), 'peer-1', { callId, kind: 'call' })
    expect(snapshot().sessions['peer-1']?.phase).toBe('active')
    expect(snapshot().sessions['peer-1']?.grantedMedia).toBe('av')
  })

  it('downgrades the granted echo when the capture carries no camera track', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    await manager.placeCall('peer-1', 'av')
    const invite = lastSend(room, 'call-invite')
    const callId = (invite.data as { callId: string }).callId
    // The callee granted audio only (its own capture had no camera).
    room.receive('call-accept', { callId, media: 'audio' }, 'peer-1')
    const session = snapshot().sessions['peer-1']
    expect(session?.phase).toBe('connecting')
    expect(session?.grantedMedia).toBe('audio')
    // The ladder opened at the audio-only tier for a granted-audio call.
    room.peerStream(makeFakeStream(['audio']), 'peer-1', { callId, kind: 'call' })
    expect(snapshot().quality['peer-1']?.tier).toBe('audio-only')
    expect(snapshot().quality['peer-1']?.parked).toBe(false)
  })

  it('acceptCall (callee side) captures at the tap, echoes the grant and attaches', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    room.receive('call-invite', { callId: 'call-a', media: 'av' }, 'peer-1')
    expect(snapshot().sessions['peer-1']?.phase).toBe('ringing-in')
    expect(snapshot().livePeerId).toBe('peer-1')
    const accepted = await manager.acceptCall('peer-1')
    expect(accepted).toBe(true)
    expect(producedStreams).toHaveLength(1)
    const accept = lastSend(room, 'call-accept')
    expect(accept.data).toEqual({ callId: 'call-a', media: 'av' })
    expect(accept.options).toEqual({ target: 'peer-1' })
    expect(room.streamAdds).toHaveLength(1)
    expect(room.streamAdds[0]?.options).toMatchObject({ target: 'peer-1' })
    expect(snapshot().sessions['peer-1']?.phase).toBe('connecting')
    // The remote leg completes the handshake.
    room.peerStream(makeFakeStream(['audio', 'video']), 'peer-1', { callId: 'call-a', kind: 'call' })
    expect(snapshot().sessions['peer-1']?.phase).toBe('active')
  })

  it('acceptCall with a failing capture declines unsupported honestly and clears the card', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    room.receive('call-invite', { callId: 'call-a', media: 'av' }, 'peer-1')
    failMedia = true
    const accepted = await manager.acceptCall('peer-1')
    expect(accepted).toBe(false)
    expect(lastSend(room, 'call-decline')).toMatchObject({
      data: { callId: 'call-a', reason: 'unsupported' },
      options: { target: 'peer-1' },
    })
    expect(snapshot().sessions['peer-1']).toBeUndefined()
    // The refusal latches the cooldown: the peer's next invite is dropped.
    room.receive('call-invite', { callId: 'call-b', media: 'av' }, 'peer-1')
    expect(snapshot().sessions['peer-1']).toBeUndefined()
    expect(room.action('call-decline').sends).toHaveLength(1)
  })

  it('ignores a remote stream whose metadata matches no live call (R7)', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    await manager.placeCall('peer-1', 'av')
    const invite = lastSend(room, 'call-invite')
    const callId = (invite.data as { callId: string }).callId
    room.receive('call-accept', { callId, media: 'av' }, 'peer-1')
    // Wrong callId: ignored, still connecting.
    room.peerStream(makeFakeStream(['audio', 'video']), 'peer-1', { callId: 'other', kind: 'call' })
    expect(snapshot().sessions['peer-1']?.phase).toBe('connecting')
    expect(snapshot().media['peer-1']?.remote).toBeNull()
    // No metadata at all: ignored too.
    room.peerStream(makeFakeStream(['audio', 'video']), 'peer-1')
    expect(snapshot().sessions['peer-1']?.phase).toBe('connecting')
    // The matching one lands.
    room.peerStream(makeFakeStream(['audio', 'video']), 'peer-1', { callId, kind: 'call' })
    expect(snapshot().sessions['peer-1']?.phase).toBe('active')
  })

  it('drops call-accept for another callId and re-folds a duplicate invite silently', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    await manager.placeCall('peer-1', 'av')
    const invite = lastSend(room, 'call-invite')
    const callId = (invite.data as { callId: string }).callId
    room.receive('call-accept', { callId: 'stale-call', media: 'av' }, 'peer-1')
    expect(snapshot().sessions['peer-1']?.phase).toBe('ringing-out')
    // A re-delivered invite with the SAME callId while ringing: silent no-op.
    room.receive('call-invite', { callId, media: 'av' }, 'peer-1')
    expect(room.action('call-decline').sends).toHaveLength(0)
    expect(snapshot().sessions['peer-1']?.phase).toBe('ringing-out')
  })

  it('toggles the live call tracks and refuses without one', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    expect(manager.toggleCamera('peer-1')).toBe(false)
    expect(manager.toggleMicrophone('peer-1')).toBe(false)
    await establishActiveCall(room)
    expect(manager.toggleCamera('peer-1')).toBe(true)
    expect(liveVideoTrack('peer-1').enabled).toBe(false)
    expect(manager.toggleCamera('peer-1')).toBe(true)
    expect(liveVideoTrack('peer-1').enabled).toBe(true)
    expect(manager.toggleMicrophone('peer-1')).toBe(true)
    const audio = (snapshot().media['peer-1']?.local as unknown as FakeStream).getAudioTracks()[0]
    expect(audio?.enabled).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// The ~2 s stats loop and the quality ladder
// ---------------------------------------------------------------------------

describe('quality ladder (issue #320, task 2; start tier per task 5)', () => {
  it('applies the starting tier at active and keeps it under good reports', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const rtc = makeFakeRtcConnection({ stats: GOOD_REPORT })
    const { rtc: connection } = await establishActiveCall(room, 'peer-1', 'av', rtc)
    // The first application caps the video sender at the STARTING tier's
    // ceiling — issue #320 open decision 4: an av call's ladder opens at
    // 'medium' (the confirmed default starting tier), never 'high'.
    expect(connection.parameterCalls[0]?.encodings[0]?.maxBitrate).toBe(
      CALL_TIERS.medium.maxVideoBitrate,
    )
    expect(snapshot().quality['peer-1']?.tier).toBe('medium')
    expect(liveVideoTrack('peer-1').enabled).toBe(true)
    await tick(3)
    expect(connection.parameterCalls).toHaveLength(1)
    expect(snapshot().quality['peer-1']?.verdict).toBe('good')
  })

  it('walks the tier down on sustained bad reports and parks at audio-only', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const rtc = makeFakeRtcConnection()
    await establishActiveCall(room, 'peer-1', 'av', rtc)
    rtc.stats = BAD_REPORT
    await tick(2) // ≈ 4 s of bad evidence → one drop (medium → low)
    expect(rtc.parameterCalls.at(-1)?.encodings[0]?.maxBitrate).toBe(CALL_TIERS.low.maxVideoBitrate)
    await tick(2)
    // audio-only: zero bandwidth, no renegotiation — the video track stops.
    expect(liveVideoTrack('peer-1').enabled).toBe(false)
    expect(rtc.parameterCalls.at(-1)?.encodings[0]?.maxBitrate).toBe(CALL_TIERS.low.maxVideoBitrate)
    const quality = snapshot().quality['peer-1']
    expect(quality?.tier).toBe('audio-only')
    expect(quality?.parked).toBe(true)
    // The audio track was never touched (R9 — audio never drops).
    const audio = (snapshot().media['peer-1']?.local as unknown as FakeStream).getAudioTracks()[0]
    expect(audio?.enabled).toBe(true)
  })

  it('recovers one step after 10 s of clean evidence from the floor', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const rtc = makeFakeRtcConnection()
    await establishActiveCall(room, 'peer-1', 'av', rtc)
    rtc.stats = BAD_REPORT
    await tick(4) // medium → low → audio-only
    expect(snapshot().quality['peer-1']?.tier).toBe('audio-only')
    rtc.stats = GOOD_REPORT
    await tick(6) // the clean run + dwell both need ≥ 10 s
    expect(snapshot().quality['peer-1']?.tier).toBe('low')
    expect(liveVideoTrack('peer-1').enabled).toBe(true)
    expect(rtc.parameterCalls.at(-1)?.encodings[0]?.maxBitrate).toBe(CALL_TIERS.low.maxVideoBitrate)
  })

  it('sends the directed call-q nudge on sustained bad evidence', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const rtc = makeFakeRtcConnection()
    await establishActiveCall(room, 'peer-1', 'av', rtc)
    rtc.stats = BAD_REPORT
    await tick(1)
    expect(room.action('call-q').sends).toHaveLength(0) // one bad sample is not sustained
    await tick(1)
    const nudge = lastSend(room, 'call-q')
    expect(nudge.data).toMatchObject({ tier: 'audio-only' }) // one below the just-applied 'low'
    expect(nudge.options).toEqual({ target: 'peer-1' })
  })

  it('clamps the applied tier to the nudged ceiling and lifts it on a higher nudge', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const rtc = makeFakeRtcConnection({ stats: GOOD_REPORT })
    await establishActiveCall(room, 'peer-1', 'av', rtc)
    room.receive('call-q', { callId: snapshot().sessions['peer-1']?.callId, tier: 'low' }, 'peer-1')
    expect(rtc.parameterCalls.at(-1)?.encodings[0]?.maxBitrate).toBe(CALL_TIERS.low.maxVideoBitrate)
    expect(snapshot().quality['peer-1']?.tier).toBe('low')
    expect(snapshot().quality['peer-1']?.nudged).toBe(true)
    // A higher later nudge lifts the clamp (latest wins).
    room.receive(
      'call-q',
      { callId: snapshot().sessions['peer-1']?.callId, tier: 'medium' },
      'peer-1',
    )
    expect(rtc.parameterCalls.at(-1)?.encodings[0]?.maxBitrate).toBe(CALL_TIERS.medium.maxVideoBitrate)
    expect(snapshot().quality['peer-1']?.tier).toBe('medium')
  })

  it('yields no decision without a peer connection (the offline tick, R7)', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const rtc = makeFakeRtcConnection({ stats: BAD_REPORT })
    await establishActiveCall(room, 'peer-1', 'av', rtc)
    const applied = rtc.parameterCalls.length
    // The RTC leg is gone (offline); the loop keeps ticking, decides nothing.
    room.setPeerConnection('peer-1', null)
    await tick(3)
    expect(rtc.parameterCalls).toHaveLength(applied)
    expect(snapshot().quality['peer-1']?.verdict).toBeNull()
    expect(snapshot().sessions['peer-1']?.phase).toBe('active')
  })

  it('pins the manual quality preference over the ladder', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const rtc = makeFakeRtcConnection({ stats: GOOD_REPORT })
    await establishActiveCall(room, 'peer-1', 'av', rtc)
    manager.setQualityPref('low')
    expect(rtc.parameterCalls.at(-1)?.encodings[0]?.maxBitrate).toBe(CALL_TIERS.low.maxVideoBitrate)
    expect(snapshot().quality['peer-1']?.tier).toBe('low')
    expect(snapshot().quality['peer-1']?.pref).toBe('low')
    manager.setQualityPref('auto')
    expect(snapshot().quality['peer-1']?.pref).toBe('auto')
  })
})

// ---------------------------------------------------------------------------
// Receive gates: mute, validators, caps
// ---------------------------------------------------------------------------

describe('call receive gates (issue #320, task 2)', () => {
  it('drops malformed payloads whole, silently (each validator)', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    room.receive('call-invite', { callId: 'call-a', media: 'video' }, 'peer-1') // bad literal
    room.receive('call-invite', { callId: ' call-a', media: 'av' }, 'peer-1') // padded id
    room.receive('call-invite', { callId: 'a'.repeat(65), media: 'av' }, 'peer-1') // over the cap
    room.receive('call-invite', 'not-an-object', 'peer-1')
    room.receive('call-accept', { callId: 'call-a', media: 'video' }, 'peer-1')
    room.receive('call-decline', { callId: 'call-a', reason: 'whatever' }, 'peer-1')
    room.receive('call-hangup', { callId: '' }, 'peer-1')
    room.receive('call-q', { callId: 'call-a', tier: 'ultra' }, 'peer-1')
    expect(snapshot().sessions).toEqual({})
    expect(room.action('call-decline').sends).toHaveLength(0)
  })

  it('drops the 5th invite in a rolling minute (the 4/min/peer cap)', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    room.receive('call-invite', { callId: 'call-1', media: 'av' }, 'peer-1')
    expect(snapshot().sessions['peer-1']?.phase).toBe('ringing-in')
    // The card accepts → connecting; further invites meet the busy answer.
    await manager.acceptCall('peer-1')
    expect(room.action('call-decline').sends).toHaveLength(0)
    room.receive('call-invite', { callId: 'call-2', media: 'av' }, 'peer-1')
    room.receive('call-invite', { callId: 'call-3', media: 'av' }, 'peer-1')
    room.receive('call-invite', { callId: 'call-4', media: 'av' }, 'peer-1')
    expect(room.action('call-decline').sends).toHaveLength(3) // busy × 3
    expect(room.action('call-decline').sends.every((send) => send.options?.target === 'peer-1')).toBe(
      true,
    )
    // The 5th invite is over the cap: dropped before any decision.
    room.receive('call-invite', { callId: 'call-5', media: 'av' }, 'peer-1')
    expect(room.action('call-decline').sends).toHaveLength(3)
  })

  it('drops a muted peer call traffic before any parsing (issue #95 parity)', async () => {
    const { room } = await joinRoom()
    const peer = await introducePeer(room)
    useSettingsStore.getState().muteFingerprint(peer.fingerprint, 'peer')
    room.receive('call-invite', { callId: 'call-a', media: 'av' }, peer.id)
    expect(snapshot().sessions[peer.id]).toBeUndefined()
    expect(room.action('call-decline').sends).toHaveLength(0)
    expect(manager.declineCall(peer.id, 'declined')).toBe(false)
  })

  it('auto-declines busy an invite arriving during another peer\'s live call', async () => {
    const { room } = await joinRoom()
    await introducePeer(room, 'peer-1')
    await introducePeer(room, 'peer-2')
    await manager.placeCall('peer-1', 'audio')
    room.receive('call-invite', { callId: 'call-x', media: 'av' }, 'peer-2')
    expect(lastSend(room, 'call-decline')).toMatchObject({
      data: { callId: 'call-x', reason: 'busy' },
      options: { target: 'peer-2' },
    })
    expect(snapshot().sessions['peer-2']).toBeUndefined()
    expect(snapshot().livePeerId).toBe('peer-1')
  })
})

// ---------------------------------------------------------------------------
// Endings and cooldowns
// ---------------------------------------------------------------------------

describe('call endings (issue #320, task 2)', () => {
  it('ends on decline with the payload reason and latches the cooldown', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    await manager.placeCall('peer-1', 'audio')
    const invite = lastSend(room, 'call-invite')
    const callId = (invite.data as { callId: string }).callId
    room.receive('call-decline', { callId, reason: 'declined' }, 'peer-1')
    const session = snapshot().sessions['peer-1']
    expect(session?.phase).toBe('ended')
    expect(session?.endReason).toBe('declined')
    expect(snapshot().livePeerId).toBeNull()
    // The cooldown buys the peer real quiet.
    await expect(manager.placeCall('peer-1', 'audio')).resolves.toEqual({
      ok: false,
      reason: 'cooldown',
    })
    expect(room.action('call-invite').sends).toHaveLength(1)
    // ...until the 60 s latch expires.
    await vi.advanceTimersByTimeAsync(DECLINE_COOLDOWN_MS)
    await expect(manager.placeCall('peer-1', 'audio')).resolves.toEqual({ ok: true })
    expect(room.action('call-invite').sends).toHaveLength(2)
  })

  it('silently drops invites during the cooldown after MY decline-sent', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    room.receive('call-invite', { callId: 'call-1', media: 'av' }, 'peer-1')
    expect(manager.declineCall('peer-1', 'declined')).toBe(true)
    expect(lastSend(room, 'call-decline')).toMatchObject({
      data: { callId: 'call-1', reason: 'declined' },
      options: { target: 'peer-1' },
    })
    expect(snapshot().sessions['peer-1']).toBeUndefined()
    room.receive('call-invite', { callId: 'call-2', media: 'av' }, 'peer-1')
    expect(snapshot().sessions['peer-1']).toBeUndefined()
    expect(room.action('call-decline').sends).toHaveLength(1) // no new busy answer
    expect(snapshot().hints['peer-1']).toBeUndefined()
  })

  it('dismisses the ringing card at the 30 s callee expiry without a trace', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    room.receive('call-invite', { callId: 'call-1', media: 'av' }, 'peer-1')
    expect(snapshot().sessions['peer-1']?.phase).toBe('ringing-in')
    await vi.advanceTimersByTimeAsync(RING_TIMEOUT_MS)
    expect(snapshot().sessions['peer-1']).toBeUndefined()
    expect(room.action('call-decline').sends).toHaveLength(0)
  })

  it('removes the card on call-cancel leaving no session behind', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    room.receive('call-invite', { callId: 'call-1', media: 'av' }, 'peer-1')
    expect(snapshot().sessions['peer-1']?.phase).toBe('ringing-in')
    room.receive('call-cancel', { callId: 'other' }, 'peer-1') // stale: another call
    expect(snapshot().sessions['peer-1']?.phase).toBe('ringing-in')
    room.receive('call-cancel', { callId: 'call-1' }, 'peer-1')
    expect(snapshot().sessions['peer-1']).toBeUndefined()
    expect(snapshot().livePeerId).toBeNull()
  })

  it('hangs up: call-hangup targeted, removeStream, every track stopped, loop cleared', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const rtc = makeFakeRtcConnection({ stats: BAD_REPORT })
    const { callId, localStream } = await establishActiveCall(room, 'peer-1', 'av', rtc)
    const remoteStream = snapshot().media['peer-1']?.remote as unknown as FakeStream
    await tick(3)
    const ticksBefore = rtc.parameterCalls.length
    expect(manager.hangupCall('peer-1')).toBe(true)
    expect(lastSend(room, 'call-hangup')).toMatchObject({
      data: { callId },
      options: { target: 'peer-1' },
    })
    expect(room.streamRemoves).toHaveLength(1)
    expect(room.streamRemoves[0]?.stream).toBe(producedStreams[0])
    for (const track of [...localStream.tracks, ...remoteStream.tracks]) {
      expect(track.stop).toHaveBeenCalled()
    }
    const session = snapshot().sessions['peer-1']
    expect(session?.phase).toBe('ended')
    expect(session?.endReason).toBe('hung-up')
    expect(snapshot().media['peer-1']).toBeUndefined()
    expect(snapshot().livePeerId).toBeNull()
    await tick(3)
    expect(rtc.parameterCalls).toHaveLength(ticksBefore) // the loop died
  })

  it('treats a peer hangup as the idempotent terminator (even after a local end)', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    await manager.placeCall('peer-1', 'audio')
    const callId = (lastSend(room, 'call-invite').data as { callId: string }).callId
    room.receive('call-decline', { callId, reason: 'declined' }, 'peer-1')
    expect(snapshot().sessions['peer-1']?.phase).toBe('ended')
    room.receive('call-hangup', { callId }, 'peer-1')
    expect(snapshot().sessions['peer-1']?.endReason).toBe('declined') // no re-fold
    // A hangup for ANOTHER callId is ignored entirely.
    room.receive('call-hangup', { callId: 'other' }, 'peer-1')
    expect(snapshot().sessions['peer-1']?.callId).toBe(callId)
  })

  it('fails the call honestly when the peer leaves mid-call (no packets)', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const { localStream } = await establishActiveCall(room)
    const remoteStream = snapshot().media['peer-1']?.remote as unknown as FakeStream
    room.peerLeave('peer-1')
    const session = snapshot().sessions['peer-1']
    expect(session?.phase).toBe('ended')
    expect(session?.endReason).toBe('failed')
    expect(room.action('call-hangup').sends).toHaveLength(0)
    for (const track of [...localStream.tracks, ...remoteStream.tracks]) {
      expect(track.stop).toHaveBeenCalled()
    }
    expect(snapshot().media['peer-1']).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// The three sweep passes
// ---------------------------------------------------------------------------

describe('call sweeps (issue #320, task 2)', () => {
  it('teardownConnection (room leave) ends the calls bound to that connection', async () => {
    const { room, roomId } = await joinRoom()
    await introducePeer(room)
    const { localStream } = await establishActiveCall(room)
    const remoteStream = snapshot().media['peer-1']?.remote as unknown as FakeStream
    await manager.leaveRoom(roomId)
    const session = snapshot().sessions['peer-1']
    expect(session?.phase).toBe('ended')
    expect(session?.endReason).toBe('failed')
    expect(room.action('call-hangup').sends).toHaveLength(0) // sweeps send nothing
    expect(room.streamRemoves).toHaveLength(1)
    for (const track of [...localStream.tracks, ...remoteStream.tracks]) {
      expect(track.stop).toHaveBeenCalled()
    }
    expect(snapshot().media).toEqual({})
    expect(snapshot().quality).toEqual({})
  })

  it('abortAllRooms (the panic wipe) kills every call and clears the maps', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const { localStream } = await establishActiveCall(room)
    const remoteStream = snapshot().media['peer-1']?.remote as unknown as FakeStream
    manager.abortAllRooms()
    expect(snapshot().sessions).toEqual({})
    expect(snapshot().media).toEqual({})
    expect(snapshot().hints).toEqual({})
    for (const track of [...localStream.tracks, ...remoteStream.tracks]) {
      expect(track.stop).toHaveBeenCalled()
    }
    expect(manager.toggleCamera('peer-1')).toBe(false)
  })

  it('identity regeneration ends every call with zero tracks left', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    await manager.placeCall('peer-1', 'audio')
    expect(snapshot().livePeerId).toBe('peer-1')
    const localStream = producedStreams.at(-1)
    if (localStream === undefined) throw new Error('no captured stream')
    await manager.regenerateSessionIdentity()
    expect(snapshot().sessions).toEqual({})
    expect(snapshot().livePeerId).toBeNull()
    expect(room.action('call-hangup').sends).toHaveLength(0) // sweeps send nothing
    expect(room.streamRemoves).toHaveLength(1) // the local media detaches best-effort
    for (const track of localStream.tracks) expect(track.stop).toHaveBeenCalled()
    expect(snapshot().hints).toEqual({})
  })
})

// ---------------------------------------------------------------------------
// The snapshot seam
// ---------------------------------------------------------------------------

describe('call snapshot seam (issue #320, task 2)', () => {
  it('rebuilds a plain-data snapshot and notifies on every engine change', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const changes: number[] = []
    const unsubscribe = manager.onCallChange(() => changes.push(changes.length + 1))
    expect(snapshot().livePeerId).toBeNull()
    expect(snapshot().micEnabled).toBeNull()
    expect(snapshot().cameraEnabled).toBeNull()
    await manager.placeCall('peer-1', 'av')
    expect(changes.length).toBeGreaterThan(0)
    const before = changes.length
    expect(snapshot().micEnabled).toBe(true)
    expect(snapshot().cameraEnabled).toBe(true)
    manager.toggleMicrophone('peer-1')
    expect(changes.length).toBe(before + 1)
    expect(snapshot().micEnabled).toBe(false)
    unsubscribe()
    manager.toggleMicrophone('peer-1')
    expect(changes.length).toBe(before + 1)
  })

  it('keeps exactly one ended row per peer, replaced by the next invite', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    await manager.placeCall('peer-1', 'audio')
    const callId = (lastSend(room, 'call-invite').data as { callId: string }).callId
    room.receive('call-decline', { callId, reason: 'declined' }, 'peer-1')
    expect(Object.keys(snapshot().sessions)).toEqual(['peer-1'])
    await vi.advanceTimersByTimeAsync(DECLINE_COOLDOWN_MS)
    await manager.placeCall('peer-1', 'audio')
    const secondCallId = (room.action('call-invite').sends[1]?.data as { callId: string }).callId
    expect(snapshot().sessions['peer-1']?.callId).toBe(secondCallId)
    expect(snapshot().hints['peer-1']).toBeUndefined() // the stale hint died with the new invite
    void callId
  })
})

// ---------------------------------------------------------------------------
// The camera upgrade (issue #320, task 4's ONE engine touch): an audio-only
// call's flip-ON captures a video track mid-call, joins the live local
// stream and re-attaches it with the SAME call metadata; every failure
// rolls back with the engine state untouched.
// ---------------------------------------------------------------------------

/** A fake stream that also supports the addTrack/removeTrack list edits. */
function makeFakeEditableStream(kinds: ('audio' | 'video')[]): FakeStream & {
  addTrack: (track: FakeTrack) => void
  removeTrack: (track: FakeTrack) => void
} {
  const stream = makeFakeStream(kinds) as FakeStream & {
    addTrack: (track: FakeTrack) => void
    removeTrack: (track: FakeTrack) => void
  }
  stream.addTrack = (track) => {
    stream.tracks.push(track)
  }
  stream.removeTrack = (track) => {
    const index = stream.tracks.indexOf(track)
    if (index !== -1) stream.tracks.splice(index, 1)
  }
  return stream
}

describe('toggleCamera mid-call upgrade (issue #320, task 4)', () => {
  /** Installs an editable-stream factory (the upgrade mutates the track list). */
  function installEditableMediaFactory(): ReturnType<typeof vi.fn> {
    const factory = vi.fn(async (constraints: { audio: boolean; video: boolean }) => {
      if (failMedia) throw new Error('fake capture denied')
      const kinds: ('audio' | 'video')[] = []
      if (constraints.audio) kinds.push('audio')
      if (constraints.video) kinds.push('video')
      const stream = makeFakeEditableStream(kinds)
      producedStreams.push(stream)
      return stream
    })
    manager.setCallMediaStreamFactory(factory as unknown as manager.CallMediaStreamFactory)
    return factory
  }

  it('upgrade captures a video track, joins the local stream and re-attaches it with the same callId', async () => {
    const editableFactory = installEditableMediaFactory()
    const { room } = await joinRoom()
    await introducePeer(room)
    // An audio-only call: no camera track was captured, so the snapshot's
    // cameraEnabled is honestly null and the toggle means UPGRADE.
    await establishActiveCall(room, 'peer-1', 'audio')
    const editableLocal = snapshot().media['peer-1']?.local as unknown as ReturnType<
      typeof makeFakeEditableStream
    >
    expect(editableLocal.getVideoTracks()).toHaveLength(0)
    expect(snapshot().cameraEnabled).toBeNull()

    // The upgrade factory call captures video-only media.
    failMedia = false
    const addsBefore = room.streamAdds.length
    expect(await manager.toggleCamera('peer-1')).toBe(true)

    // The factory got the audio:false / video:true ask.
    expect(editableFactory).toHaveBeenLastCalledWith({ audio: false, video: true })
    // The live local stream now carries the camera track, enabled.
    const videoTrack = editableLocal.getVideoTracks()[0]
    expect(videoTrack).toBeDefined()
    expect(videoTrack?.enabled).toBe(true)
    // The stream re-attached targeted with the SAME call metadata.
    expect(room.streamAdds.length).toBe(addsBefore + 1)
    const lastAdd = room.streamAdds.at(-1)
    expect(lastAdd?.options?.target).toBe('peer-1')
    expect(lastAdd?.options?.metadata).toEqual({
      callId: snapshot().sessions['peer-1']?.callId,
      kind: 'call',
    })
    // The snapshot's tri-state camera reads honestly ON now.
    expect(snapshot().cameraEnabled).toBe(true)
  })

  it('factory failure rolls the upgrade back: no track, no stream add, false', async () => {
    const editableFactory = installEditableMediaFactory()
    const { room } = await joinRoom()
    await introducePeer(room)
    await establishActiveCall(room, 'peer-1', 'audio')
    const local = snapshot().media['peer-1']?.local as unknown as ReturnType<
      typeof makeFakeEditableStream
    >
    const addsBefore = room.streamAdds.length
    failMedia = true
    expect(await manager.toggleCamera('peer-1')).toBe(false)
    // The upgrade still ASKED the factory for the camera (the capture was
    // denied — that is the honest failure being pinned).
    expect(editableFactory).toHaveBeenLastCalledWith({ audio: false, video: true })
    // Engine state unchanged: no camera track, no re-attach, session live.
    expect(local.getVideoTracks()).toHaveLength(0)
    expect(room.streamAdds.length).toBe(addsBefore)
    expect(snapshot().livePeerId).toBe('peer-1')
    expect(snapshot().cameraEnabled).toBeNull()
  })

  it('flip-off stays the zero-bandwidth enabled flip and the audio twin is untouched', async () => {
    const editableFactory = installEditableMediaFactory()
    const { room } = await joinRoom()
    await introducePeer(room)
    await establishActiveCall(room, 'peer-1', 'av')
    const local = snapshot().media['peer-1']?.local as unknown as ReturnType<
      typeof makeFakeEditableStream
    >
    expect(snapshot().cameraEnabled).toBe(true)
    // Flip OFF: plain enabled=false (zero bandwidth), no factory call, no re-add.
    const addsBefore = room.streamAdds.length
    const factoryCallsBefore = editableFactory.mock.calls.length
    expect(manager.toggleCamera('peer-1')).toBe(true)
    expect(local.getVideoTracks()[0]?.enabled).toBe(false)
    expect(snapshot().cameraEnabled).toBe(false)
    expect(editableFactory.mock.calls.length).toBe(factoryCallsBefore)
    expect(room.streamAdds.length).toBe(addsBefore)
    // Flip back ON with a track present: still the plain flip, not an upgrade.
    expect(manager.toggleCamera('peer-1')).toBe(true)
    expect(local.getVideoTracks()[0]?.enabled).toBe(true)
    // The audio twin never upgrades: a stream without an audio track refuses.
    for (const track of local.getAudioTracks()) local.removeTrack(track)
    expect(manager.toggleMicrophone('peer-1')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Preferred device capture (issue #400, task 1): the Settings store's
// preferredCameraId/preferredMicId reach ALL THREE capture sites (placeCall,
// acceptCall, the camera upgrade) as a `deviceId: { exact }` pin on the
// requested kinds only, and a CONSTRAINT rejection (OverconstrainedError /
// NotFoundError — the stale-device case) gets ONE plain-constraints retry
// that keeps the preference; every other error propagates untouched.
// ---------------------------------------------------------------------------

/** A capture rejection with the DOMException name the fallback keys on. */
function namedError(name: string): Error {
  const error = new Error(`fake capture rejected: ${name}`)
  error.name = name
  return error
}

/**
 * Installs a factory that records EVERY constraints object it receives and
 * plays back a scripted rejection queue (the stale-device scenarios). The
 * streams it produces are the editable fake (the upgrade path mutates the
 * local stream's track list, like installEditableMediaFactory above).
 */
function installScriptedMediaFactory(): {
  factory: ReturnType<typeof vi.fn>
  calls: manager.CallMediaConstraints[]
  failNextWith: (...errors: Error[]) => void
} {
  const calls: manager.CallMediaConstraints[] = []
  const rejections: Error[] = []
  const factory = vi.fn(async (constraints: manager.CallMediaConstraints) => {
    calls.push(constraints)
    if (rejections.length > 0) throw rejections.shift()
    const kinds: ('audio' | 'video')[] = []
    if (constraints.audio) kinds.push('audio')
    if (constraints.video) kinds.push('video')
    const stream = makeFakeEditableStream(kinds)
    producedStreams.push(stream)
    return stream
  })
  manager.setCallMediaStreamFactory(factory as unknown as manager.CallMediaStreamFactory)
  return { factory, calls, failNextWith: (...errors) => rejections.push(...errors) }
}

describe('preferred device capture (issue #400, task 1)', () => {
  it('placeCall pins the preferred camera onto video only', async () => {
    const { factory } = installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-1' })
    const { room } = await joinRoom()
    await introducePeer(room)
    expect(await manager.placeCall('peer-1', 'av')).toEqual({ ok: true })
    expect(factory).toHaveBeenCalledWith({ audio: true, video: { deviceId: { exact: 'cam-1' } } })
  })

  it('placeCall pins the preferred mic onto audio (video false untouched)', async () => {
    const { factory } = installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredMicId: 'mic-1' })
    const { room } = await joinRoom()
    await introducePeer(room)
    expect(await manager.placeCall('peer-1', 'audio')).toEqual({ ok: true })
    expect(factory).toHaveBeenCalledWith({ audio: { deviceId: { exact: 'mic-1' } }, video: false })
  })

  it('placeCall pins BOTH preferences when both are set', async () => {
    const { factory } = installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-1', preferredMicId: 'mic-1' })
    const { room } = await joinRoom()
    await introducePeer(room)
    expect(await manager.placeCall('peer-1', 'av')).toEqual({ ok: true })
    expect(factory).toHaveBeenCalledWith({
      audio: { deviceId: { exact: 'mic-1' } },
      video: { deviceId: { exact: 'cam-1' } },
    })
  })

  it('NO preferences → bare booleans, byte-identical to the pre-#400 ask (AC1 pin)', async () => {
    const { factory, calls } = installScriptedMediaFactory()
    const { room } = await joinRoom()
    await introducePeer(room)
    expect(await manager.placeCall('peer-1', 'av')).toEqual({ ok: true })
    expect(factory).toHaveBeenCalledWith({ audio: true, video: true })
    // The audio-only ask is equally bare: no {}, no extra keys, ever.
    manager.hangupCall('peer-1')
    await flushMicrotasks()
    expect(await manager.placeCall('peer-1', 'audio')).toEqual({ ok: true })
    expect(factory).toHaveBeenLastCalledWith({ audio: true, video: false })
    expect(calls.every((c) => c.audio === true || c.audio === false)).toBe(true)
  })

  it('acceptCall pins the preferences the same way at the callee capture', async () => {
    const { factory } = installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-1', preferredMicId: 'mic-1' })
    const { room } = await joinRoom()
    await introducePeer(room)
    room.receive('call-invite', { callId: 'call-a', media: 'av' }, 'peer-1')
    expect(await manager.acceptCall('peer-1')).toBe(true)
    expect(factory).toHaveBeenCalledWith({
      audio: { deviceId: { exact: 'mic-1' } },
      video: { deviceId: { exact: 'cam-1' } },
    })
  })

  it('upgradeCallCamera pins the preferred camera and keeps audio false', async () => {
    const { factory } = installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-1' })
    const { room } = await joinRoom()
    await introducePeer(room)
    await establishActiveCall(room, 'peer-1', 'audio')
    expect(await manager.toggleCamera('peer-1')).toBe(true)
    expect(factory).toHaveBeenLastCalledWith({
      audio: false,
      video: { deviceId: { exact: 'cam-1' } },
    })
  })

  it('stale camera: OverconstrainedError retries ONCE plain and proceeds; preference KEPT', async () => {
    const { calls, failNextWith } = installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-1' })
    failNextWith(namedError('OverconstrainedError'))
    const { room } = await joinRoom()
    await introducePeer(room)
    // The call proceeds — the fallback is invisible to the engine's caller.
    expect(await manager.placeCall('peer-1', 'av')).toEqual({ ok: true })
    // Exactly two attempts: pinned, then the plain constraints.
    expect(calls).toHaveLength(2)
    expect(calls[0]).toEqual({ audio: true, video: { deviceId: { exact: 'cam-1' } } })
    expect(calls[1]).toEqual({ audio: true, video: true })
    // The preference survives the fallback: the device may come back.
    expect(useSettingsStore.getState().settings.preferredCameraId).toBe('cam-1')
  })

  it('NotFoundError gets the same one-shot fallback (mic pin)', async () => {
    const { calls, failNextWith } = installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredMicId: 'mic-1' })
    failNextWith(namedError('NotFoundError'))
    const { room } = await joinRoom()
    await introducePeer(room)
    expect(await manager.placeCall('peer-1', 'audio')).toEqual({ ok: true })
    expect(calls).toHaveLength(2)
    expect(calls[0]).toEqual({ audio: { deviceId: { exact: 'mic-1' } }, video: false })
    expect(calls[1]).toEqual({ audio: true, video: false })
    expect(useSettingsStore.getState().settings.preferredMicId).toBe('mic-1')
  })

  it('a SECOND constraint rejection propagates as the honest capture failure', async () => {
    const { calls, failNextWith } = installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-1' })
    failNextWith(namedError('OverconstrainedError'), namedError('OverconstrainedError'))
    const { room } = await joinRoom()
    await introducePeer(room)
    expect(await manager.placeCall('peer-1', 'av')).toEqual({
      ok: false,
      reason: 'media-unavailable',
    })
    // The retry count is EXACTLY one — no third attempt.
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual({ audio: true, video: true })
  })

  it('the acceptCall seam rides the same fallback (OverconstrainedError)', async () => {
    const { calls, failNextWith } = installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-1' })
    failNextWith(namedError('OverconstrainedError'))
    const { room } = await joinRoom()
    await introducePeer(room)
    room.receive('call-invite', { callId: 'call-a', media: 'av' }, 'peer-1')
    expect(await manager.acceptCall('peer-1')).toBe(true)
    expect(calls).toHaveLength(2)
    expect(calls[0]).toEqual({ audio: true, video: { deviceId: { exact: 'cam-1' } } })
    expect(calls[1]).toEqual({ audio: true, video: true })
  })

  it('a NON-constraint error does NOT retry (propagates immediately)', async () => {
    const { factory, calls, failNextWith } = installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-1' })
    failNextWith(new Error('fake capture denied'))
    const { room } = await joinRoom()
    await introducePeer(room)
    expect(await manager.placeCall('peer-1', 'av')).toEqual({
      ok: false,
      reason: 'media-unavailable',
    })
    expect(factory).toHaveBeenCalledTimes(1)
    expect(calls[0]).toEqual({ audio: true, video: { deviceId: { exact: 'cam-1' } } })
  })

  it('the engine reset re-defaults the preference pair with the store', async () => {
    let scripted = installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-1', preferredMicId: 'mic-1' })
    const { room } = await joinRoom()
    await introducePeer(room)
    expect(await manager.placeCall('peer-1', 'audio')).toEqual({ ok: true })
    expect(scripted.calls[0]).toEqual({ audio: { deviceId: { exact: 'mic-1' } }, video: false })
    // The reset (the afterEach mold, driven mid-test here) re-defaults BOTH
    // sides — the engine's pair and the store record — so a fresh call asks
    // bare booleans again.
    manager.resetManagerForTests()
    expect(useSettingsStore.getState().settings.preferredCameraId).toBeNull()
    expect(useSettingsStore.getState().settings.preferredMicId).toBeNull()
    scripted = installScriptedMediaFactory()
    const { room: room2 } = await joinRoom()
    await introducePeer(room2)
    expect(await manager.placeCall('peer-1', 'audio')).toEqual({ ok: true })
    expect(scripted.calls[0]).toEqual({ audio: true, video: false })
  })
})

// ---------------------------------------------------------------------------
// Screen share (issue #395, task 1) — the SEND path. The share rides its own
// second-tagged stream on the LIVE callId (metadata `kind: 'screen'`) through
// the injectable screen-capture seam, with the camera upgrade's full-rollback
// mold; the browser's "Stop sharing" (`ended` on the captured video track)
// and the explicit stop converge on ONE internal stop path; and every
// teardown sweep stops the screen tracks (zero live tracks left).
// ---------------------------------------------------------------------------

/** A screen-share fake track that records its `ended` listeners (issue #395). */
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

/** Every screen stream the fake screen factory produced (teardown assertions walk them). */
const producedScreenStreams: FakeScreenStream[] = []
let failScreen = false

function installScreenFactory(): ReturnType<typeof vi.fn> {
  producedScreenStreams.length = 0
  failScreen = false
  const factory = vi.fn(async () => {
    if (failScreen) throw new Error('fake screen capture denied')
    const stream = makeFakeScreenStream()
    producedScreenStreams.push(stream)
    return stream
  })
  manager.setCallScreenStreamFactory(factory as unknown as manager.CallScreenStreamFactory)
  return factory
}

/** Every recorded targeted attach whose metadata carries the 'screen' kind. */
function screenStreamAdds(room: FakeTrysteroRoom): FakeStreamAddRecord[] {
  return room.streamAdds.filter(
    (add) => (add.options?.metadata as { kind?: string } | undefined)?.kind === 'screen',
  )
}

describe('screen share (issue #395, task 1)', () => {
  it('captures via the seam and attaches a second stream tagged kind "screen" on the live callId', async () => {
    const screenFactory = installScreenFactory()
    const { room } = await joinRoom()
    await introducePeer(room)
    const { callId } = await establishActiveCall(room)
    const changes: number[] = []
    const unsubscribe = manager.onCallChange(() => changes.push(changes.length + 1))
    const addsBefore = room.streamAdds.length

    expect(await manager.startScreenShare('peer-1')).toBe(true)

    // The seam got the capture; the transport got the SECOND stream, targeted
    // at the call's peer with the call metadata tagged kind 'screen'.
    expect(screenFactory).toHaveBeenCalledTimes(1)
    expect(room.streamAdds.length).toBe(addsBefore + 1)
    const add = room.streamAdds.at(-1)
    expect(add?.stream).toBe(producedScreenStreams[0])
    expect(add?.options).toEqual({ target: 'peer-1', metadata: { callId, kind: 'screen' } })
    // The snapshot surfaces the share (the srcObject ref, the flag, the
    // still-null remote screen until the receive side lands).
    expect(snapshot().media['peer-1']?.localScreen).toBe(producedScreenStreams[0])
    expect(snapshot().media['peer-1']?.screenSharing).toBe(true)
    expect(snapshot().media['peer-1']?.remoteScreen).toBeNull()
    expect(changes.length).toBeGreaterThan(0) // the UI was notified
    unsubscribe()
  })

  it('refuses before any capture when there is no live call', async () => {
    const screenFactory = installScreenFactory()
    const { room } = await joinRoom()
    await introducePeer(room)
    expect(await manager.startScreenShare('peer-1')).toBe(false)
    expect(screenFactory).not.toHaveBeenCalled()
    expect(room.streamAdds).toHaveLength(0)
    expect(snapshot().media['peer-1']).toBeUndefined()
  })

  it('refuses during the ringing phases (R6 — media negotiation starts only after an accept)', async () => {
    const screenFactory = installScreenFactory()
    const { room } = await joinRoom()
    await introducePeer(room)
    await manager.placeCall('peer-1', 'audio')
    expect(snapshot().sessions['peer-1']?.phase).toBe('ringing-out')
    expect(await manager.startScreenShare('peer-1')).toBe(false)
    expect(screenFactory).not.toHaveBeenCalled()
    expect(room.streamAdds).toHaveLength(0)
  })

  it('refuses a second start while a share is live (one screen share per call, v1)', async () => {
    const screenFactory = installScreenFactory()
    const { room } = await joinRoom()
    await introducePeer(room)
    await establishActiveCall(room)
    expect(await manager.startScreenShare('peer-1')).toBe(true)
    expect(await manager.startScreenShare('peer-1')).toBe(false)
    expect(screenFactory).toHaveBeenCalledTimes(1) // the refusal captured nothing
    expect(screenStreamAdds(room)).toHaveLength(1)
  })

  it('a denied capture rolls back honestly: false, no attach, no state, call untouched', async () => {
    const screenFactory = installScreenFactory()
    const { room } = await joinRoom()
    await introducePeer(room)
    await establishActiveCall(room)
    failScreen = true
    const addsBefore = room.streamAdds.length
    expect(await manager.startScreenShare('peer-1')).toBe(false)
    // It asked the seam and was denied — that failure is the honest false.
    expect(screenFactory).toHaveBeenCalledTimes(1)
    expect(room.streamAdds.length).toBe(addsBefore)
    expect(snapshot().media['peer-1']?.localScreen).toBeNull()
    expect(snapshot().media['peer-1']?.screenSharing).toBe(false)
    expect(snapshot().sessions['peer-1']?.phase).toBe('active')
  })

  it('an attach failure rolls back fully: tracks stopped, no state, false', async () => {
    installScreenFactory()
    // A registered auxiliary host whose SCREEN attaches throw — the room
    // adapter swallows its transport throws, so the rollback seam needs a
    // host that surfaces them (the engine's own try/catch is what is pinned).
    const adds: { stream: unknown; metadata: unknown }[] = []
    const host: manager.CallTransportHost = {
      id: 'signal-test',
      isPeerPresent: (peerId) => peerId === 'signal-peer',
      peerConnection: () => null,
      sendCallAction: () => {},
      addStream: (stream, _target, metadata) => {
        if ((metadata as { kind?: string }).kind === 'screen') {
          throw new Error('screen attach failed')
        }
        adds.push({ stream, metadata })
      },
      removeStream: () => {},
    }
    manager.registerCallTransportHost(host)
    // A live call on the auxiliary host through the exported seams (the
    // signal-swarm drive: invite → accept → the matching remote leg).
    manager.engineHandleCallInvite('signal-test', 'signal-peer', { callId: 'call-s', media: 'audio' })
    expect(await manager.acceptCall('signal-peer')).toBe(true)
    manager.engineHandleCallPeerStream(
      'signal-test',
      'signal-peer',
      makeFakeStream(['audio']) as unknown as MediaStream,
      { callId: 'call-s', kind: 'call' },
    )
    expect(snapshot().sessions['signal-peer']?.phase).toBe('active')
    expect(adds).toHaveLength(1) // only the call stream ever attached

    expect(await manager.startScreenShare('signal-peer')).toBe(false)
    // Full rollback: the captured screen tracks are stopped, no state was
    // recorded, and the call itself is untouched.
    const screenStream = producedScreenStreams[0]
    for (const track of screenStream.getTracks()) expect(track.stop).toHaveBeenCalled()
    expect(snapshot().media['signal-peer']?.localScreen).toBeNull()
    expect(snapshot().media['signal-peer']?.screenSharing).toBe(false)
    expect(snapshot().sessions['signal-peer']?.phase).toBe('active')
    expect(adds).toHaveLength(1)
  })

  it('a capture without a screen track is stopped whole and refuses (no leak)', async () => {
    const screenFactory = installScreenFactory()
    const { room } = await joinRoom()
    await introducePeer(room)
    await establishActiveCall(room)
    // An audio-only capture sneaks through the seam: the engine stops the
    // whole capture and refuses — a screen share without a screen track is
    // not one, and the engine leaks no capture it does not hand to the call.
    const audioOnly = makeFakeStream(['audio'])
    screenFactory.mockImplementationOnce(async () => audioOnly as unknown as MediaStream)
    expect(await manager.startScreenShare('peer-1')).toBe(false)
    for (const track of audioOnly.getTracks()) expect(track.stop).toHaveBeenCalled()
    expect(screenStreamAdds(room)).toHaveLength(0)
    expect(snapshot().media['peer-1']?.screenSharing).toBe(false)
  })

  it('a call ending while the capture await is in flight stops the tracks and attaches nothing', async () => {
    const screenFactory = installScreenFactory()
    const { room } = await joinRoom()
    await introducePeer(room)
    await establishActiveCall(room)
    // A deferred capture: the await stays in flight until the test releases it.
    let release: (stream: FakeScreenStream) => void = () => {}
    const pending = new Promise<FakeScreenStream>((resolve) => {
      release = resolve
    })
    screenFactory.mockImplementationOnce(() => pending as unknown as Promise<MediaStream>)
    const sharing = manager.startScreenShare('peer-1')
    // The call ends while the await is in flight (the teardown already ran).
    expect(manager.hangupCall('peer-1')).toBe(true)
    const lateStream = makeFakeScreenStream()
    release(lateStream)
    expect(await sharing).toBe(false)
    // The race check stopped every captured track; nothing attached, no state.
    for (const track of lateStream.getTracks()) expect(track.stop).toHaveBeenCalled()
    expect(screenStreamAdds(room)).toHaveLength(0)
    expect(snapshot().media['peer-1']).toBeUndefined()
    expect(snapshot().livePeerId).toBeNull()
  })

  it('the browser "Stop sharing" (track ended) converges on the same stop path', async () => {
    installScreenFactory()
    const { room } = await joinRoom()
    await introducePeer(room)
    await establishActiveCall(room)
    expect(await manager.startScreenShare('peer-1')).toBe(true)
    const screenStream = producedScreenStreams[0]
    expect(screenStream.videoTrack.endedListeners).toHaveLength(1)
    const changes: number[] = []
    const unsubscribe = manager.onCallChange(() => changes.push(changes.length + 1))
    const removesBefore = room.streamRemoves.length

    // The browser fired `ended` on the captured video track.
    screenStream.videoTrack.fireEnded()

    expect(room.streamRemoves.length).toBe(removesBefore + 1)
    expect(room.streamRemoves.at(-1)?.stream).toBe(screenStream)
    expect(screenStream.videoTrack.stop).toHaveBeenCalled()
    // The listener was removed with the stop (no double convergence).
    expect(screenStream.videoTrack.endedListeners).toHaveLength(0)
    expect(snapshot().media['peer-1']?.localScreen).toBeNull()
    expect(snapshot().media['peer-1']?.screenSharing).toBe(false)
    // The CALL itself survives the share's end.
    expect(snapshot().sessions['peer-1']?.phase).toBe('active')
    expect(changes.length).toBeGreaterThan(0)
    unsubscribe()
  })

  it('stopScreenShare detaches, stops the tracks, clears the snapshot and is idempotent', async () => {
    installScreenFactory()
    const { room } = await joinRoom()
    await introducePeer(room)
    await establishActiveCall(room)
    expect(await manager.startScreenShare('peer-1')).toBe(true)
    const screenStream = producedScreenStreams[0]
    expect(manager.stopScreenShare('peer-1')).toBe(true)
    expect(room.streamRemoves.at(-1)?.stream).toBe(screenStream)
    for (const track of screenStream.getTracks()) expect(track.stop).toHaveBeenCalled()
    expect(screenStream.videoTrack.endedListeners).toHaveLength(0)
    expect(snapshot().media['peer-1']?.localScreen).toBeNull()
    expect(snapshot().media['peer-1']?.screenSharing).toBe(false)
    expect(snapshot().sessions['peer-1']?.phase).toBe('active')
    // Idempotent: the second stop reports nothing was shared (an unknown
    // peer too), and nothing new was detached.
    expect(manager.stopScreenShare('peer-1')).toBe(false)
    expect(manager.stopScreenShare('unknown-peer')).toBe(false)
    expect(room.streamRemoves.at(-1)?.stream).toBe(screenStream)
  })

  it('hangup mid-share stops the screen tracks, removes the ended listener and detaches (no leaks)', async () => {
    installScreenFactory()
    const { room } = await joinRoom()
    await introducePeer(room)
    const { localStream } = await establishActiveCall(room)
    const remoteStream = snapshot().media['peer-1']?.remote as unknown as FakeStream
    expect(await manager.startScreenShare('peer-1')).toBe(true)
    const screenStream = producedScreenStreams[0]
    expect(manager.hangupCall('peer-1')).toBe(true)
    // Zero live tracks left: camera + remote + screen.
    for (const track of [...localStream.tracks, ...remoteStream.tracks, ...screenStream.tracks]) {
      expect(track.stop).toHaveBeenCalled()
    }
    expect(screenStream.videoTrack.endedListeners).toHaveLength(0)
    expect(room.streamRemoves.some((remove) => remove.stream === screenStream)).toBe(true)
    expect(snapshot().media['peer-1']).toBeUndefined()
    // The removed listener stays removed: firing `ended` afterwards
    // contributes nothing (no re-detach, no state resurrection).
    const removesAfterHangup = room.streamRemoves.length
    screenStream.videoTrack.fireEnded()
    expect(room.streamRemoves).toHaveLength(removesAfterHangup)
  })

  it('room leave mid-share (the connection-teardown sweep) stops the screen tracks too', async () => {
    installScreenFactory()
    const { room, roomId } = await joinRoom()
    await introducePeer(room)
    await establishActiveCall(room)
    expect(await manager.startScreenShare('peer-1')).toBe(true)
    const screenStream = producedScreenStreams[0]
    await manager.leaveRoom(roomId)
    for (const track of screenStream.tracks) expect(track.stop).toHaveBeenCalled()
    expect(screenStream.videoTrack.endedListeners).toHaveLength(0)
    expect(room.streamRemoves.some((remove) => remove.stream === screenStream)).toBe(true)
    expect(snapshot().media).toEqual({})
    expect(snapshot().sessions['peer-1']?.endReason).toBe('failed')
  })

  it('the panic wipe (abortAllRooms) stops the screen tracks in its sweep', async () => {
    installScreenFactory()
    const { room } = await joinRoom()
    await introducePeer(room)
    await establishActiveCall(room)
    expect(await manager.startScreenShare('peer-1')).toBe(true)
    const screenStream = producedScreenStreams[0]
    manager.abortAllRooms()
    for (const track of screenStream.tracks) expect(track.stop).toHaveBeenCalled()
    expect(screenStream.videoTrack.endedListeners).toHaveLength(0)
    expect(room.streamRemoves.some((remove) => remove.stream === screenStream)).toBe(true)
    expect(snapshot().media).toEqual({})
  })

  it('identity regeneration stops the screen tracks in its sweep', async () => {
    installScreenFactory()
    const { room } = await joinRoom()
    await introducePeer(room)
    await establishActiveCall(room)
    expect(await manager.startScreenShare('peer-1')).toBe(true)
    const screenStream = producedScreenStreams[0]
    await manager.regenerateSessionIdentity()
    for (const track of screenStream.tracks) expect(track.stop).toHaveBeenCalled()
    expect(screenStream.videoTrack.endedListeners).toHaveLength(0)
    expect(room.streamRemoves.some((remove) => remove.stream === screenStream)).toBe(true)
    expect(snapshot().livePeerId).toBeNull()
  })

  it('the default path rejects honestly when screen capture is unavailable', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    await establishActiveCall(room)
    // No screen factory injected, and the node environment exposes no
    // navigator.mediaDevices at all — the default seam must reject honestly:
    // false, nothing captured, nothing attached, no state.
    expect(await manager.startScreenShare('peer-1')).toBe(false)
    expect(screenStreamAdds(room)).toHaveLength(0)
    expect(snapshot().media['peer-1']?.localScreen).toBeNull()
    expect(snapshot().media['peer-1']?.screenSharing).toBe(false)
    expect(snapshot().sessions['peer-1']?.phase).toBe('active')
  })
})

// ---------------------------------------------------------------------------
// Screen share ladder policy (issue #395, task 4) — the SEND ceiling: right
// after the attach SUCCEEDS, the engine resolves the screen track's OWN
// sender (scanning `getSenders()` by track identity — never the
// `resolveCallVideoSender` camera path) and sets `encodings[0].maxBitrate`
// to `CALL_SCREEN_MAX_BITRATE`, ONCE at attach. Tier-independent by design,
// and every failed step (no sender, throwing setParameters) is omitted
// honestly — the share is already live either way. The ladder-side half
// (never blanked, ceiling never re-touched) is pinned in callAdaptive.test.ts.
// ---------------------------------------------------------------------------

/** Params recorded by the fake senders' `setParameters` (the applied ceilings). */
type FakeParameters = { encodings: { maxBitrate?: number }[]; degradationPreference?: string }

describe('screen share ladder policy (issue #395, task 4)', () => {
  /**
   * A live call on a registered auxiliary host (the engine-seam drive — the
   * task-1 rollback-test mold): invite → accept → the matching remote leg.
   */
  async function establishAuxiliaryCall(
    host: manager.CallTransportHost,
    media: 'audio' | 'av' = 'audio',
  ): Promise<void> {
    manager.registerCallTransportHost(host)
    manager.engineHandleCallInvite(host.id, 'signal-peer', { callId: 'call-c', media })
    expect(await manager.acceptCall('signal-peer')).toBe(true)
    manager.engineHandleCallPeerStream(
      host.id,
      'signal-peer',
      makeFakeStream(media === 'av' ? ['audio', 'video'] : ['audio']) as unknown as MediaStream,
      { callId: 'call-c', kind: 'call' },
    )
    expect(snapshot().sessions['signal-peer']?.phase).toBe('active')
  }

  /** A structural sender whose ceiling applications are recorded. */
  function recordingSender(track: FakeRtcSender['track'], calls: FakeParameters[]): FakeRtcSender {
    return {
      track,
      getParameters: () => ({ encodings: [{}], degradationPreference: undefined }),
      setParameters: async (parameters) => {
        calls.push(parameters)
      },
    }
  }

  it('caps the screen sender ONCE at attach with CALL_SCREEN_MAX_BITRATE, leaving the camera sender to the tier table', async () => {
    const screenFactory = installScreenFactory()
    const screenStream = makeFakeScreenStream()
    screenFactory.mockImplementationOnce(async () => screenStream as unknown as MediaStream)
    // Two structural senders on the bound peer connection, camera first (the
    // real attach order): the tier table's ceiling lands on the camera one,
    // the attach-time scan must find the SCREEN one by track identity.
    const cameraCeilingCalls: FakeParameters[] = []
    const screenCeilingCalls: FakeParameters[] = []
    const cameraSender = recordingSender({ kind: 'video' }, cameraCeilingCalls)
    const screenSender = recordingSender(screenStream.videoTrack, screenCeilingCalls)
    await establishAuxiliaryCall(
      {
        id: 'signal-ceiling',
        isPeerPresent: (peerId) => peerId === 'signal-peer',
        peerConnection: () =>
          ({ getSenders: () => [cameraSender, screenSender] }) as unknown as RTCPeerConnection,
        sendCallAction: () => {},
        addStream: () => {},
        removeStream: () => {},
      },
      'av',
    )

    expect(await manager.startScreenShare('signal-peer')).toBe(true)

    // Exactly one application, with the screen's own fixed ceiling — and the
    // camera sender carries only the starting tier's ceiling (medium, applied
    // at the active transition), never the screen value.
    expect(screenCeilingCalls).toHaveLength(1)
    expect(screenCeilingCalls[0]?.encodings[0]?.maxBitrate).toBe(CALL_SCREEN_MAX_BITRATE)
    expect(cameraCeilingCalls).toHaveLength(1)
    expect(cameraCeilingCalls[0]?.encodings[0]?.maxBitrate).toBe(CALL_TIERS.medium.maxVideoBitrate)
    expect(snapshot().media['signal-peer']?.screenSharing).toBe(true)
  })

  it('a throwing setParameters is omitted honestly: no crash, the share still succeeds', async () => {
    const screenFactory = installScreenFactory()
    const screenStream = makeFakeScreenStream()
    screenFactory.mockImplementationOnce(async () => screenStream as unknown as MediaStream)
    const screenSender: FakeRtcSender = {
      track: screenStream.videoTrack,
      getParameters: () => ({ encodings: [{}] }),
      setParameters: () => {
        throw new Error('fake setParameters refused')
      },
    }
    await establishAuxiliaryCall({
      id: 'signal-ceiling-throw',
      isPeerPresent: (peerId) => peerId === 'signal-peer',
      peerConnection: () =>
        ({ getSenders: () => [screenSender] }) as unknown as RTCPeerConnection,
      sendCallAction: () => {},
      addStream: () => {},
      removeStream: () => {},
    })

    // The ceiling step failed — the attach itself still succeeded.
    expect(await manager.startScreenShare('signal-peer')).toBe(true)
    expect(snapshot().media['signal-peer']?.localScreen).toBe(screenStream)
    expect(snapshot().media['signal-peer']?.screenSharing).toBe(true)
    expect(snapshot().sessions['signal-peer']?.phase).toBe('active')
  })

  it('a sender-less peer connection omits the ceiling honestly and the share still succeeds', async () => {
    const screenFactory = installScreenFactory()
    const screenStream = makeFakeScreenStream()
    screenFactory.mockImplementationOnce(async () => screenStream as unknown as MediaStream)
    await establishAuxiliaryCall({
      id: 'signal-ceiling-senderless',
      isPeerPresent: (peerId) => peerId === 'signal-peer',
      peerConnection: () => ({ getSenders: () => [] }) as unknown as RTCPeerConnection,
      sendCallAction: () => {},
      addStream: () => {},
      removeStream: () => {},
    })

    expect(await manager.startScreenShare('signal-peer')).toBe(true)
    expect(snapshot().media['signal-peer']?.localScreen).toBe(screenStream)
    expect(snapshot().media['signal-peer']?.screenSharing).toBe(true)
    expect(snapshot().sessions['signal-peer']?.phase).toBe('active')
  })
})

// ---------------------------------------------------------------------------
// Screen share receive path (issue #395, task 2) — the fold branches on the
// inbound metadata's `kind`: 'screen' lands on `remoteScreen` only (accepted
// in both media phases, never the ring — R6, and never the established
// transition, which stays gated on the camera streams both ways), 'call' or
// NO kind keeps the pre-#395 connecting-only camera leg byte-for-byte, and
// any other kind folds nothing (R7 — an unknown stream is never rendered).
// Both delivery routes are driven, like the stream tests above: the room
// connection's `peerStream` driver and the exported `engineHandleCallPeerStream`
// seam for a registered auxiliary host.
// ---------------------------------------------------------------------------

describe('screen share receive path (issue #395, task 2)', () => {
  /** Places + accepts, leaving the session in 'connecting' (no remote leg yet). */
  async function startConnectingCall(room: FakeTrysteroRoom): Promise<string> {
    room.setPeerConnection('peer-1', makeFakeRtcConnection())
    const outcome = await manager.placeCall('peer-1', 'av')
    expect(outcome).toEqual({ ok: true })
    const callId = (lastSend(room, 'call-invite').data as { callId: string }).callId
    room.receive('call-accept', { callId, media: 'av' }, 'peer-1')
    expect(snapshot().sessions['peer-1']?.phase).toBe('connecting')
    return callId
  }

  it('a screen stream arriving during an ACTIVE call lands on remoteScreen only (camera-first order)', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const { callId } = await establishActiveCall(room)
    const remoteCamera = snapshot().media['peer-1']?.remote ?? null
    expect(remoteCamera).not.toBeNull()
    const changes: number[] = []
    const unsubscribe = manager.onCallChange(() => changes.push(changes.length + 1))
    const screen = makeFakeScreenStream()

    room.peerStream(screen as unknown as MediaStream, 'peer-1', { callId, kind: 'screen' })

    // The share is exposed through the snapshot, the UI was notified, and the
    // camera leg plus the phase are untouched.
    expect(snapshot().media['peer-1']?.remoteScreen).toBe(screen)
    expect(snapshot().media['peer-1']?.remote).toBe(remoteCamera)
    expect(snapshot().sessions['peer-1']?.phase).toBe('active')
    expect(changes.length).toBeGreaterThan(0)
    unsubscribe()
  })

  it('a screen stream during connecting is accepted, alone never flips the phase, and the camera completes it after (screen-first order)', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const callId = await startConnectingCall(room)
    const screen = makeFakeScreenStream()

    room.peerStream(screen as unknown as MediaStream, 'peer-1', { callId, kind: 'screen' })

    // Screen-first: stored, but the established gate stays shut — a screen
    // stream alone is never the media-established fact.
    expect(snapshot().media['peer-1']?.remoteScreen).toBe(screen)
    expect(snapshot().media['peer-1']?.remote).toBeNull()
    expect(snapshot().sessions['peer-1']?.phase).toBe('connecting')

    // The camera leg completes the handshake afterwards; the screen ref survives.
    const camera = makeFakeStream(['audio', 'video'])
    room.peerStream(camera as unknown as MediaStream, 'peer-1', { callId, kind: 'call' })
    expect(snapshot().sessions['peer-1']?.phase).toBe('active')
    expect(snapshot().media['peer-1']?.remote).toBe(camera)
    expect(snapshot().media['peer-1']?.remoteScreen).toBe(screen)
  })

  it('backward-compat pin: metadata with a callId but NO kind folds as the camera leg, connecting-only', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const callId = await startConnectingCall(room)
    // Old builds never send `kind` — the exact pre-#395 delivery during
    // 'connecting' stores the remote leg and flips the phase.
    const remote = makeFakeStream(['audio', 'video'])
    room.peerStream(remote as unknown as MediaStream, 'peer-1', { callId })
    expect(snapshot().media['peer-1']?.remote).toBe(remote)
    expect(snapshot().media['peer-1']?.remoteScreen).toBeNull()
    expect(snapshot().sessions['peer-1']?.phase).toBe('active')
    // Today's connecting-only gate kept byte-for-byte: a late no-kind stream
    // during 'active' folds nothing (the remote leg is never replaced).
    const late = makeFakeStream(['audio', 'video'])
    room.peerStream(late as unknown as MediaStream, 'peer-1', { callId })
    expect(snapshot().media['peer-1']?.remote).toBe(remote)
    expect(snapshot().sessions['peer-1']?.phase).toBe('active')
  })

  it('ignores a screen stream with a wrong callId, an unknown kind, or garbage metadata (R7)', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const { callId } = await establishActiveCall(room)
    const remoteCamera = snapshot().media['peer-1']?.remote ?? null
    const changes: number[] = []
    const unsubscribe = manager.onCallChange(() => changes.push(changes.length + 1))
    const before = changes.length

    // Wrong callId under the screen kind.
    room.peerStream(makeFakeScreenStream() as unknown as MediaStream, 'peer-1', {
      callId: 'other',
      kind: 'screen',
    })
    // Unknown kind with the RIGHT callId: never folded, not even as a camera leg.
    room.peerStream(makeFakeStream(['audio', 'video']) as unknown as MediaStream, 'peer-1', {
      callId,
      kind: 'bogus',
    })
    // Garbage metadata: a non-object, a missing callId, a non-string callId.
    room.peerStream(makeFakeScreenStream() as unknown as MediaStream, 'peer-1', 'not-an-object')
    room.peerStream(makeFakeScreenStream() as unknown as MediaStream, 'peer-1', { kind: 'screen' })
    room.peerStream(makeFakeScreenStream() as unknown as MediaStream, 'peer-1', {
      callId: 123,
      kind: 'screen',
    })

    // None of it touched state, none of it notified.
    expect(changes.length).toBe(before)
    expect(snapshot().media['peer-1']?.remoteScreen).toBeNull()
    expect(snapshot().media['peer-1']?.remote).toBe(remoteCamera)
    expect(snapshot().sessions['peer-1']?.phase).toBe('active')
    unsubscribe()
  })

  it('a screen stream during ringing-out folds nothing (R6 — no media before consent)', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    await manager.placeCall('peer-1', 'av')
    const callId = (lastSend(room, 'call-invite').data as { callId: string }).callId
    expect(snapshot().sessions['peer-1']?.phase).toBe('ringing-out')
    const changes: number[] = []
    const unsubscribe = manager.onCallChange(() => changes.push(changes.length + 1))
    const before = changes.length

    room.peerStream(makeFakeScreenStream() as unknown as MediaStream, 'peer-1', {
      callId,
      kind: 'screen',
    })

    expect(changes.length).toBe(before)
    expect(snapshot().media['peer-1']?.remoteScreen).toBeNull()
    expect(snapshot().sessions['peer-1']?.phase).toBe('ringing-out')
    unsubscribe()
  })

  it('a screen stream during ringing-in folds nothing (R6 — the callee side)', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    room.receive('call-invite', { callId: 'call-a', media: 'av' }, 'peer-1')
    expect(snapshot().sessions['peer-1']?.phase).toBe('ringing-in')
    const changes: number[] = []
    const unsubscribe = manager.onCallChange(() => changes.push(changes.length + 1))
    const before = changes.length

    room.peerStream(makeFakeScreenStream() as unknown as MediaStream, 'peer-1', {
      callId: 'call-a',
      kind: 'screen',
    })

    expect(changes.length).toBe(before)
    expect(snapshot().media['peer-1']).toBeUndefined() // no media handles exist yet
    expect(snapshot().sessions['peer-1']?.phase).toBe('ringing-in')
    unsubscribe()
  })

  it('a second screen stream replaces the ref tolerantly and never stops the replaced tracks', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const { callId } = await establishActiveCall(room)
    const first = makeFakeScreenStream()
    room.peerStream(first as unknown as MediaStream, 'peer-1', { callId, kind: 'screen' })
    expect(snapshot().media['peer-1']?.remoteScreen).toBe(first)

    // Can't happen in v1 (one share per call), but the fold stays tolerant:
    // the ref is replaced, nothing throws, the phase holds.
    const second = makeFakeScreenStream()
    room.peerStream(second as unknown as MediaStream, 'peer-1', { callId, kind: 'screen' })

    expect(snapshot().media['peer-1']?.remoteScreen).toBe(second)
    expect(snapshot().sessions['peer-1']?.phase).toBe('active')
    // The replaced stream is the peer's to end — no local track stop, no
    // detach of remote-owned tracks.
    for (const track of first.getTracks()) expect(track.stop).not.toHaveBeenCalled()
  })

  it('hangup drops the remote screen with the handles and stops its tracks (zero live tracks left)', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const { callId } = await establishActiveCall(room)
    const screen = makeFakeScreenStream()
    room.peerStream(screen as unknown as MediaStream, 'peer-1', { callId, kind: 'screen' })
    expect(snapshot().media['peer-1']?.remoteScreen).toBe(screen)

    expect(manager.hangupCall('peer-1')).toBe(true)

    for (const track of screen.getTracks()) expect(track.stop).toHaveBeenCalled()
    expect(snapshot().media['peer-1']).toBeUndefined()
  })

  it('the signal-swarm seam folds a screen stream the same way (registered auxiliary host)', async () => {
    const host: manager.CallTransportHost = {
      id: 'signal-screen',
      isPeerPresent: (peerId) => peerId === 'signal-peer',
      peerConnection: () => null,
      sendCallAction: () => {},
      addStream: () => {},
      removeStream: () => {},
    }
    manager.registerCallTransportHost(host)
    manager.engineHandleCallInvite('signal-screen', 'signal-peer', {
      callId: 'call-s',
      media: 'audio',
    })
    expect(await manager.acceptCall('signal-peer')).toBe(true)
    // The camera leg first (the swarm's natural order) ...
    manager.engineHandleCallPeerStream(
      'signal-screen',
      'signal-peer',
      makeFakeStream(['audio']) as unknown as MediaStream,
      { callId: 'call-s', kind: 'call' },
    )
    expect(snapshot().sessions['signal-peer']?.phase).toBe('active')
    // ... then the screen leg folds identically to the room swarm's.
    const screen = makeFakeScreenStream()
    manager.engineHandleCallPeerStream(
      'signal-screen',
      'signal-peer',
      screen as unknown as MediaStream,
      { callId: 'call-s', kind: 'screen' },
    )
    expect(snapshot().media['signal-peer']?.remoteScreen).toBe(screen)
    expect(snapshot().media['signal-peer']?.remote).not.toBeNull()
    expect(snapshot().sessions['signal-peer']?.phase).toBe('active')
  })
})

// ---------------------------------------------------------------------------
// The netWatch call branch (issue #320, task 5): the live call's honest
// offline degradation, the online one-tick re-judge, and the no-auto-rering
// rule on recovery. The transitions arrive through the injectable netWatch
// seam (the statsEngine.test.ts mold); the pure policy is untouched here.
// ---------------------------------------------------------------------------

/** Installs a netWatch navigator seam whose listeners tests fire directly. */
function installNetWatchSeam(): { fire: (type: 'online' | 'offline') => void } {
  const listeners = new Map<string, Set<() => void>>()
  manager.setNetWatchNavigator({
    addListener(type, handler) {
      const set = listeners.get(type) ?? new Set()
      set.add(handler)
      listeners.set(type, set)
    },
    removeListener(type, handler) {
      listeners.get(type)?.delete(handler)
    },
    isDocumentVisible: () => true,
  })
  return {
    fire(type) {
      for (const handler of [...(listeners.get(type) ?? [])]) handler()
    },
  }
}

describe('netWatch call branch (issue #320, task 5)', () => {
  it('offline marks the live call with the honest offline hint and notifies; nothing auto-cancels', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const seam = installNetWatchSeam()
    const rtc = makeFakeRtcConnection({ stats: GOOD_REPORT })
    await establishActiveCall(room, 'peer-1', 'av', rtc)
    const changes: number[] = []
    const unsubscribe = manager.onCallChange(() => changes.push(changes.length + 1))

    seam.fire('offline')
    expect(snapshot().hints['peer-1']).toBe('offline')
    expect(changes.length).toBeGreaterThan(0) // the UI is told (the visible hint)
    // Honest degradation only: the session stays live, no wire apology, and
    // the stats loop keeps its cadence (a tick without evidence decides
    // nothing — the call is never dropped from the offline fact).
    expect(snapshot().sessions['peer-1']?.phase).toBe('active')
    expect(room.action('call-cancel').sends).toHaveLength(0)
    expect(room.action('call-hangup').sends).toHaveLength(0)
    await tick(2)
    expect(snapshot().sessions['peer-1']?.phase).toBe('active')
    unsubscribe()
  })

  it('the offline hint covers the ringing phases too, and recovery clears it across phases', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const seam = installNetWatchSeam()
    await manager.placeCall('peer-1', 'av') // ringing-out
    seam.fire('offline')
    expect(snapshot().hints['peer-1']).toBe('offline')
    expect(snapshot().sessions['peer-1']?.phase).toBe('ringing-out')
    // The peer accepts mid-outage: the call proceeds honestly (still hinted).
    const callId = (lastSend(room, 'call-invite').data as { callId: string }).callId
    room.receive('call-accept', { callId, media: 'av' }, 'peer-1')
    expect(snapshot().sessions['peer-1']?.phase).toBe('connecting')
    expect(snapshot().hints['peer-1']).toBe('offline')
    // Recovery: the hint comes down on the still-live call.
    seam.fire('online')
    expect(snapshot().hints['peer-1']).toBeUndefined()
    expect(snapshot().sessions['peer-1']?.phase).toBe('connecting')
    room.peerStream(makeFakeStream(['audio', 'video']), 'peer-1', { callId, kind: 'call' })
    expect(snapshot().sessions['peer-1']?.phase).toBe('active')
  })

  it('online clears the hint and forces ONE immediate stats tick (no 2 s wait, no ladder reset)', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const seam = installNetWatchSeam()
    const rtc = makeFakeRtcConnection()
    await establishActiveCall(room, 'peer-1', 'av', rtc)
    // Downgrade to 'low' first (a real ladder state to preserve).
    rtc.stats = BAD_REPORT
    await tick(2)
    expect(snapshot().quality['peer-1']?.tier).toBe('low')
    expect(snapshot().quality['peer-1']?.verdict).toBe('bad')
    rtc.stats = GOOD_REPORT
    // Count the samples: exactly ONE forced tick lands without advancing the
    // 2 s cadence (flushing microtasks only — the forced tick is event-driven
    // and samples synchronously inside the transition pass).
    let samples = 0
    const sample = rtc.getStats
    rtc.getStats = async () => {
      samples += 1
      return sample.call(rtc)
    }
    seam.fire('offline')
    seam.fire('online')
    expect(snapshot().hints['peer-1']).toBeUndefined()
    await flushMicrotasks()
    expect(samples).toBe(1)
    // The forced re-judge judged the good evidence...
    expect(snapshot().quality['peer-1']?.verdict).toBe('good')
    // ...but did NOT reset the ladder: the tier stays 'low' (a rise needs
    // the 10 s dwell — the hysteresis windows continue undisturbed).
    expect(snapshot().quality['peer-1']?.tier).toBe('low')
  })

  it('no auto-re-ring after offline → online → peer-gone: one failed end, never a new invite', async () => {
    const { room } = await joinRoom()
    await introducePeer(room)
    const seam = installNetWatchSeam()
    await establishActiveCall(room, 'peer-1', 'av')
    seam.fire('offline')
    expect(snapshot().hints['peer-1']).toBe('offline')
    seam.fire('online')
    expect(snapshot().hints['peer-1']).toBeUndefined()
    // The peer truly vanished during the outage: the honest terminator.
    room.peerLeave('peer-1')
    const session = snapshot().sessions['peer-1']
    expect(session?.phase).toBe('ended')
    expect(session?.endReason).toBe('failed')
    expect(snapshot().livePeerId).toBeNull()
    expect(snapshot().media['peer-1']).toBeUndefined()
    // Exactly ONE invite was ever sent (the original one); the engine never
    // re-rings on its own — no cancel, no fresh invite, no retry loop.
    expect(room.action('call-invite').sends).toHaveLength(1)
    expect(room.action('call-cancel').sends).toHaveLength(0)
    await tick(3)
    expect(room.action('call-invite').sends).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Live mid-call device switch (issue #400, task 2) — `switchCallDevice`
// follows the `upgradeCallCamera` mold EXACTLY: capture the kind's new track
// from the CURRENT preference merged with the active tier's clamps, stop the
// unused capture siblings, race-check, swap in `media.local`, re-attach with
// the same `{ callId, kind: 'call' }` metadata, re-resolve the video sender
// (identity-stale after a swap) and re-apply the tier ceiling onto it; the
// old track stops only AFTER the swap succeeded, so every failure leaves the
// call untouched with zero orphan tracks. The camera-introduction boundary is
// `toggleCamera`'s upgrade path, not this function's.
// ---------------------------------------------------------------------------

/** A fake track carrying a `getSettings` deviceId (the no-op evidence surface). */
type FakeDeviceTrack = FakeTrack & { getSettings: () => { deviceId: string } }

/** Adds a `getSettings` readout to a fake track (the real post-permission shape). */
function withDeviceId(track: FakeTrack, deviceId: string): FakeDeviceTrack {
  const deviceTrack = track as FakeDeviceTrack
  deviceTrack.getSettings = () => ({ deviceId })
  return deviceTrack
}

describe('switchCallDevice (issue #400, task 2)', () => {
  it('switch video: tier-merged constraints with the deviceId pin, swap, re-attach, old track stopped, zero orphans', async () => {
    const { factory } = installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-2' })
    const { room } = await joinRoom()
    await introducePeer(room)
    const { callId, localStream } = await establishActiveCall(room, 'peer-1', 'av')
    const oldTrack = localStream.getVideoTracks()[0]
    const addsBefore = room.streamAdds.length

    // A capture that produces MORE than the asked kind (an audio sibling on an
    // audio:false ask): the sibling is the leak guard's work — every produced
    // track ends live on the stream or stopped (zero orphans, the upgrade
    // mold's discipline).
    let switchConstraints: manager.CallMediaConstraints | undefined
    let switchStream: ReturnType<typeof makeFakeEditableStream> | undefined
    factory.mockImplementationOnce(async (constraints) => {
      switchConstraints = constraints
      switchStream = makeFakeEditableStream(['audio', 'video'])
      producedStreams.push(switchStream)
      return switchStream
    })

    expect(await manager.switchCallDevice('peer-1', 'video')).toBe(true)

    // The capture ask: the ACTIVE tier's clamps (medium — the av starting
    // tier) merged with the deviceId pin, audio false (only the switched kind
    // is captured).
    expect(switchConstraints).toEqual({
      audio: false,
      video: {
        height: CALL_TIERS.medium.maxHeight,
        frameRate: CALL_TIERS.medium.maxFps,
        deviceId: { exact: 'cam-2' },
      },
    })
    // The swapped-in track is live on the stream (enabled), the OLD track left
    // the stream and stopped only AFTER the swap.
    const newTrack = switchStream?.getVideoTracks()[0]
    expect(newTrack).toBeDefined()
    expect(localStream.getVideoTracks()).toEqual([newTrack])
    expect(newTrack?.enabled).toBe(true)
    expect(localStream.getVideoTracks()).not.toContain(oldTrack)
    expect(oldTrack.stop).toHaveBeenCalled()
    // The produced sibling is stopped and never joined the stream — zero
    // orphans (every produced track is live on the stream or stopped).
    const sibling = switchStream?.getAudioTracks()[0]
    expect(sibling?.stop).toHaveBeenCalled()
    expect(localStream.getAudioTracks()).not.toContain(sibling)
    // The re-attach carried the same call metadata.
    expect(room.streamAdds.length).toBe(addsBefore + 1)
    expect(room.streamAdds.at(-1)?.options).toEqual({
      target: 'peer-1',
      metadata: { callId, kind: 'call' },
    })
    expect(snapshot().cameraEnabled).toBe(true)
    expect(snapshot().livePeerId).toBe('peer-1')
  })

  it('post-switch the video sender is re-resolved to the sender carrying the NEW track and the tier ceiling re-applies (AC4)', async () => {
    installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-2' })
    const { room } = await joinRoom()
    await introducePeer(room)
    const ceilingCalls: FakeParameters[] = []
    // One sender whose track follows the LIVE local video track — the
    // renegotiation-completed shape: at re-resolve time its track IS the
    // switched-in track, so the identity match must find it fresh.
    const liveSender: FakeRtcSender = {
      get track() {
        const local = manager.getCallSnapshot().media['peer-1']?.local ?? null
        const track = (local as unknown as FakeStream | null)?.getVideoTracks()[0]
        return track ?? null
      },
      getParameters: () => ({ encodings: [{}], degradationPreference: undefined }),
      setParameters: async (parameters) => {
        ceilingCalls.push(parameters)
      },
    }
    const rtc = makeFakeRtcConnection({ senders: [liveSender] })
    const { localStream } = await establishActiveCall(room, 'peer-1', 'av', rtc)
    // The establish-time application: exactly one ceiling on the OLD track's
    // sender, and one tier clamp on the OLD track.
    const oldTrack = localStream.getVideoTracks()[0]
    expect(ceilingCalls).toHaveLength(1)
    expect(oldTrack.applyConstraints).toHaveBeenCalledTimes(1)
    expect(liveSender.track).toBe(oldTrack)

    expect(await manager.switchCallDevice('peer-1', 'video')).toBe(true)

    const newTrack = localStream.getVideoTracks()[0]
    // The re-resolved sender is the one carrying the NEW track (identity).
    expect(liveSender.track).toBe(newTrack)
    // The tier re-applied onto it: the capture clamps land through
    // applyConstraints AND the sender ceiling through setParameters — the
    // SECOND application, with the medium tier's values. The applied-tier
    // latch was cleared for the re-apply (the tier value itself unchanged).
    expect(ceilingCalls).toHaveLength(2)
    expect(ceilingCalls[1]?.encodings[0]?.maxBitrate).toBe(CALL_TIERS.medium.maxVideoBitrate)
    expect(ceilingCalls[1]?.degradationPreference).toBe('maintain-framerate')
    // The re-clamp hit the switched-in track; the stopped old track was never
    // re-touched.
    expect(newTrack.applyConstraints).toHaveBeenCalledTimes(1)
    expect(newTrack.applyConstraints).toHaveBeenCalledWith({
      height: CALL_TIERS.medium.maxHeight,
      frameRate: CALL_TIERS.medium.maxFps,
    })
    expect(oldTrack.applyConstraints).toHaveBeenCalledTimes(1)
    expect(snapshot().quality['peer-1']?.tier).toBe('medium')
  })

  it('audio switch: mic constraints only, swap + re-attach, NO sender work (R9)', async () => {
    const { calls } = installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredMicId: 'mic-2' })
    const { room } = await joinRoom()
    await introducePeer(room)
    const rtc = makeFakeRtcConnection()
    const { callId, localStream } = await establishActiveCall(room, 'peer-1', 'av', rtc)
    const oldMic = localStream.getAudioTracks()[0]
    const ceilingsBefore = rtc.parameterCalls.length
    const addsBefore = room.streamAdds.length

    expect(await manager.switchCallDevice('peer-1', 'audio')).toBe(true)

    // The capture ask: the deviceId pin on audio only, video false, NO tier
    // constraints anywhere (audio is never tier-touched).
    expect(calls[1]).toEqual({ audio: { deviceId: { exact: 'mic-2' } }, video: false })
    // The new mic is live, the old one stopped after the swap.
    const newMic = localStream.getAudioTracks()[0]
    expect(newMic).toBeDefined()
    expect(newMic).not.toBe(oldMic)
    expect(oldMic.stop).toHaveBeenCalled()
    // The re-attach carried the same call metadata.
    expect(room.streamAdds.length).toBe(addsBefore + 1)
    expect(room.streamAdds.at(-1)?.options).toEqual({
      target: 'peer-1',
      metadata: { callId, kind: 'call' },
    })
    // No sender bookkeeping: no new ceiling call beyond establish-time's, and
    // the new mic never got an applyConstraints (audio rides no tier).
    expect(rtc.parameterCalls).toHaveLength(ceilingsBefore)
    expect(newMic?.applyConstraints).not.toHaveBeenCalled()
    expect(snapshot().livePeerId).toBe('peer-1')
  })

  it('no tier clamps without a preference: the video ask stays the bare tier object', async () => {
    const { calls } = installScriptedMediaFactory()
    const { room } = await joinRoom()
    await introducePeer(room)
    await establishActiveCall(room, 'peer-1', 'av')
    expect(await manager.switchCallDevice('peer-1', 'video')).toBe(true)
    // null preference → no deviceId key at all; the tier clamps alone.
    expect(calls[1]).toEqual({
      audio: false,
      video: { height: CALL_TIERS.medium.maxHeight, frameRate: CALL_TIERS.medium.maxFps },
    })
  })

  it('switching to the already-active device is a no-op: true, no capture, no attach (AC6)', async () => {
    const { calls } = installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-1' })
    const { room } = await joinRoom()
    await introducePeer(room)
    const { localStream } = await establishActiveCall(room, 'peer-1', 'av')
    // The live video track provably comes from the preferred device.
    const liveTrack = withDeviceId(localStream.getVideoTracks()[0], 'cam-1')
    const callsBefore = calls.length
    const addsBefore = room.streamAdds.length

    expect(await manager.switchCallDevice('peer-1', 'video')).toBe(true)

    expect(calls.length).toBe(callsBefore) // no capture
    expect(room.streamAdds.length).toBe(addsBefore) // no re-attach
    expect(localStream.getVideoTracks()[0]).toBe(liveTrack) // nothing swapped
    expect(liveTrack.stop).not.toHaveBeenCalled()
  })

  it('an undeterminable settings read NEVER no-ops — the switch re-captures (no fabricated no-op)', async () => {
    const { calls } = installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-1' })
    const { room } = await joinRoom()
    await introducePeer(room)
    await establishActiveCall(room, 'peer-1', 'av')
    // The structural fake track has NO getSettings at all: positive evidence
    // is impossible, so the switch captures instead of guessing.
    const callsBefore = calls.length
    expect(await manager.switchCallDevice('peer-1', 'video')).toBe(true)
    expect(calls.length).toBe(callsBefore + 1)
  })

  it('factory rejection rolls back honestly: false, call untouched, zero orphans', async () => {
    const { failNextWith } = installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-2' })
    const { room } = await joinRoom()
    await introducePeer(room)
    const { localStream } = await establishActiveCall(room, 'peer-1', 'av')
    const oldTrack = localStream.getVideoTracks()[0]
    const addsBefore = room.streamAdds.length
    failNextWith(new Error('fake capture denied'))

    expect(await manager.switchCallDevice('peer-1', 'video')).toBe(false)

    // Engine state untouched: the old track is still live on the stream, no
    // re-attach, session live.
    expect(localStream.getVideoTracks()[0]).toBe(oldTrack)
    expect(oldTrack.stop).not.toHaveBeenCalled()
    expect(room.streamAdds.length).toBe(addsBefore)
    expect(snapshot().sessions['peer-1']?.phase).toBe('active')
    expect(snapshot().livePeerId).toBe('peer-1')
  })

  it('an attach failure rolls the swap fully back: old track restored, new track stopped, false', async () => {
    installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredMicId: 'mic-2' })
    const adds: { stream: unknown; metadata: unknown }[] = []
    let failNextAttach = false
    const host: manager.CallTransportHost = {
      id: 'signal-switch-attach',
      isPeerPresent: (peerId) => peerId === 'signal-peer',
      peerConnection: () => null,
      sendCallAction: () => {},
      addStream: (stream, _target, metadata) => {
        if (failNextAttach) throw new Error('switch attach failed')
        adds.push({ stream, metadata })
      },
      removeStream: () => {},
    }
    manager.registerCallTransportHost(host)
    manager.engineHandleCallInvite('signal-switch-attach', 'signal-peer', {
      callId: 'call-sw',
      media: 'av',
    })
    expect(await manager.acceptCall('signal-peer')).toBe(true)
    manager.engineHandleCallPeerStream(
      'signal-switch-attach',
      'signal-peer',
      makeFakeEditableStream(['audio', 'video']) as unknown as MediaStream,
      { callId: 'call-sw', kind: 'call' },
    )
    expect(snapshot().sessions['signal-peer']?.phase).toBe('active')
    expect(adds).toHaveLength(1)
    const local = snapshot().media['signal-peer']?.local as unknown as ReturnType<
      typeof makeFakeEditableStream
    >
    const oldMic = local.getAudioTracks()[0]

    failNextAttach = true
    expect(await manager.switchCallDevice('signal-peer', 'audio')).toBe(false)

    // Full rollback: the OLD mic is back on the stream (it stayed live through
    // the whole rollback window — never stopped), the captured new mic is off
    // the stream AND stopped, no attach was recorded, the call is untouched.
    const newMic = producedStreams.at(-1)?.getAudioTracks()[0]
    expect(newMic).toBeDefined()
    expect(newMic).not.toBe(oldMic)
    expect(local.getAudioTracks()).toEqual([oldMic])
    expect(newMic?.stop).toHaveBeenCalled()
    expect(oldMic.stop).not.toHaveBeenCalled()
    expect(adds).toHaveLength(1)
    expect(snapshot().sessions['signal-peer']?.phase).toBe('active')
    expect(snapshot().livePeerId).toBe('signal-peer')
  })

  it('a call ending while the switch capture is in flight stops the captured tracks and refuses', async () => {
    const { factory } = installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-2' })
    const { room } = await joinRoom()
    await introducePeer(room)
    await establishActiveCall(room, 'peer-1', 'av')
    // A deferred capture: the await stays in flight until the test releases it.
    let release: (stream: FakeStream) => void = () => {}
    const pending = new Promise<FakeStream>((resolve) => {
      release = resolve
    })
    factory.mockImplementationOnce(() => pending as unknown as Promise<MediaStream>)
    const switching = manager.switchCallDevice('peer-1', 'video')
    // The call ends while the await is in flight (the teardown already ran).
    expect(manager.hangupCall('peer-1')).toBe(true)
    const lateStream = makeFakeEditableStream(['video'])
    release(lateStream)
    expect(await switching).toBe(false)
    // The race check stopped every captured track; nothing attached.
    for (const track of lateStream.getTracks()) expect(track.stop).toHaveBeenCalled()
    expect(snapshot().media['peer-1']).toBeUndefined()
    expect(snapshot().livePeerId).toBeNull()
  })

  it('refusal gates: ringing phases and no call at all — honest false, no capture', async () => {
    const { calls } = installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-2', preferredMicId: 'mic-2' })
    const { room } = await joinRoom()
    await introducePeer(room)
    // No call at all.
    expect(await manager.switchCallDevice('peer-1', 'video')).toBe(false)
    expect(calls).toHaveLength(0)
    // Ringing-out: the caller's unanswered ring.
    expect(await manager.placeCall('peer-1', 'av')).toEqual({ ok: true })
    expect(calls).toHaveLength(1)
    expect(await manager.switchCallDevice('peer-1', 'video')).toBe(false)
    expect(await manager.switchCallDevice('peer-1', 'audio')).toBe(false)
    expect(calls).toHaveLength(1) // no capture ever left the gate
    // Ringing-in: the callee's card.
    manager.hangupCall('peer-1')
    room.receive('call-invite', { callId: 'call-b', media: 'av' }, 'peer-1')
    expect(snapshot().sessions['peer-1']?.phase).toBe('ringing-in')
    expect(await manager.switchCallDevice('peer-1', 'audio')).toBe(false)
    expect(calls).toHaveLength(1)
    manager.declineCall('peer-1', 'declined')
    expect(await manager.switchCallDevice('peer-1', 'audio')).toBe(false)
    expect(calls).toHaveLength(1)
  })

  it('video on an audio-only call refuses BEFORE any capture — the upgrade path is toggleCamera\'s job', async () => {
    const { calls } = installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-2' })
    const { room } = await joinRoom()
    await introducePeer(room)
    await establishActiveCall(room, 'peer-1', 'audio')
    const callsBefore = calls.length
    const addsBefore = room.streamAdds.length
    expect(await manager.switchCallDevice('peer-1', 'video')).toBe(false)
    expect(calls.length).toBe(callsBefore) // no capture, honest refusal
    expect(room.streamAdds.length).toBe(addsBefore)
    expect(snapshot().cameraEnabled).toBeNull() // the camera path is the upgrade's
  })

  it('teardown after a switch: hangup stops every track including the swapped-in one (zero live tracks)', async () => {
    installScriptedMediaFactory()
    useSettingsStore.getState().setSettings({ preferredCameraId: 'cam-2' })
    const { room } = await joinRoom()
    await introducePeer(room)
    await establishActiveCall(room, 'peer-1', 'av')
    expect(await manager.switchCallDevice('peer-1', 'video')).toBe(true)
    const removesBefore = room.streamRemoves.length
    expect(manager.hangupCall('peer-1')).toBe(true)
    expect(snapshot().livePeerId).toBeNull()
    expect(room.streamRemoves.length).toBe(removesBefore + 1)
    // Zero live tracks: EVERY track every factory call produced is stopped —
    // the swapped-in track died with the existing sweep (no new state, no
    // duplicated teardown).
    for (const stream of producedStreams) {
      for (const track of stream.getTracks()) expect(track.stop).toHaveBeenCalled()
    }
  })
})

// ---------------------------------------------------------------------------
// Device enumeration seam (issue #400, task 2) — the capture factories' twin
// (R1: ONE navigator.mediaDevices surface in the engine). Devices come back
// RAW (empty pre-permission labels pass through untouched), split by kind;
// devicechange subscriptions fan out through ONE relay on the active seam;
// the test reset drops the injected seam AND every listener.
// ---------------------------------------------------------------------------

function fakeDevice(kind: string, deviceId: string, label: string): MediaDeviceInfo {
  return { deviceId, kind, label, groupId: 'g', toJSON: () => null } as unknown as MediaDeviceInfo
}

describe('media device enumeration seam (issue #400, task 2)', () => {
  it('splits an injected device list by kind — videoinput/audioinput only, raw passthrough', async () => {
    const camera = fakeDevice('videoinput', 'cam-1', '')
    const mic = fakeDevice('audioinput', 'mic-1', 'Built-in Mic')
    const speakers = fakeDevice('audiooutput', 'spk-1', 'Speakers')
    manager.setMediaDeviceEnumerationSeam({
      listDevices: async () => [camera, mic, speakers],
      onDeviceChange: () => () => {},
    })
    const { cameras, microphones } = await manager.listMediaDevices()
    // The devices are the EXACT objects the seam produced (raw — the UI owns
    // the honest "(unavailable)" rendering of the empty label).
    expect(cameras).toEqual([camera])
    expect(microphones).toEqual([mic])
    expect((cameras[0]?.label ?? 'x')).toBe('') // no fabricated names
  })

  it('devicechange subscriptions fan out through ONE relay on the active seam, released at zero', () => {
    const seamListeners: (() => void)[] = []
    let detachCalls = 0
    manager.setMediaDeviceEnumerationSeam({
      listDevices: async () => [],
      onDeviceChange: (cb) => {
        seamListeners.push(cb)
        return () => {
          detachCalls += 1
        }
      },
    })
    const fired: string[] = []
    const unsub1 = manager.onMediaDevicesChanged(() => fired.push('a'))
    const unsub2 = manager.onMediaDevicesChanged(() => fired.push('b'))
    // ONE relay subscription on the seam (installed on the first subscriber).
    expect(seamListeners).toHaveLength(1)
    expect(detachCalls).toBe(0)
    seamListeners[0]?.()
    expect(fired).toEqual(['a', 'b'])
    // The last unsubscribe releases the relay.
    unsub1()
    expect(detachCalls).toBe(0)
    unsub2()
    expect(detachCalls).toBe(1)
    // A re-subscribe re-attaches on the CURRENT seam.
    manager.onMediaDevicesChanged(() => fired.push('c'))
    expect(seamListeners).toHaveLength(2)
    seamListeners[1]?.()
    expect(fired).toEqual(['a', 'b', 'c'])
  })

  it('resetting drops the injected seam AND every listener (the reset discipline)', async () => {
    const camera = fakeDevice('videoinput', 'cam-1', 'Cam')
    const seamListeners: (() => void)[] = []
    manager.setMediaDeviceEnumerationSeam({
      listDevices: async () => [camera],
      onDeviceChange: (cb) => {
        seamListeners.push(cb)
        return () => {}
      },
    })
    const fired: string[] = []
    manager.onMediaDevicesChanged(() => fired.push('a'))
    expect(seamListeners).toHaveLength(1)
    expect((await manager.listMediaDevices()).cameras).toHaveLength(1)

    // Driven mid-test (the afterEach runs it again — the task-1 reset mold).
    manager.resetManagerForTests()

    // Every listener was cleared: firing the fake seam's recorded relay
    // callback reaches nobody.
    seamListeners[0]?.()
    expect(fired).toEqual([])
    // The injected seam is gone: enumeration rides the production default,
    // which in this navigator-less environment is the honest empty list.
    const { cameras, microphones } = await manager.listMediaDevices()
    expect(cameras).toEqual([])
    expect(microphones).toEqual([])
  })

  it('the production default is honest without navigator.mediaDevices (empty list, no-op unsubscribe)', async () => {
    // No seam injected; the node environment exposes no navigator.mediaDevices.
    const { cameras, microphones } = await manager.listMediaDevices()
    expect(cameras).toEqual([])
    expect(microphones).toEqual([])
    const fired: number[] = []
    const unsubscribe = manager.onMediaDevicesChanged(() => fired.push(1))
    expect(() => unsubscribe()).not.toThrow()
    expect(fired).toEqual([])
  })
})
