import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as manager from '../src/lib/p2p/roomManager'
import type { Stroke } from '../src/lib/p2p/board'
import { useAppStore, INITIAL_APP_STATE, type DmChannel } from '../src/stores/useAppStore'
import { useSettingsStore } from '../src/stores/useSettingsStore'
import { computeFingerprint } from '../src/lib/crypto/identity'
import {
  bytesToBase64,
  canonicalFingerprint,
  clearDmKeyCache,
  decryptDm,
  deriveDmKeyV3,
  dmHeaderAad,
  encryptDm,
} from '../src/lib/crypto/dm'
import { pinTofuFingerprint, setTofuVerified } from '../src/lib/tofu'
import {
  createEnvelope,
  DM_PROTOCOL_VERSION,
  MAX_CLOCK_SKEW_MS,
  MAX_ENVELOPE_AGE_MS,
  PROTOCOL_VERSION,
  parseEnvelope,
  type Envelope,
} from '../src/lib/p2p/protocol'
import {
  fakePeerJoins,
  installFakeTrystero,
  makeFakeRemotePeer,
  type FakeRemotePeer,
  type FakeTrysteroRoom,
  type SendRecord,
} from './fakeTrystero'

/**
 * M3 — E2EE DM flow over the fake Trystero mesh. Since issue #138 (spec
 * §9.2) the flow runs v3: keys derive from SESSION-EPHEMERAL ECDH pairs
 * PLUS the two identity×ephemeral ECDH terms (the `keys` and `ephkeys`
 * announces) with both fingerprint pairs in the salt, envelopes carry
 * `v: DM_PROTOCOL_VERSION`, and a connected peer without an ephemeral
 * announce is an explicit legacy state. The manager under test plays peer
 * B; the tests play peer A (building real sealed envelopes with an A-side
 * identity + ephemeral keypair against B's announced keys) and peer C (a
 * third peer that must never decrypt or store what is not addressed to
 * it).
 */

let fake: ReturnType<typeof installFakeTrystero>

beforeEach(() => {
  // Real timers: the E2EE receive path chains several Web Crypto threadpool
  // roundtrips (ECDH → HKDF → AES-GCM) that vitest fake timers do not pump;
  // the debounced receipt and the typing TTL below wait real milliseconds.
  fake = installFakeTrystero()
})

afterEach(() => {
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
})

/** Lets the async decrypt/store tail (and its crypto) settle. The M4 suite
 * runs PBKDF2 workloads alongside, so the fixed sleep needs real headroom
 * over the ECDH → HKDF → AES-GCM threadpool roundtrips. */
function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 60))
}

/** Polls `cond` until it holds (or the budget elapses, then fail). The
 * availability flip's queued-DM flush runs the full deriveDmSessionKey →
 * seal → send chain, whose tail the fixed sleep cannot bound under CI's
 * parallel-worker load: one flake undershot the fixed sleep exactly there
 * (fixed in 752a507), the next run undershot this helper's own 2 s
 * ceiling, and a third run — CI run 48677341942, the Pages deploy gate of
 * issue #339 — undershot the raised 15 s ceiling itself. The sibling
 * workers run PBKDF2 workloads, so every Web Crypto roundtrip can stall
 * for seconds behind the shared threadpool; a bad scheduling draw makes
 * the whole chain exceed even 15 s. Two more undershoots of the 45 s
 * default followed during the issue #361 dry-runs (CI runs 48888207333
 * and 48890165870 — the release pipeline runs the suite twice per
 * release, doubling the exposure), and two further undershoots of the
 * 75 s default right after (CI runs 48893636497 and 48894256783). The
 * 150 s default still failed the v1.1.5 deploy gate: issue #379 pinned
 * the real cause — the flip fired from the ephkeys fingerprint's tail
 * while the identity fingerprint was still hashing, parking the queued
 * flush with no future hook, a wait no budget can fix. With the keys
 * tail's retry in place the chain always converges, so the default is
 * back to a tight 15 s (per-test overrides to 60 s). */
function until(cond: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      if (cond()) return resolve()
      if (Date.now() > deadline)
        return reject(new Error(`condition not met within ${timeoutMs}ms`))
      setTimeout(tick, 20)
    }
    tick()
  })
}

function waitForReceiptDebounce(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, manager.RECEIPT_DEBOUNCE_MS + 100))
}

function storedRoom(roomId: string) {
  const room = useAppStore.getState().rooms[roomId]
  if (room === undefined) throw new Error(`room ${roomId} not in store`)
  return room
}

function dmChannel(peerId: string): DmChannel {
  const channel = useAppStore.getState().dms[peerId]
  if (channel === undefined) throw new Error(`dm channel ${peerId} not in store`)
  return channel
}

let A: FakeRemotePeer
let C: FakeRemotePeer

beforeEach(async () => {
  clearDmKeyCache()
  A = await makeFakeRemotePeer('peer-a')
  C = await makeFakeRemotePeer('peer-c')
})

/** Joins the manager into a room and introduces remote peer A into it as a
 * dm-capable peer (join + presence + `keys` + `ephkeys`). */
async function joinWithPeerA(name = 'lobby'): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
  const connection = await manager.joinRoom(name)
  const room = fake.rooms[fake.rooms.length - 1]
  await fakePeerJoins(room, A, { nick: 'zorro-bravo' })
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

/** Seals a DM from A's side against B's announced material — the v3
 * derivation over the identity×ephemeral terms (spec §9.2, issue #138).
 * `header` carries ts/ttl overrides applied BEFORE sealing (issue #152:
 * the header is authenticated, so it must vary through the header fields
 * the seal covers, never by editing the sealed envelope). */
async function sealFromA(
  text: string,
  toPeerId: string,
  mine: Awaited<ReturnType<typeof myRawKeyAndFingerprint>>,
  header?: { ts?: number; ttl?: number },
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
  return sealFromAWithKey(key, text, toPeerId, header)
}

function sealFromAWithKey(
  key: CryptoKey,
  text: string,
  toPeerId: string,
  header?: { ts?: number; ttl?: number },
): Promise<Envelope> {
  // Issue #152 — the v4 envelope header is part of the seal (the AES-GCM
  // additional data the receive path recomputes): build the envelope first,
  // apply the ts/ttl variations to the header, seal over it, then fill
  // iv/body.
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
  if (header?.ts !== undefined) envelope.ts = header.ts
  if (header?.ttl !== undefined) envelope.ttl = header.ttl
  return encryptDm(key, text, dmHeaderAad(envelope)).then((sealed) => {
    envelope.iv = sealed.iv
    envelope.body = sealed.payload
    return envelope
  })
}

/**
 * Issue #21 — seals `text` with `key` via raw crypto.subtle, BYPASSING
 * encryptDm's send-side 4000-char cap (which only binds honest clients):
 * what a key-holding malicious peer can produce. The header still rides the
 * GCM additional data (issue #152) — a key-holding peer can seal ANY header,
 * so the malicious-peer model includes a well-formed one.
 */
async function sealFromAWithKeyRaw(
  key: CryptoKey,
  text: string,
  toPeerId: string,
): Promise<Envelope> {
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
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: dmHeaderAad(envelope) as BufferSource },
      key,
      new TextEncoder().encode(text) as BufferSource,
    ),
  )
  const combined = new Uint8Array(iv.length + ciphertext.length)
  combined.set(iv)
  combined.set(ciphertext, iv.length)
  envelope.iv = bytesToBase64(iv)
  envelope.body = bytesToBase64(combined)
  return envelope
}

/** Seals a DM from an arbitrary peer's side against B's announced material. */
async function sealFromX(
  peer: FakeRemotePeer,
  text: string,
  mine: Awaited<ReturnType<typeof myRawKeyAndFingerprint>>,
): Promise<Envelope> {
  const key = await deriveDmKeyV3(
    peer.keypair.privateKey,
    peer.ephKeypair.privateKey,
    mine.rawPublicKey,
    mine.ephRawKey,
    peer.fingerprint,
    mine.fingerprint,
    peer.ephFingerprint,
    mine.ephFingerprint,
  )
  const envelope = createEnvelope({
    from: peer.id,
    nick: 'desconocido',
    kind: 'dm',
    to: manager.getSelfPeerId(),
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

describe('incoming DM (RF-04, §9.2 v3)', () => {
  it('A sends to B: B decrypts, stores it on the channel and answers a directed receipt', async () => {
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)

    const envelope = await sealFromA('hola en secreto', manager.getSelfPeerId(), mine)
    // Issue #93/#138 — the wire field the whole dm path hangs off.
    expect(envelope.v).toBe(DM_PROTOCOL_VERSION)
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()

    const channel = dmChannel(A.id)
    expect(channel.messages).toHaveLength(1)
    expect(channel.messages[0]).toMatchObject({
      id: envelope.id,
      roomId: `dm:${A.id}`,
      authorId: A.id,
      authorNick: 'zorro-bravo',
      text: 'hola en secreto',
      status: 'delivered',
      kind: 'user',
    })
    // The sender is in a shared room: the channel is available.
    expect(channel.available).toBe(true)
    // A announced `ephkeys`: a dm-capable peer, never flagged legacy.
    expect(channel.compat).toBe('compatible')
    expect(channel.peerNick).toBe('zorro-bravo')
    // The channel fingerprint is the keys-derived (identity) one.
    expect(channel.peerFingerprint).toBe(A.fingerprint)

    // Read receipt, debounced and directed to the sender (§7.1).
    expect(room.action('receipt').sends).toHaveLength(0)
    await waitForReceiptDebounce()
    const receipt = room.lastSend('receipt')
    expect(receipt.data).toEqual({ ids: [envelope.id] })
    expect(receipt.options).toEqual({ target: A.id })
  })

  it('fires the onDmReceived seam for the notifications layer', async () => {
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)
    const listener = vi.fn()
    const unsubscribe = manager.onDmReceived(listener)

    const envelope = await sealFromA('psst', manager.getSelfPeerId(), mine)
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()

    expect(listener).toHaveBeenCalledWith(A.id, 'zorro-bravo', 'psst')
    unsubscribe()
    // A FRESH sealed envelope (issue #152: the header is authenticated, so
    // a fresh id requires a fresh seal) — the assertion is that the
    // unsubscribed listener never fires again.
    room.receive('dm', await sealFromA('otro', manager.getSelfPeerId(), mine), A.id)
    await flushMicrotasks()
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('received ttl DM expires on the receiver clock and sweeps from the channel (issue #96)', async () => {
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)

    // The ttl rides the SEALED header (issue #152).
    const envelope = await sealFromA('secreto fugaz', manager.getSelfPeerId(), mine, { ttl: 30 })
    // Real timers (Web Crypto): the append-time Date.now() sits between the
    // receive and the assertion — a range pins the receiver-clock rule.
    const receivedAt = Date.now()
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()

    const landed = dmChannel(A.id).messages[0]
    expect(landed?.expiresAt).toBeGreaterThanOrEqual(receivedAt + 30_000)
    expect(landed?.expiresAt).toBeLessThanOrEqual(Date.now() + 30_000)

    // One sweep past the expiry removes it and feeds the separator count.
    expect(manager.pruneExpiredMessages(Date.now() + 31_000)).toEqual([envelope.id])
    const channel = dmChannel(A.id)
    expect(channel.messages).toHaveLength(0)
    expect(channel.expiredCount).toBe(1)

    // No resurrection: a replay of the same envelope never re-enters.
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).messages).toHaveLength(0)
  })

  it('a third peer (C) receiving the same envelope must not decrypt or store it', async () => {
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)
    void mine // B's raw key is only needed implicitly: C's payload can never open.

    // C joins and announces its (different) identity AND ephemeral keys.
    await fakePeerJoins(room, C)
    await flushMicrotasks()

    // Addressed to us, but sealed for the A↔C pair — C's transport relays
    // it (or C forges it): the payload cannot open under our A↔B key.
    const keyAC = await deriveDmKeyV3(
      A.keypair.privateKey,
      A.ephKeypair.privateKey,
      C.rawPublicKey,
      C.ephRawKey,
      A.fingerprint,
      C.fingerprint,
      A.ephFingerprint,
      C.ephFingerprint,
    )
    const sealed = await encryptDm(keyAC, 'secreto ajeno')
    const foreign = createEnvelope({
      from: A.id,
      nick: 'zorro-bravo',
      kind: 'dm',
      to: manager.getSelfPeerId(),
      enc: true,
      iv: sealed.iv,
      body: sealed.payload,
      v: DM_PROTOCOL_VERSION,
    })
    room.receive('dm', foreign, C.id)
    await flushMicrotasks()

    expect(useAppStore.getState().dms[A.id]).toBeUndefined()
    expect(useAppStore.getState().dms[C.id]).toBeUndefined()
    // And the manager never answered a receipt for it.
    expect(room.action('receipt').sends).toHaveLength(0)
  })

  // Defense in depth (issue #18): sends are now directed at the recipient,
  // but peers running older builds may still broadcast — a `dm` addressed
  // to somebody else must still be discarded here (§7.3, never relayed).
  it('discards dms addressed to somebody else (never relayed, §7.3)', async () => {
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)

    const envelope = await sealFromA('para otro', 'someone-else', mine)
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()

    expect(useAppStore.getState().dms[A.id]).toBeUndefined()
  })

  it('discards dms from peers whose public key is unknown', async () => {
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)

    const stranger = await makeFakeRemotePeer('peer-x')
    const envelope = await sealFromX(stranger, 'who are you?', mine)
    room.receive('dm', envelope, stranger.id)
    await flushMicrotasks()

    expect(useAppStore.getState().dms[stranger.id]).toBeUndefined()
  })

  it('ignores dm envelopes that are not encrypted (§7.2: dm is always enc)', async () => {
    const { room } = await joinWithPeerA()
    const envelope = createEnvelope({
      from: A.id,
      nick: 'zorro-bravo',
      kind: 'dm',
      to: manager.getSelfPeerId(),
      enc: false,
      body: 'en claro',
      v: DM_PROTOCOL_VERSION,
    })
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()
    expect(useAppStore.getState().dms[A.id]).toBeUndefined()
  })

  // Issue #21 — the ciphertext cap still admits ~12 KB of ciphertext and the
  // send-side 4000-char cap only binds honest clients, so a key-holding peer
  // can seal an over-limit plaintext that opens validly. The receive path
  // discards it with zero side effects.
  it('discards a decrypted plaintext above the 4000-char limit (issue #21)', async () => {
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)

    // 4001 chars seals to ~5.4 KB of base64: inside the ciphertext cap, so
    // only the post-decrypt limit can reject it.
    const keyAB = await deriveDmKeyV3(
      A.keypair.privateKey,
      A.ephKeypair.privateKey,
      mine.rawPublicKey,
      mine.ephRawKey,
      A.fingerprint,
      mine.fingerprint,
      A.ephFingerprint,
      mine.ephFingerprint,
    )
    const envelope = await sealFromAWithKeyRaw(keyAB, 'a'.repeat(4001), manager.getSelfPeerId())
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()

    // No channel, no message, no debounced receipt (§7.3 silence).
    expect(useAppStore.getState().dms[A.id]).toBeUndefined()
    await waitForReceiptDebounce()
    expect(room.action('receipt').sends).toHaveLength(0)
  })
})

describe('outgoing DM (RF-04, §9.2 v3)', () => {
  it('sendDm sends the encrypted envelope directed at the recipient (issue #18) and echoes the own message', async () => {
    await manager.ensureSessionIdentity()
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)
    expect(manager.openDmChannel(A.id)).toBe(true)

    const envelope = await manager.sendDm(A.id, 'hola desde B')
    expect(envelope).not.toBeNull()
    const sent = room.lastSend('dm')
    expect(sent.data).toEqual(envelope)
    // Targeted delivery: the ciphertext reaches A only, never the rest of
    // the shared room's mesh (metadata leak, issue #18).
    expect(sent.options).toEqual({ target: A.id })
    const wire = envelope as Envelope
    // Issue #93/#138 (spec §9.2) — the sender is flipped to v3 envelopes.
    expect(wire.v).toBe(DM_PROTOCOL_VERSION)
    expect(wire.kind).toBe('dm')
    expect(wire.to).toBe(A.id)
    expect(wire.enc).toBe(true)

    // Only the holder of A's identity AND ephemeral private keys can open
    // it: the v3 derivation mirrors the manager's (issue #138 — the
    // identity×ephemeral terms need both private halves of one end).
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
    // Issue #152 — the manager's v4 output authenticates its header, so the
    // standalone derivation opens it only with the envelope's own AAD.
    await expect(
      decryptDm(key, { iv: wire.iv as string, payload: wire.body }, dmHeaderAad(wire)),
    ).resolves.toBe('hola desde B')

    const channel = dmChannel(A.id)
    expect(channel.messages).toHaveLength(1)
    expect(channel.messages[0]).toMatchObject({
      authorId: 'self',
      text: 'hola desde B',
      status: 'sent',
    })
  })

  it('sendDm attaches an optional ttl to the v3 envelope (issue #96)', async () => {
    await manager.ensureSessionIdentity()
    const { room } = await joinWithPeerA()
    manager.openDmChannel(A.id)

    const envelope = await manager.sendDm(A.id, 'ephemeral secret', 60)
    expect(envelope).not.toBeNull()
    // Test guard: ttl rides the CURRENT dm version (v3) — no v bump — and
    // the receiving parser accepts the wire form whole.
    const wire = envelope as Envelope
    expect(wire.ttl).toBe(60)
    expect(wire.v).toBe(DM_PROTOCOL_VERSION)
    expect(room.lastSend('dm').data).toEqual(envelope)
    expect(parseEnvelope(wire)?.ttl).toBe(60)
  })

  it('flips own DM messages to delivered when the peer receipts them', async () => {
    await manager.ensureSessionIdentity()
    await joinWithPeerA()
    manager.openDmChannel(A.id)

    const envelope = await manager.sendDm(A.id, 'acuse')
    expect(envelope).not.toBeNull()

    fake.rooms[0]?.receive('receipt', { ids: [envelope?.id] }, A.id)
    expect(dmChannel(A.id).messages[0]?.status).toBe('delivered')
  })

  it('rejects text above the 4000-char limit at the send-API level', async () => {
    await manager.ensureSessionIdentity()
    await joinWithPeerA()
    manager.openDmChannel(A.id)
    const envelope = await manager.sendDm(A.id, 'a'.repeat(4001))
    expect(envelope).toBeNull()
    expect(dmChannel(A.id).messages).toHaveLength(0)
  })

  it('refuses to send when the peer shares no active room (RF-04 disconnected)', async () => {
    await manager.ensureSessionIdentity()
    await joinWithPeerA()
    manager.openDmChannel(A.id)
    expect(await manager.sendDm(A.id, 'hola')).not.toBeNull()

    // A leaves the last shared room → the channel goes unavailable and the
    // send is refused, while the history stays in memory.
    fake.rooms[0]?.peerLeave(A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).available).toBe(false)
    expect(dmChannel(A.id).messages.length).toBeGreaterThan(0)
    expect(await manager.sendDm(A.id, 'still there?')).toBeNull()

    // Back into a shared room, announcing identity AND ephemeral keys →
    // available again.
    await fakePeerJoins(fake.rooms[0] as FakeTrysteroRoom, A)
    await flushMicrotasks()
    expect(dmChannel(A.id).available).toBe(true)
  })

  it('returns null for unknown peers and without identity', async () => {
    await joinWithPeerA()
    // No channel opened for the stranger: refused.
    expect(await manager.sendDm('peer-desconocido', 'hola')).toBeNull()

    // No identity (fresh manager): refused too.
    manager.resetManagerForTests()
    fake = installFakeTrystero()
    expect(await manager.sendDm(A.id, 'sin identidad')).toBeNull()
  })

  it('openDmChannel refuses peers that share no room', async () => {
    await manager.ensureSessionIdentity()
    await joinWithPeerA()
    expect(manager.openDmChannel('peer-fantasma')).toBe(false)
    expect(useAppStore.getState().dms['peer-fantasma']).toBeUndefined()
    expect(manager.openDmChannel(A.id)).toBe(true)
    expect(useAppStore.getState().activeView).toEqual({ kind: 'dm', peerId: A.id })
  })
})

// ---------------------------------------------------------------------------
// Issue #93/#138 (spec §9.2/§12.1) — mixed-version rules: a connected peer
// without an `ephkeys` announce is a legacy (pre-#93) build and gets an
// explicit unavailable state; v1 and v2 dm envelopes are dropped at the
// parser; a v3 dm from a peer with no announced ephemeral key is
// undecryptable and dropped (§7.3 silence).
// ---------------------------------------------------------------------------

describe('legacy peers and version gates (issue #93, spec §12.1)', () => {
  it('a legacy peer (keys but no ephkeys): sendDm refuses, compat flags legacy, a late announce unlocks the channel', async () => {
    await manager.ensureSessionIdentity()
    await manager.joinRoom('lobby')
    const room = fake.rooms[fake.rooms.length - 1]
    // A announces its identity keys but never `ephkeys`: a v1 build.
    await fakePeerJoins(room, A, { nick: 'zorro-bravo', announceEphemeral: false })
    await flushMicrotasks()
    manager.openDmChannel(A.id)

    // Sending is refused — never put on the wire — and the channel flags
    // the honest legacy state instead of losing the message silently.
    expect(await manager.sendDm(A.id, 'hola')).toBeNull()
    expect(dmChannel(A.id).available).toBe(true)
    expect(dmChannel(A.id).compat).toBe('legacy')
    expect(room.action('dm').sends).toHaveLength(0)

    // A announces `ephkeys` late → the state clears to compatible and the
    // DM goes through as a v3 envelope.
    room.receive('ephkeys', A.ephRawKey, A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).compat).toBe('compatible')

    const envelope = await manager.sendDm(A.id, 'hello again')
    expect(envelope).not.toBeNull()
    expect(envelope?.v).toBe(DM_PROTOCOL_VERSION)
    expect(room.lastSend('dm').options).toEqual({ target: A.id })
  })

  it('an incoming v1 dm envelope is silently dropped (dm is v3-only since issue #138)', async () => {
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)

    const envelope = await sealFromA('legado', manager.getSelfPeerId(), mine)
    // The v1 copy is exactly what an old build would put on the wire.
    room.receive('dm', { ...envelope, v: 1 }, A.id)
    await flushMicrotasks()

    // No channel, no message, no debounced receipt (§7.3 silence).
    expect(useAppStore.getState().dms[A.id]).toBeUndefined()
    await waitForReceiptDebounce()
    expect(room.action('receipt').sends).toHaveLength(0)
  })

  it('an incoming v3 dm from a peer with no announced ephemeral key is silently dropped', async () => {
    await manager.joinRoom('lobby')
    const room = fake.rooms[fake.rooms.length - 1]
    // A never announces `ephkeys`, yet seals a structurally valid v3
    // envelope against B's (announced) ephemeral key — a forged or
    // forwarded v3 dm the manager cannot possibly open.
    await fakePeerJoins(room, A, { nick: 'zorro-bravo', announceEphemeral: false })
    const mine = await myRawKeyAndFingerprint(room)

    const envelope = await sealFromA('sin anuncio', manager.getSelfPeerId(), mine)
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()

    expect(useAppStore.getState().dms[A.id]).toBeUndefined()
    await waitForReceiptDebounce()
    expect(room.action('receipt').sends).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// Issue #298 (spec §7.1/§12.1) — the `presence` capability announce: the
// manager announces its own caps on every send, tracks each peer's announced
// caps, and the binary legacy flag generalizes into the three-state
// `PeerChannelCompat` recompute (`derivePeerCompat`). The announce is a UX
// hint only — it gates no envelope here.
// ---------------------------------------------------------------------------

describe('capability announce and per-peer compat (issue #298, spec §12.1)', () => {
  /** Joins the manager into a room and introduces peer A announcing exactly
   * `presence` (the tests drive the raw payload, caps included or not). */
  async function joinAndAnnounce(
    presence: Record<string, unknown>,
    options: { announceEphemeral?: boolean } = {},
  ): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
    const connection = await manager.joinRoom('lobby')
    const room = fake.rooms[fake.rooms.length - 1]
    room.peerJoin(A.id)
    room.receive('presence', presence, A.id)
    room.receive('keys', A.rawPublicKey, A.id)
    if (options.announceEphemeral !== false) {
      room.receive('ephkeys', A.ephRawKey, A.id)
    }
    await flushMicrotasks()
    return { roomId: connection.roomId, room }
  }

  it('the manager announces its own caps on every presence send (broadcast + directed join burst)', async () => {
    await manager.ensureSessionIdentity()
    await manager.joinRoom('lobby')
    const room = fake.rooms[fake.rooms.length - 1]
    await flushMicrotasks()
    for (const send of room.action('presence').sends) {
      expect(send.data).toMatchObject({ caps: { pv: PROTOCOL_VERSION, dmPv: DM_PROTOCOL_VERSION } })
    }
    // The directed burst a joiner receives carries the same announce.
    room.peerJoin(A.id)
    await flushMicrotasks()
    const directed = room.lastSend('presence')
    expect(directed.options).toEqual({ target: A.id })
    expect(directed.data).toMatchObject({ caps: { pv: PROTOCOL_VERSION, dmPv: DM_PROTOCOL_VERSION } })
  })

  it('a peer announcing caps {pv:1, dmPv:3} is marked formatIncompatible', async () => {
    await manager.ensureSessionIdentity()
    const { room } = await joinAndAnnounce({
      nick: 'zorro-bravo',
      fp: A.fingerprint,
      caps: { pv: 1, dmPv: 3 },
    })
    manager.openDmChannel(A.id)
    const channel = dmChannel(A.id)
    expect(channel.available).toBe(true)
    expect(channel.compat).toBe('formatIncompatible')

    // A later announce (a rename) recomputes live: dmPv matching ours
    // clears the state without any join/leave in between.
    room.receive('presence', {
      nick: 'zorro-bravo',
      fp: A.fingerprint,
      caps: { pv: 1, dmPv: DM_PROTOCOL_VERSION },
    }, A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).compat).toBe('compatible')
  })

  it('a peer announcing caps {pv:1, dmPv:4} is compatible; a pv mismatch alone never blocks', async () => {
    await manager.ensureSessionIdentity()
    // Foreign pv, matching dmPv: the generation is informational (§12.1) —
    // only dmPv drives the state.
    await joinAndAnnounce({
      nick: 'zorro-bravo',
      fp: A.fingerprint,
      caps: { pv: 2, dmPv: DM_PROTOCOL_VERSION },
    })
    manager.openDmChannel(A.id)
    expect(dmChannel(A.id).compat).toBe('compatible')
  })

  it('a peer announcing malformed caps loses its WHOLE presence: no nick, no join line, no state', async () => {
    await manager.ensureSessionIdentity()
    const { roomId, room } = await joinAndAnnounce({
      nick: 'zorro-bravo',
      fp: A.fingerprint,
      // Exactly-two-keys violation (spec §7.3 drop-whole): an extra key.
      caps: { pv: 1, dmPv: 3, extra: 1 },
    })
    // The nick never lands (the peerId-prefix default stays) and the join
    // line never fires — the payload was never accepted.
    expect(storedRoom(roomId).peers.find((peer) => peer.id === A.id)?.nickname).toBe(
      A.id.slice(0, 8),
    )
    // The announcement was never tracked: the channel derives from the
    // reactive signals only (ephkeys present → compatible), NOT the foreign
    // dmPv the malformed announce claimed.
    manager.openDmChannel(A.id)
    expect(dmChannel(A.id).compat).toBe('compatible')
    // The dropped announce did not latch the join-line state either: a VALID
    // announce afterwards surfaces the line.
    room.receive('presence', { nick: 'zorro-bravo', fp: A.fingerprint, caps: { pv: 1, dmPv: 4 } }, A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).compat).toBe('compatible')
    expect(storedRoom(roomId).peers.find((peer) => peer.id === A.id)?.nickname).toBe('zorro-bravo')
  })

  it('a caps-less peer with ephkeys stays compatible; without them stays legacy', async () => {
    await manager.ensureSessionIdentity()
    await manager.joinRoom('lobby')
    // The fakePeerJoins shape: presence carries {nick, fp} only — a pre-#298
    // build. With the ephemeral announce: compatible (today's behavior).
    await fakePeerJoins(fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom, A, {
      nick: 'zorro-bravo',
    })
    await flushMicrotasks()
    manager.openDmChannel(A.id)
    expect(dmChannel(A.id).compat).toBe('compatible')

    // Without the ephemeral announce: the pre-#93 legacy state, unchanged.
    manager.resetManagerForTests()
    fake = installFakeTrystero()
    await manager.ensureSessionIdentity()
    await manager.joinRoom('lobby')
    const room = fake.rooms[fake.rooms.length - 1]
    await fakePeerJoins(room, A, { nick: 'zorro-bravo', announceEphemeral: false })
    await flushMicrotasks()
    manager.openDmChannel(A.id)
    expect(dmChannel(A.id).compat).toBe('legacy')
  })

  it('the compat state clears when the peer leaves and re-derives when it rejoins', async () => {
    await manager.ensureSessionIdentity()
    const { room } = await joinAndAnnounce({
      nick: 'zorro-bravo',
      fp: A.fingerprint,
      caps: { pv: 1, dmPv: 3 },
    })
    manager.openDmChannel(A.id)
    expect(dmChannel(A.id).compat).toBe('formatIncompatible')

    room.peerLeave(A.id)
    await flushMicrotasks()
    // The RF-04 disconnected state owns the warning now: the derived state
    // clears with the peer's signals gone.
    expect(dmChannel(A.id).available).toBe(false)
    expect(dmChannel(A.id).compat).toBe('compatible')

    // Rejoining re-derives from the fresh announce burst.
    room.peerJoin(A.id)
    room.receive('presence', {
      nick: 'zorro-bravo',
      fp: A.fingerprint,
      caps: { pv: 1, dmPv: 3 },
    }, A.id)
    room.receive('keys', A.rawPublicKey, A.id)
    room.receive('ephkeys', A.ephRawKey, A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).available).toBe(true)
    expect(dmChannel(A.id).compat).toBe('formatIncompatible')
  })
})

// ---------------------------------------------------------------------------
// Issue #405 (task 3) — the dmGate announce mirror. The room swarm's caps
// carry the contacts-only bit while the sender's policy is armed; the
// receive path mirrors it into the room-backed channel (`DmChannel.dmGate`,
// setDmGate) beside the compat recompute, and the composer's cold-target
// block reads that mirror. Additive to compat: the bit never moves the
// verdict, and a junk bit reads as absent (the validator's field-level
// tolerance).
// ---------------------------------------------------------------------------

describe('issue #405 (task 3) — the dmGate announce mirror into the channel', () => {
  /** Joins the manager into a room and introduces peer A announcing exactly
   * `presence` (the task-3 tests drive the raw payload, bit included or
   * not) — the compat describe's helper shape. */
  async function joinAndAnnounce(
    presence: Record<string, unknown>,
  ): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
    const connection = await manager.joinRoom('lobby')
    const room = fake.rooms[fake.rooms.length - 1]
    room.peerJoin(A.id)
    room.receive('presence', presence, A.id)
    room.receive('keys', A.rawPublicKey, A.id)
    room.receive('ephkeys', A.ephRawKey, A.id)
    await flushMicrotasks()
    return { roomId: connection.roomId, room }
  }

  it('a gate announce (caps dmGate:true) mirrors dmGate into the channel WITHOUT moving the compat verdict', async () => {
    await manager.ensureSessionIdentity()
    const { room } = await joinAndAnnounce({
      nick: 'zorro-bravo',
      fp: A.fingerprint,
      caps: { pv: 1, dmPv: DM_PROTOCOL_VERSION, dmGate: true },
    })
    manager.openDmChannel(A.id)
    const channel = dmChannel(A.id)
    expect(channel.dmGate).toBe(true)
    // The additive non-interaction at the manager seam: the same announce
    // with the bit keeps the exact verdict the bare announce would derive
    // (matching dmPv → compatible).
    expect(channel.compat).toBe('compatible')

    // A junk bit ('yes') reads as ABSENT — the announce is still honored,
    // the mirror clears, no guess is invented from the junk value.
    room.receive('presence', {
      nick: 'zorro-bravo',
      fp: A.fingerprint,
      caps: { pv: 1, dmPv: DM_PROTOCOL_VERSION, dmGate: 'yes' },
    }, A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).dmGate).toBe(false)
    expect(dmChannel(A.id).compat).toBe('compatible')
    expect(dmChannel(A.id).available).toBe(true)
  })

  it('an announce that stops carrying the bit clears the mirror live; a disconnect clears it too', async () => {
    await manager.ensureSessionIdentity()
    const { room } = await joinAndAnnounce({
      nick: 'zorro-bravo',
      fp: A.fingerprint,
      caps: { pv: 1, dmPv: DM_PROTOCOL_VERSION, dmGate: true },
    })
    manager.openDmChannel(A.id)
    expect(dmChannel(A.id).dmGate).toBe(true)

    // The peer flips to gate-less ('everyone'): the later announce carries
    // no bit, the mirror states false — the latest announce, never a stale
    // claim.
    room.receive('presence', {
      nick: 'zorro-bravo',
      fp: A.fingerprint,
      caps: { pv: 1, dmPv: DM_PROTOCOL_VERSION },
    }, A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).dmGate).toBe(false)
    expect(dmChannel(A.id).compat).toBe('compatible')

    // Re-armed, then the peer leaves: the announce dies with the peer, the
    // mirror clears with it (the same discipline as the compat clear).
    room.receive('presence', {
      nick: 'zorro-bravo',
      fp: A.fingerprint,
      caps: { pv: 1, dmPv: DM_PROTOCOL_VERSION, dmGate: true },
    }, A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).dmGate).toBe(true)
    room.peerLeave(A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).available).toBe(false)
    expect(dmChannel(A.id).dmGate).toBe(false)
  })

  it('the OPEN path materializes the room-backed channel with zero messages — the documented fact the composer block accounts for', async () => {
    await manager.ensureSessionIdentity()
    await joinAndAnnounce({
      nick: 'zorro-bravo',
      fp: A.fingerprint,
      caps: { pv: 1, dmPv: DM_PROTOCOL_VERSION, dmGate: true },
    })
    // RF-04's creation rule (open/send/receive): merely OPENING the DM view
    // (`openDmChannel` → `syncDmTofuState` → `ensureDmChannel`) creates the
    // `dms` entry locally — without anything flowing to the peer. The
    // composer block therefore can NEVER read mere channel existence as
    // contact evidence; it reads peer-authored message evidence instead
    // (isDmGateSessionContact).
    expect(useAppStore.getState().dms[A.id]).toBeUndefined()
    expect(manager.openDmChannel(A.id)).toBe(true)
    const channel = dmChannel(A.id)
    expect(channel.messages).toHaveLength(0)
    // And the open path already mirrors the just-announced bit: the verdict
    // is live the moment the cold view opens.
    expect(channel.dmGate).toBe(true)
    expect(channel.compat).toBe('compatible')
  })
})

describe('DM unread (RF-04)', () => {
  it('increments unread for background DMs and clears it on open', async () => {
    await manager.ensureSessionIdentity()
    const { roomId, room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)
    // A room is the active view: the DM stays in the background.
    useAppStore.getState().setActiveView({ kind: 'room', id: roomId })

    const first = await sealFromA('uno', manager.getSelfPeerId(), mine)
    room.receive('dm', first, A.id)
    const second = await sealFromA('dos', manager.getSelfPeerId(), mine)
    room.receive('dm', second, A.id)
    await flushMicrotasks()

    expect(dmChannel(A.id).unread).toBe(2)

    // Opening the DM clears the badge (RF-04).
    useAppStore.getState().setActiveView({ kind: 'dm', peerId: A.id })
    expect(dmChannel(A.id).unread).toBe(0)

    // Messages arriving while the DM is focused do not count.
    const third = await sealFromA('tres', manager.getSelfPeerId(), mine)
    room.receive('dm', third, A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).unread).toBe(0)
  })
})

describe('DM FIFO cap (RF-04: 500)', () => {
  it('keeps the last 500 messages, FIFO', async () => {
    await manager.ensureSessionIdentity()
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)
    useAppStore.getState().setActiveView({ kind: 'dm', peerId: A.id })

    // Derive the A↔B v3 key once; only the AES sealing runs per message.
    const keyAB = await deriveDmKeyV3(
      A.keypair.privateKey,
      A.ephKeypair.privateKey,
      mine.rawPublicKey,
      mine.ephRawKey,
      A.fingerprint,
      mine.fingerprint,
      A.ephFingerprint,
      mine.ephFingerprint,
    )
    for (let i = 0; i < 505; i += 1) {
      const envelope = await sealFromAWithKey(keyAB, `msg-${i}`, manager.getSelfPeerId())
      room.receive('dm', envelope, A.id)
    }
    await flushMicrotasks()

    const messages = dmChannel(A.id).messages
    expect(messages).toHaveLength(500)
    expect(messages[0]?.text).toBe('msg-5')
    expect(messages[499]?.text).toBe('msg-504')
  })
})

describe('DM typing (RF-04, §7.1)', () => {
  it('sends the dm-typing signal directed at the peer', async () => {
    await manager.ensureSessionIdentity()
    await joinWithPeerA()
    manager.sendDmTyping(A.id, true)
    const send = fake.rooms[0]?.lastSend('typing')
    expect(send?.data).toEqual({ on: true, dm: true })
    expect(send?.options).toEqual({ target: A.id })
    manager.sendDmTyping(A.id, false)
    expect(fake.rooms[0]?.lastSend('typing').data).toEqual({ on: false, dm: true })
  })

  it('routes dm-flagged typing to the channel and expires it after 4 s', async () => {
    await manager.ensureSessionIdentity()
    const { room } = await joinWithPeerA()
    manager.openDmChannel(A.id)

    room.receive('typing', { on: true, dm: true }, A.id)
    expect(dmChannel(A.id).typing[A.id]).toBeDefined()

    // Under the 4 s TTL the entry survives.
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(dmChannel(A.id).typing[A.id]).toBeDefined()

    // Past the TTL the sweeper (1 s cadence) prunes it.
    await new Promise((resolve) => setTimeout(resolve, 4_200))
    expect(dmChannel(A.id).typing[A.id]).toBeUndefined()
  }, 10_000)

  it('keeps room typing unaffected by the dm flag and clears on peer leave', async () => {
    await manager.ensureSessionIdentity()
    const { roomId, room } = await joinWithPeerA()
    manager.openDmChannel(A.id)

    room.receive('typing', { on: true }, A.id)
    expect(storedRoom(roomId).typing[A.id]).toBeDefined()
    expect(dmChannel(A.id).typing[A.id]).toBeUndefined()

    room.receive('typing', { on: true, dm: true }, A.id)
    expect(dmChannel(A.id).typing[A.id]).toBeDefined()
    room.peerLeave(A.id)
    expect(dmChannel(A.id).typing[A.id]).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Issue #19 — replay protection on the DM receive path: a freshness window
// around the local clock plus a session-wide dedup set (shared across rooms
// and surviving connection churn). Real timers here: the envelopes are aged
// by rewriting `ts` — the ciphertext does not cover it, exactly as with a
// captured envelope an attacker replays.
// ---------------------------------------------------------------------------

describe('DM freshness and replay (issue #19)', () => {
  it('discards a DM older than 5 minutes with zero state change', async () => {
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)

    // Issue #152 — the envelopes are aged through the SEALED header's ts
    // (the ciphertext covers it now, exactly as with an honest sender whose
    // stamp is old — the replay attacker model still replays the whole
    // envelope).
    const envelope = await sealFromA('capturada', manager.getSelfPeerId(), mine, {
      ts: Date.now() - MAX_ENVELOPE_AGE_MS - 1,
    })
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()

    // No channel, no message, no debounced receipt.
    expect(useAppStore.getState().dms[A.id]).toBeUndefined()
    await waitForReceiptDebounce()
    expect(room.action('receipt').sends).toHaveLength(0)
  })

  it('discards a DM dated beyond the 90 s future skew tolerance', async () => {
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)

    const envelope = await sealFromA('del futuro', manager.getSelfPeerId(), mine, {
      ts: Date.now() + MAX_CLOCK_SKEW_MS + 30_000,
    })
    // Far beyond the tolerance, not +1ms: the gate runs after real async
    // crypto work, so a hair-thin margin flips whenever the run is slow
    // (the exact boundary is pinned by the protocol unit tests instead).
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()

    expect(useAppStore.getState().dms[A.id]).toBeUndefined()
  })

  it('keeps a DM just inside the 5-minute edge', async () => {
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)

    const envelope = await sealFromA('at the limit', manager.getSelfPeerId(), mine, {
      ts: Date.now() - MAX_ENVELOPE_AGE_MS + 30_000,
    })
    // 30s of slack inside the window, same real-timer reasoning as above.
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()

    expect(dmChannel(A.id).messages).toHaveLength(1)
    expect(dmChannel(A.id).messages[0]?.text).toBe('at the limit')
  })

  it('drops a still-fresh replay delivered through a fresh connection (session-wide dedup)', async () => {
    const first = await joinWithPeerA('lobby')
    const mine = await myRawKeyAndFingerprint(first.room)

    const envelope = await sealFromA('single', manager.getSelfPeerId(), mine)
    first.room.receive('dm', envelope, A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).messages).toHaveLength(1)

    // A brand-new connection (new room join): its per-connection dedup set
    // is empty, but the session-wide DM set still knows the id.
    await manager.joinRoom('dev')
    const secondRoom = fake.rooms[fake.rooms.length - 1]
    secondRoom.receive('dm', envelope, A.id)
    await flushMicrotasks()

    expect(dmChannel(A.id).messages).toHaveLength(1)
  })

  it('discards an aged replay by the window; the aged copy burns no dedup id', async () => {
    const first = await joinWithPeerA('lobby')
    const mine = await myRawKeyAndFingerprint(first.room)

    // Issue #152 — the two deliveries share ONE id (the captured-envelope
    // replay model), so the aged copy is sealed with its old ts in the
    // header and the fresh copy is re-sealed under the SAME id.
    const aged = await sealFromA('vieja', manager.getSelfPeerId(), mine, {
      ts: Date.now() - MAX_ENVELOPE_AGE_MS - 1,
    })
    const fresh = await sealFromA('vieja', manager.getSelfPeerId(), mine)
    fresh.id = aged.id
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
    const sealed = await encryptDm(key, 'vieja', dmHeaderAad(fresh))
    fresh.iv = sealed.iv
    fresh.body = sealed.payload

    // First-ever delivery of this id, already aged beyond the window — a
    // captured envelope replayed after a reload reset the dedup set.
    first.room.receive('dm', aged, A.id)
    await flushMicrotasks()
    expect(useAppStore.getState().dms[A.id]).toBeUndefined()

    // Freshness runs before dedup: the rejected stale copy must not block
    // the same id arriving inside the window.
    first.room.receive('dm', fresh, A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).messages).toHaveLength(1)
  })

  it('keeps dropping the replay after leaving and rejoining the room', async () => {
    const first = await joinWithPeerA('lobby')
    const mine = await myRawKeyAndFingerprint(first.room)

    const envelope = await sealFromA('insistente', manager.getSelfPeerId(), mine)
    first.room.receive('dm', envelope, A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).messages).toHaveLength(1)

    await manager.leaveRoom(first.roomId)
    const rejoined = await manager.joinRoom('lobby')
    const room = fake.rooms[fake.rooms.length - 1]
    expect(rejoined.roomId).toBe(first.roomId)
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()

    expect(dmChannel(A.id).messages).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Issue #301 (task 3) — the bounded resend engine, ROOM-DM scope: unacked
// tracking on the directed send, receipt-driven removal (R5), the
// availability-flip trigger (c) (queued and sent halves — the resolved open
// decision (a)), and the teardown pruning of unreachable peers (R7). The
// room-chat matrix, the freshness/burst bounds and the watcher triggers
// live in tests/resend.test.ts and netRecovery.test.ts; the signal-swarm
// parity in signalChannelManager.test.ts.
// ---------------------------------------------------------------------------

describe('bounded resend engine (issue #301, task 3 — DM scope)', () => {
  /** A leave+announce-rejoin of A: the micro-outage shape the flip trigger
   * (c) serves (the library surfaces a switch as leave+join). */
  async function flipA(room: FakeTrysteroRoom): Promise<void> {
    room.peerLeave(A.id)
    await flushMicrotasks()
    await fakePeerJoins(room, A)
    await flushMicrotasks()
  }

  function dmSends(room: FakeTrysteroRoom): SendRecord[] {
    return room.action('dm').sends
  }

  it('a sent DM is tracked unacked; the covering receipt removes it and no flip resends it', async () => {
    await manager.ensureSessionIdentity()
    const { room } = await joinWithPeerA()
    manager.openDmChannel(A.id)

    const envelope = await manager.sendDm(A.id, 'acuse')
    expect(envelope).not.toBeNull()
    expect(dmSends(room)).toHaveLength(1)
    expect(manager.unackedCountsForTests().dms).toBe(1)

    room.receive('receipt', { ids: [envelope?.id] }, A.id)
    expect(manager.unackedCountsForTests().dms).toBe(0)
    expect(dmChannel(A.id).messages[0]?.status).toBe('delivered')

    await flipA(room)
    expect(dmSends(room)).toHaveLength(1) // receipted: nothing to resend
  })

  it('a queued DM (unavailable peer) echoes with the queued marker, goes out directed on the flip, marker clears, receipt flips ✓✓ (decision a)', async () => {
    await manager.ensureSessionIdentity()
    const { room } = await joinWithPeerA()
    manager.openDmChannel(A.id)

    // The first DM goes out and is receipted (so the flip later carries
    // ONLY the queued one).
    const first = await manager.sendDm(A.id, 'primero')
    expect(first).not.toBeNull()
    room.receive('receipt', { ids: [first?.id] }, A.id)

    // A leaves: the channel goes unavailable and the send is QUEUED — the
    // echo appends NOW with the existing queued marker (parity with rooms'
    // parked chats), no wire send happens.
    room.peerLeave(A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).available).toBe(false)
    expect(await manager.sendDm(A.id, 'cuando vuelvas')).toBeNull()
    const messages = dmChannel(A.id).messages
    const queuedRow = messages[messages.length - 1]
    expect(queuedRow).toMatchObject({
      authorId: 'self',
      text: 'cuando vuelvas',
      status: 'sent',
      queued: true,
    })
    expect(manager.unackedCountsForTests().dms).toBe(1)
    expect(dmSends(room)).toHaveLength(1)

    // A comes back: the availability flip seals and sends the queued DM —
    // DIRECTED, over the PRE-GENERATED echo id (the receipt maps onto the
    // queued row).
    await fakePeerJoins(room, A)
    // The flip's flush seals (async crypto) before the wire send — under CI
    // load the fixed sleep undershoots, so wait on the observable send.
    await until(() => dmSends(room).length >= 2)
    expect(dmSends(room)).toHaveLength(2)
    const sent = dmSends(room)[1]
    expect(sent?.options).toEqual({ target: A.id })
    expect((sent?.data as Envelope).id).toBe(queuedRow?.id)

    // The queued marker cleared to the ordinary 'sent' ✓ on dispatch…
    const sentRow = dmChannel(A.id).messages.find((m) => m.id === queuedRow?.id)
    expect(sentRow).toMatchObject({ queued: false, status: 'sent' })
    // …and the peer's receipt flips it to ✓✓ (and empties unacked).
    room.receive('receipt', { ids: [queuedRow?.id] }, A.id)
    expect(dmChannel(A.id).messages.find((m) => m.id === queuedRow?.id)?.status).toBe('delivered')
    expect(manager.unackedCountsForTests().dms).toBe(0)
  }, 60_000)

  it('the queued-DM flip converges when the identity fingerprint lands AFTER the ephemeral one (issue #379)', async () => {
    await manager.ensureSessionIdentity()
    const { room } = await joinWithPeerA()
    manager.openDmChannel(A.id)

    const first = await manager.sendDm(A.id, 'primero')
    expect(first).not.toBeNull()
    room.receive('receipt', { ids: [first?.id] }, A.id)

    room.peerLeave(A.id)
    await flushMicrotasks()
    expect(await manager.sendDm(A.id, 'tarde')).toBeNull()
    const messages = dmChannel(A.id).messages
    const queuedRow = messages[messages.length - 1]
    expect(queuedRow).toMatchObject({ queued: true })
    expect(manager.unackedCountsForTests().dms).toBe(1)

    // The issue #379 race, forced deterministically: trigger (c)'s pass
    // fires from the EPHKEYS fingerprint's async tail (the compat hook),
    // but the queued flush also needs the IDENTITY fingerprint — read by
    // the transport's peerIdentityKey — whose hash tail never hooked the
    // engine. Announcing ephkeys BEFORE keys makes the ephemeral hash
    // complete first (completion follows submission for the two concurrent
    // 65-byte digests), so the flip's pass runs while the identity
    // fingerprint is still hashing: flushQueuedDm's re-guard silently
    // parked the entry and no hook ever fired again — the wait below could
    // never converge, at any budget. The engine must converge from
    // whichever announce tail lands last; the same inversion is drawn in
    // production whenever the two hashes complete out of order under load.
    room.peerJoin(A.id)
    room.receive('presence', { nick: 'zorro-bravo', fp: A.fingerprint }, A.id)
    room.receive('ephkeys', A.ephRawKey, A.id)
    room.receive('keys', A.rawPublicKey, A.id)

    await until(() => dmSends(room).length >= 2)
    const sent = dmSends(room)[1]
    expect(sent?.options).toEqual({ target: A.id })
    expect((sent?.data as Envelope).id).toBe(queuedRow?.id)
    expect(dmChannel(A.id).messages.find((m) => m.id === queuedRow?.id)).toMatchObject({
      queued: false,
      status: 'sent',
    })
  }, 60_000)

  it('a sent-but-unacked DM is resent DIRECTED on the availability flip — verbatim, ≤ 3 attempts, then silent', async () => {
    await manager.ensureSessionIdentity()
    const { room } = await joinWithPeerA()
    manager.openDmChannel(A.id)

    const envelope = await manager.sendDm(A.id, 'importante')
    expect(dmSends(room)).toHaveLength(1)

    // The resend rides the compat transition (the announced keys' async
    // fingerprints) — the flip's crypto tail is not bounded by flipA's
    // sleeps, so wait on the observable wire effect like the queued-DM
    // test above.
    await flipA(room)
    await until(() => dmSends(room).length >= 2)
    expect(dmSends(room)).toHaveLength(2)
    // Same envelope OBJECT (same id — R4), still DIRECTED at the peer,
    // never re-broadcast to the room.
    expect(dmSends(room)[1]?.data).toBe(envelope)
    expect(dmSends(room)[1]?.options).toEqual({ target: A.id })

    await flipA(room)
    await until(() => dmSends(room).length >= 3)
    expect(dmSends(room)).toHaveLength(3) // attempt 3

    await flipA(room)
    await flipA(room)
    // Exhaustion is observable too: attempts >= MAX_RESEND_ATTEMPTS drops
    // the entry at the flip's sweep, so the unacked count can only hit 0
    // after the sweep actually processed the exhausted attempt.
    await until(() => manager.unackedCountsForTests().dms === 0)
    expect(dmSends(room)).toHaveLength(3) // exhausted: no further resends
    expect(manager.unackedCountsForTests().dms).toBe(0)
    expect(dmChannel(A.id).messages[0]?.status).toBe('sent') // the honest ✓
  }, 60_000)

  it('teardown prunes DM entries of peers left unreachable; a peer in another room keeps them', async () => {
    await manager.ensureSessionIdentity()
    const first = await manager.joinRoom('uno')
    const room1 = fake.rooms[fake.rooms.length - 1]
    const second = await manager.joinRoom('dos')
    const room2 = fake.rooms[fake.rooms.length - 1]
    await fakePeerJoins(room1, A)
    await fakePeerJoins(room1, C)
    await fakePeerJoins(room2, C)
    await flushMicrotasks()
    manager.openDmChannel(A.id)
    manager.openDmChannel(C.id)
    await manager.sendDm(A.id, 'para A')
    await manager.sendDm(C.id, 'para C')
    expect(manager.unackedCountsForTests().dms).toBe(2)

    // Leaving A's only room prunes A's entries; C still shares 'dos'.
    await manager.leaveRoom(first.roomId)
    await flushMicrotasks()
    expect(manager.unackedCountsForTests().dms).toBe(1)

    await manager.leaveRoom(second.roomId)
    expect(manager.unackedCountsForTests().dms).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// Issue #300 (spec §12.7) — the room-swarm DM board: the five §7.1 board
// actions ride the SAME swarm DIRECTED at the peer with the `dm: true`
// marker (the `typing` action's mold), so a DM stroke never paints the room
// board or anyone else's boards. The boards live module-side keyed by the
// DM peer id (`unackedDms` mold), through the SAME pure reducer.
// ---------------------------------------------------------------------------

describe('room-swarm DM board (issue #300, task 3)', () => {
  /** A valid wire stroke with a fresh id (the board-suite mold). */
  function stroke(overrides: Partial<Stroke> = {}): Stroke {
    return {
      id: crypto.randomUUID(),
      seq: 1,
      tool: 'pen',
      color: 0,
      size: 4,
      pts: [0, 0, 100, 100],
      done: true,
      ...overrides,
    }
  }

  it('a directed draw with the dm marker lands on the SENDER peer id key only', async () => {
    const { roomId, room } = await joinWithPeerA()
    room.receive('draw', { stroke: stroke({ id: 'dm-1' }), dm: true }, A.id)

    const dmBoard = manager.getDmBoardSnapshot(A.id)
    expect(dmBoard?.strokes).toHaveLength(1)
    expect(dmBoard?.strokes[0]?.id).toBe('dm-1')
    expect(dmBoard?.strokes[0]?.author).toBe(A.id)
    // The room board is a DIFFERENT space — untouched by the DM op.
    expect(manager.getBoardSnapshot(roomId)).toBeNull()
  })

  it('the local user sends DIRECTED with the dm marker and folds under its own id', async () => {
    const { room } = await joinWithPeerA()
    manager.openDmChannel(A.id)

    expect(
      manager.sendDmDrawOp(A.id, { kind: 'draw', stroke: stroke({ id: 'dm-local' }) }),
    ).toBe(true)

    const send = room.action('draw').sends[room.action('draw').sends.length - 1]
    expect((send.data as { dm?: boolean }).dm).toBe(true)
    expect(send.options).toEqual({ target: A.id })
    const dmBoard = manager.getDmBoardSnapshot(A.id)
    expect(dmBoard?.strokes).toHaveLength(1)
    expect(dmBoard?.strokes[0]?.author).toBe(manager.getSelfPeerId())
    // No broadcast board traffic: the room board was never materialized.
    expect(room.action('draw').sends.every((s) => (s.data as { dm?: boolean }).dm === true)).toBe(
      true,
    )
  })

  it('catch-up: a directed draw-req is answered directed; a replayed draw-log falls', async () => {
    const { room } = await joinWithPeerA()
    manager.openDmChannel(A.id)
    manager.sendDmDrawOp(A.id, { kind: 'draw', stroke: stroke({ id: 'dm-held' }) })
    const logSendsBefore = room.action('draw-log').sends.length

    // The peer asks (receive-side cap rides the connection's shared budget).
    room.receive('draw-req', { dm: true }, A.id)
    expect(room.action('draw-log').sends.length).toBe(logSendsBefore + 1)
    const answer = room.action('draw-log').sends[room.action('draw-log').sends.length - 1]
    expect((answer.data as { dm?: boolean }).dm).toBe(true)
    expect(answer.options).toEqual({ target: A.id })

    // The answer carries this side's held stroke (the asker keyed board).
    const batch = (answer.data as { batch: Stroke[] }).batch
    expect(batch.map((s) => s.id)).toEqual(['dm-held'])
    const before = manager.getDmBoardSnapshot(A.id)
    // Re-receiving the identical batch falls whole on the seen-set — the
    // local send already applied it (content keys match), no churn, no
    // re-attribution: first-arrival authorship stands (§9.5 note).
    room.receive('draw-log', { batch, dm: true }, A.id)
    expect(manager.getDmBoardSnapshot(A.id)).toBe(before)

    // A genuinely NEW stroke in a draw-log from A authors under A (the
    // answerer/sender transport id — the §9.5 residual).
    room.receive(
      'draw-log',
      { batch: [stroke({ id: 'dm-new-from-a' })], dm: true },
      A.id,
    )
    const after = manager.getDmBoardSnapshot(A.id)
    expect(after?.strokes.map((s) => s.id)).toEqual(['dm-held', 'dm-new-from-a'])
    expect(after?.strokes[1]?.author).toBe(A.id)
  })

  it('the local ask rides requestDmBoardSync once per budget and lands directed', async () => {
    const { room } = await joinWithPeerA()
    manager.openDmChannel(A.id)

    expect(manager.requestDmBoardSync(A.id)).toBe(true)
    const req = room.action('draw-req').sends[room.action('draw-req').sends.length - 1]
    expect((req.data as { dm?: boolean }).dm).toBe(true)
    expect(req.options).toEqual({ target: A.id })
    // The politeness budget: the second ask inside the window refuses.
    expect(manager.requestDmBoardSync(A.id)).toBe(false)
    expect(room.action('draw-req').sends).toHaveLength(1)
  })

  it('undo and clear over the DM are author-scoped (R4): the forged variant is a no-op', async () => {
    const { roomId, room } = await joinWithPeerA()
    // A authors one stroke over the wire; the local user authors the other.
    room.receive('draw', { stroke: stroke({ id: 'dm-peer' }), dm: true }, A.id)
    manager.sendDmDrawOp(A.id, { kind: 'draw', stroke: stroke({ id: 'dm-own' }) })
    const before = manager.getDmBoardSnapshot(A.id)
    expect(before?.strokes.map((s) => s.id)).toEqual(['dm-peer', 'dm-own'])
    expect(before?.strokes.map((s) => s.author)).toEqual([A.id, manager.getSelfPeerId()])

    // A's undo names BOTH ids but may only drop its OWN stroke (R4): the
    // locally-authored 'dm-own' survives untouched.
    room.receive('draw-undo', { ids: ['dm-peer', 'dm-own'], dm: true }, A.id)
    expect(manager.getDmBoardSnapshot(A.id)?.strokes.map((s) => s.id)).toEqual(['dm-own'])

    // A's clear removes ONLY A's strokes — the local user's stroke survives.
    room.receive('draw', { stroke: stroke({ id: 'dm-peer-2' }), dm: true }, A.id)
    room.receive('draw-clear', { dm: true }, A.id)
    expect(manager.getDmBoardSnapshot(A.id)?.strokes.map((s) => s.id)).toEqual(['dm-own'])
    // The room board stayed out of it the whole time.
    expect(manager.getBoardSnapshot(roomId)).toBeNull()
  })

  it('room and DM traffic share the peer budget; the mute gate covers the DM marker too', async () => {
    const { roomId, room } = await joinWithPeerA()
    // Mute A (the settings store's canonical mute list — the shim's gate).
    useSettingsStore.getState().muteFingerprint(A.fingerprint, 'A')
    room.receive('draw', { stroke: stroke({ id: 'dm-muted' }), dm: true }, A.id)
    expect(manager.getDmBoardSnapshot(A.id)).toBeNull()
    useSettingsStore.getState().unmuteFingerprint(A.fingerprint)

    // Flood A's shared draw budget (cap from lib/p2p/board): all 600 pass
    // (the board FIFOs its own MAX_STROKES), and the 601st — DM or room —
    // drops on the budget: one peer, one bucket per action, both markers.
    for (let i = 0; i < 600; i++) {
      room.receive('draw', { stroke: stroke({ id: `dm-flood-${i}` }), dm: true }, A.id)
    }
    // FIFO kept the newest 400: ids 200..599 — proof every one of the 600
    // passed the budget (an early drop would shift this window).
    const kept = manager.getDmBoardSnapshot(A.id)?.strokes.map((s) => s.id) ?? []
    expect(kept).toHaveLength(400)
    expect(kept[0]).toBe('dm-flood-200')
    expect(kept[kept.length - 1]).toBe('dm-flood-599')
    room.receive('draw', { stroke: stroke({ id: 'dm-flood-over' }), dm: true }, A.id)
    room.receive('draw', { stroke: stroke({ id: 'room-flood-over' }) }, A.id)
    expect(manager.getDmBoardSnapshot(A.id)?.strokes.map((s) => s.id)).toEqual(kept)
    expect(manager.getBoardSnapshot(roomId)).toBeNull()
  })

  it('the last shared room leaving prunes the DM board; regeneration clears every board', async () => {
    const first = await manager.joinRoom('uno')
    const room1 = fake.rooms[fake.rooms.length - 1]
    await fakePeerJoins(room1, A)
    await flushMicrotasks()
    room1.receive('draw', { stroke: stroke({ id: 'dm-live' }), dm: true }, A.id)
    expect(manager.getDmBoardSnapshot(A.id)?.strokes).toHaveLength(1)

    await manager.regenerateSessionIdentity()
    expect(manager.getDmBoardSnapshot(A.id)).toBeNull()

    await manager.leaveRoom(first.roomId)
    expect(manager.getDmBoardSnapshot(A.id)).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Issue #388 (task 4) — the DM path's reply fields: the receive mirror (a
// sealed envelope carrying the fields lands them on the channel row,
// absent → absent) and the send seam (sendDm's opts stamp the v4 header and
// mirror BOTH echo rows — the sent one and, through the pending, the queued
// one the flip-time flush seals). The AAD deliberately excludes the quote
// fields (decoration, not delivery-steering), so the test envelopes add
// them beside the sealed header like the wire form does.
// ---------------------------------------------------------------------------

/** Seals a DM from A with the reply fields on the header (createEnvelope
 * accepts them beside ts/ttl — the task 1 field set). */
async function sealFromAWithReply(
  text: string,
  toPeerId: string,
  mine: Awaited<ReturnType<typeof myRawKeyAndFingerprint>>,
  reply: { replyTo: string; replyExcerpt: string; replyAuthor: string },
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
    replyTo: reply.replyTo,
    replyExcerpt: reply.replyExcerpt,
    replyAuthor: reply.replyAuthor,
  })
  const sealed = await encryptDm(key, text, dmHeaderAad(envelope))
  envelope.iv = sealed.iv
  envelope.body = sealed.payload
  return envelope
}

describe('issue #388 (task 4) — DM reply receive mirror', () => {
  it('a dm envelope carrying the reply fields lands all three on the channel row', async () => {
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)

    const envelope = await sealFromAWithReply('respuesta', manager.getSelfPeerId(), mine, {
      replyTo: 'id-original',
      replyExcerpt: 'el texto original',
      replyAuthor: 'luna-cauta',
    })
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()

    const row = dmChannel(A.id).messages[0]
    expect(row).toMatchObject({ text: 'respuesta', status: 'delivered' })
    expect(row?.replyTo).toBe('id-original')
    expect(row?.replyExcerpt).toBe('el texto original')
    expect(row?.replyAuthor).toBe('luna-cauta')
  })

  it('absent reply fields stay absent on the channel row', async () => {
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)

    const envelope = await sealFromA('sin cita', manager.getSelfPeerId(), mine)
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()

    const row = dmChannel(A.id).messages[0]
    expect(row?.replyTo).toBeUndefined()
    expect(row?.replyExcerpt).toBeUndefined()
    expect(row?.replyAuthor).toBeUndefined()
  })
})

describe('issue #388 (task 4) — sendDm reply opts', () => {
  it('stamps the three fields on the outgoing v4 envelope and mirrors the echo row', async () => {
    await manager.ensureSessionIdentity()
    const { room } = await joinWithPeerA()
    manager.openDmChannel(A.id)

    const envelope = await manager.sendDm(A.id, 'con cita', undefined, {
      replyTo: 'id-original',
      replyExcerpt: 'el texto original',
      replyAuthor: 'luna-cauta',
    })
    expect(envelope).not.toBeNull()
    const wire = room.lastSend('dm').data as Envelope
    expect(wire).toEqual(envelope)
    expect(wire.replyTo).toBe('id-original')
    expect(wire.replyExcerpt).toBe('el texto original')
    expect(wire.replyAuthor).toBe('luna-cauta')
    // The additive contract: the fields ride the wire and the receiving
    // parser keeps them (the mixed-build convergence pin of the shape).
    expect(parseEnvelope(wire)?.replyTo).toBe('id-original')

    const echo = dmChannel(A.id).messages[0]
    expect(echo).toMatchObject({ authorId: 'self', text: 'con cita' })
    expect(echo?.replyTo).toBe('id-original')
    expect(echo?.replyExcerpt).toBe('el texto original')
    expect(echo?.replyAuthor).toBe('luna-cauta')
  })

  it('keeps the no-reply wire form byte-identical (no reply keys on the envelope)', async () => {
    await manager.ensureSessionIdentity()
    const { room } = await joinWithPeerA()
    manager.openDmChannel(A.id)

    const envelope = await manager.sendDm(A.id, 'sin cita')
    const wire = room.lastSend('dm').data as Envelope
    expect(wire).toEqual(envelope)
    expect('replyTo' in wire).toBe(false)
    expect('replyExcerpt' in wire).toBe(false)
    expect('replyAuthor' in wire).toBe(false)
  })

  it('a queued reply DM keeps the fields: the queued echo row and the flip-time wire envelope both carry them', async () => {
    await manager.ensureSessionIdentity()
    const { room } = await joinWithPeerA()
    manager.openDmChannel(A.id)

    // Receipt a first DM so the flip later carries ONLY the queued reply.
    const first = await manager.sendDm(A.id, 'primero')
    room.receive('receipt', { ids: [first?.id] }, A.id)

    // A leaves: the reply send is QUEUED — the echo row appends now with
    // the fields, no wire send happens.
    room.peerLeave(A.id)
    await flushMicrotasks()
    expect(await manager.sendDm(A.id, 'cuando vuelvas', undefined, {
      replyTo: 'id-original',
      replyExcerpt: 'el texto original',
      replyAuthor: 'luna-cauta',
    })).toBeNull()
    const queuedRow = dmChannel(A.id).messages.at(-1)
    expect(queuedRow).toMatchObject({ queued: true, text: 'cuando vuelvas' })
    expect(queuedRow?.replyTo).toBe('id-original')
    expect(queuedRow?.replyExcerpt).toBe('el texto original')
    expect(queuedRow?.replyAuthor).toBe('luna-cauta')

    // A comes back: the flush seals the pending WITH the fields — the quote
    // header the row carried is what goes out, over the pre-generated id.
    await fakePeerJoins(room, A)
    await until(() => room.action('dm').sends.length >= 2)
    const flushed = room.action('dm').sends[1]?.data as Envelope
    expect(flushed.id).toBe(queuedRow?.id)
    expect(flushed.replyTo).toBe('id-original')
    expect(flushed.replyExcerpt).toBe('el texto original')
    expect(flushed.replyAuthor).toBe('luna-cauta')
  }, 60_000)
})

// ---------------------------------------------------------------------------
// Issue #405 (task 2) — the contacts-only DM acceptance gate. With the
// 'contacts' policy a COLD room-backed DM from a non-contact is dropped
// whole and silently at the top of the receive path, beside the mute gate
// (§7.3: no channel, no message, no receipt, not even a dedup slot); every
// contact path still delivers — an open channel of any backing, the
// TOFU-verified mark, the knock-accepted session channel — and the
// 'everyone' default is a byte-identical no-op. The signal-swarm and manual
// backings never enter this receive path; their untouched behavior is
// pinned in signalChannelManager.test.ts and manualDmManager.test.ts.
// ---------------------------------------------------------------------------

/** In-memory localStorage stub (node env has none; the tofu helpers guard
 * on `typeof localStorage === 'undefined'`, so the stub receives every
 * write — the callAdaptive.test.ts mold). */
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

describe('issue #405 (task 2) — the contacts-only DM acceptance gate', () => {
  /** The stub's backing, so a test can drop it (the reload simulation). */
  let tofuBacking: Map<string, string>

  beforeEach(() => {
    useSettingsStore.getState().resetSettings()
    tofuBacking = installMemoryLocalStorage()
  })

  afterEach(() => {
    useSettingsStore.getState().resetSettings()
    vi.unstubAllGlobals()
  })

  it('a cold room-backed DM from a stranger is dropped whole and silently: no channel, no message, no receipt, no dedup slot', async () => {
    useSettingsStore.getState().setSettings({ dmPolicy: 'contacts' })
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)

    // Store shape before: no channels of any backing.
    expect(useAppStore.getState().dms).toEqual({})
    expect(useAppStore.getState().manualDms).toEqual({})

    const envelope = await sealFromA('primer contacto', manager.getSelfPeerId(), mine)
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()

    // Whole silent drop: the store shape is untouched — no `dms` entry was
    // materialized for the stranger (channel pollution would defeat the
    // gate), nothing was appended anywhere.
    expect(useAppStore.getState().dms).toEqual({})
    expect(useAppStore.getState().manualDms).toEqual({})
    // And no debounced receipt answered it (§7.3 silence).
    await waitForReceiptDebounce()
    expect(room.action('receipt').sends).toHaveLength(0)

    // The gate runs beside the mute gate, BEFORE parsing and dedup: the
    // dropped delivery burned no dedup id — with the policy off, the very
    // same envelope is delivered (the roomManagerMute discipline).
    useSettingsStore.getState().setSettings({ dmPolicy: 'everyone' })
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).messages).toHaveLength(1)
    expect(dmChannel(A.id).messages[0]).toMatchObject({ text: 'primer contacto' })
  })

  it("the 'everyone' default is a byte-identical no-op: a cold stranger DM appends exactly as before the gate", async () => {
    // The default is asserted, never set: the store ships 'everyone'.
    expect(useSettingsStore.getState().settings.dmPolicy).toBe('everyone')
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)

    const envelope = await sealFromA('hola en secreto', manager.getSelfPeerId(), mine)
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()

    // The exact assertions of this file's first receive test — the untouched
    // receive path byte for byte.
    const channel = dmChannel(A.id)
    expect(channel.messages).toHaveLength(1)
    expect(channel.messages[0]).toMatchObject({
      id: envelope.id,
      roomId: `dm:${A.id}`,
      authorId: A.id,
      authorNick: 'zorro-bravo',
      text: 'hola en secreto',
      status: 'delivered',
      kind: 'user',
    })
    expect(channel.available).toBe(true)
    expect(channel.compat).toBe('compatible')
    expect(channel.peerFingerprint).toBe(A.fingerprint)
    await waitForReceiptDebounce()
    const receipt = room.lastSend('receipt')
    expect(receipt.data).toEqual({ ids: [envelope.id] })
    expect(receipt.options).toEqual({ target: A.id })
  })

  it('(a) an already-open channel with the sender passes the gate', async () => {
    useSettingsStore.getState().setSettings({ dmPolicy: 'contacts' })
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)
    expect(manager.openDmChannel(A.id)).toBe(true)

    const envelope = await sealFromA('por el canal abierto', manager.getSelfPeerId(), mine)
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()

    expect(dmChannel(A.id).messages).toHaveLength(1)
    expect(dmChannel(A.id).messages[0]).toMatchObject({
      text: 'por el canal abierto',
      status: 'delivered',
    })
  })

  it('reply-in-my-channel: the channel I opened with my own outbound first lets their first message flow', async () => {
    useSettingsStore.getState().setSettings({ dmPolicy: 'contacts' })
    await manager.ensureSessionIdentity()
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)

    // The realistic sequence: I open the channel to the stranger and write
    // first (the outbound materializes the `dms` entry).
    manager.openDmChannel(A.id)
    const mineSent = await manager.sendDm(A.id, 'hola, soy B')
    expect(mineSent).not.toBeNull()
    expect(dmChannel(A.id).messages).toHaveLength(1)

    // Their reply — the first thing they ever sent me — flows.
    const reply = await sealFromA('hola B, soy A', manager.getSelfPeerId(), mine)
    room.receive('dm', reply, A.id)
    await flushMicrotasks()

    const messages = dmChannel(A.id).messages
    expect(messages).toHaveLength(2)
    expect(messages[1]).toMatchObject({
      authorId: A.id,
      text: 'hola B, soy A',
      status: 'delivered',
    })
  })

  it('(b) a TOFU-verified fingerprint passes, under any pin key the app writes the mark to', async () => {
    useSettingsStore.getState().setSettings({ dmPolicy: 'contacts' })
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)

    // Cold first: an UNVERIFIED pin is not a contact — still dropped.
    const first = await sealFromA('pin sin verificar', manager.getSelfPeerId(), mine)
    room.receive('dm', first, A.id)
    await flushMicrotasks()
    expect(useAppStore.getState().dms[A.id]).toBeUndefined()

    // The room path pins the TRANSPORT peerId at the keys announce; the
    // user's out-of-band confirmation marks that record (audit G2) — and
    // the gate passes.
    setTofuVerified(A.id, true)
    const second = await sealFromA('verificado por peerId', manager.getSelfPeerId(), mine)
    room.receive('dm', second, A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).messages).toHaveLength(1)

    // The signal swarm pins the CANONICAL FINGERPRINT (the manual flow the
    // `manual:` key): the mark under the fp key passes the same gate —
    // "their keys-derived fingerprint is TOFU-verified", whichever key the
    // verification happened under.
    setTofuVerified(A.id, false)
    const canonical = canonicalFingerprint(A.fingerprint)
    pinTofuFingerprint(canonical, canonical)
    setTofuVerified(canonical, true)
    const third = await sealFromA('verificado por fp', manager.getSelfPeerId(), mine)
    room.receive('dm', third, A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).messages).toHaveLength(2)
  })

  it('(c) a knock-accepted peer of this session passes: the gate reads the channel the accept flow opened', async () => {
    useSettingsStore.getState().setSettings({ dmPolicy: 'contacts' })
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)

    // The ONLY session record the #105 accept flow leaves behind (there is
    // no separate accepted-knock set): openSignalChannel → ensureGlobalDmChannel
    // under the peer's keys-derived CANONICAL fingerprint. The end-to-end
    // knock consent itself is pinned in signalChannelManager.test.ts.
    const canonical = canonicalFingerprint(A.fingerprint)
    useAppStore.getState().ensureGlobalDmChannel(canonical, 'zorro-bravo', canonical)
    useAppStore.getState().setDmAvailable(canonical, true)

    const envelope = await sealFromA('aceptado por knock', manager.getSelfPeerId(), mine)
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()

    // The room-backed envelope keyed by the room transport peerId matched
    // the fp-keyed accept channel through the keys-derived fingerprint.
    expect(dmChannel(A.id).messages).toHaveLength(1)
    expect(dmChannel(A.id).messages[0]).toMatchObject({ text: 'aceptado por knock' })
  })

  it('the mute gate keeps precedence: a muted CONTACT is still dropped by the mute gate', async () => {
    useSettingsStore.getState().setSettings({ dmPolicy: 'contacts' })
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)
    // A is a contact twice over: open channel AND verified mark. The mute
    // gate is checked FIRST — muting does not lose to contact status.
    manager.openDmChannel(A.id)
    setTofuVerified(A.id, true)

    expect(useSettingsStore.getState().muteFingerprint(A.fingerprint, 'zorro-bravo')).toBe(true)
    const envelope = await sealFromA('pero estoy muteado', manager.getSelfPeerId(), mine)
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).messages).toHaveLength(0)

    // Unmuting restores the contact pass — the same envelope replays, the
    // mute gate burned no dedup id (the roomManagerMute ordering pin).
    expect(useSettingsStore.getState().unmuteFingerprint(A.fingerprint)).toBe(true)
    room.receive('dm', envelope, A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).messages).toHaveLength(1)
    expect(dmChannel(A.id).messages[0]).toMatchObject({ text: 'pero estoy muteado' })
  })

  it('reload: the session contact set dies with the tab, so the gate blocks first messages again (documented limitation)', async () => {
    useSettingsStore.getState().setSettings({ dmPolicy: 'contacts' })
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)

    // Before the reload: an open channel passes.
    manager.openDmChannel(A.id)
    room.receive('dm', await sealFromA('antes del reload', manager.getSelfPeerId(), mine), A.id)
    await flushMicrotasks()
    expect(dmChannel(A.id).messages).toHaveLength(1)

    // The reload reset this suite's hooks perform: a FRESH store (channels
    // are memory-only, D2) and fresh tofu memory. The peer stays connected
    // with its keys announced — only the SESSION contact set is gone.
    useAppStore.setState({ ...INITIAL_APP_STATE })
    tofuBacking.clear()

    room.receive('dm', await sealFromA('despues del reload', manager.getSelfPeerId(), mine), A.id)
    await flushMicrotasks()

    // Blocked again, and again with zero store mutation: the gate reverts
    // to blocking first-messages until a channel is re-established.
    expect(useAppStore.getState().dms).toEqual({})
  })
})

// ---------------------------------------------------------------------------
// Issue #405 (task 4) — the local-only `Message.sealed` badge: the DM half.
// A plaintext DM cannot exist on the wire (every `dm` rides the v3 sealed
// derivation), so ALL DM rows — received, sent echo and queued echo alike —
// stamp `sealed: true` at append; the public-room negatives live in
// tests/roomManager.test.ts.
// ---------------------------------------------------------------------------

describe('issue #405 (task 4) — DM rows arrive sealed', () => {
  it('a room-backed received DM is sealed: true', async () => {
    const { room } = await joinWithPeerA()
    const mine = await myRawKeyAndFingerprint(room)

    room.receive('dm', await sealFromA('hola en secreto', manager.getSelfPeerId(), mine), A.id)
    await flushMicrotasks()

    const row = dmChannel(A.id).messages[0]
    expect(row?.text).toBe('hola en secreto')
    expect(row?.sealed).toBe(true)
    expect(row?.encrypted).toBe(false)
  })

  it('the sent echo of sendDm is sealed: true', async () => {
    await manager.ensureSessionIdentity()
    const { room } = await joinWithPeerA()
    await myRawKeyAndFingerprint(room)
    expect(manager.openDmChannel(A.id)).toBe(true)

    await manager.sendDm(A.id, 'hola desde B')
    const row = dmChannel(A.id).messages[0]
    expect(row?.authorId).toBe('self')
    expect(row?.sealed).toBe(true)
  })

  it('the queued echo to an unavailable peer is sealed: true like the sent one', async () => {
    await manager.ensureSessionIdentity()
    const { room } = await joinWithPeerA()
    manager.openDmChannel(A.id)

    // Park a queued DM (the issue #301 mold): the echo appends NOW, the wire
    // send waits for the availability flip.
    room.peerLeave(A.id)
    await flushMicrotasks()
    expect(await manager.sendDm(A.id, 'cuando vuelvas')).toBeNull()
    const row = dmChannel(A.id).messages[0]
    expect(row?.queued).toBe(true)
    expect(row?.sealed).toBe(true)
  })
})
