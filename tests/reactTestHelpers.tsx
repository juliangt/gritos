/**
 * Issue #439 — shared helpers for the `@gritos/react` adapter suites: the
 * jsdom WebCrypto bridge (the joins drive the real keypair paths — the
 * SPA's DOM suites never do), the fake-transport join helpers (the
 * clientApi mold), and the provider wrapper.
 *
 * Plain (non-tsx, node-safe) module: the jsdom guard is a no-op where a
 * real WebCrypto already exists.
 */
import { webcrypto } from 'node:crypto'
import type { ReactElement, ReactNode } from 'react'
import { GritosProvider } from '../src/react/context'
import type { GritosClient } from '../src/lib/client/types'
import {
  fakePeerJoins,
  type FakeRemotePeer,
  type FakeTrysteroRoom,
} from './fakeTrystero'

// jsdom's window.crypto carries no `subtle`; the engine's ECDH/AES paths
// need Node's WebCrypto. Install it once, before any join runs.
const existingCrypto = (globalThis as { crypto?: Crypto }).crypto
if (existingCrypto === undefined || existingCrypto.subtle === undefined) {
  Object.defineProperty(globalThis, 'crypto', {
    value: webcrypto as unknown as Crypto,
    configurable: true,
    writable: true,
  })
}

/** Lets the async crypto/announce tails settle (the roomManagerDm mold). */
export function flushCrypto(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 120))
}

/** The provider wrapper the renderHook calls use (host-owned client). */
export function makeProviderWrapper(client: GritosClient | null) {
  return function ProviderWrapper({ children }: { readonly children?: ReactNode }): ReactElement {
    return <GritosProvider client={client}>{children}</GritosProvider>
  }
}

/** Polls `cond` with real sleeps until it holds (or fails loudly). */
export async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500; i += 1) {
    if (cond()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`timeout: ${what}`)
}

/**
 * Joins `name` through the client, hands back the derived id plus the fake
 * swarm room, and introduces `peer` as a connected, dm-capable party (the
 * module-test mold). Resolves after the crypto tails settle, so the room
 * record already carries the peer.
 */
export async function joinWithPeer(
  client: GritosClient,
  fakeRooms: FakeTrysteroRoom[],
  peer: FakeRemotePeer,
  name = 'lobby',
  nick = 'zorro-bravo',
): Promise<{ roomId: string; room: FakeTrysteroRoom }> {
  const handle = await client.joinRoom(name)
  const room = fakeRooms[fakeRooms.length - 1] as FakeTrysteroRoom
  await fakePeerJoins(room, peer, { nick })
  await flushCrypto()
  return { roomId: handle.roomId, room }
}
