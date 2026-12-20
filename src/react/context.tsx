/**
 * Issue #439 — `<GritosProvider>`: the client-lifecycle component of
 * `@gritos/react`. Two ownership modes, exactly one per mount:
 *
 * - `config` — the provider OWNS the client: it is created inside the
 *   mount effect (`createGritosClient` starts timers and takes the
 *   engine's process-wide binding, so it must never run during render or
 *   server rendering) and destroyed in the cleanup. Under React 19
 *   StrictMode's mount → unmount → mount cycle this is the crux: the
 *   cleanup's `destroy()` frees the engine's one-live-client slot BEFORE
 *   the second mount's create runs, so no `already_initialized` fires and
 *   no swarm leaks (pinned by tests with a real `<StrictMode>` tree).
 * - `client` — the HOST owns the lifecycle: the provider renders the
 *   context over the given instance and never creates or destroys it (the
 *   SPA / another provider stays the owner).
 *
 * `config` is read ONCE per mount (a ref freeze): passing a fresh object
 * literal every render must not re-create the client. Passing BOTH props
 * is a programming error and throws at render time. If the owned creation
 * hits the guardrail (`already_initialized` — another live client holds
 * the slot), the provider degrades to a null context (hooks go idle) and
 * reports the conflict on the console instead of crashing the host tree.
 *
 * SSR: effects never run server-side, so a `config` provider renders its
 * children over a null client during server rendering — importing this
 * module and rendering the tree on Node never touches `window`,
 * `navigator` or WebRTC (pinned by tests/reactSsr.test.ts).
 */

import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createGritosClient } from '@gritos/core'
import type { ClientConfig, GritosClient } from '@gritos/core'
import { ClientContext } from './hooks'

/** The props of `<GritosProvider>` (see the module docblock). */
export interface GritosProviderProps {
  /**
   * Provider-owned mode: the client configuration (validated fail-fast by
   * the factory; `appId` etc. — see `ClientConfig`). Read once per mount.
   * Mutually exclusive with `client`.
   */
  readonly config?: ClientConfig
  /**
   * Host-owned mode: an existing client whose lifecycle stays the host's
   * (the provider never destroys it). Mutually exclusive with `config`.
   */
  readonly client?: GritosClient | null
  readonly children?: ReactNode
}

/**
 * Renders the client context for the subtree (see the module docblock for
 * the ownership modes and the StrictMode-safety contract).
 */
export function GritosProvider({ config, client, children }: GritosProviderProps) {
  if (config !== undefined && client !== undefined) {
    throw new Error(
      'GritosProvider accepts either `config` (provider-owned lifecycle) or `client` (host-owned lifecycle), not both.',
    )
  }
  const hostOwned = client !== undefined

  // One config read per mount, frozen at the FIRST render: a new object
  // literal per render must not re-create the client (the #437
  // placeholder's rule, unchanged).
  const configRef = useRef<ClientConfig | undefined>(config)

  // The owned client (null until the mount effect created it; null forever
  // under SSR and after an ownership conflict).
  const [owned, setOwned] = useState<GritosClient | null>(null)

  useEffect(() => {
    if (hostOwned) return
    let created: GritosClient | null = null
    try {
      created = createGritosClient(configRef.current ?? {})
    } catch (error: unknown) {
      // The one-client-per-page guardrail (`already_initialized`), or a
      // fail-fast config validation. Degrade to a null context — hooks go
      // idle — and make the conflict diagnosable.
      console.error('[gritos] GritosProvider could not own a client:', error)
      return
    }
    setOwned(created)
    return () => {
      // StrictMode's mid-flight cleanup runs this before the second mount's
      // create: the engine slot is freed, the second create succeeds.
      created.destroy()
    }
  }, [hostOwned])

  const value = hostOwned ? (client ?? null) : owned
  return <ClientContext.Provider value={value}>{children}</ClientContext.Provider>
}
