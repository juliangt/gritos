/**
 * Issue #433 — the ENGINE-level panic teardown (`panicGritosCore`): the
 * host-facing full wipe the public `client.panic()` (issue #434) will wrap,
 * and the shared engine half the SPA's `panicWipe` (RF-08, src/lib/panic.ts)
 * delegates to. One call:
 *
 * 1. disconnects every swarm — room meshes (`abortAllRooms`, with the
 *    per-room call/board/stats sweeps), the signal swarm
 *    (`abortSignalChannel`), every trackerless manual channel
 *    (`abortAllManualDms`);
 * 2. revokes every active object URL (`abortAllFileTransfers` — §12.4) and
 *    runs the destroy-grade residue sweep (`destroy` — every engine
 *    registry, timer, cache and key: DM key caches, the session identity
 *    keypair, the session-ephemeral keypair, stats, boards, the net-watch
 *    listeners). The client is left INERT: a destroyed engine stays
 *    destroyed until its host re-binds and restarts it;
 * 3. wipes the engine-owned persistence records (identity, TOFU pins,
 *    recent rooms) through the RESOLVED persistence adapter, and — in
 *    ephemeral `'none'` mode — that is the whole story: nothing was ever
 *    written to `localStorage`/`sessionStorage`/IndexedDB, so there is
 *    nothing else to clean and the function deliberately performs ZERO
 *    IndexedDB operations (a wipe that opened a database would itself be a
 *    storage trace);
 * 4. in persisted modes only, clears the two IndexedDB halves a persisted
 *    session may have created — the key vault wrapping the private
 *    identity JWK (issue #24) and the transport identity record
 *    (`clearTransportIdentity`, issue #154) — awaited under a hard deadline
 *    so a wedged IndexedDB cannot hang the wipe.
 *
 * Synchronous prefix: `abortGritosCoreEngine` (steps 1–3) is fully
 * synchronous — the SPA's `panicWipe` calls it FIRST (its documented
 * contract: everything before the IndexedDB deadline race stays
 * synchronous, so the UI's synchronous post-click assertions see a wiped
 * world), then its own store resets and namespace sweep, then
 * `panicGritosCore` for the awaited tail (the sync phase re-runs
 * idempotently, every call clears already-empty state). `panicGritosCore`
 * alone is the whole wipe for SDK hosts.
 *
 * What this function does NOT touch: host-owned state. Message feeds,
 * DM channels and the UI view live in the host's stores (the engine's
 * CoreEvents wrote them there); the host's panic half clears them — the
 * SPA does it in `panicWipe` (store resets + the `gritos:*` sweep), and an
 * SDK host does it in its own `client.panic()` wrapper (issue #434). The
 * engine's contract is: everything the ENGINE owns is gone, and nothing
 * the engine owns can be recovered from any storage.
 *
 * Module placement: it coordinates the engine's peers (room manager,
 * signal channel, manual DMs, file transfers), so it cannot live in
 * `src/lib/core` (the pure contract layer) — it is the same kind of
 * coordinating leaf as the SPA's `src/lib/panic.ts`, minus the SPA stores.
 */

// Issue #437 — the lazy feature engines register their abort hooks by name
// at their own module load (see ./engineAbort): the panic phase stays
// synchronous without statically pulling the engines onto the base bundle.
import { runEngineAbort } from './engineAbort'
import { abortSignalChannel } from './signalChannel'
import { abortAllRooms, clearTransportIdentity, destroy } from './roomManager'
import { engineStorage, isEphemeralPersistence } from '../core/storage'
import { IDENTITY_STORAGE_KEY } from '../crypto/identity'
import { wipeKeyVault } from '../crypto/keyVault'
import { ROOMS_STORAGE_KEY } from '../recentRooms'
import { TOFU_STORAGE_KEY } from '../tofu'

/**
 * Issue #154 — the hard deadline the persisted-mode IndexedDB clears get
 * before the wipe declares victory: completion is guaranteed IN PRACTICE
 * (both clears are single-record IDB transactions that settle in
 * milliseconds) but can never hang the panic. Mirrors the value the SPA's
 * panic wipe has always used.
 */
const DEFAULT_WIPE_DEADLINE_MS = 1500

/** The storage keys the ENGINE owns (the host's settings/ui keys excluded). */
const ENGINE_OWNED_STORAGE_KEYS: readonly string[] = [
  IDENTITY_STORAGE_KEY,
  ROOMS_STORAGE_KEY,
  TOFU_STORAGE_KEY,
]

export interface PanicGritosCoreOptions {
  /**
   * Hard deadline (ms) for the persisted-mode IndexedDB clears before the
   * wipe proceeds anyway. Defaults to 1500; tests pass a small value to
   * exercise the deadline path without waiting for the real budget.
   */
  wipeDeadlineMs?: number
}

/**
 * Best-effort wipe of the engine-owned persistence records through the
 * resolved adapter: a host `clear?()` when the adapter offers one (its
 * documented contract is exactly this — wipe what the engine may have
 * written), the explicit key list otherwise. In `'none'` mode this empties
 * the engine's memory adapter (destroy already did); in persisted modes it
 * removes the identity record, the pins and the recents from the actual
 * storage. Removals only — never a write, so a wipe can never
 * re-contaminate the storage it just cleaned.
 */
function wipeEngineOwnedRecords(): void {
  const storage = engineStorage()
  if (typeof storage.clear === 'function') {
    storage.clear()
    return
  }
  for (const key of ENGINE_OWNED_STORAGE_KEYS) {
    storage.removeItem(key)
  }
}

/**
 * The SYNCHRONOUS engine panic phase (steps 1–3 of the module docblock):
 * every swarm dies, every object URL is revoked, the destroy-grade residue
 * sweep runs (identity + ephemeral keys, DM key caches, stats, boards,
 * calls, listener registries, net watch — the client is left inert) and the
 * engine-owned persistence records are wiped through the resolved adapter.
 * Idempotent: every call clears already-empty state, so the SPA's
 * `panicWipe` can run it for its synchronous prefix and `panicGritosCore`
 * re-run it before the awaited IndexedDB tail.
 */
export function abortGritosCoreEngine(): void {
  // Every swarm dies: room meshes (with their calls, boards, stats and
  // per-room maps), the signal swarm, every trackerless manual channel.
  abortAllRooms()
  runEngineAbort('manualDms')
  abortSignalChannel()
  // §12.4 — every blob URL revoked, every transfer record dropped.
  runEngineAbort('fileTransfers')
  // The destroy-grade residue sweep: listener registries, DM key caches,
  // the session identity + session-ephemeral keypairs, stats/boards/calls,
  // the net-watch listeners. A destroyed engine stays inert until its host
  // re-binds.
  destroy()
  // The engine-owned persistence records, through the resolved adapter.
  wipeEngineOwnedRecords()
}

/**
 * The engine-level panic (see the module docblock for the exact contract).
 * Asynchronous only because the persisted-mode IndexedDB clears are awaited
 * under the deadline; the ephemeral mode resolves right after the
 * synchronous phase. Never rejects.
 */
export async function panicGritosCore(options: PanicGritosCoreOptions = {}): Promise<void> {
  abortGritosCoreEngine()
  // Ephemeral mode SKIPS the IndexedDB half entirely — zero `indexedDB.open`
  // calls in the zero-trace lifecycle, panic included (a wipe that opened a
  // database to clear a record that was never written would itself create
  // the database file: a storage trace).
  if (isEphemeralPersistence()) return
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null
  try {
    await Promise.race([
      Promise.all([wipeKeyVault(), clearTransportIdentity()]),
      new Promise<void>((resolve) => {
        deadlineTimer = setTimeout(resolve, options.wipeDeadlineMs ?? DEFAULT_WIPE_DEADLINE_MS)
      }),
    ])
  } finally {
    if (deadlineTimer !== null) clearTimeout(deadlineTimer)
  }
}
