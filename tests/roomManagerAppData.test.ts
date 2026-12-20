import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as manager from '../src/lib/p2p/roomManager'
import { useAppStore } from '../src/stores/useAppStore'
import {
  APP_DATA_FRAME_VERSION,
  RESERVED_PROTOCOL_ACTIONS,
  buildAppDataFrame,
  parseAppDataFrame,
} from '../src/lib/p2p/protocol'
import { openChunk, sealChunk } from '../src/lib/crypto/chunkCipher'
import {
  deriveRoomKey,
  deriveSealedRoomKey,
} from '../src/lib/crypto/roomKey'
import {
  fakePeerJoins,
  installFakeTrystero,
  makeFakeRemotePeer,
  type FakeRemotePeer,
  type FakeTrysteroRoom,
} from './fakeTrystero'

/**
 * Issue #436 — the ephemeral app-data channel ENGINE, driven through the
 * fakeTrystero harness (the roomManagerBoard mold). Pins:
 *
 * - the reserved-action guard cannot drift: the actions the engine
 *   actually registers on a live connection are EXACTLY the pinned
 *   RESERVED_PROTOCOL_ACTIONS list;
 * - the send path: broadcast and directed (`target`) dispatch over the
 *   single binary `app-data` action, JSON and binary payloads, and the
 *   structured rejection results (unknown room, invalid/reserved topic,
 *   invalid payload, oversized, exhausted budget);
 * - confidentiality parity: in password and sealed rooms the frame is
 *   sealed with the room key (the SAME key chat uses) — never plaintext on
 *   the wire — and the receive side ONLY accepts sealed frames there (the
 *   chat seal-binding rule); public rooms ride plaintext frames (honest
 *   DTLS-only semantics);
 * - the receive gates in order: ignore, mute (pre-parse), transport size,
 *   seal, frame validation, per-peer rolling rate cap;
 * - ZERO chat side effects: no feed rows, no unread, no receipts, no chat
 *   sends, no typing — in either direction;
 * - sender identity exposure: the crypto-trusted `keys`-derived
 *   fingerprint (or null before the announce), never self-declared values.
 *
 * Real timers throughout (the board-suite pattern): the mute test waits
 * out the keys → fingerprint WebCrypto tail; the seal/open paths chain
 * real AES-GCM roundtrips.
 */

const PASSWORD = 'clave-de-cueva'
const PASSPHRASE = 'frase-fuera-de-banda'

let fake: ReturnType<typeof installFakeTrystero>
let A: FakeRemotePeer

beforeEach(async () => {
  fake = installFakeTrystero()
  A = await makeFakeRemotePeer('peer-a')
})

afterEach(() => {
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
})

/**
 * Issue #459 — condition polling instead of fixed sleeps (the #339 mold,
 * `tests/roomManagerDm.test.ts`'s `until`): the WebCrypto chains (key
 * derivation → seal → send capture, `computeFingerprint().then` → the
 * keys-derived fingerprint map) do not settle within any fixed budget under
 * full-suite parallel load, so every async-arrival assertion polls its
 * exact condition instead of sleeping once. The deadline stays inside
 * vitest's 5 s default test timeout so a pathological settle fails with
 * the condition's NAME, not a generic timeout.
 */
async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 3500
  while (Date.now() < deadline) {
    if (cond()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`condition never settled within 3500ms: ${what}`)
}

/**
 * The deterministic form of "nothing arrived": observes the invariant
 * across a settle window (10 ms steps, ~0.8 s total — an order of
 * magnitude past the seal/open tail), failing LOUDLY the moment the
 * forbidden change is observed instead of silently passing on a late
 * arrival.
 */
async function untilStaying(invariant: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 800
  while (Date.now() < deadline) {
    if (!invariant()) throw new Error(`forbidden change observed: ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/**
 * Waits for the room's feed row count to stop moving (the async presence
 * join-line tail) and returns the stable count — the deterministic baseline
 * the zero-side-effects assertions are measured against (issue #459).
 */
async function untilFeedStable(roomId: string): Promise<number> {
  let last = -1
  for (let attempt = 0; attempt < 150; attempt += 1) {
    const now = useAppStore.getState().rooms[roomId]?.messages.length ?? 0
    if (now === last) return now
    last = now
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return last
}

/**
 * Resolves the keys announce of a fake peer by probing the app-data
 * dispatch until the crypto-trusted fingerprint (not the fail-open null)
 * comes through the given collector (raw fingerprints). Callers that rely
 * on the per-peer rate budget must raise `configureAppDataRateLimit`
 * first — the probes ride the same budget.
 */
async function untilPeerKeysResolved(
  room: FakeTrysteroRoom,
  peer: FakeRemotePeer,
  fingerprints: (string | null)[],
): Promise<void> {
  let probe = 0
  await until(() => {
    room.receive('app-data', buildAppDataFrame('res', `probe-${probe++}`) as Uint8Array, peer.id)
    return fingerprints.at(-1) === peer.fingerprint
  }, `keys announce resolved for ${peer.id}`)
}

async function join(
  name = 'lobby',
  secret?: string | { mode: 'sealed'; passphrase: string },
): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
  const connection = await manager.joinRoom(name, secret)
  return { roomId: connection.roomId, room: fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom }
}

async function joinWithPeerA(
  name = 'lobby',
  secret?: string | { mode: 'sealed'; passphrase: string },
): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
  const joined = await join(name, secret)
  await fakePeerJoins(joined.room, A)
  return joined
}

/** Byte-exact comparison without Node's Buffer (the tests run DOM types). */
function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

/** A raw hand-built frame (bypasses the builder, for attacker-shaped input). */
function rawFrame(
  topic: string,
  payloadText: string,
  overrides: { version?: number; kind?: number; topicLength?: number } = {},
): Uint8Array {
  const topicBytes = new TextEncoder().encode(topic)
  const payloadBytes = new TextEncoder().encode(payloadText)
  const frame = new Uint8Array(4 + topicBytes.length + payloadBytes.length)
  frame[0] = overrides.version ?? APP_DATA_FRAME_VERSION
  frame[1] = overrides.kind ?? 0
  frame[2] = ((overrides.topicLength ?? topicBytes.length) >> 8) & 0xff
  frame[3] = (overrides.topicLength ?? topicBytes.length) & 0xff
  frame.set(topicBytes, 4)
  frame.set(payloadBytes, 4 + topicBytes.length)
  return frame
}

// ---------------------------------------------------------------------------
// Reserved-action pinning (the collision guard cannot drift)
// ---------------------------------------------------------------------------

describe('reserved-action pinning (issue #436)', () => {
  it('the actions createConnection registers are exactly the pinned RESERVED_PROTOCOL_ACTIONS', async () => {
    const { room } = await join()
    const registered = [...room.actions.keys()].sort()
    const reserved = [...RESERVED_PROTOCOL_ACTIONS].sort()
    expect(registered).toEqual(reserved)
  })
})

// ---------------------------------------------------------------------------
// Send path: broadcast, directed, payload kinds, rejections
// ---------------------------------------------------------------------------

describe('sendAppData (issue #436)', () => {
  it('broadcasts a JSON payload as one self-describing binary frame', async () => {
    const { roomId, room } = await join()
    expect(manager.sendAppData(roomId, 'game.ready', { ok: true, players: 3 })).toBe('sent')
    const send = room.action('app-data').sends.at(-1)
    expect(send?.options?.target).toBeUndefined()
    const parsed = parseAppDataFrame(send?.data)
    expect(parsed).toEqual({ topic: 'game.ready', payload: { ok: true, players: 3 } })
  })

  it('broadcasts binary payloads byte-for-byte', async () => {
    const { roomId, room } = await join()
    const bytes = Uint8Array.from([0, 1, 2, 250, 255])
    expect(manager.sendAppData(roomId, 'tick', bytes)).toBe('sent')
    const parsed = parseAppDataFrame(room.action('app-data').sends.at(-1)?.data)
    expect(parsed?.topic).toBe('tick')
    expect(Array.from(parsed?.payload as Uint8Array)).toEqual([0, 1, 2, 250, 255])
  })

  it('directs the frame at one peer through the transport target', async () => {
    const { roomId, room } = await joinWithPeerA()
    expect(manager.sendAppData(roomId, 'lock', { holder: A.id }, A.id)).toBe('sent')
    const send = room.action('app-data').sends.at(-1)
    expect(send?.options?.target).toBe(A.id)
  })

  it('rejects unknown rooms, invalid and reserved topics without sending', async () => {
    const { roomId, room } = await join()
    expect(manager.sendAppData('nope', 'game', 1)).toBe('unknown-room')
    expect(manager.sendAppData(roomId, 'a/b', 1)).toBe('invalid-topic')
    expect(manager.sendAppData(roomId, ' game', 1)).toBe('invalid-topic')
    expect(manager.sendAppData(roomId, '', 1)).toBe('invalid-topic')
    // Reserved protocol verbs are refused as topics — the name-level lock.
    for (const action of RESERVED_PROTOCOL_ACTIONS) {
      expect(manager.sendAppData(roomId, action, 1)).toBe('invalid-topic')
    }
    expect(room.action('app-data').sends).toHaveLength(0)
  })

  it('rejects non-encodable and oversized payloads whole, without sending', async () => {
    const { roomId, room } = await join()
    expect(manager.sendAppData(roomId, 'f', () => 1)).toBe('invalid-payload')
    const cyclic: Record<string, unknown> = {}
    cyclic['self'] = cyclic
    expect(manager.sendAppData(roomId, 'f', cyclic)).toBe('invalid-payload')
    const over = new Uint8Array(48 * 1024 + 1)
    expect(manager.sendAppData(roomId, 'big', over)).toBe('oversized')
    // At the cap it ships.
    expect(manager.sendAppData(roomId, 'big', new Uint8Array(48 * 1024))).toBe('sent')
    expect(room.action('app-data').sends).toHaveLength(1)
  })

  it('drops sends beyond the per-minute send budget (same window as the receivers)', async () => {
    const { roomId } = await join()
    manager.configureAppDataRateLimit(3)
    expect(manager.sendAppData(roomId, 't1', 1)).toBe('sent')
    expect(manager.sendAppData(roomId, 't2', 1)).toBe('sent')
    expect(manager.sendAppData(roomId, 't3', 1)).toBe('sent')
    expect(manager.sendAppData(roomId, 't4', 1)).toBe('rate-limited')
  })

  it('clamps the configured cap to [1, APP_DATA_RATE_CAP_MAX] and resets on destroy', async () => {
    expect(manager.getAppDataRateCap()).toBe(manager.APP_DATA_RATE_CAP)
    manager.configureAppDataRateLimit(0)
    expect(manager.getAppDataRateCap()).toBe(1)
    manager.configureAppDataRateLimit(99_999)
    expect(manager.getAppDataRateCap()).toBe(600)
    manager.configureAppDataRateLimit(7.6)
    expect(manager.getAppDataRateCap()).toBe(8)
    manager.destroy()
    expect(manager.getAppDataRateCap()).toBe(manager.APP_DATA_RATE_CAP)
  })
})

// ---------------------------------------------------------------------------
// Confidentiality parity: sealed frames in keyed rooms, plaintext frames
// only in public rooms — and the seal MUST bind on receive
// ---------------------------------------------------------------------------

describe('app-data confidentiality (issue #436)', () => {
  it('a password room seals every frame with the room key (never plaintext on the wire)', async () => {
    const { roomId, room } = await join('cueva', PASSWORD)
    const frame = buildAppDataFrame('game.state', { hp: 12 }) as Uint8Array
    expect(manager.sendAppData(roomId, 'game.state', { hp: 12 })).toBe('sent')
    await until(() => room.action('app-data').sends.at(-1)?.data instanceof Uint8Array, 'sealed frame captured on the wire')
    const wire = room.action('app-data').sends.at(-1)?.data
    expect(wire).toBeInstanceOf(Uint8Array)
    // The wire bytes are NOT the plaintext frame (the topic is sealed too —
    // stronger than chat parity, where the envelope header rides in the clear).
    expect(bytesEqual(wire as Uint8Array, frame)).toBe(false)
    // The room key opens them back into the exact frame.
    const key = await deriveRoomKey(PASSWORD, 'cueva')
    const opened = await openChunk(key, wire as Uint8Array)
    expect(parseAppDataFrame(opened)).toEqual({ topic: 'game.state', payload: { hp: 12 } })
  })

  it('a sealed room seals with the passphrase-derived key, same wire shape', async () => {
    const { roomId, room } = await join('sellada', { mode: 'sealed', passphrase: PASSPHRASE })
    expect(manager.sendAppData(roomId, 'game.state', 'turn-7')).toBe('sent')
    await until(() => room.action('app-data').sends.at(-1)?.data instanceof Uint8Array, 'sealed frame captured on the wire')
    const wire = room.action('app-data').sends.at(-1)?.data
    const key = await deriveSealedRoomKey(PASSPHRASE, 'sellada')
    const opened = await openChunk(key, wire as Uint8Array)
    expect(parseAppDataFrame(opened)).toEqual({ topic: 'game.state', payload: 'turn-7' })
    // The password key of the same name can NOT open it (domain-separated keys).
    const passwordKey = await deriveRoomKey(PASSWORD, 'sellada')
    await expect(openChunk(passwordKey, wire as Uint8Array)).rejects.toThrow()
  })

  it('a keyed room delivers sealed inbound frames and DROPS plaintext ones (seal binds)', async () => {
    const { room } = await join('cueva', PASSWORD)
    const received: unknown[] = []
    manager.onAppData((_roomId, _peerId, _fp, topic, payload) => void received.push({ topic, payload }))
    // Peer A seals with the shared room key: delivered.
    const key = await deriveRoomKey(PASSWORD, 'cueva')
    const sealed = await sealChunk(key, buildAppDataFrame('game.state', { ok: 1 }) as Uint8Array)
    room.receive('app-data', sealed, A.id)
    await until(() => received.length === 1, 'sealed inbound frame delivered')
    expect(received).toEqual([{ topic: 'game.state', payload: { ok: 1 } }])
    // The same frame UNSEALED: dropped — a keyed connection only accepts
    // sealed frames (the chat rule). No dispatch, no error noise.
    room.receive('app-data', buildAppDataFrame('game.state', { ok: 1 }) as Uint8Array, A.id)
    room.receive('app-data', rawFrame('game.state', '{"ok":1}'), A.id)
    await untilStaying(() => received.length === 1, 'unsealed/plaintext frame dispatched on a keyed room')
    expect(received).toHaveLength(1)
  })

  it('a wrong-key frame on a keyed room authenticates nowhere and dispatches nothing', async () => {
    const { room } = await join('cueva', PASSWORD)
    const received: unknown[] = []
    manager.onAppData((_roomId, _peerId, _fp, topic, payload) => void received.push({ topic, payload }))
    const foreign = await deriveRoomKey('otra-clave', 'cueva')
    const sealed = await sealChunk(foreign, buildAppDataFrame('game.state', 'x') as Uint8Array)
    room.receive('app-data', sealed, A.id)
    await untilStaying(() => received.length === 0, 'wrong-key frame dispatched')
    expect(received).toEqual([])
  })

  it('a public room rides the plaintext frame (documented DTLS-only semantics)', async () => {
    const { roomId, room } = await join()
    expect(manager.sendAppData(roomId, 'game.state', { hp: 1 })).toBe('sent')
    const frame = buildAppDataFrame('game.state', { hp: 1 }) as Uint8Array
    const wire = room.action('app-data').sends.at(-1)?.data as Uint8Array
    expect(bytesEqual(wire, frame)).toBe(true)
    // And the plaintext frame IS the accepted receive form there.
    const received: unknown[] = []
    manager.onAppData((_roomId, _peerId, _fp, topic, payload) => void received.push({ topic, payload }))
    room.receive('app-data', frame, A.id)
    expect(received).toEqual([{ topic: 'game.state', payload: { hp: 1 } }])
  })
})

// ---------------------------------------------------------------------------
// Receive gates: shape, size, version, topic, cap, mute
// ---------------------------------------------------------------------------

describe('app-data receive gates (issue #436)', () => {
  it('drops non-binary, over-transport-size and foreign-version frames before any dispatch', async () => {
    const { roomId, room } = await joinWithPeerA()
    const received: string[] = []
    manager.onAppData((rId, _peerId, _fp, topic) => void received.push(`${rId}:${topic}`))
    room.receive('app-data', 'a JSON object, not a frame', A.id)
    // Over the 64 KiB transport maximum: valid header, oversized total.
    const bomb = new Uint8Array(4 + 4 + 66_000)
    bomb[0] = APP_DATA_FRAME_VERSION
    bomb[1] = 0
    bomb[2] = 0
    bomb[3] = 4
    bomb.set(new TextEncoder().encode('game'), 4)
    room.receive('app-data', bomb, A.id)
    // Foreign frame version.
    room.receive('app-data', rawFrame('game', '1', { version: 99 }), A.id)
    // Bad topic inside a well-formed frame (reserved name).
    room.receive('app-data', rawFrame('chat', '1'), A.id)
    expect(received).toEqual([])
    // Control: a valid frame on the same room dispatches with the room id.
    room.receive('app-data', buildAppDataFrame('game', 1) as Uint8Array, A.id)
    expect(received).toEqual([`${roomId}:game`])
  })

  it('drops frames beyond the per-peer rolling cap; the window re-arms nothing synchronously', async () => {
    const { room } = await joinWithPeerA()
    manager.configureAppDataRateLimit(3)
    const received: string[] = []
    manager.onAppData((_roomId, _peerId, _fp, topic) => void received.push(topic))
    for (let i = 0; i < 3; i += 1) {
      room.receive('app-data', buildAppDataFrame('ok', i) as Uint8Array, A.id)
    }
    expect(received).toEqual(['ok', 'ok', 'ok'])
    // Fourth frame inside the window: dropped safely.
    room.receive('app-data', buildAppDataFrame('ok', 3) as Uint8Array, A.id)
    room.receive('app-data', buildAppDataFrame('ok', 4) as Uint8Array, A.id)
    expect(received).toEqual(['ok', 'ok', 'ok'])
    // A DIFFERENT peer has its own budget (the cap is per-peer). The
    // dispatch itself is synchronous — no announce settle needed for the
    // topic to come through (issue #459).
    const b = await makeFakeRemotePeer('peer-b')
    await fakePeerJoins(room, b)
    room.receive('app-data', buildAppDataFrame('ok', 'from-b') as Uint8Array, b.id)
    expect(received).toEqual(['ok', 'ok', 'ok', 'ok'])
  })

  it('drops a muted peer\'s frames BEFORE any parsing (the content pre-parse gate)', async () => {
    const { room } = await joinWithPeerA()
    const received: string[] = []
    const fps: (string | null)[] = []
    manager.onAppData((_roomId, _peerId, _fp, topic) => void received.push(topic))
    manager.onAppData((_roomId, _peerId, fingerprint) => void fps.push(fingerprint))
    // The pre-parse mute gate matches on the KEYS-DERIVED fingerprint, so
    // peer-a's announce must be resolved first — probed deterministically
    // (issue #459) with the rate budget raised for the probes.
    manager.configureAppDataRateLimit(manager.APP_DATA_RATE_CAP_MAX)
    await untilPeerKeysResolved(room, A, fps)
    const baseline = received.length
    expect(manager.muteFromUi(A.fingerprint, 'zorro')).toBe(true)
    room.receive('app-data', buildAppDataFrame('game', 1) as Uint8Array, A.id)
    await untilStaying(() => received.length === baseline, 'muted frame dispatched')
    expect(received).toHaveLength(baseline)
    // Unmute restores the channel.
    expect(manager.unmuteFromUi(A.fingerprint)).toBe(true)
    room.receive('app-data', buildAppDataFrame('game', 2) as Uint8Array, A.id)
    expect(received.at(-1)).toBe('game')
  })
})

// ---------------------------------------------------------------------------
// Sender identity + subscription seam
// ---------------------------------------------------------------------------

describe('app-data identity and seam (issue #436)', () => {
  it('exposes the crypto-trusted keys fingerprint, or null before the keys announce', async () => {
    const { room } = await join()
    const seen: (string | null)[] = []
    const fps: (string | null)[] = []
    manager.onAppData((_roomId, peerId, fingerprint, topic) => void seen.push(`${peerId}|${fingerprint}|${topic}`))
    manager.onAppData((_roomId, _peerId, fingerprint) => void fps.push(fingerprint))
    // No keys announce yet: fingerprint is null, never a declared value.
    room.receive('app-data', buildAppDataFrame('t', 1) as Uint8Array, A.id)
    expect(seen).toEqual([`peer-a|null|t`])
    // After the announce (peer join + presence + keys), the trusted value —
    // probed deterministically instead of a fixed sleep (issue #459).
    await fakePeerJoins(room, A)
    manager.configureAppDataRateLimit(manager.APP_DATA_RATE_CAP_MAX)
    await untilPeerKeysResolved(room, A, fps)
    expect(seen.at(-1)?.split('|')[1]).toBe(A.fingerprint)
  })

  it('unsubscribes exactly one registration and survives other listeners', async () => {
    const { room } = await join()
    const first: string[] = []
    const second: string[] = []
    const offFirst = manager.onAppData((_r, _p, _f, topic) => void first.push(topic))
    manager.onAppData((_r, _p, _f, topic) => void second.push(topic))
    room.receive('app-data', buildAppDataFrame('t', 1) as Uint8Array, A.id)
    expect(first).toEqual(['t'])
    expect(second).toEqual(['t'])
    offFirst()
    offFirst() // idempotent
    room.receive('app-data', buildAppDataFrame('t', 2) as Uint8Array, A.id)
    expect(first).toEqual(['t'])
    expect(second).toEqual(['t', 't'])
  })

  it('destroy clears the listener registry (no leaks across engine lifecycles)', async () => {
    const { room } = await join()
    const received: string[] = []
    manager.onAppData((_r, _p, _f, topic) => void received.push(topic))
    manager.destroy()
    room.receive('app-data', buildAppDataFrame('t', 1) as Uint8Array, A.id)
    expect(received).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// ZERO chat side effects — the channel's defining contract
// ---------------------------------------------------------------------------

describe('app-data zero chat side effects (issue #436)', () => {
  it('receiving app data writes no feed rows, no unread, no receipts, no typing', async () => {
    const { roomId, room } = await joinWithPeerA()
    const storeRoom = () => useAppStore.getState().rooms[roomId]
    // The peer's join SYSTEM line lands with the async presence tail — let
    // the feed stabilize before capturing the baseline (issue #459). App
    // data must add NOTHING of any kind on top of it.
    const baseline = await untilFeedStable(roomId)
    room.receive('app-data', buildAppDataFrame('game.state', { hp: 9 }) as Uint8Array, A.id)
    room.receive('app-data', buildAppDataFrame('cursor', 'x') as Uint8Array, A.id)
    expect(storeRoom().messages).toHaveLength(baseline)
    expect(storeRoom().messages.every((message) => message.kind === 'system')).toBe(true)
    expect(storeRoom().unread).toBe(0)
    expect(storeRoom().typing).toEqual({})
    expect(room.action('receipt').sends).toHaveLength(0)
    expect(room.action('chat').sends).toHaveLength(0)
  })

  it('sending app data appends no local echo and never touches the chat wire path', async () => {
    const { roomId, room } = await joinWithPeerA()
    const baseline = await untilFeedStable(roomId)
    expect(manager.sendAppData(roomId, 'game.state', { hp: 9 })).toBe('sent')
    const storeRoom = useAppStore.getState().rooms[roomId]
    expect(storeRoom?.messages).toHaveLength(baseline)
    expect(storeRoom?.unread).toBe(0)
    expect(room.action('chat').sends).toHaveLength(0)
    // And the sent frame is not parked anywhere for later delivery: the
    // send count is exactly one (best-effort, no pending queue).
    expect(room.action('app-data').sends).toHaveLength(1)
  })
})
