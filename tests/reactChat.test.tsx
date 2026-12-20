// @vitest-environment jsdom
import './dom-setup'
import './reactTestHelpers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { GritosProvider } from '../src/react/context'
import { useClientOrNull } from '../src/react/hooks'
import { GritosChat } from '../src/react/chat'
import { createGritosClient } from '../src/lib/client/client'
import * as manager from '../src/lib/p2p/roomManager'
import { PROTOCOL_VERSION } from '../src/lib/p2p/protocol'
import {
  fakePeerJoins,
  installFakeTrystero,
  makeFakeRemotePeer,
  type FakeRemotePeer,
} from './fakeTrystero'
import { flushCrypto } from './reactTestHelpers'
import type { GritosClient } from '../src/lib/client/types'
import type { Message } from '../src/lib/core/types'

/**
 * Issue #439 — `<GritosChat />`: the auto-join/auto-leave prototype over
 * the core hooks. The StrictMode cycle is the crux again, now with REAL
 * joins: mount joins, cleanup leaves (awaiting the in-flight join), the
 * second mount re-joins — exactly ONE live swarm survives, and the unmount
 * teardown closes it.
 */

let fake: ReturnType<typeof installFakeTrystero>
let client: GritosClient | null
let A: FakeRemotePeer
let consoleErrors: string[] = []

beforeEach(async () => {
  fake = installFakeTrystero()
  client = null
  A = await makeFakeRemotePeer('peer-a')
  consoleErrors = []
  vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => {
    consoleErrors.push(parts.map((part) => String(part)).join(' '))
  })
})

afterEach(async () => {
  cleanup()
  client?.destroy()
  client = null
  // Issue #459 — drain the async teardown tails (in-flight join/presence
  // continuations, the signal-swarm remount) BEFORE resetting the manager:
  // a continuation that crossed the test boundary used to land its join()
  // on the NEXT test's freshly installed fake, so `fake.rooms` carried a
  // room the current test never created.
  await flushCrypto()
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  manager.setRelaySocketsProvider(null)
  vi.restoreAllMocks()
})

/** A probe that captures the provider-owned client for engine assertions. */
function Probe({ onClient }: { readonly onClient: (client: GritosClient | null) => void }) {
  onClient(useClientOrNull())
  return null
}

/** The non-null view over a captured client (TS cannot see the probe's write). */
function live(seen: { current: GritosClient | null }): GritosClient {
  return seen.current as GritosClient
}

describe('GritosChat', () => {
  it('auto-joins on mount and leaves on unmount (single live swarm)', async () => {
    const seen: { current: GritosClient | null } = { current: null }
    const { unmount } = render(
      <GritosProvider config={{ appId: 'chat-test' }}>
        <Probe
          onClient={(value) => {
            seen.current = value
          }}
        />
        <GritosChat roomName="lobby" />
      </GritosProvider>,
    )
    await waitFor(() => expect(seen.current).not.toBeNull())
    await waitFor(() => expect(live(seen).getRooms()).toHaveLength(1))
    expect(live(seen).getRooms()[0]?.name).toBe('lobby')
    expect(fake.rooms[0]?.leave).not.toHaveBeenCalled()

    unmount()
    // The unmount leave closed the mesh (observed on the fake swarm — the
    // provider's destroy has already invalidated the client handle, and
    // React tears parent cleanups down first).
    await waitFor(() => expect(fake.rooms[0]?.leave).toHaveBeenCalled())
  })

  it('StrictMode: the provider and the chat double-cycle together — one live swarm survives, no duplicates', async () => {
    const seen: { current: GritosClient | null } = { current: null }
    render(
      <StrictMode>
        <GritosProvider config={{ appId: 'chat-strict-test' }}>
          <Probe
            onClient={(value) => {
              seen.current = value
            }}
          />
          <GritosChat roomName="lobby" />
        </GritosProvider>
      </StrictMode>,
    )
    await waitFor(() => expect(seen.current).not.toBeNull())
    // The provider's StrictMode cycle (create A → destroy A → create B)
    // plus the chat's client-gated auto-join settle on the SURVIVING
    // client with exactly ONE live room — a stranded mount-1 room (or a
    // degraded provider) would make the probe's client null or the count 2.
    await waitFor(() => expect(live(seen).getRooms()).toHaveLength(1))
    expect(live(seen).getRooms()[0]?.name).toBe('lobby')
    expect(fake.rooms.length).toBeLessThanOrEqual(2)
    expect(consoleErrors).toEqual([])
  })

  it('composes and delivers a message through the feed (own echo renders once)', async () => {
    const seen: { current: GritosClient | null } = { current: null }
    const view = render(
      <GritosProvider config={{ appId: 'chat-compose-test' }}>
        <Probe
          onClient={(value) => {
            seen.current = value
          }}
        />
        <GritosChat roomName="lobby" />
      </GritosProvider>,
    )
    await waitFor(() => expect(live(seen).getRooms()).toHaveLength(1))

    const input = view.getByLabelText('Message #lobby')
    await act(async () => {
      fireEvent.change(input, { target: { value: 'hola mundo' } })
    })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    // The client's local echo is the ONE row (no double append).
    await waitFor(() =>
      expect(
        live(seen)
          .getRooms()[0]
          ?.messages.filter((message) => message.authorId === 'self' && message.text === 'hola mundo'),
      ).toHaveLength(1),
    )
    expect(view.container.textContent).toContain('hola mundo')
    expect((input as HTMLInputElement).value).toBe('')
  })

  it('renders peer rows from the wire, and the renderMessage slot replaces the built-in row', async () => {
    // Host-owned client, joined BEFORE the render: the chat picks the live
    // room up by name (the useGritosRoom derivation).
    const host = createGritosClient({ appId: 'chat-wire-test' })
    client = host
    await host.joinRoom('lobby')
    const room = fake.rooms[fake.rooms.length - 1]
    await fakePeerJoins(room, A, { nick: 'zorro-bravo' })
    await flushCrypto()

    const slotRows: string[] = []
    const view = render(
      <GritosProvider client={host}>
        <GritosChat
          roomName="lobby"
          renderMessage={(message: Message) => {
            slotRows.push(`${message.authorNick}:${message.text}`)
            return <li>slot:{message.text}</li>
          }}
        />
      </GritosProvider>,
    )
    await act(async () => {
      room.receive(
        'chat',
        {
          v: PROTOCOL_VERSION,
          id: crypto.randomUUID(),
          ts: Date.now(),
          from: A.id,
          nick: 'zorro-bravo',
          kind: 'chat',
          enc: false,
          iv: null,
          body: 'desde la malla',
        },
        A.id,
      )
    })
    await waitFor(() => expect(view.container.textContent).toContain('slot:desde la malla'))
    expect(slotRows.some((row) => row === 'zorro-bravo:desde la malla')).toBe(true)
    host.destroy()
    client = null
  })

  it('autoJoin=false renders the idle shell without joining', async () => {
    const seen: { current: GritosClient | null } = { current: null }
    render(
      <GritosProvider config={{ appId: 'chat-idle-test' }}>
        <Probe
          onClient={(value) => {
            seen.current = value
          }}
        />
        <GritosChat roomName="lobby" autoJoin={false} />
      </GritosProvider>,
    )
    await waitFor(() => expect(seen.current).not.toBeNull())
    await flushCrypto()
    expect(live(seen).getRooms()).toHaveLength(0)
    expect(fake.rooms).toHaveLength(0)
  })

  // Issue #459 — the leakage canary, LAST on purpose: every earlier test's
  // teardown has run (and drained) by the time this executes, so a non-empty
  // fake here means some test in this file leaked a client or a join across
  // its own boundary.
  it('leaves no client, room or join continuation across the suite boundary', async () => {
    expect(fake.rooms).toHaveLength(0)
    expect(fake.configs).toHaveLength(0)
  })
})
