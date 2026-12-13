import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as manager from '../src/lib/p2p/roomManager'
import { useAppStore } from '../src/stores/useAppStore'
import { deriveRoomId, deriveSealedRoomId } from '../src/lib/crypto/hashes'
import { deriveSealedRoomKey, encryptRoomMessage } from '../src/lib/crypto/roomKey'
import { createEnvelope, type Envelope } from '../src/lib/p2p/protocol'
import { ENCRYPTED_MESSAGE_PLACEHOLDER } from '../src/lib/rooms'
import {
  fakePeerJoins,
  installFakeTrystero,
  makeFakeRemotePeer,
  type FakeRemotePeer,
  type FakeTrysteroRoom,
} from './fakeTrystero'

/**
 * Issue #386 (task 2) — the manager-level end of the room-mode separation.
 * Task 1 pinned the raw derivation matrix (tests/hashes.test.ts); THIS file
 * runs the same matrix through `joinRoom` over the fake Trystero mesh (the
 * roomManagerSealed recipe: fake swarm + REAL PBKDF2/AES-GCM chains).
 *
 * ONE manager session (peer B) joins the SAME name `lobby` in the three
 * modes — public, password, sealed — and the suite pins the isolation
 * contract end to end:
 *
 * - three disjoint swarms: pairwise-distinct roomIds, each join dialed with
 *   exactly its own branch's derivation (fake.configs/fake.rooms aligned
 *   3:3, in join order);
 * - store separation: three `lobby` records, each message append landing in
 *   exactly its own record;
 * - cross-swarm silence in the honest world: a chat sent in one swarm rides
 *   ONLY that swarm's fake room `chat` action — the other two rooms' send
 *   logs stay empty (no cross-posting even at the wire layer);
 * - the #386 §2 receive attack (the gate the historical build failed OPEN,
 *   closed by the #294 task-2 hardening): PLAINTEXT chat injected directly
 *   into the private/sealed fake rooms is discarded whole — no append, no
 *   receipt, no mention-seam emission — and an enc:true sealed envelope
 *   injected into the PUBLIC room dies under the keyless discard (no
 *   placeholder row either);
 * - presence/typing metadata non-crossing: each swarm's peer and typing
 *   state land only in that swarm's own room record.
 *
 * The keyed-room plaintext discard and the keyless enc discard are
 * REFERENCE-pinned here once, inside the matrix context — the targeted
 * depth lives in tests/roomManagerPassword.test.ts (#294 task 2). The
 * discard assertions must fail if anyone removes the keyed-room gate in
 * `handleChatEnvelope`.
 *
 * Settings stay untouched: the default `maxActiveRooms` is 4 and RF-02's
 * cap counts live connections, so the three joins fit under it.
 */

const ROOM = 'lobby'
const PRIVATE_PASSWORD = 'room-pass'
const SEALED_PASSPHRASE = 'sealed-pass'
const PUBLIC_TEXT = 'hello public swarm'
const PRIVATE_TEXT = 'hello private swarm'
const SEALED_TEXT = 'hello sealed swarm'

let fake: ReturnType<typeof installFakeTrystero>

beforeEach(() => {
  // Real timers: the seal/open paths chain Web Crypto (PBKDF2 600k + AES-GCM)
  // roundtrips that vitest fake timers do not pump; the debounced receipt
  // below waits real milliseconds (the roomManagerSealed recipe).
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

interface ThreeModeSwarm {
  publicRoomId: string
  privateRoomId: string
  sealedRoomId: string
  publicRoom: FakeTrysteroRoom
  privateRoom: FakeTrysteroRoom
  sealedRoom: FakeTrysteroRoom
}

/**
 * One manager session (peer B): the SAME name `lobby` joined in the three
 * modes, back to back, so `fake.rooms`/`fake.configs` hold exactly one
 * fake room per mode in join order.
 */
async function joinAllThree(): Promise<ThreeModeSwarm> {
  const publicJoin = await manager.joinRoom(ROOM)
  const privateJoin = await manager.joinRoom(ROOM, PRIVATE_PASSWORD)
  const sealedJoin = await manager.joinRoom(ROOM, {
    mode: 'sealed',
    passphrase: SEALED_PASSPHRASE,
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

/**
 * Introduces one v2-capable remote peer per swarm, each with its own
 * transport id and announced nick (the fakePeerJoins driver: peer join +
 * presence + keys + ephkeys). This flips every connection to 'connected',
 * which is what makes the wire-silence test meaningful: a cross-posting
 * manager would have a live DataChannel on every swarm to leak onto.
 */
async function introducePeers(swarm: ThreeModeSwarm): Promise<{
  publicPeer: FakeRemotePeer
  privatePeer: FakeRemotePeer
  sealedPeer: FakeRemotePeer
}> {
  const publicPeer = await makeFakeRemotePeer('peer-public')
  const privatePeer = await makeFakeRemotePeer('peer-private')
  const sealedPeer = await makeFakeRemotePeer('peer-sealed')
  await fakePeerJoins(swarm.publicRoom, publicPeer, { nick: 'public-nick' })
  await fakePeerJoins(swarm.privateRoom, privatePeer, { nick: 'private-nick' })
  await fakePeerJoins(swarm.sealedRoom, sealedPeer, { nick: 'sealed-nick' })
  return { publicPeer, privatePeer, sealedPeer }
}

describe('three-mode same-name joins over one manager session (issue #386, task 2)', () => {
  it('lands the three joins in three disjoint swarms, each dialed with its own derivation', async () => {
    const swarm = await joinAllThree()

    // Pairwise-distinct swarm ids: the modes of one name can never collide.
    const ids = new Set([swarm.publicRoomId, swarm.privateRoomId, swarm.sealedRoomId])
    expect(ids.size).toBe(3)

    // Each join dialed EXACTLY its own branch's derivation — the fake saw
    // three rooms and three configs, aligned in join order (3:3).
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(3)
    expect(fake.rooms).toHaveLength(3)
    expect(fake.configs).toHaveLength(3)
    expect(fake.configs.map((entry) => entry.roomId)).toEqual([
      await deriveRoomId(ROOM),
      await deriveRoomId(ROOM, PRIVATE_PASSWORD),
      await deriveSealedRoomId(ROOM),
    ])
    expect(swarm.publicRoomId).toBe(await deriveRoomId(ROOM))
    expect(swarm.privateRoomId).toBe(await deriveRoomId(ROOM, PRIVATE_PASSWORD))
    expect(swarm.sealedRoomId).toBe(await deriveSealedRoomId(ROOM))

    // The store markers travel with the mode: only the sealed record carries
    // the `sealed` flag, only the password record the `hasPassword` chrome.
    expect(storedRoom(swarm.publicRoomId)).toMatchObject({ name: ROOM })
    // The sealed key is ABSENT (not false) on a public record — the upsert
    // omits it entirely (the sealed test's marker discipline).
    expect(storedRoom(swarm.publicRoomId).sealed).toBeUndefined()
    expect(storedRoom(swarm.privateRoomId)).toMatchObject({ name: ROOM, hasPassword: true })
    expect(storedRoom(swarm.sealedRoomId)).toMatchObject({
      name: ROOM,
      sealed: true,
      hasPassword: false,
    })
  })

  it('keeps three disjoint store records: one send per room lands only in its own record', async () => {
    const swarm = await joinAllThree()

    // Three records of the SAME name, keyed by their three distinct ids.
    expect(Object.keys(useAppStore.getState().rooms).sort()).toEqual(
      [swarm.publicRoomId, swarm.privateRoomId, swarm.sealedRoomId].sort(),
    )

    // One honest chat per room: each echo must append to its OWN record only.
    const publicSent = manager.sendChat(swarm.publicRoomId, PUBLIC_TEXT)
    const privateSent = manager.sendChat(swarm.privateRoomId, PRIVATE_TEXT)
    const sealedSent = manager.sendChat(swarm.sealedRoomId, SEALED_TEXT)
    expect(publicSent).not.toBeNull()
    expect(privateSent).not.toBeNull()
    expect(sealedSent).not.toBeNull()
    await vi.waitFor(() => {
      expect(storedRoom(swarm.publicRoomId).messages).toHaveLength(1)
      expect(storedRoom(swarm.privateRoomId).messages).toHaveLength(1)
      expect(storedRoom(swarm.sealedRoomId).messages).toHaveLength(1)
    })

    // Each record holds exactly its own message: an append through one
    // room's path can never surface in another's (the private and sealed
    // echoes are the post-seal local copies, public the plaintext one).
    expect(storedRoom(swarm.publicRoomId).messages.map((message) => message.text)).toEqual([
      PUBLIC_TEXT,
    ])
    expect(storedRoom(swarm.privateRoomId).messages.map((message) => message.text)).toEqual([
      PRIVATE_TEXT,
    ])
    expect(storedRoom(swarm.sealedRoomId).messages.map((message) => message.text)).toEqual([
      SEALED_TEXT,
    ])
    const dumped = JSON.stringify(useAppStore.getState())
    expect(dumped).toContain(PUBLIC_TEXT)
    expect(dumped).toContain(PRIVATE_TEXT)
    expect(dumped).toContain(SEALED_TEXT)
    // ...and each record carries exactly ONE row, so no record can hold a
    // foreign text even twice-displaced (already implied by the exact
    // toEqual above; pinned again at the count level for the FIFO audit).
    expect(storedRoom(swarm.publicRoomId).messages).toHaveLength(1)
    expect(storedRoom(swarm.privateRoomId).messages).toHaveLength(1)
    expect(storedRoom(swarm.sealedRoomId).messages).toHaveLength(1)
  })
})

describe('cross-swarm wire silence in the honest world', () => {
  it('a chat sent in one swarm is posted only on that swarm fake room chat action', async () => {
    const swarm = await joinAllThree()
    await introducePeers(swarm)

    // One honest chat per swarm, each to its own connected DataChannel.
    const publicSent = manager.sendChat(swarm.publicRoomId, PUBLIC_TEXT)
    const privateSent = manager.sendChat(swarm.privateRoomId, PRIVATE_TEXT)
    const sealedSent = manager.sendChat(swarm.sealedRoomId, SEALED_TEXT)
    // The keyed seals ride PBKDF2: poll until each OWN wire shows its send.
    await vi.waitFor(() => {
      expect(swarm.publicRoom.action('chat').sends).toHaveLength(1)
      expect(swarm.privateRoom.action('chat').sends).toHaveLength(1)
      expect(swarm.sealedRoom.action('chat').sends).toHaveLength(1)
    })

    // ONLY the public wire carries the public chat — the plaintext body,
    // the public envelope id. The private and sealed wires carry exactly
    // their own sealed envelope and nothing else: three disjoint send logs,
    // so no swarm ever sees another's traffic at the transport layer.
    const publicWire = swarm.publicRoom.lastSend('chat').data as Envelope
    // createEnvelope stamps plaintext envelopes `enc: false` (never absent).
    expect(publicWire.enc).toBe(false)
    expect(publicWire.body).toBe(PUBLIC_TEXT)
    expect(publicWire.id).toBe(publicSent?.id)
    expect((swarm.privateRoom.lastSend('chat').data as Envelope).id).toBe(privateSent?.id)
    expect((swarm.sealedRoom.lastSend('chat').data as Envelope).id).toBe(sealedSent?.id)
    const everyWireId = [
      ...(swarm.privateRoom.action('chat').sends as { data: Envelope }[]),
      ...(swarm.sealedRoom.action('chat').sends as { data: Envelope }[]),
    ].map((send) => send.data.id)
    expect(everyWireId).not.toContain(publicSent?.id)
    expect(
      [
        ...(swarm.publicRoom.action('chat').sends as { data: Envelope }[]),
        ...(swarm.sealedRoom.action('chat').sends as { data: Envelope }[]),
      ].map((send) => send.data.id),
    ).not.toContain(privateSent?.id)
    expect(
      [
        ...(swarm.publicRoom.action('chat').sends as { data: Envelope }[]),
        ...(swarm.privateRoom.action('chat').sends as { data: Envelope }[]),
      ].map((send) => send.data.id),
    ).not.toContain(sealedSent?.id)
  })
})

describe('the #386 §2 receive attack (the gate the historical build failed open)', () => {
  it('plaintext chat injected into the private and sealed rooms is discarded whole: no append, no receipt, no mention', async () => {
    const swarm = await joinAllThree()

    // The injected body mentions the OWN nickname: if the keyed-room
    // plaintext discard were ever removed, the append path would fire the
    // RF-09 mention seam — so this listener turns the seam into a tripwire.
    const ownNick = useAppStore.getState().identity?.nickname
    if (ownNick === undefined) throw new Error('session identity missing after join')
    const mentions: { roomId: string; text: string }[] = []
    manager.onMentionReceived((roomId, _roomName, _nick, text) => {
      mentions.push({ roomId, text })
    })
    const injectedBody = `hello @${ownNick} injected plaintext`

    // A public-swarm stranger rides the SAME chat action honest peers use
    // and injects one PLAINTEXT envelope directly into EACH keyed room's
    // receive handler — the exact path #386 §2 records as having failed
    // OPEN before the #294 task-2 hardening.
    const injected = createEnvelope({
      from: 'peer-a',
      nick: 'invader',
      kind: 'chat',
      enc: false,
      body: injectedBody,
    })
    swarm.privateRoom.receive('chat', injected, 'peer-a')
    swarm.sealedRoom.receive('chat', injected, 'peer-a')
    await flushCrypto()

    // §7.3 silence, per keyed room: no append, no placeholder, no trace of
    // the injected text anywhere in the store.
    expect(storedRoom(swarm.privateRoomId).messages).toHaveLength(0)
    expect(storedRoom(swarm.sealedRoomId).messages).toHaveLength(0)
    expect(JSON.stringify(useAppStore.getState())).not.toContain('injected plaintext')
    expect(mentions).toEqual([])

    // Silence means silence: no receipt either (discard parity with the
    // keyless-enc gate) and no mention seam emission.
    await waitForReceiptDebounce()
    expect(swarm.privateRoom.action('receipt').sends).toHaveLength(0)
    expect(swarm.sealedRoom.action('receipt').sends).toHaveLength(0)
    expect(mentions).toEqual([])
  })

  it('a sealed envelope injected into the public room dies under the keyless enc discard: no append, no receipt, no placeholder', async () => {
    const swarm = await joinAllThree()

    // A sealed-swarm holder seals a REAL envelope (same name, sealed salt)
    // and injects it into the PUBLIC swarm's room: the public connection
    // holds no key at all, so even a validly sealed row must be discarded —
    // never rendered as the placeholder (that would fake a delivery).
    const sealedKey = await deriveSealedRoomKey(SEALED_PASSPHRASE, ROOM)
    const sealed = await encryptRoomMessage(sealedKey, 'smuggled sealed row')
    swarm.publicRoom.receive(
      'chat',
      createEnvelope({
        from: 'peer-a',
        nick: 'sealed-nick',
        kind: 'chat',
        enc: true,
        iv: sealed.iv,
        body: sealed.payload,
      }),
      'peer-a',
    )
    await flushCrypto()

    expect(storedRoom(swarm.publicRoomId).messages).toHaveLength(0)
    const dumped = JSON.stringify(useAppStore.getState())
    expect(dumped).not.toContain('smuggled sealed row')
    expect(dumped).not.toContain(ENCRYPTED_MESSAGE_PLACEHOLDER)

    // Silent discard: no receipt for an envelope the room could not (and
    // must not try to) open.
    await waitForReceiptDebounce()
    expect(swarm.publicRoom.action('receipt').sends).toHaveLength(0)
  })
})

describe('presence and typing metadata non-crossing', () => {
  it('each swarm peer and typing state land only in that swarm room record', async () => {
    const swarm = await joinAllThree()
    const peers = await introducePeers(swarm)

    // Each store record sees ONLY its own swarm's peer (the announced nick
    // bound to its transport id), never a foreign swarm's.
    const publicStore = storedRoom(swarm.publicRoomId)
    expect(publicStore.peers).toHaveLength(1)
    expect(publicStore.peers[0]).toMatchObject({ id: peers.publicPeer.id, nickname: 'public-nick' })
    const privateStore = storedRoom(swarm.privateRoomId)
    expect(privateStore.peers).toHaveLength(1)
    expect(privateStore.peers[0]).toMatchObject({
      id: peers.privatePeer.id,
      nickname: 'private-nick',
    })
    const sealedStore = storedRoom(swarm.sealedRoomId)
    expect(sealedStore.peers).toHaveLength(1)
    expect(sealedStore.peers[0]).toMatchObject({ id: peers.sealedPeer.id, nickname: 'sealed-nick' })
    // No foreign peer id appears in any other record's peers array.
    for (const [roomId, ownPeerId] of [
      [swarm.publicRoomId, peers.publicPeer.id],
      [swarm.privateRoomId, peers.privatePeer.id],
      [swarm.sealedRoomId, peers.sealedPeer.id],
    ] as const) {
      const foreignIds = [peers.publicPeer.id, peers.privatePeer.id, peers.sealedPeer.id].filter(
        (id) => id !== ownPeerId,
      )
      expect(storedRoom(roomId).peers.some((peer) => foreignIds.includes(peer.id))).toBe(false)
    }

    // One typing flag per swarm, fired straight into each fake room's
    // typing action: it lands ONLY in that swarm's room record — the other
    // two records' typing maps stay empty.
    swarm.publicRoom.receive('typing', { on: true }, peers.publicPeer.id)
    swarm.privateRoom.receive('typing', { on: true }, peers.privatePeer.id)
    swarm.sealedRoom.receive('typing', { on: true }, peers.sealedPeer.id)
    expect(storedRoom(swarm.publicRoomId).typing).toEqual({
      [peers.publicPeer.id]: expect.any(Number),
    })
    expect(storedRoom(swarm.privateRoomId).typing).toEqual({
      [peers.privatePeer.id]: expect.any(Number),
    })
    expect(storedRoom(swarm.sealedRoomId).typing).toEqual({
      [peers.sealedPeer.id]: expect.any(Number),
    })
  })
})
