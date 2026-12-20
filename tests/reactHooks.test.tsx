// @vitest-environment jsdom
import './dom-setup'
import './reactTestHelpers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import {
  useGritosIdentity,
  useGritosMessages,
  useGritosPresence,
  useGritosRoom,
} from '../src/react/hooks'
import { createGritosClient } from '../src/lib/client/client'
import { CoreError } from '../src/lib/core/contract'
import * as manager from '../src/lib/p2p/roomManager'
import { PROTOCOL_VERSION, type Envelope } from '../src/lib/p2p/protocol'
import {
  installFakeTrystero,
  makeFakeRemotePeer,
  type FakeRemotePeer,
} from './fakeTrystero'
import { flushCrypto, joinWithPeer, makeProviderWrapper } from './reactTestHelpers'
import type { GritosClient } from '../src/lib/client/types'

/**
 * Issue #439 — the core hooks (`useGritosRoom`, `useGritosMessages`,
 * `useGritosPresence`, `useGritosIdentity`) driven against the REAL
 * engine over the fake transport (the clientApi mold): every store
 * snapshot derives from the client's own state, every subscription rides
 * `client.on`, and the cleanup rules (unsubscribe on unmount / roomId
 * change, no double echo, no setState after unmount) are pinned here.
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
  cleanup()
  client.destroy()
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  manager.setRelaySocketsProvider(null)
})

/** A valid plaintext chat envelope "from the wire" (the clientApi mold). */
function chatEnvelope(overrides: Partial<Envelope> = {}): Envelope {
  return {
    v: PROTOCOL_VERSION,
    id: crypto.randomUUID(),
    ts: Date.now(),
    from: 'peer-a',
    nick: 'zorro-bravo',
    kind: 'chat',
    enc: false,
    iv: null,
    body: 'hola',
    ...overrides,
  }
}

describe('useGritosRoom', () => {
  it('joins, tracks status/roomId/peers from the live record, and leaves', async () => {
    const { result } = renderHook(() => useGritosRoom('lobby'), {
      wrapper: makeProviderWrapper(client),
    })
    expect(result.current.status).toBe('idle')
    expect(result.current.roomId).toBeNull()
    expect(result.current.peers).toEqual([])

    let joined: string | null = null
    await act(async () => {
      joined = (await result.current.join()).roomId
    })
    expect(joined).not.toBeNull()
    expect(result.current.roomId).toBe(joined)
    // The join resolves with the swarm still hunting: 'searching' until a
    // peer's DataChannel lands (the clientApi's lifecycle facts).
    expect(result.current.status).toBe('searching')

    const room = fake.rooms[fake.rooms.length - 1]
    await act(async () => {
      await import('./fakeTrystero').then(({ fakePeerJoins }) => fakePeerJoins(room, A, { nick: 'zorro-bravo' }))
    })
    await flushCrypto()
    // First peer join flips the room to 'connected' and the peer list.
    expect(result.current.status).toBe('connected')
    expect(result.current.peers.map((peer) => peer.id)).toEqual([A.id])

    await act(async () => {
      await result.current.leave()
    })
    expect(result.current.status).toBe('idle')
    expect(result.current.roomId).toBeNull()
    expect(result.current.peers).toEqual([])
  })

  it('picks up a room joined elsewhere under the same name', async () => {
    const handle = await client.joinRoom('lobby')
    const { result } = renderHook(() => useGritosRoom('lobby'), {
      wrapper: makeProviderWrapper(client),
    })
    // Mount-time derivation from the live record — no fresh join needed.
    expect(result.current.roomId).toBe(handle.roomId)
    expect(result.current.status).toBe('searching')
  })

  it('records a failed join as a structured error and rejects (options ride the join)', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { result } = renderHook(() => useGritosRoom('bad name!', { mode: 'private', password: 'pw' }), {
      wrapper: makeProviderWrapper(client),
    })
    // The rejection is caught INSIDE act on purpose: React's act discards
    // the state updates of a rejected callback's continuation, while the
    // hook's contract is "record in state FIRST, then reject".
    let rejection: unknown = null
    await act(async () => {
      await result.current.join().catch((cause: unknown) => {
        rejection = cause
      })
    })
    expect(rejection).toBeInstanceOf(CoreError)
    expect(result.current.error?.code).toBe('room_name_invalid')
    expect(result.current.roomId).toBeNull()
    consoleSpy.mockRestore()
  })

  it('leave() during an in-flight join waits for it (no stranded room)', async () => {
    const { result } = renderHook(() => useGritosRoom('lobby'), {
      wrapper: makeProviderWrapper(client),
    })
    // INITIATE the join (its promise settles outside act on purpose — the
    // leave must chase an in-flight join, not a settled one).
    let joinPromise: Promise<void> = Promise.resolve()
    act(() => {
      joinPromise = result.current.join().then(
        () => {},
        () => {},
      )
    })
    // Leave while the join is still settling: it awaits the join first and
    // takes the room id from the resolved handle.
    await act(async () => {
      await result.current.leave()
    })
    await expect(joinPromise).resolves.toBeUndefined()
    expect(client.getRooms()).toHaveLength(0)
  })

  it('unmount does not unsubscribe the room itself (client state outlives the hook)', async () => {
    const { result, unmount } = renderHook(() => useGritosRoom('lobby'), {
      wrapper: makeProviderWrapper(client),
    })
    await act(async () => {
      await result.current.join()
    })
    const roomId = result.current.roomId as string
    unmount()
    // The room stays joined for the CLIENT (rooms are client state); the
    // host calls leave() explicitly (or uses <GritosChat>).
    expect(client.getRoom(roomId)).not.toBeNull()
  })
})

describe('useGritosMessages', () => {
  it('mirrors the feed: peer rows land once, own send echoes exactly once, reactions apply', async () => {
    const { roomId, room } = await joinWithPeer(client, fake.rooms, A)
    const { result } = renderHook(() => useGritosMessages(roomId), {
      wrapper: makeProviderWrapper(client),
    })

    // A peer message lands through the typed stream.
    await act(async () => {
      room.receive('chat', chatEnvelope({ body: 'from the wire' }), A.id)
    })
    await waitFor(() =>
      expect(result.current.messages.some((message) => message.text === 'from the wire')).toBe(true),
    )

    // The send: the client echoes locally (NO message:received for own
    // rows) and the hook wakes the store — exactly ONE self row.
    let receipt: { id: string } | null = null
    await act(async () => {
      receipt = result.current.send('hola from self')
    })
    expect(receipt).not.toBeNull()
    const selfRows = result.current.messages.filter(
      (message) => message.authorId === 'self' && message.text === 'hola from self',
    )
    expect(selfRows).toHaveLength(1)

    // The reaction toggle rides the sink (message:reaction) and syncs.
    await act(async () => {
      expect(result.current.react((receipt as { id: string }).id, '👍')).toBe(true)
    })
    await waitFor(() => {
      const row = result.current.messages.find((message) => message.id === (receipt as { id: string }).id)
      expect(row?.reactions?.['👍']).toBeDefined()
    })
  })

  it('re-syncs on roomId change and ignores the old room afterwards', async () => {
    const first = await client.joinRoom('one')
    const second = await client.joinRoom('two')
    const roomOne = fake.rooms[0]
    const { result, rerender, unmount } = renderHook(
      ({ roomId }: { roomId: string }) => useGritosMessages(roomId),
      { initialProps: { roomId: first.roomId }, wrapper: makeProviderWrapper(client) },
    )
    await act(async () => {
      roomOne.receive('chat', chatEnvelope({ body: 'in one' }), A.id)
    })
    await waitFor(() => expect(result.current.messages.some((m) => m.text === 'in one')).toBe(true))

    rerender({ roomId: second.roomId })
    expect(result.current.messages.some((m) => m.text === 'in one')).toBe(false)

    // A message for the OLD room does not touch the new feed (and does not
    // crash after unmount either).
    rerender({ roomId: second.roomId })
    unmount()
    expect(() => roomOne.receive('chat', chatEnvelope({ body: 'late' }), A.id)).not.toThrow()
    expect(result.current.messages).toHaveLength(0)
  })

  it('topic and history passthroughs ride the client', async () => {
    const { roomId, room } = await joinWithPeer(client, fake.rooms, A)
    const { result } = renderHook(() => useGritosMessages(roomId), {
      wrapper: makeProviderWrapper(client),
    })
    await act(async () => {
      result.current.setTopic('sprint planning')
    })
    expect(room.action('topic').sends).toHaveLength(1)
    expect(result.current.requestHistory()).toBe(true)
  })
})

describe('useGritosPresence', () => {
  it('tracks peers and typing indicators, and sends the local signal', async () => {
    const { roomId, room } = await joinWithPeer(client, fake.rooms, A)
    const { result } = renderHook(() => useGritosPresence(roomId), {
      wrapper: makeProviderWrapper(client),
    })
    expect(result.current.peers.map((peer) => peer.id)).toEqual([A.id])
    expect(result.current.typingPeers).toEqual([])

    await act(async () => {
      room.receive('typing', { on: true }, A.id)
    })
    expect(result.current.typingPeers).toEqual([A.id])
    await act(async () => {
      room.receive('typing', { on: false }, A.id)
    })
    expect(result.current.typingPeers).toEqual([])

    await act(async () => {
      result.current.setTyping(true)
    })
    const sends = room.action('typing').sends
    expect(sends.at(-1)?.data).toEqual({ on: true })
  })

  it('re-syncs on roomId change (unsubscribes the old room)', async () => {
    const first = await client.joinRoom('one')
    const second = await client.joinRoom('two')
    const roomOne = fake.rooms[0]
    const { result, rerender } = renderHook(
      ({ roomId }: { roomId: string }) => useGritosPresence(roomId),
      { initialProps: { roomId: first.roomId }, wrapper: makeProviderWrapper(client) },
    )
    expect(result.current.peers).toHaveLength(0)
    rerender({ roomId: second.roomId })
    // Typing in the OLD room after the switch never reaches the hook.
    await act(async () => {
      roomOne.receive('typing', { on: true }, A.id)
    })
    expect(result.current.typingPeers).toEqual([])
  })
})

describe('useGritosIdentity', () => {
  it('is empty before an identity exists; setNickname establishes one', async () => {
    const { result } = renderHook(() => useGritosIdentity(), {
      wrapper: makeProviderWrapper(client),
    })
    expect(result.current.nickname).toBe('')
    expect(result.current.fingerprint).toBeNull()

    await act(async () => {
      result.current.setNickname('nuevo-nick')
    })
    // The FIRST establishment is the engine's async keygen — the hook's
    // bounded retry bridge surfaces it.
    await waitFor(() => expect(result.current.nickname).toBe('nuevo-nick'))
    expect(result.current.fingerprint).not.toBeNull()
  })

  it('renames an existing identity synchronously and rejects invalid names', async () => {
    await client.joinRoom('lobby') // establishes the identity lazily
    expect(client.getIdentity()).not.toBeNull()
    const { result } = renderHook(() => useGritosIdentity(), {
      wrapper: makeProviderWrapper(client),
    })
    const before = result.current.fingerprint
    await act(async () => {
      result.current.setNickname('otro-nick')
    })
    expect(result.current.nickname).toBe('otro-nick')
    expect(result.current.fingerprint).toBe(before)

    expect(() => result.current.setNickname('!!')).toThrowError(CoreError)
    expect(result.current.nickname).toBe('otro-nick')
  })

  it('regenerate() swaps the fingerprint and refreshes the hook', async () => {
    await client.joinRoom('lobby')
    const { result } = renderHook(() => useGritosIdentity(), {
      wrapper: makeProviderWrapper(client),
    })
    const before = result.current.fingerprint
    let regenerated: unknown = null
    await act(async () => {
      regenerated = await result.current.regenerate()
    })
    expect(result.current.fingerprint).not.toBe(before)
    expect((regenerated as { fingerprint: string }).fingerprint).toBe(result.current.fingerprint)
  })

  it('picks up the identity created by the first join (room:joined wake)', async () => {
    const { result } = renderHook(() => useGritosIdentity(), {
      wrapper: makeProviderWrapper(client),
    })
    expect(result.current.fingerprint).toBeNull()
    await act(async () => {
      await client.joinRoom('lobby')
    })
    await waitFor(() => expect(result.current.fingerprint).not.toBeNull())
  })
})
