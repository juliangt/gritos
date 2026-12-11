import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PeerInfo } from '@trystero-p2p/nostr'
import * as manager from '../src/lib/p2p/roomManager'
import * as files from '../src/lib/p2p/fileTransfer'
import type { FileMeta } from '../src/lib/p2p/fileTransfer'
import { RING_TIMEOUT_MS } from '../src/lib/p2p/call'
import {
  isSignalChannelJoined,
  resetSignalChannelForTests,
  sendSignalDmTyping,
  setGlobalDmEnabled,
} from '../src/lib/p2p/signalChannel'
import { deriveSignalRoomId } from '../src/lib/p2p/signalChannelConstants'
import type { Envelope } from '../src/lib/p2p/protocol'
import { canonicalFingerprint, clearDmKeyCache } from '../src/lib/crypto/dm'
import {
  FAKE_SELF_PEER_ID,
  fakePeerJoins,
  installFakeTrystero,
  makeFakeRemotePeer,
  type FakeRemotePeer,
  type FakeTrysteroRoom,
} from './fakeTrystero'
import { emptyStatsCounters } from '../src/lib/p2p/statsHud'
import { useAppStore } from '../src/stores/useAppStore'

/**
 * Issue #321 (task 2) — the engine instrumentation, driven over the fake
 * Trystero mesh (the roomManager suite's mold): the action shims count every
 * payload that crosses the wire exactly once, at dispatch/delivery time
 * (totals + DM split per open decision 2, control as the one aggregate
 * row), the wire-byte sampling lands `getStats()` selected-pair readings
 * through the #295 parsed-report discipline, the §12.4 file-transfer records
 * fold into the file counters (completions with application bytes; endings
 * count-only; rejected/invalid offers into the failed row), the sweeps (room
 * leave, panic wipe, identity regeneration, test reset) reset everything,
 * and the R4/R6 gate keeps HUD-off at zero work beyond the boolean check.
 * Real timers: the DM/file paths chain real Web Crypto threadpool roundtrips
 * the fake timers do not pump (the roomManagerDm suite's reasoning). The
 * FOLD is the unit of death (R2): a conversation's counters live and die
 * with it, so a room leave drops its whole row from the totals.
 */

let fake: ReturnType<typeof installFakeTrystero>
let A: FakeRemotePeer
let SIGNAL_ID: string

beforeEach(async () => {
  fake = installFakeTrystero()
  clearDmKeyCache()
  A = await makeFakeRemotePeer('peer-a')
  SIGNAL_ID = await deriveSignalRoomId()
})

afterEach(() => {
  resetSignalChannelForTests()
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  vi.restoreAllMocks()
})

/** Lets the async crypto/store tails (ECDH → HKDF → AES-GCM) settle. */
function flushCrypto(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 60))
}

function lastRoom(): FakeTrysteroRoom {
  const room = fake.rooms[fake.rooms.length - 1]
  if (room === undefined) throw new Error('no fake room joined')
  return room
}

/** Joins the manager into `name` and introduces the v2-capable peer A. */
async function joinWithPeerA(
  name = 'lobby',
): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
  const connection = await manager.joinRoom(name)
  const room = lastRoom()
  await fakePeerJoins(room, A, { nick: 'zorro-bravo' })
  await flushCrypto()
  return { roomId: connection.roomId, room }
}

/** A well-formed room chat envelope from A (the roomManager suite mold). */
function chatEnvelopeFromA(overrides: Partial<Envelope> = {}): Envelope {
  return {
    v: 1,
    id: crypto.randomUUID(),
    ts: Date.now(),
    from: A.id,
    nick: 'zorro-bravo',
    kind: 'chat',
    enc: false,
    iv: null,
    body: 'hola',
    ...overrides,
  }
}

/** A §9.2-shaped dm envelope whose body no handler can open (the count
 * happens at the shim, before any handler validation — delivery time). */
function dmEnvelopeFromA(): Envelope {
  return {
    v: 3,
    id: crypto.randomUUID(),
    ts: Date.now(),
    from: A.id,
    nick: 'zorro-bravo',
    kind: 'dm',
    to: FAKE_SELF_PEER_ID,
    enc: false,
    iv: null,
    body: 'not-a-real-seal',
  }
}

// ---------------------------------------------------------------------------
// Wire-byte fixtures (the transportStats/getRoomTransport test mold)
// ---------------------------------------------------------------------------

/** Builds a PeerInfo as the typed library surface hands it over. */
function fakePeer(connection: RTCPeerConnection | null): PeerInfo {
  return { userId: 'user-a', connection, direct: true, hops: 1, roles: [] }
}

/** A minimal RTCStatsReport stand-in: the id → entry forEach the parser uses. */
function fakeReport(entries: [string, Record<string, unknown>][]): RTCStatsReport {
  return {
    forEach: (callback: (value: unknown, key: string) => void) => {
      for (const [key, value] of entries) callback(value, key)
    },
  } as unknown as RTCStatsReport
}

/** A selected pair with resolvable host candidates and the given totals. */
function bytesEntries(sent: number, received: number): [string, Record<string, unknown>][] {
  return [
    [
      'pair-1',
      {
        type: 'candidate-pair',
        state: 'succeeded',
        selected: true,
        currentRoundTripTime: 0.04,
        bytesSent: sent,
        bytesReceived: received,
        localCandidateId: 'local-cand',
        remoteCandidateId: 'remote-cand',
      },
    ],
    ['local-cand', { type: 'local-candidate', candidateType: 'host' }],
    ['remote-cand', { type: 'remote-candidate', candidateType: 'host' }],
  ]
}

/** Grafts the fake room a getPeers surface modeling the given peers. */
function installPeers(room: FakeTrysteroRoom, peers: Record<string, PeerInfo>): void {
  ;(room as unknown as { getPeers?: () => Record<string, PeerInfo> }).getPeers = () => peers
}

/** A peer whose connection reports the given selected-pair byte totals. */
function peerWithBytes(sent: number, received: number, overrides: Record<string, unknown> = {}): PeerInfo {
  const entries = bytesEntries(sent, received).map(
    ([id, entry]) => [id, { ...entry, ...overrides }] as [string, Record<string, unknown>],
  )
  const connection = {
    getStats: () => Promise.resolve(fakeReport(entries)),
  } as unknown as RTCPeerConnection
  return fakePeer(connection)
}

// ---------------------------------------------------------------------------
// File-transfer fixtures (the fileTransfer suite mold, public-room mode)
// ---------------------------------------------------------------------------

const CHUNK_PAYLOAD = files.FILE_CHUNK_PAYLOAD_BYTES

function metaFor(size: number, id: string): FileMeta {
  return {
    id,
    name: 'a.bin',
    size,
    mime: '',
    chunks: Math.ceil(size / CHUNK_PAYLOAD),
    enc: false,
  }
}

/** The §12.4 frame prefix: first 8 bytes of SHA-256(meta id). */
function fileIdOf(metaId: string): Promise<Uint8Array> {
  return crypto.subtle
    .digest('SHA-256', new TextEncoder().encode(metaId))
    .then((digest) => new Uint8Array(digest).slice(0, 8))
}

function makeFrame(fileId: Uint8Array, seq: number, payload: Uint8Array): Uint8Array {
  const frame = new Uint8Array(12 + payload.length)
  frame.set(fileId, 0)
  new DataView(frame.buffer).setUint32(8, seq, false)
  frame.set(payload, 12)
  return frame
}

// ---------------------------------------------------------------------------
// The gate (R4/R6 — HUD off = zero work beyond the check)
// ---------------------------------------------------------------------------

describe('the enable gate (issue #321 R4/R6)', () => {
  it('defaults OFF: traffic and sampling leave the snapshot at honest zeros', async () => {
    const { room, roomId } = await joinWithPeerA()
    manager.sendChat(roomId, 'hola')
    room.receive('chat', chatEnvelopeFromA(), A.id)
    room.receive('typing', { on: true }, A.id)
    installPeers(room, { [A.id]: peerWithBytes(1000, 2000) })
    await manager.sampleStatsWireBytes()

    const s = manager.getStatsSnapshot()
    expect(s.counters).toEqual(emptyStatsCounters())
    expect(s.rooms).toStrictEqual({})
    expect('wireBytes' in s).toBe(false)
  })

  it('a mid-session disable freezes the state and resets nothing; re-enable resumes', async () => {
    const { room, roomId } = await joinWithPeerA()
    manager.setStatsHudEnabled(true)
    manager.sendChat(roomId, 'uno')
    room.receive('chat', chatEnvelopeFromA(), A.id)
    expect(manager.getStatsSnapshot().counters.messagesOut).toBe(1)
    expect(manager.getStatsSnapshot().counters.messagesIn).toBe(1)

    manager.setStatsHudEnabled(false)
    manager.sendChat(roomId, 'dos')
    room.receive('chat', chatEnvelopeFromA({ id: crypto.randomUUID() }), A.id)
    installPeers(room, { [A.id]: peerWithBytes(5, 5) })
    await manager.sampleStatsWireBytes()
    // Frozen, not reset: the pre-disable counts stand, nothing moved (the
    // fold keeps its shape; sampling is gated so no wire reading lands).
    expect(manager.getStatsSnapshot().counters.messagesOut).toBe(1)
    expect(manager.getStatsSnapshot().counters.messagesIn).toBe(1)
    expect(manager.getStatsSnapshot().rooms[roomId]?.counters.messagesOut).toBe(1)
    expect(manager.getStatsSnapshot().rooms[roomId]?.peers).toStrictEqual({})

    manager.setStatsHudEnabled(true)
    manager.sendChat(roomId, 'tres')
    expect(manager.getStatsSnapshot().counters.messagesOut).toBe(2)
  })

  it('HUD-off file endings and offer drops count nothing either', async () => {
    const { room } = await joinWithPeerA()
    manager.setStatsHudEnabled(false)
    room.receive('file-meta', metaFor(10, 'meta-x'), A.id)
    expect(files.declineFileTransfer(`peer-a:meta-x`)).toBe(true)
    room.receive('file-meta', { garbage: true }, A.id)
    expect(manager.getStatsSnapshot().counters.filesFailed).toBe(0)
    expect(manager.getStatsSnapshot().counters.filesAborted).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Message + control counters (the room-swarm action shims)
// ---------------------------------------------------------------------------

describe('message and control counters (issue #321 task 2, room swarm)', () => {
  it('chat counts as a message both ways; the payload still crosses once', async () => {
    const { room, roomId } = await joinWithPeerA()
    manager.setStatsHudEnabled(true)
    const envelope = manager.sendChat(roomId, 'hola desde B')
    expect(envelope).not.toBeNull()
    expect(room.action('chat').sends).toHaveLength(1)
    room.receive('chat', chatEnvelopeFromA(), A.id)
    const s = manager.getStatsSnapshot()
    expect(s.counters.messagesOut).toBe(1)
    expect(s.counters.dmMessagesOut).toBe(0)
    expect(s.counters.messagesIn).toBe(1)
    expect(s.counters.dmMessagesIn).toBe(0)
  })

  it('a DM counts the total AND the DM split, out and in', async () => {
    const { room } = await joinWithPeerA()
    manager.setStatsHudEnabled(true)
    expect(manager.openDmChannel(A.id)).toBe(true)
    const envelope = await manager.sendDm(A.id, 'hola en privado')
    expect(envelope).not.toBeNull()
    // Delivery-time counting: the inbound dm envelope counts at the shim,
    // before any handler validation (this body is not a real seal).
    room.receive('dm', dmEnvelopeFromA(), A.id)
    const s = manager.getStatsSnapshot()
    expect(s.counters.dmMessagesOut).toBe(1)
    expect(s.counters.messagesOut).toBe(1)
    expect(s.counters.dmMessagesIn).toBe(1)
    expect(s.counters.messagesIn).toBe(1)
  })

  it('control traffic is the one aggregate row: typing and the ping/pong pair', async () => {
    const { room, roomId } = await joinWithPeerA()
    manager.setStatsHudEnabled(true)
    manager.sendTyping(roomId, true)
    room.receive('typing', { on: true }, A.id)
    room.receive('ping', { t: 1234 }, A.id) // the handler answers a pong
    const s = manager.getStatsSnapshot()
    expect(s.counters.controlOut).toBe(2) // the typing + the pong answer
    expect(s.counters.controlIn).toBe(2) // the typing + the ping
    expect(s.counters.messagesIn).toBe(0)
    expect(s.counters.messagesOut).toBe(0)
    expect(room.action('pong').sends).toHaveLength(1)
  })

  it('the directed join burst counts control-out; the peer intro counts control-in', async () => {
    const connection = await manager.joinRoom('lobby')
    const room = lastRoom()
    manager.setStatsHudEnabled(true)
    room.peerJoin(A.id)
    // The join burst: directed presence + keys + ephkeys to the joiner.
    room.receive('presence', { nick: 'zorro-bravo', fp: A.fingerprint }, A.id)
    room.receive('keys', A.rawPublicKey, A.id)
    room.receive('ephkeys', A.ephRawKey, A.id)
    await flushCrypto()
    const s = manager.getStatsSnapshot()
    expect(s.counters.controlOut).toBe(3)
    expect(s.counters.controlIn).toBe(3)
    expect(s.rooms[connection.roomId]?.counters.controlIn).toBe(3)
  })

  it('a queued send counts when its flush dispatches, not when parked', async () => {
    const connection = await manager.joinRoom('lobby')
    const room = lastRoom()
    manager.setStatsHudEnabled(true)
    manager.sendChat(connection.roomId, 'esperando')
    expect(manager.getStatsSnapshot().counters.messagesOut).toBe(0)
    room.peerJoin(A.id)
    await flushCrypto()
    expect(room.action('chat').sends).toHaveLength(1)
    expect(manager.getStatsSnapshot().counters.messagesOut).toBe(1)
  })

  it('two rooms fold independently; the totals sum over the folds', async () => {
    const first = await joinWithPeerA('lobby')
    manager.setStatsHudEnabled(true)
    manager.sendChat(first.roomId, 'en lobby')
    const second = await manager.joinRoom('otra')
    lastRoom().receive('chat', chatEnvelopeFromA({ id: crypto.randomUUID() }), A.id)
    const s = manager.getStatsSnapshot()
    expect(Object.keys(s.rooms)).toEqual([first.roomId, second.roomId])
    expect(s.rooms[first.roomId]?.counters.messagesOut).toBe(1)
    expect(s.rooms[second.roomId]?.counters.messagesIn).toBe(1)
    expect(s.counters.messagesOut).toBe(1)
    expect(s.counters.messagesIn).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// Wire-byte sampling (the #295 pass, parseWireBytes narrowing)
// ---------------------------------------------------------------------------

describe('sampleStatsWireBytes (issue #321 task 2)', () => {
  /** Joins a peer-introduced room, enables the HUD and lands one reading. */
  async function joinSampledRoom(): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
    const { roomId, room } = await joinWithPeerA()
    manager.setStatsHudEnabled(true)
    installPeers(room, { [A.id]: peerWithBytes(1000, 2000) })
    await manager.sampleStatsWireBytes()
    return { roomId, room }
  }

  it('a determinable report lands per-peer and aggregate bytes', async () => {
    const { roomId } = await joinSampledRoom()
    const s = manager.getStatsSnapshot()
    expect(s.rooms[roomId]?.peers).toStrictEqual({
      'peer-a': { bytesSent: 1000, bytesReceived: 2000 },
    })
    expect(s.rooms[roomId]?.wireBytes).toStrictEqual({
      bytesSent: 1000,
      bytesReceived: 2000,
      reset: false,
    })
    expect(s.wireBytes).toStrictEqual({ bytesSent: 1000, bytesReceived: 2000, reset: false })
  })

  it('growth continues the totals; a smaller report marks the reconnect reset', async () => {
    const { roomId, room } = await joinSampledRoom()
    installPeers(room, { [A.id]: peerWithBytes(3000, 4500) })
    await manager.sampleStatsWireBytes()
    expect(manager.getStatsSnapshot().rooms[roomId]?.wireBytes).toStrictEqual({
      bytesSent: 3000,
      bytesReceived: 4500,
      reset: false,
    })
    // A peer connection re-established: the counters went BACKWARDS — the
    // fresh basis surfaces with `reset: true`, never prev + new (R3).
    installPeers(room, { [A.id]: peerWithBytes(100, 200) })
    await manager.sampleStatsWireBytes()
    const s = manager.getStatsSnapshot()
    expect(s.rooms[roomId]?.peers['peer-a']).toStrictEqual({
      bytesSent: 100,
      bytesReceived: 200,
      reset: true,
    })
    expect(s.wireBytes).toStrictEqual({ bytesSent: 100, bytesReceived: 200, reset: true })
  })

  it('an undeterminable report omits the peer, never a guessed zero', async () => {
    const { roomId, room } = await joinSampledRoom()
    // Half a reading is not a reading.
    installPeers(room, { [A.id]: peerWithBytes(1000, 2000, { bytesSent: undefined }) })
    await manager.sampleStatsWireBytes()
    expect(manager.getStatsSnapshot().rooms[roomId]?.peers).toStrictEqual({})
    expect('wireBytes' in (manager.getStatsSnapshot().rooms[roomId] ?? {})).toBe(false)
    // A throwing getStats is the same honest omission.
    const throwing = {
      getStats: () => Promise.reject(new Error('stats unavailable')),
    } as unknown as RTCPeerConnection
    installPeers(room, { [A.id]: fakePeer(throwing) })
    await manager.sampleStatsWireBytes()
    expect(manager.getStatsSnapshot().rooms[roomId]?.peers).toStrictEqual({})
  })

  it('HUD off makes the pass a no-op beyond the gate check', async () => {
    const { room } = await joinWithPeerA()
    manager.setStatsHudEnabled(false)
    installPeers(room, { [A.id]: peerWithBytes(1000, 2000) })
    await expect(manager.sampleStatsWireBytes()).resolves.toBeUndefined()
    expect(manager.getStatsSnapshot().rooms).toStrictEqual({})
  })

  it('a departed peer drops its reading; the room row dies with the leave', async () => {
    const { roomId, room } = await joinSampledRoom()
    installPeers(room, {})
    await manager.sampleStatsWireBytes()
    expect(manager.getStatsSnapshot().rooms[roomId]?.peers).toStrictEqual({})
    await manager.leaveRoom(roomId)
    expect(manager.getStatsSnapshot().rooms[roomId]).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// File counters (the §12.4 record transitions)
// ---------------------------------------------------------------------------

describe('file counters (issue #321 task 2, the §12.4 records)', () => {
  it('a completed receive counts the file and its application bytes', async () => {
    const { roomId, room } = await joinWithPeerA()
    manager.setStatsHudEnabled(true)
    const meta = metaFor(10, 'meta-in')
    room.receive('file-meta', meta, A.id)
    expect(await files.acceptFileTransfer(`peer-a:meta-in`)).toBe(true)
    const fileId = await fileIdOf(meta.id)
    room.receive('file-chunk', makeFrame(fileId, 1, new Uint8Array(10)), A.id)
    await vi.waitFor(() => expect(files.getFileTransferRecord(`peer-a:meta-in`)?.state).toBe('done'))
    const s = manager.getStatsSnapshot()
    expect(s.counters.filesReceived).toBe(1)
    expect(s.counters.fileBytesReceived).toBe(10)
    expect(s.counters.filesSent).toBe(0)
    expect(s.rooms[roomId]?.counters.fileBytesReceived).toBe(10)
  })

  it('a completed send counts the file and its application bytes', async () => {
    const { roomId, room } = await joinWithPeerA()
    manager.setStatsHudEnabled(true)
    const outcome = await files.sendFileTransfer(
      roomId,
      A.id,
      new File([new Uint8Array(10)], 'a.bin'),
      'room',
    )
    if (!outcome.ok) throw new Error(`sendFileTransfer refused: ${outcome.reason}`)
    room.receive('file-ack', { id: outcome.id, nextSeq: 1, grant: 8 }, A.id)
    await vi.waitFor(() => expect(room.action('file-chunk').sends).toHaveLength(1))
    room.receive('file-ack', { id: outcome.id, nextSeq: 2, grant: 0 }, A.id)
    await expect(outcome.settled).resolves.toBe('done')
    const s = manager.getStatsSnapshot()
    expect(s.counters.filesSent).toBe(1)
    expect(s.counters.fileBytesSent).toBe(10)
    expect(s.counters.filesReceived).toBe(0)
  })

  it('a declined (rejected) offer counts into the failed row, not aborted', async () => {
    const { room } = await joinWithPeerA()
    manager.setStatsHudEnabled(true)
    room.receive('file-meta', metaFor(10, 'meta-rej'), A.id)
    expect(files.declineFileTransfer(`peer-a:meta-rej`)).toBe(true)
    const s = manager.getStatsSnapshot()
    expect(s.counters.filesFailed).toBe(1)
    expect(s.counters.filesAborted).toBe(0)
    expect(s.counters.fileBytesReceived).toBe(0)
  })

  it('an invalid offer (the drop-whole gate) counts into the failed row', async () => {
    const { room } = await joinWithPeerA()
    manager.setStatsHudEnabled(true)
    room.receive('file-meta', { garbage: true }, A.id)
    expect(manager.getStatsSnapshot().counters.filesFailed).toBe(1)
  })

  it('a cancel mid-transfer counts as an aborted ending, no bytes', async () => {
    const { room } = await joinWithPeerA()
    manager.setStatsHudEnabled(true)
    room.receive('file-meta', metaFor(10, 'meta-can'), A.id)
    expect(await files.acceptFileTransfer(`peer-a:meta-can`)).toBe(true)
    expect(files.cancelFileTransfer(`peer-a:meta-can`)).toBe(true)
    const s = manager.getStatsSnapshot()
    expect(s.counters.filesAborted).toBe(1)
    expect(s.counters.filesFailed).toBe(0)
    expect(s.counters.fileBytesReceived).toBe(0)
  })

  it('an ending fired BY the teardown dies with the room fold (the fold is the unit)', async () => {
    const { roomId, room } = await joinWithPeerA()
    manager.setStatsHudEnabled(true)
    room.receive('file-meta', metaFor(10, 'meta-gone'), A.id)
    expect(await files.acceptFileTransfer(`peer-a:meta-gone`)).toBe(true)
    await manager.leaveRoom(roomId) // the transfer fails locally (room-gone)
    const s = manager.getStatsSnapshot()
    // R2 — the conversation's fold (its counters included) dies with the
    // room in the same sweep: the room-gone failure belonged to the dying
    // conversation, so nothing lingers in the totals either.
    expect(s.rooms[roomId]).toBeUndefined()
    expect(s.counters.filesFailed).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Call counters (issue #342, task 3 — the call-transition folds)
// ---------------------------------------------------------------------------

/**
 * The call half of the stats engine, driven over the fakeTrystero mesh + a
 * fake media factory (the callEngine suite's mold, fake timers so the ring
 * timeouts fire on the mocked clock and the talk-time stamps are exact):
 * every transition class lands EXACTLY ONE call counter with the others at
 * zero, a completed call adds exactly `endedAt − activeAt` of talk time, a
 * call that never reached active adds none, the HUD-off gate keeps every
 * call transition silent, and the sweep passes drop the call counters with
 * the fold they live in (R2 — no counter outlives its conversation).
 */

/** The six call counters, read out of a stats snapshot for exact rows. */
function callCounters(): {
  callsPlaced: number
  callsAnswered: number
  callsDeclined: number
  callsMissed: number
  callsFailed: number
  callsTalkMs: number
} {
  const { counters } = manager.getStatsSnapshot()
  return {
    callsPlaced: counters.callsPlaced,
    callsAnswered: counters.callsAnswered,
    callsDeclined: counters.callsDeclined,
    callsMissed: counters.callsMissed,
    callsFailed: counters.callsFailed,
    callsTalkMs: counters.callsTalkMs,
  }
}

const ZERO_CALL_COUNTERS = {
  callsPlaced: 0,
  callsAnswered: 0,
  callsDeclined: 0,
  callsMissed: 0,
  callsFailed: 0,
  callsTalkMs: 0,
}

interface FakeCallTrack {
  kind: 'audio' | 'video'
  enabled: boolean
  stop: ReturnType<typeof vi.fn>
}

/** A structural MediaStream fake covering the surface the engine touches. */
function makeFakeCallStream(kinds: ('audio' | 'video')[]): MediaStream {
  const tracks: FakeCallTrack[] = kinds.map((kind) => ({ kind, enabled: true, stop: vi.fn() }))
  const byKind = (kind: 'audio' | 'video') => tracks.filter((track) => track.kind === kind)
  return {
    getTracks: () => [...tracks],
    getAudioTracks: () => byKind('audio'),
    getVideoTracks: () => byKind('video'),
    addTrack: () => {},
    removeTrack: () => {},
  } as unknown as MediaStream
}

/** Installs the fake capture factory (the R8 gesture seam). */
function installFakeCallMedia(): void {
  manager.setCallMediaStreamFactory((async (constraints: { audio: boolean; video: boolean }) => {
    const kinds: ('audio' | 'video')[] = []
    if (constraints.audio) kinds.push('audio')
    if (constraints.video) kinds.push('video')
    return makeFakeCallStream(kinds)
  }) as unknown as manager.CallMediaStreamFactory)
}

/** Places a call and refuses everything else, so rows read as facts. */
async function placeCallOk(room: FakeTrysteroRoom, peerId: string): Promise<string> {
  const outcome = await manager.placeCall(peerId, 'audio')
  if (!outcome.ok) throw new Error(`placeCall refused: ${outcome.reason}`)
  const sends = room.action('call-invite').sends
  const last = sends[sends.length - 1]
  if (last === undefined) throw new Error('no call-invite send recorded')
  return (last.data as { callId: string }).callId
}

/** Joins a room with peer A introduced (keys landed) and the gate ON. */
async function joinReady(
  name = 'lobby',
): Promise<{ roomId: string; room: FakeTrysteroRoom; peerId: string }> {
  const connection = await manager.joinRoom(name)
  const room = lastRoom()
  await fakePeerJoins(room, A, { nick: 'zorro-bravo' })
  // The keys landing signal is the store row (the callEngine suite's mold):
  // vi.waitFor pumps the fake-timer clock while the real crypto tail lands.
  await vi.waitFor(
    () =>
      expect(
        Object.values(useAppStore.getState().rooms)
          .flatMap((roomState) => roomState.peers)
          .find((stored) => stored.id === A.id)?.fingerprint,
      ).toBe(A.fingerprint),
    { timeout: 5_000 },
  )
  manager.setStatsHudEnabled(true)
  return { roomId: connection.roomId, room, peerId: A.id }
}

/** Drives an INBOUND call all the way to the active phase. */
async function establishInboundActiveCall(
  room: FakeTrysteroRoom,
  peerId: string,
  callId: string,
): Promise<void> {
  room.receive('call-invite', { callId, media: 'audio' }, peerId)
  expect(await manager.acceptCall(peerId)).toBe(true)
  room.peerStream(makeFakeCallStream(['audio']), peerId, { callId, kind: 'call' })
  expect(manager.getCallSnapshot().sessions[peerId]?.phase).toBe('active')
}

describe('call counters (issue #342, task 3)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    installFakeCallMedia()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  /** One transition class per row — exactly one counter, others at zero. */
  const transitions: {
    name: string
    drive: (room: FakeTrysteroRoom, peerId: string) => Promise<void>
    expected: Partial<ReturnType<typeof callCounters>>
  }[] = [
    {
      name: 'placing an outbound call counts placed (only)',
      drive: async (room, peerId) => {
        await placeCallOk(room, peerId)
      },
      expected: { callsPlaced: 1 },
    },
    {
      name: 'the remote declining the outbound ring counts declined on top of placed',
      drive: async (room, peerId) => {
        const callId = await placeCallOk(room, peerId)
        room.receive('call-decline', { callId, reason: 'declined' }, peerId)
      },
      expected: { callsPlaced: 1, callsDeclined: 1 },
    },
    {
      name: 'my decline of an inbound ring counts declined (only)',
      drive: async (room, peerId) => {
        room.receive('call-invite', { callId: 'call-in-1', media: 'audio' }, peerId)
        expect(manager.declineCall(peerId, 'declined')).toBe(true)
      },
      expected: { callsDeclined: 1 },
    },
    {
      name: 'the caller cancelling an inbound ring before an answer counts missed (only)',
      drive: async (room, peerId) => {
        room.receive('call-invite', { callId: 'call-in-2', media: 'audio' }, peerId)
        room.receive('call-cancel', { callId: 'call-in-2' }, peerId)
      },
      expected: { callsMissed: 1 },
    },
    {
      name: 'the caller-side ring timeout counts missed on top of placed',
      drive: async (room, peerId) => {
        await placeCallOk(room, peerId)
        await vi.advanceTimersByTimeAsync(RING_TIMEOUT_MS)
        expect(manager.getCallSnapshot().sessions[peerId]?.endReason).toBe('timeout')
      },
      expected: { callsPlaced: 1, callsMissed: 1 },
    },
    {
      name: 'the callee-side ring expiry counts missed (only)',
      drive: async (room, peerId) => {
        room.receive('call-invite', { callId: 'call-in-3', media: 'audio' }, peerId)
        await vi.advanceTimersByTimeAsync(RING_TIMEOUT_MS)
        expect(manager.getCallSnapshot().sessions[peerId]).toBeUndefined()
      },
      expected: { callsMissed: 1 },
    },
    {
      name: 'a peer departing mid-ring counts failed on top of placed',
      drive: async (room, peerId) => {
        await placeCallOk(room, peerId)
        room.peerLeave(peerId)
        expect(manager.getCallSnapshot().sessions[peerId]?.endReason).toBe('failed')
      },
      expected: { callsPlaced: 1, callsFailed: 1 },
    },
  ]

  it.each(transitions)('$name', async ({ drive, expected }) => {
    const { room, peerId } = await joinReady()
    await drive(room, peerId)
    expect(callCounters()).toEqual({ ...ZERO_CALL_COUNTERS, ...expected })
    // The counters are not message counts — no chat traffic crossed here
    // beyond the call payloads' control rows.
    expect(manager.getStatsSnapshot().counters.messagesIn).toBe(0)
    expect(manager.getStatsSnapshot().counters.messagesOut).toBe(0)
  })

  it('an inbound call answered and completed counts answered plus its exact talk time', async () => {
    const { room, roomId, peerId } = await joinReady()
    await establishInboundActiveCall(room, peerId, 'call-answer')
    expect(callCounters().callsAnswered).toBe(1)
    expect(callCounters().callsPlaced).toBe(0)
    await vi.advanceTimersByTimeAsync(7_000)
    expect(manager.hangupCall(peerId)).toBe(true)
    expect(callCounters()).toEqual({
      callsPlaced: 0,
      callsAnswered: 1,
      callsDeclined: 0,
      callsMissed: 0,
      callsFailed: 0,
      callsTalkMs: 7_000,
    })
    // The room fold mirrors the session totals (same fold, one conversation).
    expect(manager.getStatsSnapshot().rooms[roomId]?.counters.callsTalkMs).toBe(7_000)
  })

  it('a completed OUTBOUND call counts placed + talk time, never answered', async () => {
    const { room, peerId } = await joinReady()
    const callId = await placeCallOk(room, peerId)
    room.receive('call-accept', { callId, media: 'audio' }, peerId)
    room.peerStream(makeFakeCallStream(['audio']), peerId, { callId, kind: 'call' })
    expect(manager.getCallSnapshot().sessions[peerId]?.phase).toBe('active')
    await vi.advanceTimersByTimeAsync(4_000)
    expect(manager.hangupCall(peerId)).toBe(true)
    expect(callCounters()).toEqual({
      callsPlaced: 1,
      callsAnswered: 0,
      callsDeclined: 0,
      callsMissed: 0,
      callsFailed: 0,
      callsTalkMs: 4_000,
    })
  })

  it('an answered call that later drops counts answered + talk time, never failed', async () => {
    const { room, peerId } = await joinReady()
    await establishInboundActiveCall(room, peerId, 'call-drop')
    await vi.advanceTimersByTimeAsync(3_000)
    room.peerLeave(peerId) // the mid-call drop folds 'failed' FROM active
    expect(manager.getCallSnapshot().sessions[peerId]?.endReason).toBe('failed')
    expect(callCounters()).toEqual({
      callsPlaced: 0,
      callsAnswered: 1,
      callsDeclined: 0,
      callsMissed: 0,
      callsFailed: 0,
      callsTalkMs: 3_000,
    })
  })

  it('a call that never reached active adds no talk time; the zero stays a fact', async () => {
    const { room, peerId } = await joinReady()
    room.receive('call-invite', { callId: 'call-never', media: 'audio' }, peerId)
    expect(manager.declineCall(peerId, 'declined')).toBe(true)
    expect(callCounters()).toEqual({
      callsPlaced: 0,
      callsAnswered: 0,
      callsDeclined: 1,
      callsMissed: 0,
      callsFailed: 0,
      callsTalkMs: 0,
    })
  })

  it('a zero-length active call renders 0 talk time as the fact it is', async () => {
    const { room, peerId } = await joinReady()
    await establishInboundActiveCall(room, peerId, 'call-instant')
    expect(manager.hangupCall(peerId)).toBe(true)
    expect(callCounters().callsTalkMs).toBe(0)
    expect(callCounters().callsAnswered).toBe(1)
  })

  it('HUD off: every call transition folds nothing (no rows, no counters)', async () => {
    await manager.joinRoom('lobby')
    const room = lastRoom()
    await fakePeerJoins(room, A, { nick: 'zorro-bravo' })
    await vi.waitFor(
      () =>
        expect(
          Object.values(useAppStore.getState().rooms)
            .flatMap((roomState) => roomState.peers)
            .find((stored) => stored.id === A.id)?.fingerprint,
        ).toBe(A.fingerprint),
      { timeout: 5_000 },
    )
    // The gate stays OFF (its default) for this whole test.
    const callId = await placeCallOk(room, A.id) // placed
    room.receive('call-decline', { callId, reason: 'declined' }, A.id) // declined
    expect(manager.getCallSnapshot().sessions[A.id]?.endReason).toBe('declined')
    await vi.advanceTimersByTimeAsync(60_001) // the decline cooldown lapses
    room.receive('call-invite', { callId: 'call-off-2', media: 'audio' }, A.id)
    room.receive('call-cancel', { callId: 'call-off-2' }, A.id) // missed
    expect(manager.getCallSnapshot().sessions[A.id]).toBeUndefined()
    const s = manager.getStatsSnapshot()
    expect(s.counters).toEqual(emptyStatsCounters())
    expect(s.rooms).toStrictEqual({})
  })

  it('room leave drops the call counters with the fold — even the teardown-induced ending (R2)', async () => {
    const { roomId, room, peerId } = await joinReady()
    await placeCallOk(room, peerId)
    expect(callCounters().callsPlaced).toBe(1)
    await manager.leaveRoom(roomId) // the bound call ends 'failed' locally
    const s = manager.getStatsSnapshot()
    // The fold is the unit of death: the teardown's 'call-failed' ending
    // landed in the dying fold, so nothing resurrects afterwards.
    expect(s.rooms).toStrictEqual({})
    expect(s.counters.callsPlaced).toBe(0)
    expect(s.counters.callsFailed).toBe(0)
  })

  it('the panic wipe clears the call counters with everything else (R2)', async () => {
    const { room, peerId } = await joinReady()
    await establishInboundActiveCall(room, peerId, 'call-panic')
    expect(callCounters().callsAnswered).toBe(1)
    await vi.advanceTimersByTimeAsync(5_000)
    manager.abortAllRooms()
    const s = manager.getStatsSnapshot()
    expect(s.rooms).toStrictEqual({})
    expect(s.counters).toEqual(emptyStatsCounters())
  })

  it('identity regeneration clears the call counters and keeps the gate on (R2)', async () => {
    const { room, peerId } = await joinReady()
    await placeCallOk(room, peerId)
    expect(callCounters().callsPlaced).toBe(1)
    const regenerated = await manager.regenerateSessionIdentity()
    expect(regenerated).not.toBeNull()
    expect(manager.getStatsSnapshot().rooms).toStrictEqual({})
    expect(callCounters().callsPlaced).toBe(0)
    // The gate is a settings concern: regeneration is not one.
    await placeCallOk(room, peerId)
    expect(callCounters().callsPlaced).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// Sweep resets (R2 — memory-only, the existing passes)
// ---------------------------------------------------------------------------

describe('sweep resets (issue #321 R2)', () => {
  it('room leave drops that fold; another room survives', async () => {
    const first = await joinWithPeerA('lobby')
    manager.setStatsHudEnabled(true)
    manager.sendChat(first.roomId, 'uno')
    const second = await manager.joinRoom('otra')
    lastRoom().receive('chat', chatEnvelopeFromA({ id: crypto.randomUUID() }), A.id)
    await manager.leaveRoom(first.roomId)
    const s = manager.getStatsSnapshot()
    expect(Object.keys(s.rooms)).toEqual([second.roomId])
    expect(s.counters.messagesOut).toBe(0)
    expect(s.counters.messagesIn).toBe(1)
  })

  it('the panic wipe clears everything and re-stamps the session start', async () => {
    const { roomId, room } = await joinWithPeerA()
    manager.setStatsHudEnabled(true)
    manager.sendChat(roomId, 'uno')
    installPeers(room, { [A.id]: peerWithBytes(1000, 2000) })
    await manager.sampleStatsWireBytes()
    const nowSpy = vi.spyOn(Date, 'now')
    const base = manager.getStatsSnapshot().startedAt
    nowSpy.mockReturnValue(base + 3000)
    expect(manager.getStatsSnapshot().uptimeMs).toBe(3000)

    manager.abortAllRooms()
    const s = manager.getStatsSnapshot()
    expect(s.rooms).toStrictEqual({})
    expect(s.counters.messagesOut).toBe(0)
    expect('wireBytes' in s).toBe(false)
    // The start re-stamped (the uptime reads from the new session) and the
    // gate landed OFF with the wipe; the net reading re-seeded (undeterminable
    // in node → the fact is omitted, never guessed).
    expect(s.startedAt).toBe(base + 3000)
    expect(s.uptimeMs).toBe(0)
    expect('online' in s).toBe(false)
    nowSpy.mockRestore()
    manager.sendChat(roomId, 'post-panic')
    expect(manager.getStatsSnapshot().counters.messagesOut).toBe(0)
  })

  it('identity regeneration clears the folds and keeps the gate on', async () => {
    const { roomId } = await joinWithPeerA()
    manager.setStatsHudEnabled(true)
    manager.sendChat(roomId, 'uno')
    expect(manager.getStatsSnapshot().counters.messagesOut).toBe(1)
    const regenerated = await manager.regenerateSessionIdentity()
    expect(regenerated).not.toBeNull()
    const s = manager.getStatsSnapshot()
    expect(s.rooms).toStrictEqual({})
    expect(s.counters.messagesOut).toBe(0)
    // The gate is a settings concern: regeneration is not one.
    manager.sendChat(roomId, 'dos')
    expect(manager.getStatsSnapshot().counters.messagesOut).toBe(1)
  })

  it('resetManagerForTests restores the pristine engine (gate off, folds empty)', async () => {
    const { roomId } = await joinWithPeerA()
    manager.setStatsHudEnabled(true)
    manager.sendChat(roomId, 'uno')
    expect(manager.getStatsSnapshot().counters.messagesOut).toBe(1)
    manager.resetManagerForTests()
    manager.setJoinRoomFactory(fake.joinRoomFn as unknown as manager.TrysteroJoinRoom)
    const s = manager.getStatsSnapshot()
    expect(s.rooms).toStrictEqual({})
    expect(s.counters.messagesOut).toBe(0)
    // The gate came back OFF with the reset: a fresh send counts nothing.
    const rejoined = await manager.joinRoom('lobby')
    manager.sendChat(rejoined.roomId, 'dos')
    expect(manager.getStatsSnapshot().counters.messagesOut).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Snapshot read-outs (handshake failures, rooms/DMs, uptime, netWatch state)
// ---------------------------------------------------------------------------

describe('snapshot read-outs (issue #321 task 2)', () => {
  it('handshake failures reuse the Live-status tally, summed over rooms', async () => {
    const first = await joinWithPeerA('lobby')
    await manager.joinRoom('otra')
    lastRoom().handshakeFailed(A.id)
    first.room.handshakeFailed(A.id)
    first.room.handshakeFailed(A.id)
    expect(manager.getStatsSnapshot().handshakeFailures).toBe(3)
  })

  it('rooms joined and DMs open are the cheap store/engine read-outs', async () => {
    const { room } = await joinWithPeerA()
    expect(manager.getStatsSnapshot().roomsJoined).toBe(1)
    expect(manager.getStatsSnapshot().dmsOpen).toBe(0)
    manager.openDmChannel(A.id)
    expect(manager.getStatsSnapshot().dmsOpen).toBe(1)
    await manager.joinRoom('otra')
    expect(manager.getStatsSnapshot().roomsJoined).toBe(2)
    void room
  })

  it('the uptime derives from the engine start (clamped, re-stamped on wipes)', async () => {
    await joinWithPeerA()
    const nowSpy = vi.spyOn(Date, 'now')
    const base = manager.getStatsSnapshot().startedAt
    nowSpy.mockReturnValue(base)
    expect(manager.getStatsSnapshot().uptimeMs).toBe(0)
    nowSpy.mockReturnValue(base + 500)
    expect(manager.getStatsSnapshot().uptimeMs).toBe(500)
    manager.abortAllRooms()
    expect(manager.getStatsSnapshot().startedAt).toBe(base + 500)
    nowSpy.mockReturnValue(base)
    // An apparently backwards clock clamps to 0, never negative (R3).
    expect(manager.getStatsSnapshot().uptimeMs).toBe(0)
  })

  it('online tracks the netWatch offline/online transitions', async () => {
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
    // Node offers no navigator: the fact starts undeterminable → omitted.
    expect('online' in manager.getStatsSnapshot()).toBe(false)
    for (const handler of [...(listeners.get('offline') ?? [])]) handler()
    expect(manager.getStatsSnapshot().online).toBe(false)
    for (const handler of [...(listeners.get('online') ?? [])]) handler()
    expect(manager.getStatsSnapshot().online).toBe(true)
  })

  it('onStatsChange notifies on counter updates and teardown, not when off', async () => {
    const { roomId, room } = await joinWithPeerA()
    const events: number[] = []
    const unsubscribe = manager.onStatsChange(() => {
      events.push(manager.getStatsSnapshot().counters.messagesOut)
    })
    manager.setStatsHudEnabled(true)
    manager.sendChat(roomId, 'uno')
    expect(events).toEqual([1])
    room.receive('chat', chatEnvelopeFromA(), A.id)
    expect(events[events.length - 1]).toBe(1) // inbound does not move messagesOut
    await manager.leaveRoom(roomId) // the fold teardown notifies too
    expect(events.length).toBeGreaterThan(1)
    unsubscribe()
    const count = events.length
    manager.sendChat(roomId, 'post')
    expect(events.length).toBe(count)
  })
})

// ---------------------------------------------------------------------------
// Signal-swarm DM parity (the §12.5 trio, shimmed the same way)
// ---------------------------------------------------------------------------

describe('signal swarm DM parity (issue #321 task 2)', () => {
  /** Enables the setting (the subscription joins) and waits for the swarm. */
  async function enableSwarm(): Promise<FakeTrysteroRoom> {
    setGlobalDmEnabled(true)
    for (let i = 0; i < 200 && !isSignalChannelJoined(); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    if (!isSignalChannelJoined()) throw new Error('signal swarm never joined')
    await flushCrypto()
    const index = fake.configs.findIndex((config) => config?.roomId === SIGNAL_ID)
    if (index < 0) throw new Error('signal room not found')
    return fake.rooms[index] as FakeTrysteroRoom
  }

  it('dm counts total+split and typing counts control in the signal fold', async () => {
    const signalRoom = await enableSwarm()
    manager.setStatsHudEnabled(true)
    signalRoom.receive('dm', dmEnvelopeFromA(), A.id)
    signalRoom.receive('typing', { on: true, dm: true }, A.id)
    const s = manager.getStatsSnapshot()
    expect(Object.keys(s.rooms)).toContain('signal')
    expect(s.rooms['signal']?.counters.dmMessagesIn).toBe(1)
    expect(s.rooms['signal']?.counters.controlIn).toBe(1)
    // The split still sums into the session totals (DM parity with rooms).
    expect(s.counters.dmMessagesIn).toBe(1)
    expect(s.counters.messagesIn).toBe(1)
  })

  it('a directed signal typing send counts control-out like the room path', async () => {
    const signalRoom = await enableSwarm()
    manager.setStatsHudEnabled(true)
    // Introduce the peer the way a real build does (whoami + keys + ephkeys):
    // the manager's own directed announce burst rides UNSHIMMED signal
    // actions, so only the DM-trio traffic below lands in the counters.
    signalRoom.peerJoin(A.id)
    signalRoom.receive('whoami', { nick: 'zorro-b', fp: A.fingerprint }, A.id)
    signalRoom.receive('keys', A.rawPublicKey, A.id)
    signalRoom.receive('ephkeys', A.ephRawKey, A.id)
    await flushCrypto()
    // sendSignalDmTyping is void: the wire record + the counter are the
    // evidence the directed send crossed the wrapped action.
    sendSignalDmTyping(canonicalFingerprint(A.fingerprint), true)
    expect(signalRoom.action('typing').sends).toHaveLength(1)
    expect(manager.getStatsSnapshot().rooms['signal']?.counters.controlOut).toBe(1)
  })

  it('the swarm teardown clears the signal fold (leaveSignalSwarm sweep)', async () => {
    const signalRoom = await enableSwarm()
    manager.setStatsHudEnabled(true)
    signalRoom.receive('dm', dmEnvelopeFromA(), A.id)
    expect(manager.getStatsSnapshot().rooms['signal']?.counters.dmMessagesIn).toBe(1)
    setGlobalDmEnabled(false)
    await flushCrypto()
    expect(manager.getStatsSnapshot().rooms['signal']).toBeUndefined()
    expect(manager.getStatsSnapshot().counters.dmMessagesIn).toBe(0)
  })
})
