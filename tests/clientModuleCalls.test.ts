import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGritosClient } from '../src/lib/client/client'
import { withCalls } from '../src/lib/client/modules/calls'
import type { GritosClient } from '../src/lib/client/types'
import * as manager from '../src/lib/p2p/roomManager'
import type { CallEngineSnapshot } from '../src/lib/p2p/roomManager'
import { RING_TIMEOUT_MS } from '../src/lib/p2p/call'
import { settingsHost } from '../src/lib/core/host'
import { CoreError } from '../src/lib/core/contract'
import {
  fakePeerJoins,
  installFakeTrystero,
  makeFakeMediaStream,
  makeFakeRemotePeer,
  makeFakeRtcConnection,
  type FakeMediaStream,
  type FakeRemotePeer,
  type FakeTrysteroRoom,
} from './fakeTrystero'

/**
 * Issue #435 — the `withCalls` capability module, driven over the fake
 * Trystero pair + the structural fake media factory (the callEngine suite's
 * mold). Pins the issue's hard requirement at the capability level — every
 * MediaStreamTrack is released on local hang-up, room leave, client
 * `destroy()` and client `panic()` (the engine's sweep wiring, verified end
 * to end through the module) — plus the lifecycle (place/accept/decline/
 * hangup), the quality/device preference seams and the typed change
 * subscription.
 */

let fake: ReturnType<typeof installFakeTrystero>
let client: GritosClient
let A: FakeRemotePeer

/** Every stream the fake factory produced (teardown assertions walk it). */
const producedStreams: FakeMediaStream[] = []
let failMedia = false

function installMediaFactory(): void {
  producedStreams.length = 0
  failMedia = false
  const factory = vi.fn(async (constraints: { audio: boolean; video: boolean }) => {
    if (failMedia) throw new Error('fake capture denied')
    const kinds: ('audio' | 'video')[] = []
    if (constraints.audio) kinds.push('audio')
    if (constraints.video) kinds.push('video')
    const stream = makeFakeMediaStream(kinds)
    producedStreams.push(stream)
    return stream
  })
  manager.setCallMediaStreamFactory(factory as unknown as manager.CallMediaStreamFactory)
}

/** Whether ANY produced track is still un-stopped. */
function anyLiveTrack(): boolean {
  return producedStreams.some((stream) => stream.getTracks().some((track) => !track.stop.mock.calls.length))
}

beforeEach(async () => {
  fake = installFakeTrystero()
  client = createGritosClient({ appId: 'fake-app-id' })
  A = await makeFakeRemotePeer('peer-a')
  installMediaFactory()
})

afterEach(() => {
  client.destroy()
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  vi.useRealTimers()
})

function flushCrypto(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 120))
}

async function joinWithPeerA(name = 'lobby'): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
  const handle = await client.joinRoom(name)
  const room = fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom
  await fakePeerJoins(room, A, { nick: 'zorro-bravo' })
  await flushCrypto()
  room.setPeerConnection(A.id, makeFakeRtcConnection())
  return { roomId: handle.roomId, room }
}

/** Drives a placed call up to the ACTIVE phase (callee accept + media). */
async function activeCallWithPeerA(
  room: FakeTrysteroRoom,
  calls: ReturnType<typeof withCalls>['calls'],
  media: 'audio' | 'av' = 'av',
): Promise<string> {
  const placed = await calls.place(A.id, media)
  expect(placed).toEqual({ ok: true })
  const invite = room.action('call-invite').sends.at(-1)?.data as { callId: string; media: string }
  const callId = invite.callId
  room.receive('call-accept', { callId, media }, A.id)
  await flushCrypto()
  room.peerStream(makeFakeMediaStream(media === 'av' ? ['audio', 'video'] : ['audio']), A.id, {
    callId,
    kind: 'call',
  })
  await flushCrypto()
  expect(calls.snapshot().sessions[A.id]?.phase).toBe('active')
  return callId
}

// ---------------------------------------------------------------------------
// The attachment guardrail
// ---------------------------------------------------------------------------

describe('attachment guardrail', () => {
  it('double attach and post-destroy attach throw the structured codes', () => {
    const first = withCalls(client)
    expect(() => withCalls(client)).toThrowError(CoreError)
    try {
      withCalls(client)
    } catch (error) {
      expect((error as CoreError).code).toBe('module_already_attached')
      expect((error as CoreError).params).toMatchObject({ module: 'calls' })
    }
    first.destroy()
    expect(() => withCalls(client)).toThrowError(CoreError)
    try {
      withCalls(client)
    } catch (error) {
      expect((error as CoreError).code).toBe('client_destroyed')
    }
  })

  it('the attach options pin the quality and device preferences', () => {
    const extended = withCalls(client, {
      qualityPref: 'low',
      preferredCameraId: 'cam-1',
      preferredMicId: 'mic-2',
    })
    expect(settingsHost.settings.callQuality).toBe('low')
    expect(settingsHost.settings.preferredCameraId).toBe('cam-1')
    expect(settingsHost.settings.preferredMicId).toBe('mic-2')
    extended.destroy()
  })
})

// ---------------------------------------------------------------------------
// The call lifecycle
// ---------------------------------------------------------------------------

describe('call lifecycle (place / accept / decline / hangup)', () => {
  it('place → accept → active: the sessions, media refs and wire sends line up', async () => {
    const { room } = await joinWithPeerA()
    const extended = withCalls(client)
    const changes: CallEngineSnapshot[] = []
    extended.calls.onChange(() => void changes.push(extended.calls.snapshot()))

    const placed = await extended.calls.place(A.id, 'av')
    expect(placed).toEqual({ ok: true })
    const ringing = extended.calls.snapshot()
    expect(ringing.sessions[A.id]).toMatchObject({ phase: 'ringing-out', direction: 'out', requestedMedia: 'av' })
    expect(ringing.livePeerId).toBe(A.id)
    expect(ringing.hints[A.id] ?? null).toBeNull()
    expect(changes.length).toBeGreaterThan(0)

    // The callee's consent: capture at accept time, the granted echo.
    const callId = (room.action('call-invite').sends.at(-1)?.data as { callId: string }).callId
    room.receive('call-accept', { callId, media: 'av' }, A.id)
    await flushCrypto()
    room.peerStream(makeFakeMediaStream(['audio', 'video']), A.id, { callId, kind: 'call' })
    await flushCrypto()
    const active = extended.calls.snapshot()
    expect(active.sessions[A.id]).toMatchObject({ phase: 'active', grantedMedia: 'av' })
    expect(active.media[A.id]?.local).not.toBeNull()
    expect(active.media[A.id]?.remote).not.toBeNull()
    expect(active.micEnabled).toBe(true)
    expect(active.cameraEnabled).toBe(true)

    // The honest refusal outcomes: a second call while live is 'in-call'.
    await expect(extended.calls.place(A.id, 'audio')).resolves.toEqual({ ok: false, reason: 'in-call' })
  })

  it('media capture refusal resolves the typed media-unavailable outcome (nothing was sent)', async () => {
    const { room } = await joinWithPeerA()
    const extended = withCalls(client)
    failMedia = true
    await expect(extended.calls.place(A.id, 'av')).resolves.toEqual({
      ok: false,
      reason: 'media-unavailable',
    })
    expect(room.action('call-invite').sends).toHaveLength(0)
    expect(extended.calls.snapshot().livePeerId).toBeNull()
  })

  it('decline latches the cooldown; the refused hangup is an idempotent false', async () => {
    const { room } = await joinWithPeerA()
    const extended = withCalls(client)
    const callId = (await (async () => {
      await extended.calls.place(A.id, 'audio')
      return (room.action('call-invite').sends.at(-1)?.data as { callId: string }).callId
    })())
    // The peer declines: the ring ends with the typed reason.
    room.receive('call-decline', { callId, reason: 'declined' }, A.id)
    await flushCrypto()
    const ended = extended.calls.snapshot().sessions[A.id]
    expect(ended).toMatchObject({ phase: 'ended', endReason: 'declined' })
    expect(anyLiveTrack()).toBe(false) // the capture was rolled back
    // A re-place inside the cooldown is refused.
    await expect(extended.calls.place(A.id, 'audio')).resolves.toEqual({ ok: false, reason: 'cooldown' })
    // Hanging up a live-less peer is false.
    expect(extended.calls.hangup('nobody')).toBe(false)
  })

  it('an inbound invite surfaces as ringing-in; decline answers with the reason', async () => {
    const { room } = await joinWithPeerA()
    const extended = withCalls(client)
    const callId = crypto.randomUUID()
    room.receive('call-invite', { callId, media: 'audio' }, A.id)
    await flushCrypto()
    expect(extended.calls.snapshot().sessions[A.id]).toMatchObject({
      phase: 'ringing-in',
      direction: 'in',
      requestedMedia: 'audio',
    })
    expect(extended.calls.decline(A.id, 'busy')).toBe(true)
    const decline = room.action('call-decline').sends.at(-1)
    expect(decline?.options?.target).toBe(A.id)
    expect(decline?.data).toEqual({ callId, reason: 'busy' })
  })
})

// ---------------------------------------------------------------------------
// THE track-teardown wiring (the issue's hard requirement)
// ---------------------------------------------------------------------------

describe('track teardown (hangup / leave / destroy / panic)', () => {
  it('local hang-up stops every live track', async () => {
    const { room } = await joinWithPeerA()
    const extended = withCalls(client)
    await activeCallWithPeerA(room, extended.calls)
    expect(anyLiveTrack()).toBe(true)
    expect(extended.calls.hangup(A.id)).toBe(true)
    expect(anyLiveTrack()).toBe(false)
    expect(extended.calls.snapshot().sessions[A.id]).toMatchObject({ phase: 'ended', endReason: 'hung-up' })
  })

  it('room leave ends the bound call and stops every track', async () => {
    const { roomId, room } = await joinWithPeerA()
    const extended = withCalls(client)
    await activeCallWithPeerA(room, extended.calls)
    expect(anyLiveTrack()).toBe(true)
    await client.leaveRoom(roomId)
    expect(anyLiveTrack()).toBe(false)
    expect(extended.calls.snapshot().livePeerId).toBeNull()
  })

  it('client.destroy() ends every live call and stops every track', async () => {
    const { room } = await joinWithPeerA()
    const extended = withCalls(client)
    await activeCallWithPeerA(room, extended.calls)
    expect(anyLiveTrack()).toBe(true)
    extended.destroy()
    expect(anyLiveTrack()).toBe(false)
    // The whole client is inert after the destroy (the #434 rule).
    expect(() => extended.getRooms()).toThrowError(/destroyed/)
  })

  it('client.panic() sweeps every live call and stops every track', async () => {
    const { room } = await joinWithPeerA()
    const extended = withCalls(client)
    await activeCallWithPeerA(room, extended.calls)
    expect(anyLiveTrack()).toBe(true)
    await client.panic()
    expect(anyLiveTrack()).toBe(false)
  })

  it('the outgoing ring timeout records the honest hint and stops the capture', async () => {
    // The join's crypto waits need REAL timers; the ring clock is mocked
    // only after the setup settled (the ring timer arms inside place).
    await joinWithPeerA()
    const extended = withCalls(client)
    vi.useFakeTimers()
    try {
      const placed = await extended.calls.place(A.id, 'audio')
      expect(placed).toEqual({ ok: true })
      await vi.advanceTimersByTimeAsync(RING_TIMEOUT_MS + 100)
      expect(extended.calls.snapshot().hints[A.id]).toBe('timeout')
      expect(anyLiveTrack()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

// ---------------------------------------------------------------------------
// Preferences and devices
// ---------------------------------------------------------------------------

describe('quality and device preferences', () => {
  it('setQualityPreference updates the host settings record and the engine seam', async () => {
    const { room } = await joinWithPeerA()
    const extended = withCalls(client)
    extended.calls.setQualityPreference('low')
    expect(settingsHost.settings.callQuality).toBe('low')
    // The engine seam re-applied live: the snapshot's quality pref field.
    // (The per-peer rows need a ladder; the module-level pref is visible
    // through the engine snapshot once a call ladder exists.)
    await activeCallWithPeerA(room, extended.calls, 'av')
    expect(extended.calls.snapshot().quality[A.id]?.pref).toBe('low')
    extended.calls.setQualityPreference('auto')
    expect(settingsHost.settings.callQuality).toBe('auto')
    expect(extended.calls.snapshot().quality[A.id]?.pref).toBe('auto')
  })

  it('setPreferredDevices writes the pair together (never half-updated)', () => {
    const extended = withCalls(client)
    extended.calls.setPreferredDevices('cam-9', null)
    expect(settingsHost.settings.preferredCameraId).toBe('cam-9')
    expect(settingsHost.settings.preferredMicId).toBeNull()
    extended.calls.setPreferredDevices(null, 'mic-3')
    expect(settingsHost.settings.preferredCameraId).toBeNull()
    expect(settingsHost.settings.preferredMicId).toBe('mic-3')
  })

  it('devices() resolves through the engine’s enumeration seam', async () => {
    const extended = withCalls(client)
    manager.setMediaDeviceEnumerationSeam({
      listDevices: async () => [
        { kind: 'videoinput', deviceId: 'cam-1', label: 'Cam', groupId: 'g', toJSON: () => ({}) } as MediaDeviceInfo,
        { kind: 'audioinput', deviceId: 'mic-1', label: 'Mic', groupId: 'g', toJSON: () => ({}) } as MediaDeviceInfo,
        { kind: 'audiooutput', deviceId: 'spk-1', label: 'Spk', groupId: 'g', toJSON: () => ({}) } as MediaDeviceInfo,
      ],
      onDeviceChange: () => () => {},
    })
    const devices = await extended.calls.devices()
    expect(devices.cameras.map((device) => device.deviceId)).toEqual(['cam-1'])
    expect(devices.microphones.map((device) => device.deviceId)).toEqual(['mic-1'])
  })

  it('onDevicesChanged detaches with the destroy', async () => {
    const extended = withCalls(client)
    const fired: number[] = []
    manager.setMediaDeviceEnumerationSeam({
      listDevices: async () => [],
      onDeviceChange: (cb: () => void) => {
        windowSet.add(cb)
        return () => {
          windowSet.delete(cb)
        }
      },
    })
    const windowSet = new Set<() => void>()
    extended.calls.onDevicesChanged(() => void fired.push(fired.length))
    expect(windowSet.size).toBe(1)
    extended.destroy()
    expect(windowSet.size).toBe(0) // the relay subscription detached
  })
})
