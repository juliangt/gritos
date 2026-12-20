/**
 * Issue #433 — the engine's storage adapters and the persistence facade.
 * The `StorageAdapter` interface (the #432 type contract in config.ts)
 * becomes BEHAVIOR here: every engine-owned persistence record (the
 * `gritos:identity` session identity, the `gritos:tofu` pins, the
 * `gritos:rooms` recents) routes through `engineStorage()`, which resolves
 * the standing runtime configuration's `persistence` field:
 *
 * - `'none'` — the zero-trace ephemeral mode: a Map-backed adapter holding
 *   records strictly in JS memory. ZERO browser API writes — no
 *   `localStorage`, no `sessionStorage`, no IndexedDB — for the whole
 *   engine lifetime. This is the SDK's DEFAULT (see DEFAULT_PERSISTENCE).
 * - `'localStorage'` — today's SPA behavior: the DOM `localStorage` behind
 *   the same three-method seam (the SPA bootstrap pins this mode; see
 *   `bindGritosCore`).
 * - a host `StorageAdapter` — brought by the embedder verbatim (a
 *   session-only memory adapter, an IndexedDB-backed one, a framework's
 *   store — anything speaking the interface).
 *
 * The mode is consulted PER OPERATION: a re-configuration that flips
 * `persistence` changes where the next write lands and where the next read
 * looks, with no migration between modes (an ephemeral session's records
 * are deliberately unrecoverable — there is nothing to migrate; switching
 * into `'none'` simply orphans whatever a persisted mode wrote).
 *
 * Zero-trace honesty note (the full guide is issue #440): "zero browser
 * API writes" covers the engine's OWN persistence surface only. What stays
 * outside JS control — browser RAM/GC retention of in-memory keys, the
 * local IP exposure to WebRTC peers and Nostr relays, the transport's
 * metadata — is documented in docs/zero-trace.md and the upstream
 * transport caveat alongside it.
 *
 * This module keeps the core's purity discipline: it imports the config
 * registry only (runtimeGritosConfig), never the engine modules, the
 * stores, React or i18n. The DOM guard lives HERE (once) so the consumers
 * (identity.ts, tofu.ts, recentRooms.ts) drop their scattered
 * `typeof localStorage === 'undefined'` checks.
 */

import { runtimeGritosConfig, type StorageAdapter } from './config'

/**
 * A fresh Map-backed `StorageAdapter`: the built-in ephemeral storage a
 * host can pass explicitly as `persistence` (or reuse for its own
 * session-scoped records). Each call returns an INDEPENDENT instance; the
 * engine's own `'none'` mode uses the module-private singleton below (so
 * `clearEngineEphemeralStorage` can wipe exactly what the engine wrote).
 * `clear()` empties the whole map — for an adapter used as engine storage
 * that is exactly the engine's records.
 */
export function memoryStorageAdapter(): Required<StorageAdapter> {
  const records = new Map<string, string>()
  return {
    getItem(key: string): string | null {
      return records.has(key) ? (records.get(key) as string) : null
    },
    setItem(key: string, value: string): void {
      records.set(key, value)
    },
    removeItem(key: string): void {
      records.delete(key)
    },
    clear(): void {
      records.clear()
    },
  }
}

/**
 * The DOM `localStorage` behind the `StorageAdapter` seam — the built-in
 * adapter for `'localStorage'` mode (the SPA's pinned mode). Every method
 * is null-safe: outside a browser (Node tests, SSR) reads return null and
 * writes are no-ops, the exact tolerance the engine's persistence modules
 * used to implement inline. `clear()` removes ONLY the engine's `gritos:*`
 * namespace keys — a DOM `Storage.clear()` would wipe every other origin
 * key in the partition, which no panic path may ever do.
 */
export function localStorageAdapter(): Required<StorageAdapter> {
  const available = (): boolean => typeof localStorage !== 'undefined'
  return {
    getItem(key: string): string | null {
      if (!available()) return null
      return localStorage.getItem(key)
    },
    setItem(key: string, value: string): void {
      if (!available()) return
      localStorage.setItem(key, value)
    },
    removeItem(key: string): void {
      if (!available()) return
      localStorage.removeItem(key)
    },
    clear(): void {
      if (!available()) return
      // Namespace-scoped by contract (see docblock): only `gritos:*` keys.
      for (let index = localStorage.length - 1; index >= 0; index -= 1) {
        const key = localStorage.key(index)
        if (key !== null && key.startsWith('gritos:')) localStorage.removeItem(key)
      }
    },
  }
}

/**
 * The engine's `'none'` singleton: one Map for the whole engine lifetime.
 * Records land here (session identity writes never do — identity.ts
 * early-returns in this mode — but the per-session TOFU pins and recent
 * rooms do), and `clearEngineEphemeralStorage()` (destroy/panic) drops
 * them. Nothing here ever reaches a browser storage API.
 */
const engineEphemeralRecords = new Map<string, string>()

const engineEphemeralAdapter: StorageAdapter = {
  getItem(key: string): string | null {
    return engineEphemeralRecords.has(key) ? (engineEphemeralRecords.get(key) as string) : null
  },
  setItem(key: string, value: string): void {
    engineEphemeralRecords.set(key, value)
  },
  removeItem(key: string): void {
    engineEphemeralRecords.delete(key)
  },
  clear(): void {
    engineEphemeralRecords.clear()
  },
}

/**
 * True while the standing configuration selects the zero-trace ephemeral
 * mode. Consumers use this to skip whole persistence subsystems the mode
 * forbids — the IndexedDB key vault (`keyVault.ts`) and the transport
 * identity wipes — not merely to redirect writes.
 */
export function isEphemeralPersistence(): boolean {
  return runtimeGritosConfig().persistence === 'none'
}

/**
 * The engine's read/write surface for its own persistence records: the
 * `StorageAdapter` the standing `persistence` configuration resolves to.
 * Consulted per call (see the module docblock's mode-change semantics).
 */
export function engineStorage(): StorageAdapter {
  const persistence = runtimeGritosConfig().persistence
  if (persistence === 'none') return engineEphemeralAdapter
  if (persistence === 'localStorage') return localStorageAdapter()
  return persistence
}

/**
 * Drops the engine's `'none'`-mode records (the destroy/panic half of the
 * zero-trace promise: peer metadata, pins and recents held in memory die
 * with the session). A no-op unless the standing mode IS `'none'` — a host
 * adapter's contents are the host's to clear (its `clear?()` is the panic
 * path's lever, `wipeEngineRecords` in panicCore).
 */
export function clearEngineEphemeralStorage(): void {
  if (isEphemeralPersistence()) engineEphemeralRecords.clear()
}

/** Test-support: empties the engine's ephemeral map and forgets nothing else. */
export function resetEngineStorageForTests(): void {
  engineEphemeralRecords.clear()
}
