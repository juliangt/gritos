import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGritosClient } from '../src/lib/client/client'
import { withData } from '../src/lib/client/modules/data'
import type { ClientAppDataError, ClientAppDataEvent } from '../src/lib/client/modules/data'
import type { GritosClient } from '../src/lib/client/types'
import * as manager from '../src/lib/p2p/roomManager'
import { buildAppDataFrame, parseAppDataFrame } from '../src/lib/p2p/protocol'
import { openChunk, sealChunk } from '../src/lib/crypto/chunkCipher'
import { deriveRoomKey, deriveSealedRoomKey } from '../src/lib/crypto/roomKey'
import { CoreError } from '../src/lib/core/contract'
import {
  fakePeerJoins,
  installFakeTrystero,
  makeFakeRemotePeer,
  type FakeRemotePeer,
  type FakeTrysteroRoom,
} from './fakeTrystero'

/**
 * Issue #436 — the `withData` capability module, driven over the fake
 * Trystero pair (the clientModuleBoard mold). Pins the issue's app-data
 * facts at the capability level:
 *
 * - the attachment guardrail (structured codes; the channel is inert, not
 *   silently no-op, after a teardown) and the attach-time rate-cap
 *   configuration (fail-fast structured config validation);
 * - `sendData` broadcast AND directed sends within a joined room (JSON and
 *   binary payloads), with every rejection dropped safely (returns false)
 *   and surfaced as a STRUCTURED, locale-free `app_data_rejected` error
 *   event — unknown room, invalid/reserved topic, invalid payload,
 *   oversized payload, exhausted budget;
 * - `onData(roomId, topic, handler)` per-room per-topic delivery with the
 *   sender's peerId + crypto-trusted fingerprint, unsubscribe semantics,
 *   and subscribe-time structured throws for malformed topics;
 * - confidentiality parity END-TO-END through the client: in private and
 *   sealed rooms the wire bytes are sealed with the room key (never
 *   plaintext), and plaintext frames from a peer are dropped;
 * - ZERO chat side effects at the client surface: no message events, no
 *   receipts, no unread changes, no feed rows beyond the join system line.
 */

let fake: ReturnType<typeof installFakeTrystero>
let client: GritosClient
let A: FakeRemotePeer

beforeEach(async () => {
  fake = installFakeTrystero()
  client = createGritosClient({ appId: 'fake-app-id' })
  A = await makeFakeRemotePeer('peer-a')
})

afterEach(() => {
  client.destroy()
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
})

/**
 * Issue #459 — condition polling instead of fixed sleeps (the #339 mold,
 * `tests/roomManagerDm.test.ts`'s `until`): the WebCrypto chains (key
 * derivation → seal → send capture, `computeFingerprint().then` → the
 * keys-derived fingerprint map) do not settle within any fixed budget
 * under full-suite parallel load, so every async-arrival assertion polls
 * its exact condition instead of sleeping once. The deadline stays inside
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
    const now = client.getRoom(roomId)?.messages.length ?? 0
    if (now === last) return now
    last = now
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return last
}

/** Byte-exact comparison without Node's Buffer (the tests run DOM types). */
function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

async function joinWithPeerA(
  options?: Parameters<GritosClient['joinRoom']>[1],
  name = 'lobby',
): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
  const handle = await client.joinRoom(name, options)
  const room = fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom
  await fakePeerJoins(room, A, { nick: 'zorro-bravo' })
  // Issue #459 — resolve peer-a's keys announce deterministically (the
  // probes below) instead of a fixed sleep: the tests' `onData` events
  // must carry the crypto-trusted fingerprint, which only exists once the
  // `keys` handler's async fingerprint chain has landed. On KEYED rooms a
  // plaintext probe dies at the seal-binding gate, so probes are sealed
  // with the same room key the tests derive; the probes ride the
  // per-peer receive budget, so the cap is raised for the test's lifetime
  // (the engine resets it on teardown).
  manager.configureAppDataRateLimit(manager.APP_DATA_RATE_CAP_MAX)
  const sealedOptions =
    options !== undefined && typeof options === 'object' && 'mode' in options ? options : undefined
  // The room key is derived ONCE — per-probe derivation (PBKDF2 + seal)
  // is far too slow to converge under full-suite parallel load (issue #459).
  const sealingKey =
    sealedOptions?.mode === 'private' && 'password' in sealedOptions
      ? await deriveRoomKey(sealedOptions.password, name)
      : sealedOptions?.mode === 'sealed' && 'passphrase' in sealedOptions
        ? await deriveSealedRoomKey(sealedOptions.passphrase, name)
        : null
  const probeFrame = async (n: number): Promise<Uint8Array> => {
    const raw = buildAppDataFrame('res', `probe-${n}`) as Uint8Array
    return sealingKey === null ? raw : ((await sealChunk(sealingKey, raw)) as Uint8Array)
  }
  const fps: (string | null)[] = []
  const off = manager.onAppData((_roomId, _peerId, fingerprint) => void fps.push(fingerprint))
  let probe = 0
  try {
    await until(() => {
      void probeFrame(probe++).then((sealed) => {
        room.receive('app-data', sealed, A.id)
      })
      return fps.at(-1) === A.fingerprint
    }, `keys announce resolved for ${A.id}`)
  } finally {
    off()
  }
  return { roomId: handle.roomId, room }
}

// ---------------------------------------------------------------------------
// The attachment guardrail
// ---------------------------------------------------------------------------

describe('attachment guardrail', () => {
  it('double attach and post-destroy attach throw the structured codes', () => {
    const first = withData(client)
    expect(() => withData(client)).toThrowError(CoreError)
    try {
      withData(client)
    } catch (error) {
      expect((error as CoreError).code).toBe('module_already_attached')
      expect((error as CoreError).params).toMatchObject({ module: 'data' })
    }
    first.destroy()
    expect(() => withData(client)).toThrowError(CoreError)
    try {
      withData(client)
    } catch (error) {
      expect((error as CoreError).code).toBe('client_destroyed')
    }
  })

  it('the capability is inert after the client dies (structured code, never a silent no-op)', async () => {
    const { roomId } = await joinWithPeerA()
    const extended = withData(client)
    extended.destroy()
    expect(() => extended.data.sendData(roomId, 't', 1)).toThrowError(CoreError)
    expect(() => extended.data.onData(roomId, 't', () => {})).toThrowError(CoreError)
    expect(() => extended.data.on('error', () => {})).toThrowError(CoreError)
  })

  it('validates maxMessagesPerMinute at attach (structured config error, nothing armed)', () => {
    expect(manager.getAppDataRateCap()).toBe(manager.APP_DATA_RATE_CAP)
    for (const bad of [0, -1, 1.5, 601, Number.NaN, '3' as unknown as number]) {
      expect(() => withData(client, { maxMessagesPerMinute: bad })).toThrowError(CoreError)
    }
    try {
      withData(client, { maxMessagesPerMinute: 0 })
    } catch (error) {
      expect((error as CoreError).code).toBe('invalid_config')
      expect((error as CoreError).params).toMatchObject({ field: 'maxMessagesPerMinute' })
    }
    // A failed attach consumed NOTHING: the protocol default cap stands and
    // the module is still attachable on the same live client.
    const extended = withData(client)
    expect(manager.getAppDataRateCap()).toBe(manager.APP_DATA_RATE_CAP)
    extended.destroy()
  })

  it('arms a valid maxMessagesPerMinute; the engine resets it on teardown', () => {
    // One attach per live client (the #435 guardrail): this test pins the
    // clamp ceiling; the small-cap arming (2) rides the rate-limit test below.
    const tuned = withData(client, { maxMessagesPerMinute: 600 })
    expect(manager.getAppDataRateCap()).toBe(600)
    tuned.destroy() // the wrapper's destroy tears down the CLIENT; the engine reset follows
    expect(manager.getAppDataRateCap()).toBe(manager.APP_DATA_RATE_CAP)
  })
})

// ---------------------------------------------------------------------------
// sendData — broadcast, directed, safe drops with structured errors
// ---------------------------------------------------------------------------

describe('sendData', () => {
  it('broadcasts JSON and binary payloads within a joined room', async () => {
    const { roomId, room } = await joinWithPeerA()
    const extended = withData(client)
    expect(extended.data.sendData(roomId, 'game.ready', { ok: true, players: 2 })).toBe(true)
    expect(extended.data.sendData(roomId, 'tick', Uint8Array.from([9, 8, 7]))).toBe(true)
    const sends = room.action('app-data').sends
    expect(sends).toHaveLength(2)
    expect(sends[0]?.options?.target).toBeUndefined()
    expect(parseAppDataFrame(sends[0]?.data)).toEqual({
      topic: 'game.ready',
      payload: { ok: true, players: 2 },
    })
    expect(parseAppDataFrame(sends[1]?.data)?.payload).toBeInstanceOf(Uint8Array)
  })

  it('directs the frame at one peer via options.to', async () => {
    const { roomId, room } = await joinWithPeerA()
    const extended = withData(client)
    expect(extended.data.sendData(roomId, 'lock', { holder: A.id }, { to: A.id })).toBe(true)
    expect(room.action('app-data').sends.at(-1)?.options?.target).toBe(A.id)
  })

  it('drops bad sends safely and reports each with a structured error event', async () => {
    const { roomId, room } = await joinWithPeerA()
    const extended = withData(client)
    const errors: ClientAppDataError[] = []
    extended.data.on('error', (error) => void errors.push(error))

    expect(extended.data.sendData('nope', 't', 1)).toBe(false)
    expect(extended.data.sendData(roomId, 'a/b', 1)).toBe(false)
    expect(extended.data.sendData(roomId, 'chat', 1)).toBe(false) // reserved verb
    expect(extended.data.sendData(roomId, 'draw', 1)).toBe(false) // reserved verb
    expect(extended.data.sendData(roomId, 'app-data', 1)).toBe(false) // the wire action itself
    // A function is not a JSON-encodable payload (type-level and runtime).
    expect(extended.data.sendData(roomId, 'f', (() => 1) as unknown as Uint8Array)).toBe(false)
    expect(extended.data.sendData(roomId, 'big', new Uint8Array(48 * 1024 + 1))).toBe(false)

    expect(errors).toEqual([
      { code: 'app_data_rejected', reason: 'unknown-room', roomId: 'nope', topic: 't' },
      { code: 'app_data_rejected', reason: 'invalid-topic', roomId, topic: 'a/b' },
      { code: 'app_data_rejected', reason: 'invalid-topic', roomId, topic: 'chat' },
      { code: 'app_data_rejected', reason: 'invalid-topic', roomId, topic: 'draw' },
      { code: 'app_data_rejected', reason: 'invalid-topic', roomId, topic: 'app-data' },
      { code: 'app_data_rejected', reason: 'invalid-payload', roomId, topic: 'f' },
      { code: 'app_data_rejected', reason: 'oversized', roomId, topic: 'big' },
    ])
    expect(room.action('app-data').sends).toHaveLength(0)
  })

  it('drops sends beyond the configured per-minute budget, with the rate-limited event', async () => {
    const { roomId, room } = await joinWithPeerA()
    const extended = withData(client, { maxMessagesPerMinute: 2 })
    const errors: ClientAppDataError[] = []
    extended.data.on('error', (error) => void errors.push(error))
    expect(extended.data.sendData(roomId, 't1', 1)).toBe(true)
    expect(extended.data.sendData(roomId, 't2', 1)).toBe(true)
    expect(extended.data.sendData(roomId, 't3', 1)).toBe(false)
    expect(room.action('app-data').sends).toHaveLength(2)
    expect(errors).toEqual([
      { code: 'app_data_rejected', reason: 'rate-limited', roomId, topic: 't3' },
    ])
  })
})

// ---------------------------------------------------------------------------
// onData — per-room per-topic delivery, identity, unsubscribe
// ---------------------------------------------------------------------------

describe('onData', () => {
  it('delivers matching frames with peerId + trusted fingerprint, filtered by room and topic', async () => {
    const { roomId, room } = await joinWithPeerA()
    const extended = withData(client)
    const events: ClientAppDataEvent[] = []
    extended.data.onData(roomId, 'game.state', (event) => void events.push(event))
    // Second subscription on the same room, different topic: separate stream.
    const cursors: ClientAppDataEvent[] = []
    extended.data.onData(roomId, 'cursor', (event) => void cursors.push(event))
    // A second room's traffic never crosses the subscription.
    const otherHandle = await client.joinRoom('other')
    const otherRoom = fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom

    room.receive('app-data', buildAppDataFrame('game.state', { hp: 5 }) as Uint8Array, A.id)
    room.receive('app-data', buildAppDataFrame('cursor', 'x') as Uint8Array, A.id)
    room.receive('app-data', buildAppDataFrame('other.topic', true) as Uint8Array, A.id)
    otherRoom.receive('app-data', buildAppDataFrame('game.state', 'cross') as Uint8Array, A.id)

    expect(events).toEqual([
      {
        roomId,
        peerId: A.id,
        fingerprint: A.fingerprint,
        topic: 'game.state',
        payload: { hp: 5 },
      },
    ])
    expect(cursors).toEqual([
      { roomId, peerId: A.id, fingerprint: A.fingerprint, topic: 'cursor', payload: 'x' },
    ])
    expect(otherHandle.roomId).not.toBe(roomId)
  })

  it('unsubscribe detaches exactly one registration', async () => {
    const { roomId, room } = await joinWithPeerA()
    const extended = withData(client)
    const events: ClientAppDataEvent[] = []
    const off = extended.data.onData(roomId, 't', (event) => void events.push(event))
    room.receive('app-data', buildAppDataFrame('t', 1) as Uint8Array, A.id)
    expect(events).toHaveLength(1)
    off()
    off() // idempotent
    room.receive('app-data', buildAppDataFrame('t', 2) as Uint8Array, A.id)
    expect(events).toHaveLength(1)
  })

  it('throws the structured config error for a malformed subscription topic', async () => {
    await joinWithPeerA()
    const extended = withData(client)
    expect(() => extended.data.onData('room', 'a/b', () => {})).toThrowError(CoreError)
    expect(() => extended.data.onData('room', 'chat', () => {})).toThrowError(CoreError)
    try {
      extended.data.onData('room', 'chat', () => {})
    } catch (error) {
      expect((error as CoreError).code).toBe('invalid_config')
      expect((error as CoreError).params).toMatchObject({ field: 'topic' })
    }
  })

  it('contains a throwing handler (reported, never propagated into the engine)', async () => {
    const { roomId, room } = await joinWithPeerA()
    const extended = withData(client)
    const errors: ClientAppDataError[] = []
    extended.data.on('error', (error) => void errors.push(error))
    extended.data.onData(roomId, 't', () => {
      throw new Error('consumer bug')
    })
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    room.receive('app-data', buildAppDataFrame('t', 1) as Uint8Array, A.id)
    room.receive('app-data', buildAppDataFrame('t', 2) as Uint8Array, A.id)
    // The engine loop survived and reported each containment; no channel
    // error events fired (containment is a console report, not a rejection).
    // (Assert BEFORE mockRestore: vitest's mockRestore resets the history.)
    expect(consoleSpy).toHaveBeenCalledTimes(2)
    expect(errors).toEqual([])
    consoleSpy.mockRestore()
  })
})

// ---------------------------------------------------------------------------
// Confidentiality parity through the client surface
// ---------------------------------------------------------------------------

describe('app-data encryption (client surface)', () => {
  // The keyed joins probe the keys announce (bounded 3.5 s) and then poll
  // their arrivals — the explicit timeouts give that worst case headroom
  // over vitest's 5 s default (issue #459).
  it('a private room seals client sends with the room key and opens peer frames', { timeout: 15_000 }, async () => {
    const { roomId, room } = await joinWithPeerA({ mode: 'private', password: 'clave' }, 'cueva')
    const extended = withData(client)
    const events: ClientAppDataEvent[] = []
    extended.data.onData(roomId, 'game.state', (event) => void events.push(event))

    expect(extended.data.sendData(roomId, 'game.state', { hp: 12 })).toBe(true)
    await until(() => room.action('app-data').sends.at(-1)?.data instanceof Uint8Array, 'sealed frame captured on the wire')
    const wire = room.action('app-data').sends.at(-1)?.data
    const plaintext = buildAppDataFrame('game.state', { hp: 12 }) as Uint8Array
    // Never plaintext on the wire; the room key opens the sealed bytes.
    expect(bytesEqual(wire as Uint8Array, plaintext)).toBe(false)
    const key = await deriveRoomKey('clave', 'cueva')
    expect(parseAppDataFrame(await openChunk(key, wire as Uint8Array))).toEqual({
      topic: 'game.state',
      payload: { hp: 12 },
    })

    // A peer sealing with the same room key gets through…
    const inbound = await sealChunk(key, buildAppDataFrame('game.state', { hp: 7 }) as Uint8Array)
    room.receive('app-data', inbound, A.id)
    await until(() => events.length === 1, 'sealed inbound frame delivered')
    expect(events).toEqual([
      { roomId, peerId: A.id, fingerprint: A.fingerprint, topic: 'game.state', payload: { hp: 7 } },
    ])
    // …while the SAME frame unsealed is dropped (the seal binds).
    room.receive('app-data', plaintext, A.id)
    await untilStaying(() => events.length === 1, 'unsealed frame dispatched on a keyed room')
    expect(events).toHaveLength(1)
  })

  it('a sealed room seals with the passphrase key; a wrong-key frame delivers nothing', { timeout: 15_000 }, async () => {
    const { roomId, room } = await joinWithPeerA(
      { mode: 'sealed', passphrase: 'frase' },
      'sellada',
    )
    const extended = withData(client)
    const events: ClientAppDataEvent[] = []
    extended.data.onData(roomId, 'game.state', (event) => void events.push(event))

    expect(extended.data.sendData(roomId, 'game.state', 'turn-7')).toBe(true)
    await until(() => room.action('app-data').sends.at(-1)?.data instanceof Uint8Array, 'sealed frame captured on the wire')
    const key = await deriveSealedRoomKey('frase', 'sellada')
    const wire = room.action('app-data').sends.at(-1)?.data
    expect(parseAppDataFrame(await openChunk(key, wire as Uint8Array))).toEqual({
      topic: 'game.state',
      payload: 'turn-7',
    })

    const wrongKey = await deriveSealedRoomKey('equivocada', 'sellada')
    const inbound = await sealChunk(wrongKey, buildAppDataFrame('game.state', 'x') as Uint8Array)
    room.receive('app-data', inbound, A.id)
    await untilStaying(() => events.length === 0, 'wrong-key frame delivered')
    expect(events).toEqual([])
  })

  it('a public room rides plaintext frames both ways (documented DTLS-only)', async () => {
    const { roomId, room } = await joinWithPeerA()
    const extended = withData(client)
    const events: ClientAppDataEvent[] = []
    extended.data.onData(roomId, 'game.state', (event) => void events.push(event))
    expect(extended.data.sendData(roomId, 'game.state', { hp: 1 })).toBe(true)
    const wire = room.action('app-data').sends.at(-1)?.data
    expect(bytesEqual(wire as Uint8Array, buildAppDataFrame('game.state', { hp: 1 }) as Uint8Array)).toBe(true)
    room.receive('app-data', wire as Uint8Array, A.id)
    expect(events).toEqual([
      { roomId, peerId: A.id, fingerprint: A.fingerprint, topic: 'game.state', payload: { hp: 1 } },
    ])
  })
})

// ---------------------------------------------------------------------------
// ZERO chat side effects at the client surface
// ---------------------------------------------------------------------------

describe('app-data zero chat side effects (client surface)', () => {
  it('custom payloads never surface as messages, receipts, typing or unread', async () => {
    const { roomId, room } = await joinWithPeerA()
    const extended = withData(client)
    const seen: string[] = []
    for (const event of [
      'message:received',
      'message:receipt',
      'message:reaction',
      'typing',
      'topic',
      'history:recovered',
      'error',
    ] as const) {
      client.on(event, () => void seen.push(event))
    }
    // The peer's join SYSTEM line lands with the async presence tail — let
    // the feed stabilize before capturing the baseline (issue #459).
    const baseline = await untilFeedStable(roomId)

    extended.data.sendData(roomId, 'game.state', { hp: 9 })
    room.receive('app-data', buildAppDataFrame('game.state', { hp: 9 }) as Uint8Array, A.id)
    room.receive('app-data', buildAppDataFrame('cursor', 'x') as Uint8Array, A.id)

    expect(seen).toEqual([])
    expect(client.getRoom(roomId)?.messages).toHaveLength(baseline)
    expect(client.getRoom(roomId)?.unread).toBe(0)
    expect(client.getRoom(roomId)?.typing).toEqual({})
    expect(room.action('receipt').sends).toHaveLength(0)
  })
})
