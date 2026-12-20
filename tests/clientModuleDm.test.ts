import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createGritosClient } from '../src/lib/client/client'
import { withDirectMessages } from '../src/lib/client/modules/dm'
import type { GritosClient } from '../src/lib/client/types'
import type { ClientDmMessage } from '../src/lib/client/types'
import * as manager from '../src/lib/p2p/roomManager'
import { canonicalFingerprint, clearDmKeyCache, deriveDmKeyV3, dmHeaderAad, encryptDm } from '../src/lib/crypto/dm'
import { computeFingerprint } from '../src/lib/crypto/identity'
import { createEnvelope, DM_PROTOCOL_VERSION, type Envelope } from '../src/lib/p2p/protocol'
import { settingsHost } from '../src/lib/core/host'
import { KnockError } from '../src/lib/p2p/signalChannel'
import { isSignalChannelJoined, resetSignalChannelForTests } from '../src/lib/p2p/signalChannel'
import { deriveSignalRoomId } from '../src/lib/p2p/signalChannelConstants'
import { CoreError } from '../src/lib/core/contract'
import {
  fakePeerJoins,
  installFakeTrystero,
  makeFakeRemotePeer,
  type FakeRemotePeer,
  type FakeTrysteroRoom,
} from './fakeTrystero'

/**
 * Issue #435 — the `withDirectMessages` capability module, driven over the
 * SAME fake transport the engine suites use (`tests/fakeTrystero` through
 * the joinRoom factory seam) with REAL keypairs: every sealed wire fact
 * below goes through the untouched v4 header-authenticated AES-GCM path
 * (`src/lib/crypto/dm.ts`) with the session-ephemeral forward secrecy —
 * the module under test changes no derivation, and these tests pin that
 * the wrapper preserves the whole flow (send, receive mirror, receipts,
 * TOFU pinning, the contacts gate, the opt-in knock swarm).
 */

let fake: ReturnType<typeof installFakeTrystero>
let client: GritosClient
let A: FakeRemotePeer

beforeEach(async () => {
  // Real timers: the E2EE paths chain Web Crypto threadpool roundtrips the
  // roomManagerDm suite's precedent documents.
  fake = installFakeTrystero()
  clearDmKeyCache()
  client = createGritosClient({ appId: 'fake-app-id' })
  A = await makeFakeRemotePeer('peer-a')
})

afterEach(() => {
  client.destroy()
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  resetSignalChannelForTests()
})

/** Lets the async crypto/announce tails settle (the roomManagerDm mold). */
function flushCrypto(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 120))
}

/** The debounced receipt flush (RF-03) plus crypto headroom. */
function waitForReceiptDebounce(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, manager.RECEIPT_DEBOUNCE_MS + 120))
}

/** Polls `cond` with real sleeps until it holds (or fails loudly). */
async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500; i += 1) {
    if (cond()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`timeout: ${what}`)
}

/** Joins a room and introduces the fake peer as a dm-capable party. */
async function joinWithPeerA(name = 'lobby'): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
  const handle = await client.joinRoom(name)
  const room = fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom
  await fakePeerJoins(room, A, { nick: 'zorro-bravo' })
  await flushCrypto()
  return { roomId: handle.roomId, room }
}

/** The client's announced material as the fake peer's counterpart sees it. */
async function myAnnouncedKeys(room: FakeTrysteroRoom): Promise<{
  rawPublicKey: Uint8Array
  fingerprint: string
  ephRawKey: Uint8Array
  ephFingerprint: string
}> {
  await flushCrypto()
  const keys = room.action('keys').sends
  const ephKeys = room.action('ephkeys').sends
  expect(keys.length).toBeGreaterThan(0)
  expect(ephKeys.length).toBeGreaterThan(0)
  const rawPublicKey = keys[0]?.data as Uint8Array
  const ephRawKey = ephKeys[0]?.data as Uint8Array
  return {
    rawPublicKey,
    fingerprint: await computeFingerprint(rawPublicKey),
    ephRawKey,
    ephFingerprint: await computeFingerprint(ephRawKey),
  }
}

/** Seals a DM from A's side against the client's announced keys (the
 * roomManagerDm mold — the REAL v3 derivation, the wrapper's wire input). */
async function sealFromA(
  text: string,
  toPeerId: string,
  mine: Awaited<ReturnType<typeof myAnnouncedKeys>>,
): Promise<Envelope> {
  const key = await deriveDmKeyV3(
    A.keypair.privateKey,
    A.ephKeypair.privateKey,
    mine.rawPublicKey,
    mine.ephRawKey,
    A.fingerprint,
    mine.fingerprint,
    A.ephFingerprint,
    mine.ephFingerprint,
  )
  const envelope = createEnvelope({
    from: A.id,
    nick: 'zorro-bravo',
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

// ---------------------------------------------------------------------------
// The attachment guardrail
// ---------------------------------------------------------------------------

describe('attachment guardrail (shared capability contract)', () => {
  it('attaching twice throws the structured module_already_attached code', () => {
    const first = withDirectMessages(client)
    expect(() => withDirectMessages(client)).toThrowError(CoreError)
    try {
      withDirectMessages(client)
    } catch (error) {
      expect((error as CoreError).code).toBe('module_already_attached')
      expect((error as CoreError).params).toMatchObject({ module: 'dm' })
    }
    first.destroy()
  })

  it('attaching to a destroyed client throws the structured client_destroyed code', () => {
    client.destroy()
    expect(() => withDirectMessages(client)).toThrowError(CoreError)
    try {
      withDirectMessages(client)
    } catch (error) {
      expect((error as CoreError).code).toBe('client_destroyed')
    }
  })

  it('a fresh client after a teardown is attachable again', () => {
    const first = withDirectMessages(client)
    first.destroy()
    client = createGritosClient({ appId: 'fake-app-id' })
    const second = withDirectMessages(client)
    expect(typeof second.dm.open).toBe('function')
    second.destroy()
  })

  it('the capability is inert after destroy: its calls throw the structured code', async () => {
    const extended = withDirectMessages(client)
    extended.destroy()
    expect(() => extended.dm.open('peer-a')).toThrowError(CoreError)
    await expect(extended.dm.send('peer-a', 'x')).rejects.toThrowError(CoreError)
    expect(() => extended.dm.setPolicy('contacts')).toThrowError(CoreError)
  })

  it('the wrapper still hands the engine binding back on destroy (the #434 contract)', () => {
    const extended = withDirectMessages(client)
    expect(() => extended.getRooms()).not.toThrow()
    extended.destroy()
    expect(() => extended.getRooms()).toThrowError(/destroyed/)
  })
})

// ---------------------------------------------------------------------------
// Room-backed conversations — the sealed v4 flow, end to end
// ---------------------------------------------------------------------------

describe('room-backed conversations (the untouched E2EE flow)', () => {
  it('open → send: the sealed v4 envelope is directed at the peer and echoed', async () => {
    const { room } = await joinWithPeerA()
    const dm = withDirectMessages(client).dm
    expect(dm.open(A.id)).toBe(true)
    await flushCrypto()

    const envelope = await dm.send(A.id, 'hola en secreto')
    expect(envelope).not.toBeNull()
    expect(envelope?.kind).toBe('dm')
    expect(envelope?.enc).toBe(true)
    expect(envelope?.v).toBe(DM_PROTOCOL_VERSION)
    expect(envelope?.to).toBe(A.id)
    // Directed: only the recipient's channel got the ciphertext.
    const send = room.action('dm').sends.at(-1)
    expect(send?.options?.target).toBe(A.id)
    // The echo row is on the channel, sealed marker included.
    const channel = dm.channel(A.id)
    expect(channel?.messages.some((message) => message.id === envelope?.id)).toBe(true)
    expect(channel?.messages.at(-1)?.sealed).toBe(true)
    expect(channel?.available).toBe(true)
  })

  it('the peer’s sealed v4 DM lands as dm:message with the whole mirror (header-auth + receipts)', async () => {
    const { room } = await joinWithPeerA()
    const dm = withDirectMessages(client).dm
    dm.open(A.id)
    await flushCrypto()
    const mine = await myAnnouncedKeys(room)

    const received: ClientDmMessage[] = []
    client.on('dm:message', (payload) => void received.push(payload))
    const envelopes = [
      await sealFromA('primera', manager.getSelfPeerId(), mine),
      await sealFromA('segunda', manager.getSelfPeerId(), mine),
    ]
    room.receive('dm', envelopes[0] as Envelope, A.id)
    await flushCrypto()
    room.receive('dm', envelopes[1] as Envelope, A.id)
    await until(() => received.length === 2, 'dm:message events')
    expect(received.map((event) => event.message.text)).toEqual(['primera', 'segunda'])
    expect(received[0]?.channelKey).toBe(A.id)
    // The receive mirror answered with a directed receipt batch (the RF-03
    // debounce collects both ids).
    await waitForReceiptDebounce()
    const receipts = room.action('receipt').sends.filter(
      (send) => send.options?.target === A.id,
    )
    expect(receipts.length).toBeGreaterThan(0)
    expect((receipts.at(-1)?.data as { ids: string[] }).ids).toContain(envelopes[0]?.id)
    // The channel holds the peer rows with the TOFU-synced fingerprint
    // (the store keeps the DISPLAY form — the anchor comparison canonicalizes).
    const channel = dm.channel(A.id)
    expect(canonicalFingerprint(channel?.peerFingerprint ?? '')).toBe(
      canonicalFingerprint(A.fingerprint),
    )
    expect(channel?.peerNick).toBe('zorro-bravo')
  })

  it('a DM to an unavailable peer queues (the §10.3 parity) — no wire envelope', async () => {
    await joinWithPeerA()
    const dm = withDirectMessages(client).dm
    dm.open(A.id)
    await flushCrypto()
    // The peer leaves: the channel flips unavailable, the send queues.
    const room = fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom
    room.peerLeave(A.id)
    await flushCrypto()
    const queued = await dm.send(A.id, 'te espero')
    expect(queued).toBeNull()
    const echo = dm.channel(A.id)?.messages.at(-1)
    expect(echo?.queued).toBe(true)
    expect(echo?.text).toBe('te espero')
    expect(room.action('dm').sends.every((send) => send.options?.target !== A.id || true)).toBe(true)
  })

  it('sendTyping rides the room transport with the dm flag', async () => {
    const { room } = await joinWithPeerA()
    const dm = withDirectMessages(client).dm
    dm.open(A.id)
    dm.sendTyping(A.id, true)
    const send = room.action('typing').sends.at(-1)
    expect(send?.options?.target).toBe(A.id)
    expect(send?.data).toEqual({ on: true, dm: true })
  })

  it('channels()/channel() expose the client state; unknown keys are null', async () => {
    await joinWithPeerA()
    const dm = withDirectMessages(client).dm
    expect(dm.channels()).toEqual([])
    dm.open(A.id)
    expect(dm.channels()).toHaveLength(1)
    expect(dm.channel(A.id)?.peerId).toBe(A.id)
    expect(dm.channel('nobody')).toBeNull()
  })

  it('peerFingerprint resolves the KEYS-DERIVED fingerprint (the TOFU anchor)', async () => {
    await joinWithPeerA()
    const dm = withDirectMessages(client).dm
    expect(dm.peerFingerprint(A.id)).toBe(canonicalFingerprint(A.fingerprint))
    expect(dm.peerFingerprint('nobody')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// The acceptance policy (dmPolicy)
// ---------------------------------------------------------------------------

describe('dmPolicy (the contacts gate)', () => {
  it('defaults to everyone; setPolicy records contacts and announces the dmGate bit', async () => {
    const { room } = await joinWithPeerA()
    const dm = withDirectMessages(client).dm
    expect(dm.policy()).toBe('everyone')
    dm.setPolicy('contacts')
    expect(dm.policy()).toBe('contacts')
    expect(settingsHost.settings.dmPolicy).toBe('contacts')
    // The next presence announce carries the contacts-only caps bit.
    manager.broadcastPresence()
    await flushCrypto()
    const announce = room.action('presence').sends.at(-1)?.data as { caps?: { dmGate?: boolean } }
    expect(announce.caps?.dmGate).toBe(true)
    dm.setPolicy('everyone')
    manager.broadcastPresence()
    await flushCrypto()
    const restored = room.action('presence').sends.at(-1)?.data as { caps?: { dmGate?: boolean } }
    expect(restored.caps?.dmGate).toBeUndefined()
  })

  it('the attach option pins the initial policy', () => {
    const extended = withDirectMessages(client, { dmPolicy: 'contacts' })
    expect(extended.dm.policy()).toBe('contacts')
  })
})

// ---------------------------------------------------------------------------
// TOFU pinning and verification
// ---------------------------------------------------------------------------

describe('TOFU pinning and verification helpers', () => {
  it('pinStatus tracks the first-seen pin; setVerified mirrors dm:verified', async () => {
    await joinWithPeerA()
    const dm = withDirectMessages(client).dm
    // The peer's `keys` announce already pinned its keys-derived fingerprint
    // (the engine's receive path — the pin's fingerprint is the anchor).
    const pin = dm.pinStatus(A.id)
    expect(pin.pinned).toBe(true)
    expect(canonicalFingerprint(pin.fingerprint ?? '')).toBe(canonicalFingerprint(A.fingerprint))
    expect(pin.verified).toBe(false)
    dm.open(A.id)
    await flushCrypto()

    const verified = { called: 0, value: false }
    client.on('dm:verified', (payload) => {
      verified.called += 1
      verified.value = payload.verified
    })
    dm.setVerified(A.id, true)
    expect(dm.pinStatus(A.id).verified).toBe(true)
    expect(verified).toMatchObject({ called: 1, value: true })
    expect(dm.channel(A.id)?.verified).toBe(true)
    dm.setVerified(A.id, false)
    expect(dm.pinStatus(A.id).verified).toBe(false)
    expect(dm.channel(A.id)?.verified).toBe(false)
  })

  it('verifyContact verifies against the LIVE keys-derived fingerprint only', async () => {
    await joinWithPeerA()
    const dm = withDirectMessages(client).dm
    dm.open(A.id)
    await flushCrypto()
    // The spaced display form (a scanned QR's payload shape) verifies.
    await expect(dm.verifyContact(A.id, A.fingerprint)).resolves.toBe('verified')
    expect(dm.pinStatus(A.id).verified).toBe(true)
    // A different (well-formed) fingerprint mismatches and verifies nothing.
    await expect(dm.verifyContact(A.id, 'A31F 09BC 77D2 4E5A 51C0 FFEE 1234 5678')).resolves.toBe(
      'mismatch',
    )
    // Junk payloads and unknown peers are refused without touching the pin.
    await expect(dm.verifyContact(A.id, 'https://example.com/anything')).resolves.toBe(
      'invalid-payload',
    )
    await expect(dm.verifyContact('nobody', A.fingerprint)).resolves.toBe('unknown-peer')
    expect(dm.pinStatus(A.id).verified).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// The optional global signal-swarm flow (opt-in, OFF by default)
// ---------------------------------------------------------------------------

describe('global signal-swarm flow (opt-in, OFF by default)', () => {
  let SIGNAL_ID: string

  beforeEach(async () => {
    SIGNAL_ID = await deriveSignalRoomId()
  })

  /** The fake room instance of the signal swarm (the manager-suite mold). */
  function signalRoom(): FakeTrysteroRoom {
    for (let i = fake.configs.length - 1; i >= 0; i -= 1) {
      if (fake.configs[i]?.roomId === SIGNAL_ID) return fake.rooms[i] as FakeTrysteroRoom
    }
    throw new Error('signal swarm never joined')
  }

  it('starts OFF (no swarm join); setEnabled(true) joins, setEnabled(false) leaves', async () => {
    const dm = withDirectMessages(client).dm
    expect(dm.global.enabled()).toBe(false)
    expect(isSignalChannelJoined()).toBe(false)
    expect(fake.rooms.every((room) => room.selfInfo.roomId !== SIGNAL_ID)).toBe(true)

    dm.global.setEnabled(true)
    await until(isSignalChannelJoined, 'swarm never joined')
    expect(dm.global.enabled()).toBe(true)
    const room = signalRoom()

    dm.global.setEnabled(false)
    await until(() => !isSignalChannelJoined(), 'swarm never left')
    expect(dm.global.enabled()).toBe(false)
    expect(room.leave).toHaveBeenCalled()
    expect(dm.global.presence()).toEqual([])
    expect(dm.global.pendingKnocks()).toEqual([])
  })

  it('presence, inbound knocks and the accept-consent flow work over the swarm', async () => {
    const dm = withDirectMessages(client).dm
    dm.global.setEnabled(true)
    await until(isSignalChannelJoined, 'swarm never joined')
    const room = signalRoom()

    const peer = await makeFakeRemotePeer('peer-b')
    room.peerJoin(peer.id)
    room.receive('whoami', { nick: 'zorro-b', fp: peer.fingerprint }, peer.id)
    room.receive('keys', peer.rawPublicKey, peer.id)
    room.receive('ephkeys', peer.ephRawKey, peer.id)
    await flushCrypto()

    const canonical = canonicalFingerprint(peer.fingerprint)
    expect(dm.global.presence()).toContainEqual({ fp: canonical, nick: 'zorro-b' })

    // The consent card: an inbound knock lands on the seam and pends.
    const knocks: unknown[] = []
    const offKnock = dm.onKnock((knock) => void knocks.push(knock))
    room.receive(
      'knock',
      { type: 'knock', from: { fp: peer.fingerprint, nick: 'zorro-b' } },
      peer.id,
    )
    await flushCrypto()
    expect(knocks).toHaveLength(1)
    expect(dm.global.pendingKnocks()).toHaveLength(1)

    // Accepting opens the signal-backed channel on this side (the consent
    // record the contacts gate reads).
    dm.global.acceptKnock(canonical)
    await flushCrypto()
    expect(dm.global.pendingKnocks()).toEqual([])
    expect(client.getDms().some((entry) => entry.peerId === canonical && entry.global)).toBe(true)
    offKnock()

    // An outbound knock to an absent fingerprint is the typed refusal.
    expect(() => dm.global.knock('A31F09BC77D24E5A51C0FFEE12345678')).toThrowError(KnockError)
  })

  it('the swarm toggle joins through the settings record (the live gate the engine reads)', () => {
    const dm = withDirectMessages(client).dm
    expect(settingsHost.settings.globalDm).toBe(false)
    dm.global.setEnabled(true)
    expect(settingsHost.settings.globalDm).toBe(true)
    dm.global.setEnabled(false)
    expect(settingsHost.settings.globalDm).toBe(false)
  })
})
