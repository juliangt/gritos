import { describe, expect, it } from 'vitest'
import { renderToString } from 'react-dom/server'
import { StrictMode } from 'react'
import type { ReactElement } from 'react'
import { GritosProvider } from '../src/react/context'
import { GritosChat } from '../src/react/chat'
import { useGritosClient, useGritosMessages, useGritosRoom } from '../src/react/hooks'
import { createGritosClient } from '../src/lib/client/client'
import * as manager from '../src/lib/p2p/roomManager'

/**
 * Issue #439 — SSR safety (the Next.js App Router / Astro islands case).
 * This file runs in the NODE environment (no jsdom, no window) and pins
 * the import-vs-render contract of the adapter:
 *
 * - IMPORT (module load): `@gritos/react` and everything it pulls from
 *   `@gritos/core` load clean under Node — the engine guards every
 *   `window`/`navigator` access (`typeof window !== 'undefined'` etc.),
 *   and importing the adapter touches no WebRTC and opens no swarm.
 * - RENDER (server): `GritosProvider` creates the client inside a mount
 *   EFFECT, which never runs during server rendering — so a `config`
 *   provider renders its children over a null client, every hook takes
 *   its server snapshot (the idle shapes), and `<GritosChat>` renders its
 *   idle shell. No `window`/`navigator`/WebRTC is touched.
 * - AFTER render: the engine's one-client slot is still FREE — the server
 *   pass created nothing (the proof that no engine seam started).
 */

function RoomProbe(): ReactElement {
  const room = useGritosRoom('lobby')
  return (
    <span data-testid="room">
      {room.status}|{room.roomId ?? 'no-room'}|{room.peers.length}
    </span>
  )
}

function FeedProbe(): ReactElement {
  const messages = useGritosMessages('any-room-id')
  return <span data-testid="feed">{messages.messages.length}</span>
}

function ClientProbe({ seen }: { readonly seen: (client: unknown) => void }): null {
  seen(useGritosClient())
  return null
}

describe('SSR safety (issue #439, node environment)', () => {
  it('renders a config provider with hook probes and the chat shell, over a null client', () => {
    let clientFromHook: unknown = 'not-called'
    const html = renderToString(
      <StrictMode>
        <GritosProvider config={{ appId: 'ssr-test' }}>
          <RoomProbe />
          <FeedProbe />
          <ClientProbe
            seen={(client) => {
              clientFromHook = client
            }}
          />
          <GritosChat roomName="lobby" />
        </GritosProvider>
      </StrictMode>,
    )
    // The hooks rendered their IDLE shapes server-side (renderToString
    // interleaves <!-- --> separators between adjacent expressions).
    expect(html).toContain('>idle<!-- -->|<!-- -->no-room<!-- -->|<!-- -->0<')
    expect(html).toContain('data-testid="feed"')
    expect(html).toContain('#lobby')
    // useGritosClient inside a provider under SSR: null (the mount effect
    // never ran), not a throw.
    expect(clientFromHook).toBeNull()
  })

  it('renders a host-owned provider the same way (the host client is not touched server-side)', () => {
    const html = renderToString(
      <GritosProvider client={null}>
        <RoomProbe />
      </GritosProvider>,
    )
    expect(html).toContain('>idle<!-- -->|<!-- -->no-room<!-- -->|<!-- -->0<')
  })

  it('the server pass created no client: the engine slot is still free afterwards', () => {
    renderToString(
      <GritosProvider config={{ appId: 'ssr-slot-test' }}>
        <RoomProbe />
        <GritosChat roomName="other" />
      </GritosProvider>,
    )
    // The proof: a fresh create succeeds (already_initialized would mean
    // the render had started the engine's seams).
    const probe = createGritosClient({ appId: 'ssr-slot-test' })
    probe.destroy()
    manager.resetManagerForTests()
  })
})
