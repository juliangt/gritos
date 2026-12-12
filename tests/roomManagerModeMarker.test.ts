import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as manager from '../src/lib/p2p/roomManager'
import { useAppStore } from '../src/stores/useAppStore'
import { deriveRoomId } from '../src/lib/crypto/hashes'
import { deriveRoomKey, encryptRoomMessage } from '../src/lib/crypto/roomKey'
import {
  buildPresenceCaps,
  createEnvelope,
  parsePresenceMode,
  PROTOCOL_VERSION,
  type PresencePayload,
  type RoomModeMarker,
} from '../src/lib/p2p/protocol'
import {
  fakePeerJoins,
  installFakeTrystero,
  makeFakeRemotePeer,
  type FakeRemotePeer,
  type FakeTrysteroRoom,
} from './fakeTrystero'

/**
 * Issue #386 (task 3, GAP A) — the per-swarm room-mode marker on the
 * `presence` action and the runtime convergence detection it buys:
 *
 * - every presence send states the connection's derivation BRANCH (`rm`):
 *   the broadcast path builds the payload PER CONNECTION (the marker is
 *   per-swarm wire truth) and the directed join burst states the same;
 * - a received marker is judged at the presence gate: absent = a pre-marker
 *   build, today's behavior verbatim (the mixed-build compat pin); null
 *   (invalid) = the whole presence drops, the peer is NOT ignored (a
 *   protocol violation is not a mode signal); valid-but-different = the
 *   convergence signal — the peer is IGNORED for the connection's lifetime
 *   (store cleaned up like a leave, every later payload from it dead) and
 *   the memory-only `modeMismatch` hint latches;
 * - a matching marker keeps processing normally.
 *
 * The roomManagerModeIsolation recipe: fake swarm + REAL PBKDF2/AES-GCM
 * chains, real timers, the debounced receipt waited out in wire time.
 */

const ROOM = 'lobby'
const PRIVATE_PASSWORD = 'room-pass'

let fake: ReturnType<typeof installFakeTrystero>

beforeEach(() => {
  // Real timers: the seal/open paths chain Web Crypto roundtrips fake timers
  // do not pump; the debounced receipt below waits real milliseconds (the
  // roomManagerSealed recipe).
  fake = installFakeTrystero()
})

afterEach(() => {
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
})

/** Lets any async decrypt/store tails settle after a synchronous discard. */
function flushCrypto(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 50))
}

function waitForReceiptDebounce(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, manager.RECEIPT_DEBOUNCE_MS + 150))
}

function storedRoom(roomId: string) {
  const room = useAppStore.getState().rooms[roomId]
  if (room === undefined) throw new Error(`room ${roomId} not in store`)
  return room
}

/**
 * The task-local presence driver: like fakePeerJoins, but the announce is
 * hand-crafted so the test controls the `rm` field exactly — fakePeerJoins
 * sends {nick, fp} only (which IS the pre-marker mixed-build shape, pinned
 * by the absent-marker test below). `rm: undefined` omits the field.
 */
async function peerJoinsAnnouncing(
  room: FakeTrysteroRoom,
  peer: FakeRemotePeer,
  options: { nick?: string; rm?: string } = {},
): Promise<void> {
  room.peerJoin(peer.id)
  const payload: Record<string, string> = { nick: options.nick ?? 'peer', fp: peer.fingerprint }
  if (options.rm !== undefined) payload.rm = options.rm
  room.receive('presence', payload, peer.id)
  room.receive('keys', peer.rawPublicKey, peer.id)
  room.receive('ephkeys', peer.ephRawKey, peer.id)
}

/** Joins one of each mode of the same name; returns the fake rooms + ids. */
async function joinAllThree(): Promise<{
  publicRoomId: string
  privateRoomId: string
  sealedRoomId: string
  publicRoom: FakeTrysteroRoom
  privateRoom: FakeTrysteroRoom
  sealedRoom: FakeTrysteroRoom
}> {
  const publicJoin = await manager.joinRoom(ROOM)
  const privateJoin = await manager.joinRoom(ROOM, PRIVATE_PASSWORD)
  const sealedJoin = await manager.joinRoom(ROOM, {
    mode: 'sealed',
    passphrase: 'sealed-pass',
  })
  const [publicRoom, privateRoom, sealedRoom] = fake.rooms
  if (publicRoom === undefined || privateRoom === undefined || sealedRoom === undefined) {
    throw new Error('the three joins must dial exactly three fake rooms')
  }
  return {
    publicRoomId: publicJoin.roomId,
    privateRoomId: privateJoin.roomId,
    sealedRoomId: sealedJoin.roomId,
    publicRoom,
    privateRoom,
    sealedRoom,
  }
}

describe('presence announces carry the per-swarm mode marker (issue #386, task 3)', () => {
  it('the directed join burst states the swarm branch: public, password, sealed', async () => {
    const swarm = await joinAllThree()
    const publicPeer = await makeFakeRemotePeer('peer-public')
    const privatePeer = await makeFakeRemotePeer('peer-private')
    const sealedPeer = await makeFakeRemotePeer('peer-sealed')

    // peerJoin fires the directed presence burst (handlePeerJoin) — the
    // join-time send each branch makes, targeted at the joiner.
    swarm.publicRoom.peerJoin(publicPeer.id)
    swarm.privateRoom.peerJoin(privatePeer.id)
    swarm.sealedRoom.peerJoin(sealedPeer.id)

    const cases: [FakeTrysteroRoom, string, RoomModeMarker][] = [
      [swarm.publicRoom, publicPeer.id, 'public'],
      [swarm.privateRoom, privatePeer.id, 'password'],
      [swarm.sealedRoom, sealedPeer.id, 'sealed'],
    ]
    for (const [room, peerId, branch] of cases) {
      const sends = room.action('presence').sends
      expect(sends).toHaveLength(1)
      const payload = sends[0].data as PresencePayload
      expect(payload.rm).toBe(branch)
      // `caps` rides on every marker payload (the #298 announce untouched).
      expect(payload.caps).toEqual(buildPresenceCaps())
      expect(payload.caps?.pv).toBe(PROTOCOL_VERSION)
      expect(sends[0].options?.target).toBe(peerId)
    }
  })

  it('broadcastPresence builds the payload PER CONNECTION, each with its own branch', async () => {
    const swarm = await joinAllThree()
    // One peer per swarm so every connection has a live DataChannel.
    const publicPeer = await makeFakeRemotePeer('peer-public')
    const privatePeer = await makeFakeRemotePeer('peer-private')
    const sealedPeer = await makeFakeRemotePeer('peer-sealed')
    swarm.publicRoom.peerJoin(publicPeer.id)
    swarm.privateRoom.peerJoin(privatePeer.id)
    swarm.sealedRoom.peerJoin(sealedPeer.id)

    manager.broadcastPresence()

    // Exactly one BROADCAST send per room (no target), each stating its OWN
    // swarm's branch — a marker of one swarm would be a lie on another.
    const cases: [FakeTrysteroRoom, RoomModeMarker][] = [
      [swarm.publicRoom, 'public'],
      [swarm.privateRoom, 'password'],
      [swarm.sealedRoom, 'sealed'],
    ]
    for (const [room, branch] of cases) {
      const sends = room.action('presence').sends
      expect(sends).toHaveLength(2) // join burst + the broadcast pass
      const broadcast = sends[1]
      expect(broadcast.options?.target).toBeUndefined()
      expect((broadcast.data as PresencePayload).rm).toBe(branch)
      expect((broadcast.data as PresencePayload).caps).toEqual(buildPresenceCaps())
    }
  })
})

describe('parsePresenceMode mirrors parsePresenceCaps (issue #386, task 3)', () => {
  it('absent stays absent, invalid drops whole, valid normalizes', () => {
    expect(parsePresenceMode({ nick: 'n', fp: 'f' })).toBeUndefined()
    expect(parsePresenceMode({ nick: 'n', fp: 'f', rm: undefined })).toBeUndefined()
    expect(parsePresenceMode({})).toBeUndefined()
    for (const bad of ['military', 'Public', '', 42, null, true, ['public'], { rm: 'public' }]) {
      expect(parsePresenceMode({ nick: 'n', fp: 'f', rm: bad })).toBeNull()
    }
    expect(parsePresenceMode({ nick: 'n', fp: 'f', rm: 'public' })).toBe('public')
    expect(parsePresenceMode({ nick: 'n', fp: 'f', rm: 'password' })).toBe('password')
    expect(parsePresenceMode({ nick: 'n', fp: 'f', rm: 'sealed' })).toBe('sealed')
  })
})

describe('mismatched marker: the convergence signal (issue #386, GAP A)', () => {
  it('a public-mode announce into a PRIVATE swarm ignores the peer: store cleaned, hint latched, every later payload dead', async () => {
    const privateJoin = await manager.joinRoom(ROOM, PRIVATE_PASSWORD)
    const roomId = privateJoin.roomId
    const room = fake.rooms[0]
    if (room === undefined) throw new Error('the join must dial one fake room')
    const peer = await makeFakeRemotePeer('peer-rogue')

    // The peer rides in honestly (join adds it to the store) and then
    // announces with the WRONG branch's marker: 'public' into a swarm this
    // connection derived with a password.
    room.peerJoin(peer.id)
    expect(storedRoom(roomId).peers.some((entry) => entry.id === peer.id)).toBe(true)
    room.receive('presence', { nick: 'rogue', fp: peer.fingerprint, rm: 'public' }, peer.id)

    // Ignored: removed from the peers list (a leave-shaped cleanup without
    // the transport kick) and the one-shot hint latched.
    expect(storedRoom(roomId).peers.some((entry) => entry.id === peer.id)).toBe(false)
    expect(storedRoom(roomId).modeMismatch).toBe(true)

    // Nothing it sends is processed any more — the strictest mute.
    room.receive('typing', { on: true }, peer.id)
    expect(storedRoom(roomId).typing).toEqual({})
    room.receive('keys', peer.rawPublicKey, peer.id)
    expect(manager.getPeerRawKey(roomId, peer.id)).toBeNull()

    // A properly SEALED chat (the room key this connection derived) would
    // land and receipt in a non-ignored world — the ignore gate is the ONLY
    // thing standing between it and the feed.
    const key = await deriveRoomKey(PRIVATE_PASSWORD, ROOM)
    expect(await deriveRoomId(ROOM, PRIVATE_PASSWORD)).toBe(roomId)
    const sealed = await encryptRoomMessage(key, 'rogue sealed row')
    room.receive(
      'chat',
      createEnvelope({
        from: peer.id,
        nick: 'rogue',
        kind: 'chat',
        enc: true,
        iv: sealed.iv,
        body: sealed.payload,
      }),
      peer.id,
    )
    await flushCrypto()
    expect(storedRoom(roomId).messages).toHaveLength(0)
    await waitForReceiptDebounce()
    expect(room.action('receipt').sends).toHaveLength(0)

    // No un-ignore, ever: a later announce with the MATCHING marker is dead
    // too (the decision came from a validated announce; the connection
    // lifetime is the sentence).
    room.receive('presence', { nick: 'rogue', fp: peer.fingerprint, rm: 'password' }, peer.id)
    expect(storedRoom(roomId).peers.some((entry) => entry.id === peer.id)).toBe(false)
    expect(storedRoom(roomId).messages).toHaveLength(0)
  })
})

describe('invalid marker: drop-whole, NOT an ignore (issue #386, task 3)', () => {
  it('a garbage rm voids the presence but leaves the peer working: no hint, later chat processes', async () => {
    const publicJoin = await manager.joinRoom(ROOM)
    const roomId = publicJoin.roomId
    const room = fake.rooms[0]
    if (room === undefined) throw new Error('the join must dial one fake room')
    const peer = await makeFakeRemotePeer('peer-a')

    room.peerJoin(peer.id)
    room.receive('presence', { nick: 'weird', fp: peer.fingerprint, rm: 'military' }, peer.id)

    // §7.3 drop-whole on the announce: no join line, no nick update — but
    // the peer is NOT ignored (a malformed announce is a protocol
    // violation, not a mode signal) and NO hint latched.
    expect(storedRoom(roomId).messages.filter((message) => message.kind === 'system')).toHaveLength(0)
    expect(storedRoom(roomId).peers.some((entry) => entry.id === peer.id)).toBe(true)
    expect(storedRoom(roomId).peers.find((entry) => entry.id === peer.id)?.nickname).toBe(
      peer.id.slice(0, 8),
    )
    expect(storedRoom(roomId).modeMismatch).toBe(false)

    // Their next valid chat processes normally (public room: plaintext).
    room.receive(
      'chat',
      createEnvelope({ from: peer.id, nick: 'weird', kind: 'chat', body: 'hello again' }),
      peer.id,
    )
    await flushCrypto()
    expect(storedRoom(roomId).messages.some((message) => message.text === 'hello again')).toBe(true)
    await waitForReceiptDebounce()
    expect(room.action('receipt').sends.length).toBeGreaterThan(0)

    // And their next VALID presence announce works: nick stored.
    room.receive('presence', { nick: 'weird', fp: peer.fingerprint, rm: 'public' }, peer.id)
    expect(storedRoom(roomId).peers.find((entry) => entry.id === peer.id)?.nickname).toBe('weird')
    expect(storedRoom(roomId).modeMismatch).toBe(false)
  })
})

describe('absent marker: the mixed-build compat pin (issue #386, task 3)', () => {
  it('a pre-marker announce keeps today’s behavior verbatim: join line, nick, no hint', async () => {
    const publicJoin = await manager.joinRoom(ROOM)
    const roomId = publicJoin.roomId
    const room = fake.rooms[0]
    if (room === undefined) throw new Error('the join must dial one fake room')
    const peer = await makeFakeRemotePeer('peer-old')

    // The exact fakePeerJoins shape — {nick, fp}, no rm, no caps.
    await fakePeerJoins(room, peer, { nick: 'oldbuild' })

    expect(storedRoom(roomId).peers.find((entry) => entry.id === peer.id)?.nickname).toBe(
      'oldbuild',
    )
    const systemLines = storedRoom(roomId).messages.filter((message) => message.kind === 'system')
    expect(systemLines).toHaveLength(1)
    expect(systemLines[0].text).toContain('oldbuild')
    expect(storedRoom(roomId).modeMismatch).toBe(false)
  })
})

describe('matching marker: normal processing (issue #386, task 3)', () => {
  it('a peer announcing the swarm’s own branch announces, joins the feed, no hint', async () => {
    const publicJoin = await manager.joinRoom(ROOM)
    const roomId = publicJoin.roomId
    const room = fake.rooms[0]
    if (room === undefined) throw new Error('the join must dial one fake room')
    const peer = await makeFakeRemotePeer('peer-same')

    await peerJoinsAnnouncing(room, peer, { nick: 'sameswarm', rm: 'public' })

    expect(storedRoom(roomId).peers.find((entry) => entry.id === peer.id)?.nickname).toBe(
      'sameswarm',
    )
    const systemLines = storedRoom(roomId).messages.filter((message) => message.kind === 'system')
    expect(systemLines).toHaveLength(1)
    expect(systemLines[0].text).toContain('sameswarm')
    expect(storedRoom(roomId).modeMismatch).toBe(false)

    // The private branch's own marker matches there too (each swarm judged
    // against its OWN connection branch, not a global constant).
    const privateJoin = await manager.joinRoom(ROOM, PRIVATE_PASSWORD)
    const privateRoom = fake.rooms[1]
    if (privateRoom === undefined) throw new Error('the second join must dial a fake room')
    const privatePeer = await makeFakeRemotePeer('peer-same-private')
    await peerJoinsAnnouncing(privateRoom, privatePeer, { nick: 'priv', rm: 'password' })
    expect(
      storedRoom(privateJoin.roomId).peers.find((entry) => entry.id === privatePeer.id)?.nickname,
    ).toBe('priv')
    expect(storedRoom(privateJoin.roomId).modeMismatch).toBe(false)
  })
})

describe('modeMismatch latch lifecycle (issue #386, task 3)', () => {
  it('the store action is guarded: unknown room no-ops, re-latch idempotent, fresh record resets', async () => {
    const publicJoin = await manager.joinRoom(ROOM)
    const roomId = publicJoin.roomId

    useAppStore.getState().setRoomModeMismatch('no-such-room', true)
    expect(useAppStore.getState().rooms['no-such-room']).toBeUndefined()

    useAppStore.getState().setRoomModeMismatch(roomId, true)
    expect(storedRoom(roomId).modeMismatch).toBe(true)
    const latched = storedRoom(roomId)
    useAppStore.getState().setRoomModeMismatch(roomId, true)
    expect(storedRoom(roomId)).toBe(latched) // idempotent: same reference

    // A fresh join of the same name-mode recreates the record WITHOUT the
    // latch (leave/rejoin is the reset path).
    await manager.leaveRoom(roomId)
    const rejoined = await manager.joinRoom(ROOM)
    expect(storedRoom(rejoined.roomId).modeMismatch).toBe(false)
  })
})
