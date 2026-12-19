import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGritosClient } from '../src/lib/client/client'
import type {
  ClientEventMap,
  ClientEventName,
  GritosClient,
} from '../src/lib/client/types'
import * as manager from '../src/lib/p2p/roomManager'
import {
  fakePeerJoins,
  installFakeTrystero,
  makeFakeRemotePeer,
  type FakeTrysteroRoom,
} from './fakeTrystero'
import { deriveRoomId, deriveSealedRoomId } from '../src/lib/crypto/hashes'
import { canonicalFingerprint } from '../src/lib/crypto/dm'
import { bindGritosCore } from '../src/bootstrap/bindGritosCore'
import {
  CoreError,
  emitCoreEvent,
  getCoreEventSink,
  getCoreStateAdapter,
  type CoreEventSink,
  type CoreStateAdapter,
} from '../src/lib/core/contract'
import { runtimeGritosConfig } from '../src/lib/core/config'
import {
  MAX_MESSAGE_TTL_S,
  MIN_MESSAGE_TTL_S,
  PROTOCOL_VERSION,
  type Envelope,
} from '../src/lib/p2p/protocol'
import { PING_INTERVAL_MS } from '../src/lib/p2p/latency'
import { ERROR_HEURISTIC_MS } from '../src/lib/p2p/roomManager'

/**
 * Issue #434 — the headless core client API. These tests drive the full
 * public surface (`createGritosClient` → rooms / messages / identity /
 * events / teardown) against the SAME fake transport the engine suites use
 * (`tests/fakeTrystero` through the roomManager's joinRoom factory seam),
 * so every protocol invariant exercised here is the real engine's.
 */

let fake: ReturnType<typeof installFakeTrystero>
let client: GritosClient

beforeEach(() => {
  vi.useFakeTimers()
  fake = installFakeTrystero()
  client = createGritosClient({ appId: 'fake-app-id' })
})

afterEach(() => {
  client.destroy()
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  manager.setRelaySocketsProvider(null)
  vi.useRealTimers()
})

/** Frees the guard slot the suite fixture holds and rebuilds it afterwards. */
function withFreshClient(run: (fresh: GritosClient) => void | Promise<void>): Promise<void> {
  return (async () => {
    client.destroy()
    const fresh = createGritosClient({ appId: 'fake-app-id' })
    try {
      await run(fresh)
    } finally {
      fresh.destroy()
      client = createGritosClient({ appId: 'fake-app-id' })
    }
  })()
}

/** Joins a room and returns its handle plus the fake swarm room. */
async function join(name: string): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
  const handle = await client.joinRoom(name)
  return { roomId: handle.roomId, room: fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom }
}

/** A valid plaintext chat envelope "from the wire". */
function chatEnvelope(overrides: Partial<Envelope> = {}): Envelope {
  return {
    v: PROTOCOL_VERSION,
    id: crypto.randomUUID(),
    ts: Date.now(),
    from: 'peer-1',
    nick: 'luna',
    kind: 'chat',
    enc: false,
    iv: null,
    body: 'hola',
    ...overrides,
  }
}

/** A typed event recorder, with its unsubscribe handle. */
function record<K extends ClientEventName>(eventName: K): {
  events: ClientEventMap[K][]
  unsub: () => void
} {
  const events: ClientEventMap[K][] = []
  const unsub = client.on(eventName, (payload) => {
    events.push(payload)
  })
  return { events, unsub }
}

/**
 * Waits (REAL timers) for an async crypto tail (WebCrypto digest / PBKDF2
 * derivations resolve on the event loop, not on fake-timer ticks) to land
 * in the client state, then restores fake timers — the roomManager suites'
 * `untilRecoveredSettled` pattern.
 */
async function untilCryptoSettled(check: () => boolean): Promise<void> {
  vi.useRealTimers()
  try {
    await vi.waitFor(() => expect(check()).toBe(true), { timeout: 10_000, interval: 25 })
  } finally {
    vi.useFakeTimers()
  }
}

/** Introduces a full v2-capable fake peer (join + presence + keys + ephkeys). */
async function connectedPeer(roomId: string, peerId = 'peer-1', nick = 'luna') {
  const peer = await makeFakeRemotePeer(peerId)
  const room = fake.rooms.find((entry) => entry.selfInfo.roomId === roomId) as FakeTrysteroRoom
  await fakePeerJoins(room, peer, { nick })
  return { peer, room }
}

// ---------------------------------------------------------------------------
// The minimal integration (the issue's acceptance snippet, verbatim shape)
// ---------------------------------------------------------------------------

describe('minimal integration (issue #434 acceptance)', () => {
  it('create client → join room → listen for messages → send message', async () => {
    client.destroy() // free the guard slot the suite fixture holds
    const received: string[] = []
    // -- the ~5-line integration ----------------------------------------
    const c = createGritosClient({ appId: 'my-app-id' })
    c.on('message:received', ({ message }) => void received.push(message.text))
    const room = await c.joinRoom('lobby')
    c.sendMessage(room.roomId, 'hello, world')
    // --------------------------------------------------------------------
    expect(received).toEqual([]) // own echoes are NOT 'received' events
    expect(c.getRoom(room.roomId)?.messages.map((message) => message.text)).toEqual([
      'hello, world',
    ])
    c.destroy()
    client = createGritosClient({ appId: 'fake-app-id' })
  })
})

// ---------------------------------------------------------------------------
// Lifecycle & guardrail
// ---------------------------------------------------------------------------

describe('lifecycle and the one-client guardrail', () => {
  it('a second live client throws the structured already_initialized code', () => {
    expect(() => createGritosClient({ appId: 'x' })).toThrowError(CoreError)
    try {
      createGritosClient({ appId: 'x' })
    } catch (error) {
      expect((error as CoreError).code).toBe('already_initialized')
    }
  })

  it('destroy() frees the slot: a fresh client is immediately creatable', async () => {
    await withFreshClient((fresh) => {
      expect(fresh.getRooms()).toEqual([])
    })
  })

  it('the client is inert after destroy(): every method throws', async () => {
    client.destroy()
    expect(() => client.getRooms()).toThrowError(/destroyed/)
    expect(() => client.sendMessage('r', 'x')).toThrowError(/destroyed/)
    expect(() => client.on('typing', () => {})).toThrowError(/destroyed/)
    expect(() => client.setShareHistory(true)).toThrowError(/destroyed/)
    expect(() => client.getIdentity()).toThrowError(/destroyed/)
    await expect(client.joinRoom('lobby')).rejects.toThrowError(/destroyed/)
    await expect(client.leaveRoom('r')).rejects.toThrowError(/destroyed/)
    await expect(client.panic()).rejects.toThrowError(/destroyed/)
    // destroy() is idempotent.
    expect(() => client.destroy()).not.toThrow()
    client = createGritosClient({ appId: 'fake-app-id' })
  })

  it('the client hands the binding contract back on destroy (SPA round-trip)', async () => {
    client.destroy()
    // The SPA binds (its own sink/adapter); capture them.
    bindGritosCore()
    const spaSink = getCoreEventSink() as CoreEventSink
    const spaAdapter = getCoreStateAdapter() as CoreStateAdapter
    expect(spaSink).not.toBeNull()
    // Creating the client takes ownership…
    const second = createGritosClient({ appId: 'fake-app-id' })
    expect(getCoreEventSink()).not.toBe(spaSink)
    expect(getCoreStateAdapter()).not.toBe(spaAdapter)
    // …and destroying hands it back verbatim — the SPA keeps working.
    second.destroy()
    expect(getCoreEventSink()).toBe(spaSink)
    expect(getCoreStateAdapter()).toBe(spaAdapter)
    client = createGritosClient({ appId: 'fake-app-id' })
  })

  it('the runtime configuration follows the same ownership switch', async () => {
    // The SPA pinned persistence 'localStorage'; the client's default is
    // the zero-trace 'none'; destroy restores the SPA's resolved snapshot.
    client.destroy()
    bindGritosCore()
    expect(runtimeGritosConfig().persistence).toBe('localStorage')
    const second = createGritosClient({ appId: 'fake-app-id' })
    expect(runtimeGritosConfig().persistence).toBe('none')
    expect(runtimeGritosConfig().appId).toBe('fake-app-id')
    second.destroy()
    expect(runtimeGritosConfig().persistence).toBe('localStorage')
    client = createGritosClient({ appId: 'fake-app-id' })
  })
})

// ---------------------------------------------------------------------------
// Room lifecycle — the three modes
// ---------------------------------------------------------------------------

describe('room lifecycle (public / private / sealed)', () => {
  it('public join: derived id, searching status, room:joined + room:status events', async () => {
    const joined = record('room:joined')
    const status = record('room:status')
    const handle = await client.joinRoom('  Mi Sala  ')
    expect(handle.name).toBe('mi-sala')
    expect(handle.roomId).toBe(await deriveRoomId('mi-sala'))
    expect(handle.mode).toBe('public')
    expect(handle.hasPassword).toBe(false)
    expect(handle.status).toBe('searching')
    expect(joined.events).toEqual([{ roomId: handle.roomId, name: 'mi-sala', mode: 'public' }])
    // The upserted record carries the initial status; a separate room:status
    // event arrives on the first REAL transition (peer join → connected).
    expect(status.events).toEqual([])
    expect(client.getRoom(handle.roomId)?.status).toBe('searching')
    await connectedPeer(handle.roomId, 'peer-0')
    expect(status.events).toEqual([{ roomId: handle.roomId, status: 'connected' }])
    expect(client.getRooms().map((room) => room.id)).toEqual([handle.roomId])
    expect(client.getRoom(handle.roomId)?.name).toBe('mi-sala')
    expect(client.getRoom('nope')).toBeNull()
  })

  it('private join: password-derived id + E2EE room key (existing derivation)', async () => {
    const handle = await client.joinRoom('sala', { mode: 'private', password: 'pw' })
    expect(handle.roomId).toBe(await deriveRoomId('sala', 'pw'))
    expect(handle.mode).toBe('private')
    expect(handle.hasPassword).toBe(true)
    expect(client.getRoom(handle.roomId)?.hasPassword).toBe(true)
  })

  it('sealed join: public discovery id + sealed mode marker', async () => {
    const handle = await client.joinRoom('sala', { mode: 'sealed', passphrase: 'shh' })
    // Public discovery id (the §9.4 public branch), sealed CONTENT marker.
    expect(handle.roomId).toBe(await deriveSealedRoomId('sala'))
    expect(handle.mode).toBe('sealed')
    expect(handle.hasPassword).toBe(false)
    const room = client.getRoom(handle.roomId)
    expect(room?.sealed).toBe(true)
  })

  it('an invalid room name rejects with the structured room_name_invalid code', async () => {
    await expect(client.joinRoom('!!!')).rejects.toMatchObject({ code: 'room_name_invalid' })
    expect(fake.joinRoomFn).not.toHaveBeenCalled()
  })

  it('the room cap still applies (RF-02, engine-owned)', async () => {
    // The client state's default settings carry maxActiveRooms 4.
    for (const name of ['a', 'b', 'c', 'd']) await client.joinRoom(name)
    await expect(client.joinRoom('e')).rejects.toMatchObject({ code: 'room_limit_reached' })
    expect(client.getRooms()).toHaveLength(4)
  })

  it('leaveRoom drops the record and emits room:left; unknown rooms resolve', async () => {
    const left = record('room:left')
    const { roomId } = await join('lobby')
    await client.leaveRoom(roomId)
    expect(left.events).toEqual([{ roomId }])
    expect(client.getRoom(roomId)).toBeNull()
    await expect(client.leaveRoom(roomId)).resolves.toBeUndefined() // idempotent
  })

  it('re-joining a live room emits nothing new (idempotent join)', async () => {
    const joined = record('room:joined')
    const first = await client.joinRoom('lobby')
    const second = await client.joinRoom('LOBBY ')
    expect(second.roomId).toBe(first.roomId)
    expect(fake.joinRoomFn).toHaveBeenCalledTimes(1)
    expect(joined.events).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Messaging
// ---------------------------------------------------------------------------

describe('messaging (send / receive / receipts / TTL / reply)', () => {
  it('sendMessage echoes locally and dispatches on connect; returns the ids', async () => {
    const { roomId, room } = await join('lobby')
    const sent = client.sendMessage(roomId, 'hello')
    expect(sent).not.toBeNull()
    expect(sent?.roomId).toBe(roomId)
    // Parked while searching (§10.3): the echo is queued, nothing on the wire.
    expect(client.getRoom(roomId)?.messages[0]?.queued).toBe(true)
    expect(room.action('chat').sends).toStrictEqual([])
    // A peer join connects the room and flushes the pending chat.
    await connectedPeer(roomId)
    expect(room.action('chat').sends.map((send) => (send.data as Envelope).body)).toContain(
      'hello',
    )
    expect(client.getRoom(roomId)?.messages[0]?.queued).toBe(false)
  })

  it('an unknown room returns null without throwing', () => {
    expect(client.sendMessage('nope', 'x')).toBeNull()
  })

  it('ttl is bounds-validated at the boundary with a structured error', async () => {
    const { roomId } = await join('lobby')
    expect(() => client.sendMessage(roomId, 'x', { ttl: MIN_MESSAGE_TTL_S - 1 })).toThrowError(
      CoreError,
    )
    expect(() => client.sendMessage(roomId, 'x', { ttl: MAX_MESSAGE_TTL_S + 1 })).toThrowError(
      CoreError,
    )
    try {
      client.sendMessage(roomId, 'x', { ttl: 10 })
    } catch (error) {
      expect((error as CoreError).code).toBe('invalid_config')
      expect((error as CoreError).params).toMatchObject({ field: 'ttl' })
    }
    // In-bounds values pass and ride the envelope + echo.
    const sent = client.sendMessage(roomId, 'x', { ttl: 60 })
    expect(sent).not.toBeNull()
    expect(client.getRoom(roomId)?.messages[0]?.expiresAt).toBeDefined()
  })

  it('a peer message lands as message:received and in the room feed', async () => {
    const received = record('message:received')
    const { roomId, room } = await join('lobby')
    await connectedPeer(roomId)
    room.receive('chat', chatEnvelope({ body: 'from the wire' }), 'peer-1')
    expect(received.events).toHaveLength(1)
    expect(received.events[0]?.roomId).toBe(roomId)
    expect(received.events[0]?.message.text).toBe('from the wire')
    expect(received.events[0]?.message.authorNick).toBe('luna')
    expect(
      client.getRoom(roomId)?.messages.some((m) => m.id === received.events[0]?.message.id),
    ).toBe(true)
  })

  it('own echoes and system lines never fire message:received', async () => {
    const received = record('message:received')
    const { roomId } = await join('lobby')
    await connectedPeer(roomId) // the peer join produces a system line
    client.sendMessage(roomId, 'mine')
    const kinds = client.getRoom(roomId)?.messages.map((message) => message.kind)
    expect(kinds).toContain('system') // the join line landed in state
    expect(received.events).toHaveLength(0)
  })

  it('an undecryptable row resolves the headless placeholder copy', async () => {
    // Placeholders exist only where a room key exists (a public room
    // discards enc chat under §7.3 silence): join a password room, whose
    // PBKDF2 key derivation is real crypto.
    const handle = await client.joinRoom('sala', { mode: 'private', password: 'pw' })
    const room = fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom
    await connectedPeer(handle.roomId)
    room.receive('chat', chatEnvelope({ enc: true, iv: 'AAAA', body: 'cGxhY2Vob2xkZXI=' }), 'peer-1')
    await untilCryptoSettled(() =>
      Boolean(client.getRoom(handle.roomId)?.messages.find((message) => message.encrypted)),
    )
    const placeholder = client.getRoom(handle.roomId)?.messages.find((message) => message.encrypted)
    expect(placeholder?.text).toBe('🔒 encrypted message')
    expect(placeholder?.encrypted).toBe(true)
  })

  it('receipts flip own messages to delivered and fire message:receipt', async () => {
    const receipts = record('message:receipt')
    const { roomId, room } = await join('lobby')
    const sent = client.sendMessage(roomId, 'hello')
    await connectedPeer(roomId)
    expect(client.getRoom(roomId)?.messages[0]?.status).toBe('sent')
    room.receive('receipt', { ids: [sent?.id ?? ''] }, 'peer-1')
    expect(receipts.events).toEqual([{ roomId, ids: [sent?.id] }])
    expect(client.getRoom(roomId)?.messages[0]?.status).toBe('delivered')
  })

  it('TTL messages expire through the client tick and fire message:expired', async () => {
    const expired = record('message:expired')
    const { roomId } = await join('lobby')
    client.sendMessage(roomId, 'ephemeral', { ttl: 30 })
    expect(client.getRoom(roomId)?.messages).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(31_000)
    expect(expired.events).toHaveLength(1)
    expect(expired.events[0]?.ids).toHaveLength(1)
    expect(client.getRoom(roomId)?.messages).toHaveLength(0)
    expect(client.getRoom(roomId)?.expiredCount).toBe(1)
  })

  it('reply fields ride the envelope and mirror the local echo (issue #388)', async () => {
    const { roomId, room } = await join('lobby')
    const original = client.sendMessage(roomId, 'question')
    await connectedPeer(roomId)
    client.sendMessage(roomId, 'answer', {
      replyTo: original?.id,
      replyExcerpt: 'question',
      replyAuthor: 'me',
    })
    const wire = room.action('chat').sends.at(-1)?.data as Envelope
    expect(wire.replyTo).toBe(original?.id)
    expect(wire.replyExcerpt).toBe('question')
    expect(wire.replyAuthor).toBe('me')
    const echo = client.getRoom(roomId)?.messages.at(-1)
    expect(echo?.replyTo).toBe(original?.id)
  })
})

// ---------------------------------------------------------------------------
// Typing, reactions, topic, history gossip
// ---------------------------------------------------------------------------

describe('typing, reactions, topics, history gossip', () => {
  it('sendTyping sends the wire signal in both directions', async () => {
    const { roomId, room } = await join('lobby')
    await connectedPeer(roomId)
    client.sendTyping(roomId, true)
    expect(room.action('typing').sends.at(-1)?.data).toEqual({ on: true })
    client.sendTyping(roomId, false)
    expect(room.action('typing').sends.at(-1)?.data).toEqual({ on: false })
  })

  it('an inbound typing signal fires the typing event and updates state', async () => {
    const typing = record('typing')
    const { roomId, room } = await join('lobby')
    await connectedPeer(roomId)
    room.receive('typing', { on: true }, 'peer-1')
    expect(typing.events.at(-1)?.roomId).toBe(roomId)
    expect(typing.events.at(-1)?.peerId).toBe('peer-1')
    expect(typing.events.at(-1)?.at).not.toBeNull()
    expect(Object.keys(client.getRoom(roomId)?.typing ?? {})).toContain('peer-1')
    room.receive('typing', { on: false }, 'peer-1')
    expect(typing.events.at(-1)?.at).toBeNull()
    expect(Object.keys(client.getRoom(roomId)?.typing ?? {})).not.toContain('peer-1')
  })

  it('toggleReaction applies the optimistic toggle and sends; inbound fires message:reaction', async () => {
    const reactions = record('message:reaction')
    const { roomId, room } = await join('lobby')
    const sent = client.sendMessage(roomId, 'react to me')
    await connectedPeer(roomId)
    expect(client.toggleReaction(roomId, sent?.id ?? '', '👍')).toBe(true)
    // Own toggle: applied locally and broadcast.
    expect(reactions.events[0]).toMatchObject({ roomId, ids: [sent?.id], on: true })
    expect(client.getRoom(roomId)?.messages[0]?.reactions?.['👍']).toBeDefined()
    expect(room.action('react').sends).not.toStrictEqual([])
    // A non-whitelisted emoji is refused by the engine's single gate.
    expect(client.toggleReaction(roomId, sent?.id ?? '', '🤞')).toBe(false)
    // An unknown message id is refused.
    expect(client.toggleReaction(roomId, 'nope', '👍')).toBe(false)
    // Inbound reaction from the peer (the module-load seam applies it).
    room.receive('react', { ids: [sent?.id], emo: '👍', on: true }, 'peer-1')
    expect(reactions.events.at(-1)?.reactorId).toBe('peer-1')
    const reactors = client.getRoom(roomId)?.messages[0]?.reactions?.['👍'] ?? []
    expect(reactors).toContain('peer-1')
  })

  it('setTopic broadcasts; an inbound topic fires the topic event', async () => {
    const topics = record('topic')
    const { roomId, room } = await join('lobby')
    await connectedPeer(roomId)
    client.setTopic(roomId, 'tonight we ride')
    expect(room.action('topic').sends.at(-1)?.data).toEqual({ topic: 'tonight we ride' })
    room.receive('topic', { topic: 'morning ride' }, 'peer-1')
    expect(topics.events.at(-1)).toEqual({ roomId, topic: 'morning ride' })
    expect(client.getRoom(roomId)?.topic).toBe('morning ride')
    room.receive('topic', { topic: null }, 'peer-1')
    expect(topics.events.at(-1)?.topic).toBeNull()
    expect(client.getRoom(roomId)?.topic ?? null).toBeNull()
  })

  it('requestHistory is budget-gated; unknown rooms return false', async () => {
    expect(client.requestHistory('nope')).toBe(false)
    const { roomId, room } = await join('lobby')
    await connectedPeer(roomId)
    expect(client.requestHistory(roomId)).toBe(true)
    expect(room.action('hist-req').sends.at(-1)?.data).toEqual({ n: 50 })
  })

  it('shareHistory false (default) surfaces history:request; sharing only on answer', async () => {
    const requests = record('history:request')
    const { roomId, room } = await join('lobby')
    client.sendMessage(roomId, 'shareable')
    await connectedPeer(roomId)
    room.receive('hist-req', { n: 10 }, 'peer-1')
    expect(requests.events).toEqual([{ roomId, peerId: 'peer-1', n: 10 }])
    // The consent-card equivalent: the ask is pending, nothing shared yet.
    expect(client.getRooms()[0]?.historyShareAsk).toMatchObject({ peerId: 'peer-1', n: 10 })
    expect(room.action('hist').sends).toStrictEqual([])
    client.answerHistoryRequest(roomId, 10)
    expect(room.action('hist').sends.length).toBeGreaterThan(0)
  })

  it('shareHistory true answers peer requests automatically (memory-only consent)', async () => {
    client.destroy()
    client = createGritosClient({ appId: 'fake-app-id', shareHistory: true })
    const requests = record('history:request')
    const { roomId, room } = await join('lobby')
    client.sendMessage(roomId, 'shareable')
    await connectedPeer(roomId)
    room.receive('hist-req', { n: 10 }, 'peer-1')
    // The consent layer answered silently: no surfaced request, hist on the wire.
    expect(requests.events).toStrictEqual([])
    expect(room.action('hist').sends.length).toBeGreaterThan(0)
  })

  it('shareHistory callback form decides per request', async () => {
    client.destroy()
    const decided: number[] = []
    client = createGritosClient({
      appId: 'fake-app-id',
      shareHistory: ({ n }) => {
        decided.push(n)
        return true
      },
    })
    const { roomId, room } = await join('lobby')
    client.sendMessage(roomId, 'shareable')
    await connectedPeer(roomId)
    room.receive('hist-req', { n: 7 }, 'peer-1')
    expect(decided).toEqual([7])
    expect(room.action('hist').sends.length).toBeGreaterThan(0)
  })

  it('recovered rows fire history:recovered with the provenance marker', async () => {
    const recovered = record('history:recovered')
    const { roomId, room } = await join('lobby')
    await connectedPeer(roomId)
    room.receive('hist', { batch: [chatEnvelope({ body: 'old row' })] }, 'peer-1')
    await untilCryptoSettled(() => recovered.events.length > 0)
    expect(recovered.events).toHaveLength(1)
    expect(recovered.events[0]?.roomId).toBe(roomId)
    expect(recovered.events[0]?.message.recovered).toBe(true)
    expect(client.getRoom(roomId)?.recoveredCount).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// Presence, latency, network state, errors
// ---------------------------------------------------------------------------

describe('presence, latency, network state, errors', () => {
  it('peer join/leave/presence updates fire the peer events', async () => {
    const joined = record('peer:joined')
    const updated = record('peer:updated')
    const left = record('peer:left')
    const { roomId } = await join('lobby')
    const { peer, room } = await connectedPeer(roomId, 'peer-9', 'luna')
    expect(joined.events).toEqual([
      {
        roomId,
        peer: expect.objectContaining({ id: 'peer-9', nickname: 'peer-9'.slice(0, 8) }),
      },
    ])
    // The presence announce refines the nickname through peer:updated.
    const nickPatch = updated.events.find((event) => event.patch.nickname !== undefined)
    expect(nickPatch).toMatchObject({ roomId, peerId: 'peer-9', patch: { nickname: 'luna' } })
    // The keys-derived fingerprint lands too (never the spoofable announce) —
    // through an async hash tail the fake timers cannot clock.
    await untilCryptoSettled(() =>
      Boolean(updated.events.some((event) => event.patch.fingerprint === peer.fingerprint)),
    )
    expect(client.getRoom(roomId)?.peers.map((p) => p.nickname)).toContain('luna')
    room.peerLeave('peer-9')
    expect(left.events).toEqual([{ roomId, peerId: 'peer-9' }])
    expect(client.getRoom(roomId)?.peers).toStrictEqual([])
  })

  it('the latency loop pings peers and peer:latency carries the RTT', async () => {
    const latency = record('peer:latency')
    const { roomId, room } = await join('lobby')
    await connectedPeer(roomId, 'peer-2')
    // The cadence ticks: one directed ping to the peer.
    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS)
    const ping = room.action('ping').sends.at(-1)
    expect(ping?.options?.target).toBe('peer-2')
    const t = (ping?.data as { t: number }).t
    // The peer echoes: RTT lands through peer:latency (and peer:updated).
    await vi.advanceTimersByTimeAsync(120)
    room.receive('pong', { t }, 'peer-2')
    expect(latency.events.at(-1)).toMatchObject({
      roomId,
      peerId: 'peer-2',
      latencyMs: expect.any(Number),
      degraded: false,
    })
    expect(client.getRoom(roomId)?.peers[0]?.latencyMs).not.toBeNull()
  })

  it('three unanswered pings mark the peer degraded through peer:latency', async () => {
    const latency = record('peer:latency')
    const { roomId } = await join('lobby')
    await connectedPeer(roomId, 'peer-3')
    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS * 4)
    expect(latency.events.at(-1)).toMatchObject({
      peerId: 'peer-3',
      latencyMs: null,
      degraded: true,
    })
    expect(client.getRoom(roomId)?.peers[0]?.degraded).toBe(true)
  })

  it('room errors map onto network:state (ice_blocked)', async () => {
    const network = record('network:state')
    const { roomId, room } = await join('lobby')
    await connectedPeer(roomId, 'peer-4')
    room.peerConnectFailed('peer-4', true)
    expect(network.events.at(-1)).toEqual({ roomId, state: 'ice_blocked' })
    expect(client.getRoom(roomId)?.iceBlocked).toBe(true)
  })

  it('the error event carries the structured code, never copy', () => {
    // White-box mapping check: the engine's error emission paths are pinned
    // in the roomManager suites; this pins the client's mapping.
    const errors = record('error')
    emitCoreEvent({ type: 'error', code: 'relay_unreachable', roomId: 'r1' })
    expect(errors.events).toEqual([{ code: 'relay_unreachable', roomId: 'r1', params: undefined }])
  })

  it('the relay-unreachable heuristic surfaces as error + room:status error', async () => {
    const errors = record('error')
    const status = record('room:status')
    const { roomId } = await join('lobby')
    manager.setRelaySocketsProvider(() => ({})) // every relay socket closed
    await vi.advanceTimersByTimeAsync(ERROR_HEURISTIC_MS + 1000)
    expect(errors.events).toContainEqual({ code: 'relay_unreachable', roomId, params: undefined })
    expect(status.events.at(-1)).toEqual({ roomId, status: 'error' })
  })
})

// ---------------------------------------------------------------------------
// Identity & moderation
// ---------------------------------------------------------------------------

describe('identity and moderation', () => {
  it('getIdentity is null until a join creates the ephemeral identity', async () => {
    expect(client.getIdentity()).toBeNull()
    await join('lobby')
    const identity = client.getIdentity()
    expect(identity?.nickname).toBeTruthy()
    expect(identity?.fingerprint).toMatch(/^([0-9A-F]{4} ){7}[0-9A-F]{4}$/)
  })

  it('setNickname validates with the engine rules and re-announces presence', async () => {
    const { roomId, room } = await join('lobby')
    await connectedPeer(roomId)
    expect(() => client.setNickname('!!!')).toThrowError(CoreError)
    try {
      client.setNickname('!!!')
    } catch (error) {
      expect((error as CoreError).code).toBe('invalid_nickname')
    }
    client.setNickname('nova')
    expect(client.getIdentity()?.nickname).toBe('nova')
    // The presence broadcast went out to the room with the new nick.
    const announce = room.action('presence').sends.at(-1)?.data as { nick: string }
    expect(announce.nick).toBe('nova')
  })

  it('regenerateIdentity mints a new fingerprint and resolves it', async () => {
    await join('lobby')
    const before = client.getIdentity()
    const after = await client.regenerateIdentity()
    expect(after?.fingerprint).toBeTruthy()
    expect(after?.fingerprint).not.toBe(before?.fingerprint)
    expect(after?.nickname).toBe(before?.nickname)
    expect(client.getIdentity()?.fingerprint).toBe(after?.fingerprint)
  })

  it('mute/unmute manage the local gate, resolving the peer nickname', async () => {
    const { roomId } = await join('lobby')
    const { peer } = await connectedPeer(roomId, 'peer-5', 'muted-nick')
    await untilCryptoSettled(() =>
      Boolean(client.getRoom(roomId)?.peers.find((entry) => entry.fingerprint !== null)),
    )
    // Nickname resolved from the room's peer list when omitted.
    expect(client.mute(peer.fingerprint)).toBe(true)
    const adapter = getCoreStateAdapter() as CoreStateAdapter
    expect(adapter.getSettings().mutedFingerprints).toContain(canonicalFingerprint(peer.fingerprint))
    expect(adapter.getMutedNickname(peer.fingerprint)).toBe('muted-nick')
    expect(client.unmute(peer.fingerprint)).toBe(true)
    expect(adapter.getSettings().mutedFingerprints).not.toContain(canonicalFingerprint(peer.fingerprint))
    expect(client.unmute(peer.fingerprint)).toBe(false)
    expect(adapter.getSettings().mutedFingerprints).toHaveLength(0)
  })

  it('mute refuses malformed fingerprints (the engine gate)', () => {
    expect(client.mute('not-a-fingerprint')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Events — subscribe / unsubscribe / containment / destroy cleanup
// ---------------------------------------------------------------------------

describe('on() subscriptions', () => {
  it('on() returns a working unsubscribe function', async () => {
    const received = record('message:received')
    const { roomId, room } = await join('lobby')
    await connectedPeer(roomId)
    room.receive('chat', chatEnvelope({ id: 'm-1', body: 'first' }), 'peer-1')
    expect(received.events).toHaveLength(1)
    received.unsub()
    room.receive('chat', chatEnvelope({ id: 'm-2', body: 'second' }), 'peer-1')
    expect(received.events).toHaveLength(1) // detached: no second delivery
    // State kept flowing: both user rows (plus the join system line) are there.
    expect(client.getRoom(roomId)?.messages.filter((message) => message.kind !== 'system')).toHaveLength(2)
    // Idempotent unsubscribe.
    expect(() => {
      received.unsub()
    }).not.toThrow()
  })

  it('handlers see the state ALREADY applied (read-your-writes)', async () => {
    const { roomId, room } = await join('lobby')
    await connectedPeer(roomId)
    let seenInHandler: number | undefined
    client.on('message:received', () => {
      seenInHandler = client.getRoom(roomId)?.messages.filter((message) => message.kind !== 'system')
        .length
    })
    room.receive('chat', chatEnvelope({ id: 'm-3' }), 'peer-1')
    // The handler ran after the state applied: the triggering row is there.
    expect(seenInHandler).toBe(1)
  })

  it('a throwing handler is contained: state and sibling handlers survive', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { roomId, room } = await join('lobby')
    await connectedPeer(roomId)
    client.on('message:received', () => {
      throw new Error('consumer bug')
    })
    const healthy = record('message:received')
    room.receive('chat', chatEnvelope({ id: 'm-4', body: 'still flows' }), 'peer-1')
    expect(healthy.events).toHaveLength(1)
    expect(client.getRoom(roomId)?.messages.at(-1)?.text).toBe('still flows')
    expect(consoleError).toHaveBeenCalled()
    consoleError.mockRestore()
  })

  it('destroy() detaches every subscription', async () => {
    const received = record('message:received')
    const typing = record('typing')
    client.destroy()
    // A fresh client owns the sink now; events must not reach the old handlers.
    client = createGritosClient({ appId: 'fake-app-id' })
    const { roomId, room } = await join('lobby')
    await connectedPeer(roomId)
    room.receive('chat', chatEnvelope({ id: 'm-5' }), 'peer-1')
    room.receive('typing', { on: true }, 'peer-1')
    expect(received.events).toStrictEqual([])
    expect(typing.events).toStrictEqual([])
  })
})

// ---------------------------------------------------------------------------
// Teardown semantics — destroy and panic
// ---------------------------------------------------------------------------

describe('teardown (destroy / panic)', () => {
  it('destroy() tears the engine down: rooms gone, meshes left', async () => {
    const { roomId } = await join('lobby')
    await connectedPeer(roomId)
    expect(manager.getActiveRoomCount()).toBe(1)
    client.destroy()
    expect(manager.getActiveRoomCount()).toBe(0)
    expect(fake.rooms[0]?.leave).toHaveBeenCalled()
    client = createGritosClient({ appId: 'fake-app-id' })
  })

  it('panic() in the zero-trace mode performs zero browser-storage operations', async () => {
    const storageWrites = vi.spyOn(Storage.prototype, 'setItem')
    const storageReads = vi.spyOn(Storage.prototype, 'getItem')
    const idbOpen = vi.fn()
    vi.stubGlobal('indexedDB', { open: idbOpen })
    const { roomId } = await join('lobby')
    client.sendMessage(roomId, 'gone soon')
    await client.panic()
    expect(storageWrites).not.toHaveBeenCalled()
    expect(storageReads).not.toHaveBeenCalled()
    expect(idbOpen).not.toHaveBeenCalled()
    expect(manager.getActiveRoomCount()).toBe(0)
    // The slot is free: a fresh client works.
    const second = createGritosClient({ appId: 'fake-app-id' })
    expect(second.getRooms()).toEqual([])
    second.destroy()
    client = createGritosClient({ appId: 'fake-app-id' })
    storageWrites.mockRestore()
    storageReads.mockRestore()
    vi.unstubAllGlobals()
  })

  it('panic() wipes the client-hosted state too (feeds, identity)', async () => {
    const { roomId } = await join('lobby')
    client.sendMessage(roomId, 'gone')
    await connectedPeer(roomId)
    expect(client.getRoom(roomId)?.messages.length).toBeGreaterThan(0)
    expect(client.getIdentity()).not.toBeNull()
    await client.panic()
    // Inert after panic, like destroy — and the state is gone with it.
    expect(() => client.getRooms()).toThrowError(/destroyed/)
    client = createGritosClient({ appId: 'fake-app-id' })
    expect(client.getRooms()).toStrictEqual([])
  })

  it('a fresh client after teardown starts pristine (no engine residue)', async () => {
    const { roomId } = await join('lobby')
    client.sendMessage(roomId, 'first session')
    client.destroy()
    client = createGritosClient({ appId: 'fake-app-id' })
    expect(client.getRooms()).toStrictEqual([])
    expect(client.getIdentity()).toBeNull()
    const handle = await client.joinRoom('lobby')
    // Same swarm id (deterministic derivation), a fresh room record.
    expect(handle.roomId).toBe(roomId)
    expect(client.getRoom(roomId)?.messages).toStrictEqual([])
  })
})
