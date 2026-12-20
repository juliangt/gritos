/**
 * Issue #437 — the lazy feature-engine seam.
 *
 * The four FEATURE engines of the wire protocol — the shared board
 * (`board.ts`, §12.7), the peer calls (`call.ts`, §12.8), the file transfer
 * (`fileTransfer.ts`, §12.4) and the DM transport (`dmTransport.ts`, §12.2)
 * — are no longer static imports of `roomManager`/`signalChannel`. They
 * load as async chunks at the FIRST swarm join, BEFORE any wire traffic can
 * exist (both `roomManager.doJoinRoom` and `signalChannel.joinSignalSwarm`
 * await `loadFeatureEngines()` before the Trystero room is created), so:
 *
 * - the base `@gritos/core` bundle carries NONE of the feature-engine code
 *   (the #435 inherited debt — the engines rode every base bundle through
 *   roomManager's module-load wiring — is resolved at the package level);
 * - the SPA keeps loading everything (as chunks fetched on the first join),
 *   with UNCHANGED wire semantics: every receive handler stays synchronous,
 *   because by the time any handler can fire the engines are guaranteed
 *   resident — the await happens strictly before `trysteroJoinRoom`.
 *
 * The load contract, precisely:
 *
 * 1. `loadFeatureEngines()` is awaited at the top of every swarm-join flow
 *    (room joins AND the auxiliary signal swarm) — the only flows that can
 *    produce peer traffic. An SDK host that never joins and never enables
 *    the signal channel never pays for the engines.
 * 2. Code paths that can only run with a live swarm (receive handlers,
 *    send paths guarded by a connection/swarm lookup) read the engines
 *    through `requireFeatureEngines()` — never null in those paths, and a
 *    throw there is a programming error, not a silent skip.
 * 3. Teardown/sweep paths that must run even when the engines never loaded
 *    (client destroy, panic, mute, identity regeneration) read through
 *    `peekFeatureEngines()` and degrade to a no-op when null — no engines
 *    loaded means no transfer/call/board op ever existed, so the sweep is
 *    trivially complete.
 * 4. Engine-touching MODULE-LOAD wiring (the stats folds into the file
 *    transfer listeners, roomManager's `installStatsFileTransferWiring`)
 *    subscribes through `onFeatureEnginesLoaded()`: synchronously when the
 *    engines are resident, queued until first load otherwise. The wiring's
 *    call-count semantics are preserved (each install = one subscription
 *    batch, exactly as before).
 */

/** The lazily loaded feature-engine modules, keyed by feature. */
export interface FeatureEngines {
  board: typeof import('./board')
  call: typeof import('./call')
  files: typeof import('./fileTransfer')
  dm: typeof import('./dmTransport')
}

/** The resident engines, or null until the first swarm join loads them. */
let engines: FeatureEngines | null = null

/** The shared load promise (idempotent — one chunk fetch for all callers). */
let enginesPromise: Promise<FeatureEngines> | null = null

/** Wiring installs queued until the first load (see onFeatureEnginesLoaded). */
const pendingWiring: Array<(engines: FeatureEngines) => void> = []

/**
 * Loads the four feature engines (once; later calls return the same
 * promise). Every swarm-join flow awaits this BEFORE creating the Trystero
 * room, which is what keeps every receive handler synchronous.
 */
export function loadFeatureEngines(): Promise<FeatureEngines> {
  enginesPromise ??= Promise.all([
    import('./board'),
    import('./call'),
    import('./fileTransfer'),
    import('./dmTransport'),
  ]).then(([board, call, files, dm]) => {
    engines = { board, call, files, dm }
    for (const wire of pendingWiring.splice(0)) wire(engines)
    return engines
  })
  return enginesPromise
}

/** The resident engines, or null when they never loaded (teardown paths). */
export function peekFeatureEngines(): FeatureEngines | null {
  return engines
}

/**
 * The resident engines for live-swarm code paths (receive handlers, send
 * paths past their connection guard). Never null there — those paths can
 * only run after a swarm join, and every join preloads the engines. A throw
 * is a programming error (a call chain that escaped the load contract).
 */
export function requireFeatureEngines(): FeatureEngines {
  if (engines === null) {
    throw new Error(
      'gritos feature engines accessed before load: every swarm join awaits loadFeatureEngines() first; this path must be guarded by a live connection/swarm check',
    )
  }
  return engines
}

/**
 * Runs a module-load wiring install that touches the engines: immediately
 * when they are resident, queued until the first load otherwise. The
 * install happens exactly once per call — the wiring's call-count semantics
 * are the caller's to preserve (the stats wiring deliberately installs
 * twice today, module load + host re-bind, and stays that way).
 */
export function onFeatureEnginesLoaded(wire: (engines: FeatureEngines) => void): void {
  if (engines !== null) wire(engines)
  else pendingWiring.push(wire)
}
