import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as manager from '../src/lib/p2p/roomManager'
import { useAppStore, type DmChannel } from '../src/stores/useAppStore'
import { computeFingerprint } from '../src/lib/crypto/identity'
import { clearDmKeyCache, deriveDmKeyV3, encryptDm, dmHeaderAad } from '../src/lib/crypto/dm'
import { createEnvelope, DM_PROTOCOL_VERSION, type Envelope } from '../src/lib/p2p/protocol'
import {
  fakePeerJoins,
  installFakeTrystero,
  makeFakeRemotePeer,
  type FakeRemotePeer,
  type FakeTrysteroRoom,
} from './fakeTrystero'

/**
 * Issue #153 — nickname display authority. The nickname a peer ANNOUNCES in
 * `presence` (bound to its DTLS-authenticated transport identity) is the
 * trusted display source; the per-envelope `nick` the sender picks per
 * message is display-only. This suite pins the manager-level half:
 *
 * - the issue's own reproduction must fail: a peer announcing `mallory` that
 *   sends a chat envelope with `nick: "alice"` stores the row (display-only
 *   authorNick) but the peer entry — what the UI renders while the author is
 *   present — keeps the announced `mallory`, and a correctly sealed DM with
 *   `nick: "alice"` can never make `dms[mallory].peerNick === "alice"`;
 * - DM channel labels are created AND refreshed from the announced nickname
 *   (a rename re-announces presence and the label follows), and the envelope
 *   nick never refreshes an existing label;
 * - the DM and mention notification seams name the sender by the announced
 *   nickname (envelope nick only as the display fallback for an author that
 *   never announced).
 *
 * The rendering half (announced-first author line, RF-06 suffix on the
 * announced source, departed-author fallback, recovered badge) lives in
 * tests/messageFeed.test.tsx.
 */

let fake: ReturnType<typeof installFakeTrystero>

beforeEach(() => {
  // Real timers: the E2EE receive path chains several Web Crypto threadpool
  // roundtrips (ECDH → HKDF → AES-GCM) that vitest fake timers do not pump.
  fake = installFakeTrystero()
})

afterEach(() => {
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
})

/** Lets the async decrypt/store tail (and its crypto) settle. */
function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 60))
}

function dmChannel(peerId: string): DmChannel {
  const channel = useAppStore.getState().dms[peerId]
  if (channel === undefined) throw new Error(`dm channel ${peerId} not in store`)
  return channel
}

let mallory: FakeRemotePeer
let alice: FakeRemotePeer

beforeEach(async () => {
  clearDmKeyCache()
  mallory = await makeFakeRemotePeer('peer-mallory')
  alice = await makeFakeRemotePeer('peer-alice')
})

/** Joins the manager (peer B) into a room and introduces the remote peers
 * with their ANNOUNCED presence nicknames — the trusted display source. */
async function joinWithPeers(
  ...entries: { peer: FakeRemotePeer; nick: string }[]
): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
  const connection = await manager.joinRoom('lobby')
  const room = fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom
  for (const entry of entries) {
    await fakePeerJoins(room, entry.peer, { nick: entry.nick })
  }
  await flushMicrotasks()
  return { roomId: connection.roomId, room }
}

/** The manager's announced material as the tests' B side: identity pair
 * (`keys`) plus session-ephemeral pair (`ephkeys`), key + fingerprint. */
async function myRawKeyAndFingerprint(room: FakeTrysteroRoom): Promise<{
  rawPublicKey: Uint8Array
  fingerprint: string
  ephRawKey: Uint8Array
  ephFingerprint: string
}> {
  await flushMicrotasks()
  const keys = room.action('keys').sends
  expect(keys.length).toBeGreaterThan(0)
  const ephKeys = room.action('ephkeys').sends
  expect(ephKeys.length).toBeGreaterThan(0)
  const rawPublicKey = keys[0]?.data as Uint8Array
  const ephRawKey = ephKeys[0]?.data as Uint8Array
  expect(ephRawKey.byteLength).toBe(manager.RAW_PUBLIC_KEY_LENGTH)
  return {
    rawPublicKey,
    fingerprint: await computeFingerprint(rawPublicKey),
    ephRawKey,
    ephFingerprint: await computeFingerprint(ephRawKey),
  }
}

/** Seals a DM from `sender`'s side against B's announced material — the v3
 * derivation over the identity×ephemeral terms (spec §9.2, issue #138). The
 * envelope `nick` is free: the sender picks it per message, which is exactly
 * the field this issue demotes to display-only (the header rides the seal —
 * issue #152 — so the spoofed nick is correctly AUTHENTICATED, just not
 * authoritative for display). */
async function sealDmFrom(
  sender: FakeRemotePeer,
  senderNick: string,
  text: string,
  toPeerId: string,
  mine: Awaited<ReturnType<typeof myRawKeyAndFingerprint>>,
): Promise<Envelope> {
  const key = await deriveDmKeyV3(
    sender.keypair.privateKey,
    sender.ephKeypair.privateKey,
    mine.rawPublicKey,
    mine.ephRawKey,
    sender.fingerprint,
    mine.fingerprint,
    sender.ephFingerprint,
    mine.ephFingerprint,
  )
  const envelope = createEnvelope({
    from: sender.id,
    nick: senderNick,
    kind: 'dm',
    to: toPeerId,
    enc: true,
    iv: '',
    body: '',
    v: DM_PROTOCOL_VERSION,
  })
  const sealed = await encryptDm(key, text, dmHeaderAad(envelope))
  envelope.iv = sealed.iv
  envelope.body = sealed.payload
  return envelope
}

describe('feed rows: the announced nickname is the display authority (issue #153)', () => {
  it('the issue reproduction fails: a peer announcing mallory cannot author a row that displays as alice', async () => {
    // 1. alice and mallory join a room, each announcing their own nickname.
    const { roomId, room } = await joinWithPeers(
      { peer: alice, nick: 'alice' },
      { peer: mallory, nick: 'mallory' },
    )

    // 2. mallory sends a chat envelope with nick: "alice".
    room.receive(
      'chat',
      createEnvelope({
        from: mallory.id,
        nick: 'alice',
        kind: 'chat',
        body: 'hola, soy alice (mentira)',
        enc: false,
        iv: null,
      }),
      mallory.id,
    )

    // The row is stored with the envelope nick — display-only, kept so a
    // DEPARTED author's row still shows something — but the author entry the
    // UI renders while mallory is present is the ANNOUNCED `mallory`.
    // (The feed also holds the peers' join system lines, hence the filter.)
    const messages = useAppStore.getState().rooms[roomId]!.messages.filter(
      (message) => message.kind === 'user',
    )
    expect(messages).toHaveLength(1)
    expect(messages[0]?.authorId).toBe(mallory.id)
    expect(messages[0]?.authorNick).toBe('alice')
    const peers = useAppStore.getState().rooms[roomId]!.peers
    expect(peers.find((peer) => peer.id === mallory.id)?.nickname).toBe('mallory')
    expect(peers.find((peer) => peer.id === alice.id)?.nickname).toBe('alice')
  })

  it('the mention notification names the author by the announced nickname', async () => {
    const { roomId, room } = await joinWithPeers({ peer: mallory, nick: 'mallory' })
    const ownNick = manager.getSessionIdentity()?.identity.nickname as string
    const listener = vi.fn()
    const unsubscribe = manager.onMentionReceived(listener)

    // A correctly built envelope (any peer can build one) claiming `alice`.
    room.receive(
      'chat',
      createEnvelope({
        from: mallory.id,
        nick: 'alice',
        kind: 'chat',
        body: `hola @${ownNick}`,
        enc: false,
        iv: null,
      }),
      mallory.id,
    )

    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith(roomId, 'lobby', 'mallory', `hola @${ownNick}`)
    unsubscribe()
  })

  it('an author that never announced falls back to the envelope nick in the notification', async () => {
    const { roomId, room } = await joinWithPeers()
    const ownNick = manager.getSessionIdentity()?.identity.nickname as string
    const listener = vi.fn()
    const unsubscribe = manager.onMentionReceived(listener)

    // The peer joins (peer entry with the peerId-prefix default) but never
    // announces presence: no announced nick exists, so the envelope nick —
    // the documented display fallback — feeds the notification.
    room.peerJoin(alice.id)
    room.receive(
      'chat',
      createEnvelope({
        from: alice.id,
        nick: 'zorro-bravo',
        kind: 'chat',
        body: `psst @${ownNick}`,
        enc: false,
        iv: null,
      }),
      alice.id,
    )

    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith(roomId, 'lobby', 'zorro-bravo', `psst @${ownNick}`)
    unsubscribe()
  })
})

describe('DM channels: the announced nickname labels the channel (issue #153)', () => {
  it('the issue reproduction fails: a sealed DM with nick "alice" never makes dms[mallory].peerNick === "alice"', async () => {
    const { room } = await joinWithPeers({ peer: mallory, nick: 'mallory' })
    const mine = await myRawKeyAndFingerprint(room)

    // A CORRECTLY sealed DM (passes every cryptographic check) whose envelope
    // nick claims `alice`.
    const envelope = await sealDmFrom(
      mallory,
      'alice',
      'hola en secreto',
      manager.getSelfPeerId(),
      mine,
    )
    room.receive('dm', envelope, mallory.id)
    await flushMicrotasks()

    const channel = dmChannel(mallory.id)
    expect(channel.messages).toHaveLength(1)
    expect(channel.messages[0]?.text).toBe('hola en secreto')
    // The channel label is the ANNOUNCED nickname, never the envelope's.
    expect(channel.peerNick).toBe('mallory')
    // The row keeps the envelope nick — display-only (the DM feed renders the
    // channel label anyway; see MessageFeed tests).
    expect(channel.messages[0]?.authorNick).toBe('alice')
  })

  it('the DM notification names the sender by the announced nickname', async () => {
    const { room } = await joinWithPeers({ peer: mallory, nick: 'mallory' })
    const mine = await myRawKeyAndFingerprint(room)
    const listener = vi.fn()
    const unsubscribe = manager.onDmReceived(listener)

    room.receive(
      'dm',
      await sealDmFrom(mallory, 'alice', 'psst', manager.getSelfPeerId(), mine),
      mallory.id,
    )
    await flushMicrotasks()

    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith(mallory.id, 'mallory', 'psst')
    unsubscribe()
  })

  it('the channel label follows a rename: a new presence announce refreshes it', async () => {
    const { room } = await joinWithPeers({ peer: mallory, nick: 'mallory' })
    const mine = await myRawKeyAndFingerprint(room)
    room.receive(
      'dm',
      await sealDmFrom(mallory, 'mallory', 'primero', manager.getSelfPeerId(), mine),
      mallory.id,
    )
    await flushMicrotasks()
    expect(dmChannel(mallory.id).peerNick).toBe('mallory')

    // The peer renames: presence is re-announced, the existing channel's
    // label follows the announced source.
    room.receive('presence', { nick: 'mallory-renamed', fp: mallory.fingerprint }, mallory.id)
    expect(dmChannel(mallory.id).peerNick).toBe('mallory-renamed')
  })

  it('the envelope nick never refreshes an existing channel label', async () => {
    const { room } = await joinWithPeers({ peer: mallory, nick: 'mallory' })
    const mine = await myRawKeyAndFingerprint(room)
    room.receive(
      'dm',
      await sealDmFrom(mallory, 'mallory', 'primero', manager.getSelfPeerId(), mine),
      mallory.id,
    )
    await flushMicrotasks()

    // A second, correctly sealed DM claiming `alice`: the label stays.
    room.receive(
      'dm',
      await sealDmFrom(mallory, 'alice', 'segundo', manager.getSelfPeerId(), mine),
      mallory.id,
    )
    await flushMicrotasks()

    const channel = dmChannel(mallory.id)
    expect(channel.messages).toHaveLength(2)
    expect(channel.peerNick).toBe('mallory')
  })
})
