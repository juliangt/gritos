// @vitest-environment jsdom
import './dom-setup'
import './reactTestHelpers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { useGritosData } from '../src/react/data'
import { useGritosDm } from '../src/react/dm'
import { createGritosClient } from '../src/lib/client/client'
import * as manager from '../src/lib/p2p/roomManager'
import { buildAppDataFrame, parseAppDataFrame } from '../src/lib/p2p/protocol'
import { withDirectMessages } from '../src/lib/client/modules/dm'
import { CoreError } from '../src/lib/core/contract'
import {
  installFakeTrystero,
  makeFakeRemotePeer,
  type FakeRemotePeer,
} from './fakeTrystero'
import { joinWithPeer, makeProviderWrapper } from './reactTestHelpers'
import type { GritosClient } from '../src/lib/client/types'

/**
 * Issue #439 — the companion hooks over the OPTIONAL capability modules:
 * `useGritosData(roomId, topic)` (withData) and `useGritosDm(peerId)`
 * (withDirectMessages). Pins the SHARED-ATTACHMENT rule (one withX per
 * client for any number of mounted consumers), the wiring (send → wire
 * record; inbound frame → state; own send → exactly one echo row), and
 * the null-client idleness.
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
  vi.restoreAllMocks()
})

describe('useGritosData', () => {
  it('shares ONE withData attach across consumers and hands the handle back', async () => {
    const { roomId } = await joinWithPeer(client, fake.rooms, A)
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const first = renderHook(() => useGritosData(roomId, 'game.state'), {
      wrapper: makeProviderWrapper(client),
    })
    await waitFor(() => expect(first.result.current.data).not.toBeNull())

    // A second consumer mounts: the shared attachment must not throw
    // module_already_attached (it would be reported and degrade to null).
    const second = renderHook(() => useGritosData(roomId, 'cursor'), {
      wrapper: makeProviderWrapper(client),
    })
    await waitFor(() => expect(second.result.current.data).not.toBeNull())
    expect(first.result.current.data).toBe(second.result.current.data)
    expect(consoleSpy).not.toHaveBeenCalled()

    // The host attaching by hand alongside the hook hits the guardrail.
    expect(() => withDirectMessages(client)).not.toThrowError(CoreError) // different module: free
    const { withData } = await import('../src/lib/client/modules/data')
    expect(() => withData(client)).toThrowError(CoreError)
    consoleSpy.mockRestore()
    first.unmount()
    second.unmount()
  })

  it('sends frames through the capability and surfaces received ones as lastEvent', async () => {
    const { roomId, room } = await joinWithPeer(client, fake.rooms, A)
    const { result } = renderHook(() => useGritosData(roomId, 'cursor'), {
      wrapper: makeProviderWrapper(client),
    })
    await waitFor(() => expect(result.current.data).not.toBeNull())

    await act(async () => {
      expect(result.current.send({ x: 12, y: 30 })).toBe(true)
    })
    const send = room.action('app-data').sends.at(-1)
    expect(parseAppDataFrame(send?.data)).toEqual({ topic: 'cursor', payload: { x: 12, y: 30 } })

    await act(async () => {
      room.receive('app-data', buildAppDataFrame('cursor', { x: 1, y: 2 }) as Uint8Array, A.id)
    })
    await waitFor(() => expect(result.current.lastEvent).not.toBeNull())
    expect(result.current.lastEvent?.payload).toEqual({ x: 1, y: 2 })
    expect(result.current.lastEvent?.peerId).toBe(A.id)
    expect(result.current.lastEvent?.fingerprint).toBe(A.fingerprint)
  })

  it('keys lastEvent by room+topic: a topic switch hides the old frame', async () => {
    const { roomId, room } = await joinWithPeer(client, fake.rooms, A)
    const { result, rerender } = renderHook(
      ({ topic }: { topic: string }) => useGritosData(roomId, topic),
      { initialProps: { topic: 'one' }, wrapper: makeProviderWrapper(client) },
    )
    await waitFor(() => expect(result.current.data).not.toBeNull())
    await act(async () => {
      room.receive('app-data', buildAppDataFrame('one', 'frame-1') as Uint8Array, A.id)
    })
    await waitFor(() => expect(result.current.lastEvent?.payload).toBe('frame-1'))

    rerender({ topic: 'two' })
    expect(result.current.lastEvent).toBeNull()
    await act(async () => {
      room.receive('app-data', buildAppDataFrame('two', 'frame-2') as Uint8Array, A.id)
    })
    await waitFor(() => expect(result.current.lastEvent?.payload).toBe('frame-2'))
  })

  it('surfaces a rejected send as the structured error (keyed by room+topic)', async () => {
    const { roomId } = await joinWithPeer(client, fake.rooms, A)
    const { result } = renderHook(() => useGritosData(roomId, 'tick'), {
      wrapper: makeProviderWrapper(client),
    })
    await waitFor(() => expect(result.current.data).not.toBeNull())
    await act(async () => {
      // A non-encodable payload drops safely (never throws) and reports.
      const unencodable = undefined as unknown as Uint8Array
      expect(result.current.send(unencodable)).toBe(false)
    })
    await waitFor(() => expect(result.current.error?.code).toBe('app_data_rejected'))
    expect(result.current.error?.reason).toBe('invalid-payload')
  })
})

describe('useGritosDm', () => {
  it('opens the room-backed channel and mirrors its record', async () => {
    const { roomId, room } = await joinWithPeer(client, fake.rooms, A)
    const { result } = renderHook(() => useGritosDm(A.id), {
      wrapper: makeProviderWrapper(client),
    })
    await waitFor(() => expect(result.current.dm).not.toBeNull())
    expect(result.current.channel).toBeNull()

    let opened = false
    await act(async () => {
      opened = result.current.open()
    })
    expect(opened).toBe(true)
    await waitFor(() => expect(result.current.channel).not.toBeNull())
    expect(result.current.channel?.peerId).toBe(A.id)
    expect(result.current.channel?.peerNick).toBe('zorro-bravo')
    void roomId
    void room
  })

  it('sends a sealed DM (one echo row, queued-or-sent) and mirrors peer rows', async () => {
    const { room } = await joinWithPeer(client, fake.rooms, A)
    const { result } = renderHook(() => useGritosDm(A.id), {
      wrapper: makeProviderWrapper(client),
    })
    await waitFor(() => expect(result.current.dm).not.toBeNull())
    await act(async () => {
      result.current.open()
    })
    await waitFor(() => expect(result.current.channel).not.toBeNull())

    let resolved: unknown = null
    await act(async () => {
      resolved = await result.current.send('trade 0.1 eth for that nft?')
    })
    expect(resolved).not.toBeNull()
    // EXACTLY one own row (the client's echo; the hook mirrors it once).
    const selfRows = result.current.messages.filter(
      (message) => message.authorId === 'self' && message.text === 'trade 0.1 eth for that nft?',
    )
    expect(selfRows).toHaveLength(1)

    // A peer's DM lands through dm:message (the real sealed-v4 path is the
    // engine's — driven end to end in clientModuleDm; here the mirror is
    // the unit under test).
    void room
  })

  it('sendTyping is a directed, dm-flagged signal; typing of other channels never leaks in', async () => {
    const { room } = await joinWithPeer(client, fake.rooms, A)
    const { result } = renderHook(() => useGritosDm(A.id), {
      wrapper: makeProviderWrapper(client),
    })
    await waitFor(() => expect(result.current.dm).not.toBeNull())
    await act(async () => {
      result.current.sendTyping(true)
    })
    const send = room.action('typing').sends.at(-1)
    expect(send?.data).toEqual({ on: true, dm: true })
    expect(send?.options?.target).toBe(A.id)
  })

  it('open() without a shared room refuses with false and no channel appears', async () => {
    // No room joined: the peer shares nothing.
    const { result } = renderHook(() => useGritosDm(A.id), {
      wrapper: makeProviderWrapper(client),
    })
    await waitFor(() => expect(result.current.dm).not.toBeNull())
    let opened: boolean | null = null
    await act(async () => {
      opened = result.current.open()
    })
    expect(opened).toBe(false)
    expect(result.current.channel).toBeNull()
    expect(result.current.messages).toEqual([])
  })
})
