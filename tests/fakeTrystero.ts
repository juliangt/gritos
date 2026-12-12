import { vi } from 'vitest'
import type { RoomError, SelfInfo } from '@trystero-p2p/nostr'
import * as manager from '../src/lib/p2p/roomManager'
import {
  computeFingerprint,
  exportRawPublicKey,
  generateSessionKeypair,
} from '../src/lib/crypto/identity'

/**
 * Fake Trystero layer for tests: captures the joinRoom config/roomId,
 * exposes the room instance with its registered actions, and lets tests
 * drive peer join/leave, inbound action messages and typed room errors.
 * Injected through the roomManager's `setJoinRoomFactory` seam — the real
 * @trystero-p2p/nostr module is never contacted (only its TYPES are
 * imported, compile-time alone).
 *
 * Issue #142 — models the 0.27 listener API: `getSelf()` resolves a fixed
 * endpoint identity (constant peerId so existing `manager.getSelfPeerId()`
 * call sites stay valid), and every listener is SUBSCRIBE-style —
 * `action.onMessage(handler)` / `room.onPeerJoin(handler)` return the
 * unsubscribe function, exactly like the real `MessageAction`/`Room`
 * handles (the 0.26 null-assignable properties are gone).
 *
 * Issue #295 (task 2) — `room.onError(handler)` follows the same
 * subscribe-style discipline, and tests fire typed errors through the
 * `peerConnectFailed` / `handshakeFailed` helpers, whose payload shapes
 * mirror the installed library's (@trystero-p2p/core 0.27, types.d.mts:
 * `peer-connect-failed` carries `peerId` + `turnConfigured: boolean`;
 * `handshake-failed` carries `peerId`; both carry message/appId/roomId).
 *
 * Issue #320 (task 2) — the media half the call engine rides:
 * `getPeers()` returns the `PeerInfo`-shaped map (populated on `peerJoin`,
 * connection null until a test drives `setPeerConnection`),
 * `addStream`/`removeStream` record into public arrays, and
 * `onPeerStream(handler)` is subscribe-style with the `peerStream(...)`
 * driver firing it (stream + `{peerId, userId, metadata}` context). The
 * `makeFakeRtcConnection` helper shapes an `RTCPeerConnection`-like object —
 * a canned `getStats()` bag in the parsed `StatsLike` form, one video sender
 * whose `getParameters`/`setParameters` the tests inspect — so the call
 * engine's tier application and stats loop run against plain records.
 */

/** The endpoint peerId every fake room reports through `getSelf()`. */
export const FAKE_SELF_PEER_ID = 'fake-self-peer-id'

/** The stable `userId` the fake rooms report through `getSelf()`. */
export const FAKE_USER_ID = 'fake-user-id'

/** MessageContext-shaped delivery context the fake hands to handlers. */
export interface FakeMessageContext {
  peerId: string
  userId: string
  roles: string[]
}

/** PeerJoinContext-shaped context the fake hands to peer-join handlers. */
export interface FakePeerJoinContext {
  peerId: string
  userId: string
  roles: string[]
}

/** PeerLeaveContext-shaped context the fake hands to peer-leave handlers. */
export interface FakePeerLeaveContext {
  peerId: string
  userId: string
}

/** Placeholder appId the fake stamps on room errors (never contacted). */
export const FAKE_APP_ID = 'fake-app-id'

export interface SendRecord {
  data: unknown
  options?: { target?: string | string[] | null }
}

/**
 * Issue #320 (task 2) — the media/RTC record shapes: `addStream`/
 * `removeStream` payloads (stream ref plus the directed options) and the
 * `PeerInfo`-shaped entries `getPeers()` returns (connection null until a
 * test drives `setPeerConnection`).
 */
export interface FakeStreamAddRecord {
  stream: unknown
  options?: { target?: string; metadata?: unknown }
}

export interface FakePeerInfo {
  userId: string
  connection: FakeRtcConnection | null
  direct: boolean
  hops: number
  roles: string[]
}

/**
 * Issue #320 (task 2) — an `RTCPeerConnection`-shaped fake: `getStats()`
 * resolves the canned `stats` bag wrapped in the `forEach((entry, id))`
 * form `statsReportToRecord` flattens (plain `StatsLike` records — the same
 * shape the #295/#321 samplers consume), and `getSenders()` returns one
 * VIDEO sender whose `getParameters()` produces a fresh `{encodings: [{}]}`
 * per call and whose `setParameters` is a recorded mock — the tier ladder's
 * ceilings are asserted through its calls. A no-sender variant (audio-only
 * calls) passes `senders: []`.
 */
export interface FakeRtcSender {
  track: { kind: string } | null
  getParameters: () => { encodings: { maxBitrate?: number }[]; degradationPreference?: string }
  setParameters: (parameters: { encodings: { maxBitrate?: number }[] }) => Promise<void>
}

export interface FakeRtcConnection {
  connectionState: string
  /** The canned parsed report; tests swap it between loop ticks. */
  stats: Record<string, Record<string, unknown>>
  getStats: () => Promise<{ forEach: (callback: (entry: unknown, id: string) => void) => void }>
  getSenders: () => FakeRtcSender[]
  /** The recorded `setParameters` calls (the applied ceilings). */
  parameterCalls: { encodings: { maxBitrate?: number }[]; degradationPreference?: string }[]
}

export function makeFakeRtcConnection(
  overrides: { stats?: Record<string, Record<string, unknown>>; senders?: FakeRtcSender[] } = {},
): FakeRtcConnection {
  const parameterCalls: FakeRtcConnection['parameterCalls'] = []
  const senders: FakeRtcSender[] =
    overrides.senders ??
    [
      {
        track: { kind: 'video' },
        getParameters: () => ({ encodings: [{}], degradationPreference: undefined }),
        setParameters: async (parameters) => {
          parameterCalls.push(parameters)
        },
      },
    ]
  const connection: FakeRtcConnection = {
    connectionState: 'connected',
    stats: overrides.stats ?? {},
    getStats: async () => ({
      forEach: (callback) => {
        // Read through the LIVE property: tests swap the canned report
        // between loop ticks.
        for (const [id, entry] of Object.entries(connection.stats)) callback(entry, id)
      },
    }),
    getSenders: () => senders,
    parameterCalls,
  }
  return connection
}

export interface FakeAction {
  name: string
  sends: SendRecord[]
  send: (data: unknown, options?: SendRecord['options']) => Promise<void>
  /**
   * 0.27 subscribe-style API: registers the receive handler and returns the
   * unsubscribe function. The fake keeps one handler per action (the last
   * registration wins), matching how the manager wires each action once.
   */
  onMessage: (handler: (data: unknown, context: FakeMessageContext) => unknown) => () => void
  /** The currently registered handler (null after an unsubscribe). */
  messageHandler: ((data: unknown, context: FakeMessageContext) => unknown) | null
}

export class FakeTrysteroRoom {
  readonly actions = new Map<string, FakeAction>()
  readonly selfInfo: SelfInfo
  readonly leave = vi.fn(async () => {})
  /**
   * Issue #389 — the library's park lot for payloads reassembled under an
   * action name with no local handler (the old-build receive state;
   * `receiveUnregistered` writes it). Never drained: the real library only
   * delivers parked payloads if the action registers later, which never
   * happens within a test.
   */
  readonly pendingActionPayloads: Record<string, unknown> = {}
  private readonly roomId: string
  private readonly peerJoinHandlers = new Set<(context: FakePeerJoinContext) => unknown>()
  private readonly peerLeaveHandlers = new Set<(context: FakePeerLeaveContext) => unknown>()
  private readonly peerStreamHandlers = new Set<
    (stream: unknown, context: { peerId: string; userId: string; metadata?: unknown }) => unknown
  >()
  private readonly errorHandlers = new Set<(error: RoomError) => unknown>()
  /**
   * Issue #320 (task 2) — the peers `getPeers()` reports, keyed by transport
   * peerId; populated on `peerJoin` (connection null), dropped on
   * `peerLeave`, and `setPeerConnection` drives the RTC leg tests sample.
   */
  private readonly peers = new Map<string, FakePeerInfo>()
  /** Issue #320 (task 2) — every recorded targeted `addStream`. */
  readonly streamAdds: FakeStreamAddRecord[] = []
  /** Issue #320 (task 2) — every recorded targeted `removeStream`. */
  readonly streamRemoves: FakeStreamAddRecord[] = []
  /**
   * Test-only hook (issue #45): when true, every send still records its
   * attempt but rejects, simulating a data channel that closed mid-flight.
   */
  failSends = false

  constructor(roomId: string) {
    this.roomId = roomId
    this.selfInfo = {
      peerId: FAKE_SELF_PEER_ID,
      userId: FAKE_USER_ID,
      identityPersistence: 'none',
      roomId,
      baseRoomId: roomId,
      isAdmin: false,
      roles: [],
    }
  }

  /** 0.27 endpoint identity — local crypto/IndexedDB only, so never rejects. */
  getSelf(): Promise<SelfInfo> {
    return Promise.resolve(this.selfInfo)
  }

  makeAction(name: string): FakeAction {
    if (this.actions.has(name)) throw new Error(`action re-registered: ${name}`)
    const action: FakeAction = {
      name,
      sends: [],
      send: async (data, options) => {
        action.sends.push({ data, options })
        if (this.failSends) throw new Error(`fake channel closed: ${name}`)
      },
      onMessage: (handler) => {
        action.messageHandler = handler
        return () => {
          if (action.messageHandler === handler) action.messageHandler = null
        }
      },
      messageHandler: null,
    }
    this.actions.set(name, action)
    return action
  }

  action(name: string): FakeAction {
    const action = this.actions.get(name)
    if (action === undefined) throw new Error(`action not registered: ${name}`)
    return action
  }

  /**
   * Issue #320 (task 2) — the `PeerInfo`-shaped peer map the call engine and
   * the stats samplers read (connection null until a test sets one).
   */
  getPeers(): Record<string, FakePeerInfo> {
    const record: Record<string, FakePeerInfo> = {}
    for (const [peerId, peer] of this.peers) record[peerId] = peer
    return record
  }

  /** Test driver: attaches (or detaches) a peer's fake RTC connection. */
  setPeerConnection(peerId: string, connection: FakeRtcConnection | null): void {
    const peer = this.peers.get(peerId)
    if (peer !== undefined) peer.connection = connection
  }

  /** 0.27 subscribe-style peer-join listener; returns the unsubscribe fn. */
  onPeerJoin(handler: (context: FakePeerJoinContext) => unknown): () => void {
    this.peerJoinHandlers.add(handler)
    return () => {
      this.peerJoinHandlers.delete(handler)
    }
  }

  /** 0.27 subscribe-style peer-leave listener; returns the unsubscribe fn. */
  onPeerLeave(handler: (context: FakePeerLeaveContext) => unknown): () => void {
    this.peerLeaveHandlers.add(handler)
    return () => {
      this.peerLeaveHandlers.delete(handler)
    }
  }

  peerJoin(peerId: string): void {
    if (!this.peers.has(peerId)) {
      this.peers.set(peerId, { userId: FAKE_USER_ID, connection: null, direct: true, hops: 0, roles: [] })
    }
    for (const handler of [...this.peerJoinHandlers]) {
      handler({ peerId, userId: FAKE_USER_ID, roles: [] })
    }
  }

  peerLeave(peerId: string): void {
    this.peers.delete(peerId)
    for (const handler of [...this.peerLeaveHandlers]) {
      handler({ peerId, userId: FAKE_USER_ID })
    }
  }

  /**
   * Issue #320 (task 2) — 0.27 subscribe-style inbound-stream listener;
   * returns the unsubscribe fn, exactly like the real `Room.onPeerStream`
   * handle. Tests fire it through `peerStream(...)`.
   */
  onPeerStream(
    handler: (stream: unknown, context: { peerId: string; userId: string; metadata?: unknown }) => unknown,
  ): () => void {
    this.peerStreamHandlers.add(handler)
    return () => {
      this.peerStreamHandlers.delete(handler)
    }
  }

  /** Fires an inbound stream with the call's `{peerId, userId, metadata}` context. */
  peerStream(stream: unknown, peerId: string, metadata?: unknown): void {
    for (const handler of [...this.peerStreamHandlers]) {
      handler(stream, { peerId, userId: FAKE_USER_ID, metadata })
    }
  }

  /** Records the targeted media attach (the call engine's local leg). */
  addStream(stream: unknown, options?: { target?: string; metadata?: unknown }): Promise<void> {
    this.streamAdds.push({ stream, options })
    return Promise.resolve()
  }

  /** Records the targeted media detach (the call engine's teardown). */
  removeStream(stream: unknown, options?: { target?: string; metadata?: unknown }): void {
    this.streamRemoves.push({ stream, options })
  }

  /**
   * Issue #295 (task 2) — 0.27 subscribe-style typed-error listener; returns
   * the unsubscribe fn, exactly like the real `Room.onError` handle.
   */
  onError(handler: (error: RoomError) => unknown): () => void {
    this.errorHandlers.add(handler)
    return () => {
      this.errorHandlers.delete(handler)
    }
  }

  /** Fires an already-typed room error at every registered handler. */
  emitError(error: RoomError): void {
    for (const handler of [...this.errorHandlers]) {
      handler(error)
    }
  }

  /**
   * Fires the library's SDP-exchanged-but-never-connected failure (issue
   * #295's CGNAT/firewall evidence). Payload mirrors the installed
   * @trystero-p2p/core 0.27 shape (signal-handler.mjs `reportSdpFailure`):
   * `turnConfigured` is the library's own read of the room config.
   */
  peerConnectFailed(peerId: string, turnConfigured = false): void {
    this.emitError({
      code: 'peer-connect-failed',
      peerId,
      turnConfigured,
      message: `could not connect to peer ${peerId} after exchanging SDP; ${
        turnConfigured
          ? 'verify TURN server URLs and credentials'
          : 'configure TURN via turnConfig or rtcConfig.iceServers'
      }`,
      appId: FAKE_APP_ID,
      roomId: this.roomId,
    })
  }

  /**
   * Fires the library's identity-handshake failure. Payload mirrors the
   * installed @trystero-p2p/core 0.27 shape (room.mjs handshake manager):
   * `peerId` plus the failure reason as `cause` — no `turnConfigured`.
   */
  handshakeFailed(peerId: string): void {
    this.emitError({
      code: 'handshake-failed',
      peerId,
      message: 'handshake failed',
      cause: new Error(`fake handshake trouble: ${peerId}`),
      appId: FAKE_APP_ID,
      roomId: this.roomId,
    })
  }

  receive(name: string, data: unknown, peerId: string): void {
    const handler = this.action(name).messageHandler
    if (handler === null) throw new Error(`no onMessage registered for ${name}`)
    handler(data, { peerId, userId: FAKE_USER_ID, roles: [] })
  }

  /**
   * Issue #389 — delivers a payload the way the REAL library's handleData
   * does for an action whose handler is NOT registered locally (the exact
   * receive state of an old build receiving a newer build's named action):
   * the chunks still reassemble, but the reassembled payload PARKS in
   * `pendingActionPayloads[type]` — no handler fires, nothing throws
   * (action-wire.mjs :142-177, the spike analysis quoted at the
   * registration site in roomManager). Unlike `receive`, which throws on a
   * missing handler to guard test typos, this models the library's silence.
   */
  receiveUnregistered(name: string, data: unknown): void {
    this.pendingActionPayloads[name] = data
  }

  lastSend(name: string): SendRecord {
    const sends = this.action(name).sends
    if (sends.length === 0) throw new Error(`no sends recorded for ${name}`)
    return sends[sends.length - 1]
  }
}

export function createFakeTrystero() {
  const rooms: FakeTrysteroRoom[] = []
  const configs: { config: unknown; roomId: string }[] = []
  const joinRoomFn = vi.fn((config: unknown, roomId: string) => {
    const room = new FakeTrysteroRoom(roomId)
    configs.push({ config, roomId })
    rooms.push(room)
    return room
  })
  return { joinRoomFn, rooms, configs }
}

/** Creates the fake and installs it as the manager's joinRoom factory. */
export function installFakeTrystero(): ReturnType<typeof createFakeTrystero> {
  const fake = createFakeTrystero()
  manager.setJoinRoomFactory(fake.joinRoomFn as unknown as manager.TrysteroJoinRoom)
  return fake
}

// ---------------------------------------------------------------------------
// Issue #320 (task 3) — structural fake media streams for the call tests
// ---------------------------------------------------------------------------

/**
 * A structural fake media track: the exact surface the call engine touches
 * (`kind`/`enabled`/`stop()`/`applyConstraints()`), so the injected media
 * factory in any suite stays structural (the roomManager R1 discipline).
 */
export interface FakeMediaTrack {
  kind: 'audio' | 'video'
  enabled: boolean
  stop: ReturnType<typeof vi.fn>
  applyConstraints: ReturnType<typeof vi.fn>
}

/** A structural fake MediaStream over fake tracks (the engine's view). */
export interface FakeMediaStream {
  tracks: FakeMediaTrack[]
  getTracks: () => FakeMediaTrack[]
  getAudioTracks: () => FakeMediaTrack[]
  getVideoTracks: () => FakeMediaTrack[]
}

/** One fake track of `kind` (enabled, stop/applyConstraints recorded). */
export function makeFakeMediaTrack(kind: 'audio' | 'video'): FakeMediaTrack {
  return { kind, enabled: true, stop: vi.fn(), applyConstraints: vi.fn(async () => {}) }
}

/** A fake stream carrying one track per entry of `kinds`, in order. */
export function makeFakeMediaStream(kinds: ('audio' | 'video')[]): FakeMediaStream {
  const tracks = kinds.map(makeFakeMediaTrack)
  return {
    tracks,
    getTracks: () => [...tracks],
    getAudioTracks: () => tracks.filter((track) => track.kind === 'audio'),
    getVideoTracks: () => tracks.filter((track) => track.kind === 'video'),
  }
}

// ---------------------------------------------------------------------------
// Issue #93 (spec §12.1) — v2-capable fake remote peers
// ---------------------------------------------------------------------------

/**
 * A fake remote peer's cryptographic material: the long-lived identity
 * keypair (announced via `keys`) plus a session-ephemeral one (announced
 * via `ephkeys`), each with its raw public key and fingerprint — exactly
 * what a v2-capable build announces when joining.
 */
export interface FakeRemotePeer {
  id: string
  keypair: CryptoKeyPair
  rawPublicKey: Uint8Array
  fingerprint: string
  ephKeypair: CryptoKeyPair
  ephRawKey: Uint8Array
  ephFingerprint: string
}

/** Generates a full v2-capable remote peer under a fixed Trystero peerId. */
export async function makeFakeRemotePeer(id: string): Promise<FakeRemotePeer> {
  const keypair = await generateSessionKeypair()
  const rawPublicKey = await exportRawPublicKey(keypair.publicKey)
  const ephKeypair = await generateSessionKeypair()
  const ephRawKey = await exportRawPublicKey(ephKeypair.publicKey)
  return {
    id,
    keypair,
    rawPublicKey,
    fingerprint: await computeFingerprint(rawPublicKey),
    ephKeypair,
    ephRawKey,
    ephFingerprint: await computeFingerprint(ephRawKey),
  }
}

/**
 * Introduces `peer` into `room` the way a v2-capable build does (issue #93,
 * spec §12.1): peer join + presence + identity `keys` + session-ephemeral
 * `ephkeys` (65 bytes) announces. With `announceEphemeral: false` the peer
 * models a legacy (v1) build that never announces `ephkeys` — the explicit
 * mixed-version state the manager must surface instead of hiding.
 */
export async function fakePeerJoins(
  room: FakeTrysteroRoom,
  peer: FakeRemotePeer,
  options: { nick?: string; announceEphemeral?: boolean } = {},
): Promise<void> {
  room.peerJoin(peer.id)
  room.receive('presence', { nick: options.nick ?? 'peer', fp: peer.fingerprint }, peer.id)
  room.receive('keys', peer.rawPublicKey, peer.id)
  if (options.announceEphemeral !== false) {
    room.receive('ephkeys', peer.ephRawKey, peer.id)
  }
}
