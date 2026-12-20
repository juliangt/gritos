/**
 * Issue #437 — `@gritos/react` package build placeholder: proves the react
 * package pipeline (ESM build, `react`/`react-dom` as peerDependencies,
 * accurate declarations) end to end. The full hooks surface is issue #439;
 * until then this entry ships the one hook every embedder needs anyway —
 * a mount/unmount lifecycle that owns a `GritosClient` for the component
 * tree, honoring the engine's one-live-client-per-page guardrail.
 *
 * The client is created in the mount effect, never the render body
 * (creation starts timers and binds the engine's sink), and destroyed on
 * unmount — StrictMode's double mount/unmount works because `destroy()`
 * frees the guardrail's slot before the second mount. `config` is read
 * ONCE per mount (a ref): passing a new object per render must not
 * re-create the client. A client already alive elsewhere (another tree,
 * the SPA) makes creation throw `already_initialized`; the hook surfaces
 * `null` instead of fighting that owner.
 */

import { useEffect, useRef, useState } from 'react'
// The package specifier is deliberate: the react package must share ONE
// client instance with @gritos/core (the engine's one-client-per-page
// guardrail), so the build externalizes '@gritos/core' and the package
// declares it as a runtime dependency — the react bundle never carries a
// second copy of the client. The root tsconfig paths-map the specifier to
// the source entry so fresh checkouts typecheck without a built core dist.
import { createGritosClient } from '@gritos/core'
import type { ClientConfig, GritosClient } from '@gritos/core'

/**
 * Owns one `GritosClient` for the component tree: `null` on the first
 * render and after unmount, the live client once the mount effect ran.
 */
export function useGritosClient(config?: ClientConfig): GritosClient | null {
  // One config read per mount (see the docblock): the ref freezes whatever
  // the first render passed.
  const configRef = useRef<ClientConfig | undefined>(config)
  const [client, setClient] = useState<GritosClient | null>(null)

  useEffect(() => {
    let created: GritosClient | null = null
    try {
      created = createGritosClient(configRef.current ?? {})
    } catch {
      // The one-client-per-page guardrail threw (`already_initialized`):
      // surface null rather than fighting the other owner.
      return undefined
    }
    setClient(created)
    return () => {
      created.destroy()
      setClient(null)
    }
  }, [])

  return client
}
