// @vitest-environment jsdom
import './dom-setup'
import './reactTestHelpers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StrictMode } from 'react'
import { cleanup, render, renderHook, waitFor } from '@testing-library/react'
import { GritosProvider } from '../src/react/context'
import { useClientOrNull, useGritosClient, useGritosIdentity, useGritosRoom } from '../src/react/hooks'
import { createGritosClient } from '../src/lib/client/client'
import { CoreError } from '../src/lib/core/contract'
import * as manager from '../src/lib/p2p/roomManager'
import type { GritosClient } from '../src/lib/client/types'

/**
 * Issue #439 — `<GritosProvider>` lifecycle: the two ownership modes
 * (provider-owned `config` vs host-owned `client`), the StrictMode
 * double-mount crux (the cleanup's destroy MUST free the engine's
 * one-live-client slot before the second mount's create — otherwise the
 * `already_initialized` guardrail degrades the provider to a null
 * context), the ownership-conflict degradation, and the context accessors'
 * contracts.
 *
 * The crux is proven THROUGH the guardrail, not by mocking: if the
 * provider leaked the slot, the second create would throw
 * `already_initialized` inside the mount effect, the provider would
 * console-error and stay null — the probe would never see a client and
 * `waitFor` would time out.
 */

let consoleErrors: string[] = []
let consoleErrorSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  consoleErrors = []
  consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => {
    consoleErrors.push(parts.map((part) => String(part)).join(' '))
  })
})

afterEach(() => {
  cleanup()
  consoleErrorSpy.mockRestore()
  // The guard slot must be free between tests (every provider-owned client
  // was destroyed by the unmount above; a host-owned one is destroyed
  // inside the test).
  const probe = createGritosClient({ appId: 'slot-probe' })
  probe.destroy()
  manager.resetManagerForTests()
  manager.setJoinRoomFactory(null)
  manager.setRelaySocketsProvider(null)
})

/** A probe that records the context value on every render. */
function Probe({ onClient }: { readonly onClient: (client: GritosClient | null) => void }) {
  onClient(useClientOrNull())
  return null
}

describe('GritosProvider — provider-owned lifecycle (config)', () => {
  it('creates a client for the tree in a mount effect and destroys it on unmount', async () => {
    let seen: GritosClient | null = null
    const { unmount } = render(
      <GritosProvider config={{ appId: 'react-provider-test' }}>
        <Probe
          onClient={(client) => {
            seen = client
          }}
        />
      </GritosProvider>,
    )
    // The first render pass has no client yet (creation is effect-side);
    // it appears once the effect ran.
    await waitFor(() => expect(seen).not.toBeNull())
    // The engine's guardrail slot is TAKEN: a second create throws the
    // structured code (never a silent second client).
    expect(() => createGritosClient({ appId: 'other' })).toThrowError(CoreError)

    unmount()
    // The unmount destroyed the client: the slot is free again.
    const next = createGritosClient({ appId: 'react-provider-test' })
    next.destroy()
    expect(consoleErrors).toEqual([])
  })

  it('StrictMode double-mount: destroy frees the slot before the second create (no leak, no degraded context)', async () => {
    let seen: GritosClient | null = null
    render(
      <StrictMode>
        <GritosProvider config={{ appId: 'react-strict-test' }}>
          <Probe
            onClient={(client) => {
              seen = client
            }}
          />
        </GritosProvider>
      </StrictMode>,
    )
    // THE CRUX: mount → unmount → mount ran. The second create succeeded
    // (a live client reached the probe) precisely because the first
    // cleanup destroyed the first client; a leaked slot would have thrown
    // `already_initialized`, logged, and left `seen` null forever.
    await waitFor(() => expect(seen).not.toBeNull())
    expect(consoleErrors).toEqual([])

    cleanup()
    const next = createGritosClient({ appId: 'react-strict-test' })
    next.destroy()
  })

  it('reads config once per mount: re-renders with a fresh literal do not re-create the client', async () => {
    const seen: (GritosClient | null)[] = []
    const { rerender } = render(
      <GritosProvider config={{ appId: 'same-app' }}>
        <Probe
          onClient={(client) => {
            seen.push(client)
          }}
        />
      </GritosProvider>,
    )
    await waitFor(() => expect(seen.at(-1)).not.toBeNull())
    const first = seen.at(-1) as GritosClient
    rerender(
      <GritosProvider config={{ appId: 'same-app', nickname: 'renamed' }}>
        <Probe
          onClient={(client) => {
            seen.push(client)
          }}
        />
      </GritosProvider>,
    )
    await waitFor(() => expect(seen.length).toBeGreaterThan(1))
    expect(seen.at(-1)).toBe(first)
  })

  it('two config providers: the second degrades to null with a console report, the first stays live', async () => {
    let first: GritosClient | null = null
    let second: GritosClient | null = null
    render(
      <>
        <GritosProvider config={{ appId: 'owner-a' }}>
          <Probe
            onClient={(client) => {
              first = client
            }}
          />
        </GritosProvider>
        <GritosProvider config={{ appId: 'owner-b' }}>
          <Probe
            onClient={(client) => {
              second = client
            }}
          />
        </GritosProvider>
      </>,
    )
    await waitFor(() => expect(first).not.toBeNull())
    // The second provider hit the guardrail and DEGRADED (never crashed
    // the tree): the report names the conflict.
    await waitFor(() =>
      expect(consoleErrors.some((line) => line.includes('could not own a client'))).toBe(true),
    )
    expect(second).toBeNull()
    expect(consoleErrorSpy).toHaveBeenCalled()

    cleanup()
    // The surviving client died with its tree; the slot is free.
    const next = createGritosClient({ appId: 'after-conflict' })
    next.destroy()
  })
})

describe('GritosProvider — host-owned lifecycle (client prop)', () => {
  it('renders the host client over context and never creates or destroys it', async () => {
    const host = createGritosClient({ appId: 'react-host-test' })
    let seen: GritosClient | null = null
    const { unmount } = render(
      <GritosProvider client={host}>
        <Probe
          onClient={(client) => {
            seen = client
          }}
        />
      </GritosProvider>,
    )
    // Host-owned mode is synchronous: no mount effect needed.
    expect(seen).toBe(host)
    expect(consoleErrors).toEqual([])

    unmount()
    // The host's client is untouched by the provider's teardown.
    expect(host.getRooms()).toEqual([])
    host.destroy()
  })

  it('passing both props is a render-time programming error', () => {
    const host = createGritosClient({ appId: 'react-both-test' })
    expect(() =>
      render(
        <GritosProvider config={{ appId: 'x' }} client={host}>
          <div />
        </GritosProvider>,
      ),
    ).toThrowError(/either `config`.*or `client`/)
    host.destroy()
  })
})

describe('the context accessors (issue #439)', () => {
  it('useGritosClient throws a clear error outside a provider', () => {
    consoleErrorSpy.mockImplementation(() => {}) // React logs the render throw; keep the output clean
    expect(() => renderHook(() => useGritosClient())).toThrowError(/inside <GritosProvider>/)
  })

  it('useGritosClient returns the live client inside a provider (after the mount effect)', async () => {
    const wrapper = ({ children }: { readonly children?: React.ReactNode }) => (
      <GritosProvider config={{ appId: 'accessor-test' }}>{children}</GritosProvider>
    )
    const { result } = renderHook(() => useGritosClient(), { wrapper })
    // renderHook flushes effects inside act(): the provider has already
    // created (and published) the client by the time the call returns.
    await waitFor(() => expect(result.current).not.toBeNull())
    expect(result.current?.getIdentity()).toBeNull()
  })

  it('hooks return their idle shape without a client (pre-effect and SSR parity)', async () => {
    // A provider whose creation is deferred still renders the tree: the
    // hooks idle instead of throwing.
    const { result } = renderHook(() => useGritosRoom('lobby'), {
      wrapper: ({ children }) => <GritosProvider client={null}>{children}</GritosProvider>,
    })
    expect(result.current.status).toBe('idle')
    expect(result.current.roomId).toBeNull()
    expect(result.current.peers).toEqual([])
    await expect(result.current.join()).rejects.toThrowError(/before the provider had a client/)

    const identity = renderHook(() => useGritosIdentity(), {
      wrapper: ({ children }) => <GritosProvider client={null}>{children}</GritosProvider>,
    })
    expect(identity.result.current.nickname).toBe('')
    expect(identity.result.current.fingerprint).toBeNull()
  })
})
