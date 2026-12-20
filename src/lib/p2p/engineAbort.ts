/**
 * Issue #437 — the engine abort registry.
 *
 * The base client's teardown flows (`client.destroy()`, the panic wipe's
 * synchronous phase in `panicCore.abortGritosCoreEngine`) abort two pieces
 * of feature-engine state: the manual-DM transports (`manualDmManager`'s
 * `abortAllManualDms`) and the in-flight file transfers (`fileTransfer`'s
 * `abortAllFileTransfers`). Both engines are lazy since #437 (they load at
 * the first swarm join), so the teardown flows can no longer import them
 * statically — that would put the engines straight back onto the base
 * bundle.
 *
 * The registry inverts the dependency: each engine registers its abort
 * hook under a fixed name AT ITS OWN MODULE LOAD (the same self-wiring
 * discipline manualDmManager already uses for the identity-regeneration
 * seam), and the teardown flows call the hook BY NAME through this tiny,
 * dependency-free module. When an engine never loaded, its hook is absent
 * and the call is a no-op — nothing to abort, because no transfer or
 * manual DM could have existed without the module.
 *
 * Sync discipline: the panic wipe's synchronous phase MUST stay synchronous
 * (the SPA runs it as the sync prefix of the wipe), so hooks are sync
 * `() => void` — exactly the signatures of the two functions involved. The
 * registry itself is never cleared: it is engine wiring, not disposable
 * listener state (destroying the client does not unsee the module).
 */

/** The engine abort hooks, keyed by the fixed names the teardowns call. */
const abortHooks = new Map<string, () => void>()

/** The names the teardown flows call (pinned so a typo fails the typecheck). */
export type EngineAbortName = 'manualDms' | 'fileTransfers'

/**
 * Registers an engine's abort hook under a fixed name (called at the
 * engine's module load). Re-registration under the same name replaces the
 * hook — module reloads in tests stay harmless.
 */
export function registerEngineAbort(name: EngineAbortName, hook: () => void): void {
  abortHooks.set(name, hook)
}

/**
 * Runs the named abort hook, or nothing when its engine never loaded (a
 * lazy engine that never loaded has nothing to abort).
 */
export function runEngineAbort(name: EngineAbortName): void {
  abortHooks.get(name)?.()
}
