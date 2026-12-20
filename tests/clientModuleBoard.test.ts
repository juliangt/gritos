import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createGritosClient } from '../src/lib/client/client'
import { withBoard } from '../src/lib/client/modules/board'
import type { BoardState, Stroke } from '../src/lib/p2p/board'
import type { GritosClient } from '../src/lib/client/types'
import * as manager from '../src/lib/p2p/roomManager'
import { clearDmKeyCache } from '../src/lib/crypto/dm'
import { CoreError } from '../src/lib/core/contract'
import {
  fakePeerJoins,
  installFakeTrystero,
  makeFakeRemotePeer,
  type FakeRemotePeer,
  type FakeTrysteroRoom,
} from './fakeTrystero'

/**
 * Issue #435 — the `withBoard` capability module, driven over the fake
 * Trystero pair (the engine suites' mold). Pins the issue's board facts at
 * the capability level: the 10000×7000 fixed-space stroke builder
 * (validated through the wire's own parseStroke gate), author-scoped
 * undo/clear (R4 — forged and foreign ops are no-ops everywhere), catch-up
 * sync (the draw-req/draw-log mold), the DM board's directed+marked ops,
 * and the typed per-handle change subscription.
 */

let fake: ReturnType<typeof installFakeTrystero>
let client: GritosClient
let A: FakeRemotePeer

beforeEach(async () => {
  fake = installFakeTrystero()
  clearDmKeyCache()
  client = createGritosClient({ appId: 'fake-app-id' })
  A = await makeFakeRemotePeer('peer-a')
})

afterEach(() => {
  client.destroy()
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
})

function flushCrypto(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 120))
}

async function joinWithPeerA(name = 'lobby'): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
  const handle = await client.joinRoom(name)
  const room = fake.rooms[fake.rooms.length - 1] as FakeTrysteroRoom
  await fakePeerJoins(room, A, { nick: 'zorro-bravo' })
  await flushCrypto()
  return { roomId: handle.roomId, room }
}

// ---------------------------------------------------------------------------
// The attachment guardrail
// ---------------------------------------------------------------------------

describe('attachment guardrail', () => {
  it('double attach and post-destroy attach throw the structured codes', () => {
    const first = withBoard(client)
    expect(() => withBoard(client)).toThrowError(CoreError)
    try {
      withBoard(client)
    } catch (error) {
      expect((error as CoreError).code).toBe('module_already_attached')
      expect((error as CoreError).params).toMatchObject({ module: 'board' })
    }
    first.destroy()
    expect(() => withBoard(client)).toThrowError(CoreError)
    try {
      withBoard(client)
    } catch (error) {
      expect((error as CoreError).code).toBe('client_destroyed')
    }
  })

  it('handles are inert after the client dies (structured code, never a silent no-op)', async () => {
    const { roomId } = await joinWithPeerA()
    const extended = withBoard(client)
    const handle = extended.board.room(roomId) as NonNullable<ReturnType<typeof extended.board.room>>
    extended.destroy()
    expect(() => handle.snapshot()).toThrowError(CoreError)
    expect(() => handle.requestSync()).toThrowError(CoreError)
  })
})

// ---------------------------------------------------------------------------
// Room board — draw, undo/clear scoping, catch-up
// ---------------------------------------------------------------------------

describe('room board', () => {
  it('room() resolves null for an unknown room; the handle draws and notifies', async () => {
    const { roomId, room } = await joinWithPeerA()
    const extended = withBoard(client)
    expect(extended.board.room('nope')).toBeNull()
    const handle = extended.board.room(roomId)
    expect(handle).not.toBeNull()
    expect(handle?.snapshot()).toBeNull() // lazy: nothing until an effective op

    const changes: (BoardState | null)[] = []
    handle?.onChange((state) => void changes.push(state))
    const stroke = handle?.createStroke({ tool: 'pen', color: 3, size: 8, pts: [0, 0, 5000, 3500], done: true })
    expect(stroke).not.toBeNull()
    expect(handle?.draw(stroke as Stroke)).toBe(true)
    const snapshot = handle?.snapshot()
    expect(snapshot?.strokes).toHaveLength(1)
    expect(snapshot?.strokes[0]).toMatchObject({
      id: stroke?.id,
      color: 3,
      size: 8,
      author: manager.getSelfPeerId(),
    })
    expect(changes.length).toBeGreaterThan(0)
    // The wire op went out broadcast (no target — the whole swarm folds it).
    const draw = room.action('draw').sends.at(-1)
    expect(draw?.options?.target).toBeUndefined()
    expect((draw?.data as { stroke: Stroke }).stroke.id).toBe(stroke?.id)
  })

  it('createStroke keeps the per-author seq high-water and rejects invalid geometry', async () => {
    const { roomId } = await joinWithPeerA()
    const extended = withBoard(client)
    const handle = extended.board.room(roomId) as NonNullable<ReturnType<typeof extended.board.room>>
    const first = handle.createStroke({ tool: 'pen', color: 0, size: 2, pts: [1, 1], done: false })
    const second = handle.createStroke({ tool: 'pen', color: 0, size: 2, pts: [1, 1, 2, 2], done: true })
    expect((second?.seq ?? 0)).toBeGreaterThan(first?.seq ?? 0)
    // The wire's validation gate: bad palette index, floats and out-of-range points.
    expect(handle.createStroke({ tool: 'pen', color: 99, size: 2, pts: [1, 1], done: true })).toBeNull()
    expect(handle.createStroke({ tool: 'pen', color: 0, size: 2, pts: [1.5, 1], done: true })).toBeNull()
    expect(handle.createStroke({ tool: 'pen', color: 0, size: 2, pts: [-1, 1], done: true })).toBeNull()
    expect(handle.createStroke({ tool: 'pen', color: 0, size: 2, pts: [20000, 1], done: true })).toBeNull()
  })

  it('undo and clearOwn are author-scoped: only the local user’s own strokes move', async () => {
    const { roomId, room } = await joinWithPeerA()
    const extended = withBoard(client)
    const handle = extended.board.room(roomId) as NonNullable<ReturnType<typeof extended.board.room>>
    const mine = handle.createStroke({ tool: 'pen', color: 0, size: 4, pts: [10, 10, 20, 20], done: true })
    handle.draw(mine as Stroke)
    // The peer draws two strokes.
    const theirs1 = { id: 'peer-stroke-1', seq: 1, tool: 'pen', color: 1, size: 4, pts: [100, 100, 200, 200], done: true } satisfies Stroke
    const theirs2 = { id: 'peer-stroke-2', seq: 2, tool: 'pen', color: 1, size: 4, pts: [300, 300, 400, 400], done: true } satisfies Stroke
    room.receive('draw', { stroke: theirs1 }, A.id)
    room.receive('draw', { stroke: theirs2 }, A.id)
    expect(handle.snapshot()?.strokes).toHaveLength(3)

    // A forged undo of a FOREIGN id is a no-op (R4).
    expect(handle.undo(['peer-stroke-1'])).toBe(true)
    expect(handle.snapshot()?.strokes).toHaveLength(3)
    // The author-scoped undo drops only the local user's own stroke.
    expect(handle.undo([mine?.id ?? ''])).toBe(true)
    expect(handle.snapshot()?.strokes.map((stroke) => stroke.id)).toEqual(['peer-stroke-1', 'peer-stroke-2'])
    // clearOwn wipes only the local user's work, never the peer's.
    expect(handle.clearOwn()).toBe(true)
    expect(handle.snapshot()?.strokes.map((stroke) => stroke.id)).toEqual(['peer-stroke-1', 'peer-stroke-2'])
    // And the peer's own draw-undo removes only THEIR strokes.
    room.receive('draw-undo', { ids: ['peer-stroke-1'] }, A.id)
    expect(handle.snapshot()?.strokes.map((stroke) => stroke.id)).toEqual(['peer-stroke-2'])
    room.receive('draw-undo', { ids: ['peer-stroke-2'] }, A.id)
    expect(handle.snapshot()?.strokes).toHaveLength(0)
  })

  it('requestSync asks once per budget; a peer’s draw-req is answered with draw-log batches', async () => {
    const { roomId, room } = await joinWithPeerA()
    const extended = withBoard(client)
    const handle = extended.board.room(roomId) as NonNullable<ReturnType<typeof extended.board.room>>
    // Empty board: the ask is still accepted (asking is how it stops being empty).
    expect(handle.requestSync()).toBe(true)
    expect(room.action('draw-req').sends.at(-1)?.data).toEqual({})
    // The politeness budget (1/min) refuses the immediate repeat.
    expect(handle.requestSync()).toBe(false)

    // With strokes on OUR board, the peer's catch-up ask is answered.
    const mine = handle.createStroke({ tool: 'pen', color: 2, size: 4, pts: [5, 5, 6, 6], done: true })
    handle.draw(mine as Stroke)
    room.receive('draw-req', {}, A.id)
    await flushCrypto()
    const log = room.action('draw-log').sends.at(-1)
    expect((log?.data as { batch: Stroke[] }).batch.map((stroke) => stroke.id)).toContain(mine?.id)
    // The inbound draw-log batch folds into our board (re-keyed to the answerer).
    const remote = { id: 'remote-1', seq: 9, tool: 'eraser', color: 0, size: 16, pts: [1, 1, 2, 2], done: true } satisfies Stroke
    room.receive('draw-log', { batch: [remote] }, A.id)
    expect(handle.snapshot()?.strokes.some((stroke) => stroke.id === 'remote-1' && stroke.author === A.id)).toBe(true)
  })

  it('inbound draws notify the onChange subscription with the new state', async () => {
    const { roomId, room } = await joinWithPeerA()
    const extended = withBoard(client)
    const handle = extended.board.room(roomId) as NonNullable<ReturnType<typeof extended.board.room>>
    const changes: BoardState[] = []
    const off = handle.onChange((state) => {
      if (state !== null) changes.push(state)
    })
    room.receive('draw', { stroke: { id: 's1', seq: 1, tool: 'pen', color: 5, size: 2, pts: [0, 0, 1, 1], done: true } }, A.id)
    expect(changes).toHaveLength(1)
    expect(changes[0]?.strokes[0]?.author).toBe(A.id)
    // The unsubscribe detaches exactly that registration.
    off()
    room.receive('draw', { stroke: { id: 's2', seq: 2, tool: 'pen', color: 5, size: 2, pts: [2, 2, 3, 3], done: true } }, A.id)
    expect(changes).toHaveLength(1)
    expect(handle.snapshot()?.strokes).toHaveLength(2) // state kept flowing
  })
})

// ---------------------------------------------------------------------------
// DM boards — the directed, marked ops
// ---------------------------------------------------------------------------

describe('dm / global / manual board resolution', () => {
  it('the DM board draws DIRECTED with the dm marker and never touches the room board', async () => {
    const { roomId, room } = await joinWithPeerA()
    const extended = withBoard(client)
    expect(extended.board.dm(A.id)).toBeNull() // no channel yet
    manager.openDmChannel(A.id)
    const handle = extended.board.dm(A.id)
    expect(handle?.kind).toBe('dm')
    const stroke = handle?.createStroke({ tool: 'pen', color: 1, size: 2, pts: [7, 7, 8, 8], done: true })
    expect(handle?.draw(stroke as Stroke)).toBe(true)
    const send = room.action('draw').sends.at(-1)
    expect(send?.options?.target).toBe(A.id)
    expect((send?.data as { dm?: boolean }).dm).toBe(true)
    // The room board is untouched (the DM marker routes the fold).
    expect(extended.board.room(roomId)?.snapshot()).toBeNull()
    expect(handle?.snapshot()?.strokes[0]?.author).toBe(manager.getSelfPeerId())
    // The catch-up ask is directed too.
    expect(handle?.requestSync()).toBe(true)
    expect(room.action('draw-req').sends.at(-1)?.options?.target).toBe(A.id)
  })

  it('a global handle requires a global channel; a manual handle requires the manual: key', async () => {
    // A join establishes the session identity the manual author id rides.
    await client.joinRoom('lobby')
    await flushCrypto()
    const extended = withBoard(client)
    const canonical = 'a31f09bc77d24e5a51c0ffee12345678'
    // Room-backed flow: no global channel exists, so no global handle.
    expect(extended.board.global(A.id)).toBeNull()
    expect(extended.board.global(canonical)).toBeNull()
    expect(extended.board.manual('not-manual')).toBeNull()
    expect(extended.board.manual(`manual:${canonical}`)?.kind).toBe('manual')
    // The manual handle folds locally and notifies (single-use engines have
    // no channel state to gate the local fold).
    const manual = extended.board.manual(`manual:${canonical}`) as NonNullable<ReturnType<typeof extended.board.manual>>
    const stroke = manual.createStroke({ tool: 'pen', color: 0, size: 2, pts: [3, 3, 4, 4], done: true })
    expect(manual.draw(stroke as Stroke)).toBe(true)
    expect(manual.snapshot()?.strokes).toHaveLength(1)
  })
})
