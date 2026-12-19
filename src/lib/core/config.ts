/**
 * Issue #432 — the runtime configuration and dependency-injection layer of
 * the embeddable P2P core. Before this module the engine's operating
 * parameters reached it sideways: the Trystero appId came from the build
 * environment (a compile-time bake the SDK consumer cannot set without
 * rebuilding), and relays, ICE servers, the room cap and the nickname came
 * from the host's persisted settings record through the
 * `CoreStateAdapter`. Both paths remain available, but the engine now has
 * a FIRST-CLASS runtime injection point:
 *
 * - `GritosConfig` — the typed configuration accepted at engine
 *   initialization (and re-statable at any time through
 *   `configureGritosCore`). Every field is optional; omission means "the
 *   engine falls back to its documented default" per field (see the field
 *   docs below and `ResolvedGritosConfig`).
 * - `configureGritosCore(config)` — resolves and validates one full
 *   configuration statement and installs it in this module's neutral
 *   registry (the same pattern as `setCoreEventSink` /
 *   `setCoreStateAdapter` / `setDirectModeTransportHandler`). Each call
 *   REPLACES the previous configuration wholesale — omitted fields reset to
 *   their defaults; per-field runtime updates go through `setCoreRelays`.
 * - `runtimeGritosConfig()` — the engine's read side: the currently
 *   installed snapshot, always defined (defaults while unconfigured).
 *
 * Validation is fail-fast and STRUCTURED: every rejection throws a
 * `CoreError` (contract.ts) whose `code` is stable API — `missing_app_id`
 * for a blank explicit appId, `invalid_relay` (with the `RelayEntryReason`
 * from `src/lib/validateSettings.ts`) for a bad relay entry,
 * `invalid_nickname` for a bad nickname, and `invalid_config` for a
 * wrong-typed or out-of-contract field (`iceServers`, `maxActiveRooms`,
 * `autoReconnect`, `persistence`). Nothing here ever silently falls back
 * where a fallback could merge swarms or hide an integrator's bug.
 *
 * The SPA keeps its behavior byte-identical: `src/bootstrap` configures the
 * appId from the build environment (the ONLY build-environment read for
 * engine configuration, in the bootstrap layer) and omits every other
 * field, so the engine keeps reading relays/ICE/room-cap from the host's
 * settings adapter and the nickname from the session identity — exactly as
 * before this module existed.
 *
 * Scope note: the full `createGritosClient()` public API is issue #434 —
 * this module deliberately stops at the engine-level seams it will wrap.
 * The `persistence` field's behavior lives in `src/lib/core/storage` (issue
 * #433: the zero-trace ephemeral mode and the built-in adapters).
 *
 * This module is pure: no engine imports (the validation helpers it uses
 * are pure `src/lib` modules), no DOM, no React, no Zustand, no i18n.
 */

import { CoreError } from './contract'
import {
  MAX_ACTIVE_ROOMS,
  MIN_ACTIVE_ROOMS,
  validateIceServerEntry,
  validateRelayEntry,
} from '../validateSettings'
import { isValidNickname } from '../nickname'

// ---------------------------------------------------------------------------
// The configuration contract
// ---------------------------------------------------------------------------

/**
 * The storage seam the `persistence: StorageAdapter` option promises
 * (issue #432 — the CONTRACT; issue #433 gave it behavior — see
 * `src/lib/core/storage`). The shape mirrors the subset of the DOM `Storage`
 * interface the engine's persistence actually uses, so `'localStorage'` is
 * the built-in adapter and a host can bring its own (session-only memory,
 * IndexedDB-backed, a host framework's storage — anything speaking these
 * three methods).
 */
export interface StorageAdapter {
  /** Returns the value stored under `key`, or null when absent. */
  getItem(key: string): string | null
  /** Stores `value` under `key`, replacing any previous one. */
  setItem(key: string, value: string): void
  /** Removes `key` (a no-op when absent). */
  removeItem(key: string): void
  /**
   * Issue #433 — optional best-effort wipe of the records the engine may
   * have written (the panic teardown's lever). Omitting it is valid: the
   * engine then simply cannot wipe a host adapter's contents. The built-in
   * adapters scope it honestly — memory drops its whole map, DOM storage
   * only the engine's `gritos:*` namespace keys.
   */
  clear?(): void
}

/**
 * Issue #433 — selects where the engine's OWN persistence lives (identity
 * records, TOFU pins, recent rooms — see `src/lib/core/storage`, the
 * behavior side of this contract):
 *
 * - `'none'` (the DEFAULT) — the zero-trace ephemeral mode: every
 *   engine-owned record stays in JS memory (`memoryStorageAdapter`), zero
 *   `localStorage`/`sessionStorage`/IndexedDB writes for the whole engine
 *   lifetime, the identity keypair never leaves memory, and the
 *   IndexedDB-backed key vault is bypassed entirely. Reload/destroy/panic
 *   discard everything.
 * - `'localStorage'` — the SPA's documented behavior (§8.2): the same
 *   records through the DOM `localStorage` adapter, the key vault included.
 *   The SPA bootstrap pins this mode explicitly (see `bindGritosCore`) —
 *   the SDK default above must not silently change what the installed app
 *   persists.
 * - a `StorageAdapter` — the host's own storage for the engine's records.
 *
 * The mode is read per operation; flipping it re-configures where the NEXT
 * write lands (no migration between modes — see `src/lib/core/storage`).
 */
export type GritosPersistence = 'none' | 'localStorage' | StorageAdapter

/**
 * The runtime configuration accepted at engine initialization (issue #432).
 * Every field is optional; the resolution semantics per field:
 *
 * - `appId` — the Trystero peer-discovery namespace (§9.4). Runtime value,
 *   NOT a build-time bake: two engines configured with different appIds
 *   swarm in strictly disjoint namespaces and can never discover each
 *   other. An explicitly blank value fails configuration immediately
 *   (`missing_app_id`); an OMITTED value is accepted at configuration time
 *   (the SPA bootstrap configures the build-environment value, which may be
 *   absent) but the engine fails every join with `missing_app_id` until an
 *   appId exists — never a silent fallback (a quiet default would fork the
 *   swarm with no visible signal, the exact #90 failure mode).
 * - `relays` — the Nostr relay `wss://` URLs the signaling transport uses.
 *   Validated entry-by-entry through `validateRelayEntry` (the settings
 *   module's rules: malformed / not-allowed / legacy-tracker / duplicate /
 *   full, in that fixed order, MAX_RELAYS cap included); the first invalid
 *   entry fails the whole configuration with `invalid_relay`. When omitted
 *   the engine falls back to the host settings adapter's relay list, and
 *   when THAT is empty to `DEFAULT_RELAY_URLS` (the bundled catalog —
 *   Trystero nostr's `defaultRelayUrls`), the same fallback chain the SPA
 *   has always had.
 * - `iceServers` — optional STUN/TURN configuration. Each entry is
 *   rebuilt through the settings module's ICE rules (`validateIceServerEntry`);
 *   a junk entry fails with `invalid_config`. When omitted the engine falls
 *   back to the host settings adapter's list.
 * - `nickname` — the nickname a FRESHLY CREATED session identity uses (a
 *   string, or a host resolver evaluated lazily at creation — e.g. a
 *   per-session random nick). Validated through the existing RF-01 rules
 *   (`isValidNickname`): a string form fails configuration immediately with
 *   `invalid_nickname`; a resolver that resolves to an invalid nickname
 *   fails at resolution with the same code, and one that resolves to blank
 *   falls through to the engine's ephemeral generator (a blank result reads
 *   as "no nickname supplied"). An identity RESTORED from persistence keeps
 *   its stored nickname — use the engine's `setNickname` to change it.
 * - `maxActiveRooms` — the simultaneous active-room cap (RF-02), bounded to
 *   MIN..MAX_ACTIVE_ROOMS (1..6) by clamping, defaulting to the SPA's own
 *   default of 4. When omitted the engine falls back to the host settings
 *   adapter's value (whose documented default IS 4).
 * - `autoReconnect` — whether the engine's net watcher (issue #301) runs
 *   its micro-outage recovery decisions (latch/clear/re-judge) on
 *   `online`/`offline`/`visibility` transitions. Default: true. When false
 *   the watcher still records the transition for diagnostics (stats, call
 *   degradation) but executes no recovery.
 * - `persistence` — selects where the engine's own persistence lives (see
 *   `GritosPersistence` and `src/lib/core/storage`): `'none'` (the default,
 *   issue #433's zero-trace ephemeral mode — zero browser storage writes),
 *   `'localStorage'` (the SPA's documented §8.2 behavior, pinned by the SPA
 *   bootstrap), or a host-supplied `StorageAdapter`.
 */
export interface GritosConfig {
  readonly appId?: string
  readonly relays?: string[]
  readonly iceServers?: RTCIceServer[]
  readonly nickname?: string | (() => string)
  readonly maxActiveRooms?: number
  readonly autoReconnect?: boolean
  readonly persistence?: GritosPersistence
}

/**
 * The resolved, validated configuration the registry holds and the engine
 * reads. `null` means "not configured" for the fields whose fallback chain
 * continues through the host state adapter (relays, iceServers,
 * maxActiveRooms — the SPA's settings-driven path) or through identity
 * creation (nickname); `appId` null means "no appId configured — joins fail
 * with `missing_app_id`". `autoReconnect` and `persistence` always hold
 * their concrete defaults.
 */
export interface ResolvedGritosConfig {
  readonly appId: string | null
  readonly relays: readonly string[] | null
  readonly iceServers: readonly RTCIceServer[] | null
  readonly nickname: (() => string) | null
  readonly maxActiveRooms: number | null
  readonly autoReconnect: boolean
  readonly persistence: GritosPersistence
}

/** RF-02 default — the SPA's own `DEFAULT_SETTINGS.maxActiveRooms` value. */
export const DEFAULT_MAX_ACTIVE_ROOMS = 4

/** The net watcher's recovery decisions run by default (issue #301). */
export const DEFAULT_AUTO_RECONNECT = true

/**
 * Issue #433 — the engine's default persistence target: the zero-trace
 * ephemeral mode. An SDK embed that does not configure `persistence` writes
 * NOTHING to `localStorage`, `sessionStorage` or IndexedDB — the
 * differentiator the SDK exists for. Persisting hosts (the SPA bootstrap,
 * explicit embedders) opt in by pinning `'localStorage'` (or their own
 * adapter) in their `configureGritosCore` statement.
 */
export const DEFAULT_PERSISTENCE: GritosPersistence = 'none'

/** The registry's pristine value: every host-fallback field unset. */
export const DEFAULT_GRITOS_CONFIG: ResolvedGritosConfig = {
  appId: null,
  relays: null,
  iceServers: null,
  nickname: null,
  maxActiveRooms: null,
  autoReconnect: DEFAULT_AUTO_RECONNECT,
  persistence: DEFAULT_PERSISTENCE,
}

// ---------------------------------------------------------------------------
// Structured validation — every rejection is a CoreError with a stable code
// ---------------------------------------------------------------------------

/**
 * Validates one full configuration statement (see `GritosConfig` for the
 * per-field semantics). Throws a `CoreError` with the structured code for
 * the FIRST problem found; returns the resolved snapshot otherwise.
 */
export function resolveGritosConfig(config: GritosConfig): ResolvedGritosConfig {
  return {
    appId: resolveConfiguredAppId(config.appId),
    relays: config.relays === undefined ? null : resolveConfiguredRelays(config.relays),
    iceServers:
      config.iceServers === undefined ? null : resolveConfiguredIceServers(config.iceServers),
    nickname: config.nickname === undefined ? null : resolveConfiguredNickname(config.nickname),
    maxActiveRooms:
      config.maxActiveRooms === undefined ? null : resolveConfiguredMaxActiveRooms(config.maxActiveRooms),
    autoReconnect: resolveConfiguredAutoReconnect(config.autoReconnect),
    persistence: resolveConfiguredPersistence(config.persistence),
  }
}

/**
 * The appId pass: trimmed; a blank EXPLICIT value is the integrator's
 * broken configuration and fails immediately (`missing_app_id` — the same
 * code the join-time `MissingAppIdError` carries). `undefined` (omitted)
 * resolves to null: joins fail fast later, per #90's resolve-at-join rule.
 */
function resolveConfiguredAppId(appId: string | undefined): string | null {
  if (appId === undefined) return null
  const trimmed = appId.trim()
  if (trimmed === '') {
    throw new CoreError('missing_app_id')
  }
  return trimmed
}

/**
 * The relays pass: every entry through `validateRelayEntry` against the
 * list accumulated so far — the settings module's single-entry gate gives
 * the structured `RelayEntryReason` verbatim (malformed / not-allowed /
 * legacy-tracker / duplicate / full, MAX_RELAYS included), wrapped in the
 * contract's `invalid_relay` code. The accepted value is the TRIMMED user
 * spelling, never a canonicalized respelling (the gate's own rule).
 */
export function resolveConfiguredRelays(entries: readonly string[]): string[] {
  if (!Array.isArray(entries)) {
    throw new CoreError('invalid_config', { field: 'relays' })
  }
  const accepted: string[] = []
  for (const entry of entries) {
    const result = validateRelayEntry(entry, accepted)
    if (!result.ok) {
      throw new CoreError('invalid_relay', { entry: String(entry), reason: result.reason })
    }
    accepted.push(result.url)
  }
  return accepted
}

/**
 * The ICE pass: every entry rebuilt through the settings module's ICE rules
 * (`validateIceServerEntry` — stun/turn(s) urls, optional string
 * username/credential, everything else dropped); junk entries fail with
 * `invalid_config` instead of the silent drop rehydration performs (a
 * runtime configuration is a developer contract, not possibly-corrupt
 * storage).
 */
export function resolveConfiguredIceServers(entries: readonly unknown[]): RTCIceServer[] {
  if (!Array.isArray(entries)) {
    throw new CoreError('invalid_config', { field: 'iceServers' })
  }
  const servers: RTCIceServer[] = []
  entries.forEach((entry, index) => {
    const server = validateIceServerEntry(entry)
    if (server === null) {
      throw new CoreError('invalid_config', { field: 'iceServers', index })
    }
    servers.push(server)
  })
  return servers
}

/**
 * The nickname pass: the string form is validated and wrapped immediately;
 * a resolver function is validated lazily, at each resolution (the
 * `CoreError` with `invalid_nickname` then propagates out of identity
 * creation). A blank resolution (only possible from the function form)
 * returns '' — the engine's documented "not supplied" signal that falls
 * through to its ephemeral generator.
 */
export function resolveConfiguredNickname(nickname: string | (() => string)): () => string {
  /** Shared pass: trim, blank → '' ("not supplied"), invalid → structured. */
  const validate = (value: string): string => {
    const trimmed = value.trim()
    if (trimmed === '') return ''
    if (!isValidNickname(trimmed)) {
      throw new CoreError('invalid_nickname', { nickname: trimmed })
    }
    return trimmed
  }
  const resolver =
    typeof nickname === 'function'
      ? nickname
      : (): string => nickname
  if (typeof nickname === 'string') {
    // The literal form is a configuration-time fact: fail the configuration
    // eagerly (a lazy throw at identity creation would hide a broken config
    // behind every join instead of pointing at the configure call).
    validate(nickname)
  }
  return () => validate(resolver())
}

/**
 * The room-cap pass: bounded by CLAMPING to MIN..MAX_ACTIVE_ROOMS (1..6),
 * the same bound `normalizeMaxActiveRooms` applies to the persisted
 * setting; the documented default (4) comes from the host settings adapter
 * when this field is omitted. A non-finite or non-number value is a
 * developer contract breach → `invalid_config`.
 */
function resolveConfiguredMaxActiveRooms(maxActiveRooms: number): number {
  if (typeof maxActiveRooms !== 'number' || !Number.isFinite(maxActiveRooms)) {
    throw new CoreError('invalid_config', { field: 'maxActiveRooms' })
  }
  return Math.min(MAX_ACTIVE_ROOMS, Math.max(MIN_ACTIVE_ROOMS, Math.trunc(maxActiveRooms)))
}

/** The net-watch pass: a strict boolean, defaulting to true. */
function resolveConfiguredAutoReconnect(autoReconnect: boolean | undefined): boolean {
  if (autoReconnect === undefined) return DEFAULT_AUTO_RECONNECT
  if (typeof autoReconnect !== 'boolean') {
    throw new CoreError('invalid_config', { field: 'autoReconnect' })
  }
  return autoReconnect
}

/** The persistence pass: the union members or a structural adapter check. */
function resolveConfiguredPersistence(persistence: GritosPersistence | undefined): GritosPersistence {
  if (persistence === undefined) return DEFAULT_PERSISTENCE
  if (persistence === 'none' || persistence === 'localStorage') return persistence
  if (isStorageAdapter(persistence)) return persistence
  throw new CoreError('invalid_config', { field: 'persistence' })
}

/** Structural `StorageAdapter` check: the three methods, all functions. */
function isStorageAdapter(value: unknown): value is StorageAdapter {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as StorageAdapter).getItem === 'function' &&
    typeof (value as StorageAdapter).setItem === 'function' &&
    typeof (value as StorageAdapter).removeItem === 'function'
  )
}

// ---------------------------------------------------------------------------
// The registry — neutral module state, the same pattern as the binding pair
// ---------------------------------------------------------------------------

let current: ResolvedGritosConfig = DEFAULT_GRITOS_CONFIG

/**
 * Resolves and installs one FULL runtime configuration statement (issue
 * #432). Throws the structured `CoreError` for the first invalid field and
 * installs NOTHING in that case (the previous configuration survives a
 * failed reconfiguration). Each successful call REPLACES the whole
 * configuration — omitted fields reset to their defaults; use
 * `setCoreRelays` for the one per-field runtime update the issue scopes.
 * Idempotent under repeated identical calls (the SPA re-binds freely).
 */
export function configureGritosCore(config: GritosConfig): ResolvedGritosConfig {
  current = resolveGritosConfig(config)
  return current
}

/** The engine's read side: the currently installed snapshot (never null). */
export function runtimeGritosConfig(): ResolvedGritosConfig {
  return current
}

/**
 * The per-field runtime update for the mutable relay list (`setRelays` in
 * the issue's terms): validates the whole list through the same
 * `validateRelayEntry` gate and installs it, leaving every other field of
 * the standing configuration untouched. Throws `invalid_relay` on the
 * first bad entry — the standing configuration survives a rejected update.
 * The new list takes effect on the engine's NEXT swarm join (the config is
 * read per join, mirroring how the SPA's settings-driven relays behave).
 */
export function setCoreRelays(relays: readonly string[]): ResolvedGritosConfig {
  const next = resolveConfiguredRelays(relays)
  current = { ...current, relays: next }
  return current
}

/**
 * Restores the pristine unconfigured registry (the DEFAULT_GRITOS_CONFIG
 * snapshot). The host bootstrap re-configures on every bind; tests and the
 * full teardown path use this to leave no configuration behind.
 */
export function resetGritosConfig(): void {
  current = DEFAULT_GRITOS_CONFIG
}

/**
 * Issue #434 — re-installs a previously captured resolved snapshot verbatim
 * (no re-validation: the snapshot was validated when it was resolved). The
 * SDK client's teardown uses this to hand the registry back to whatever
 * configuration was standing before `createGritosClient` — the SPA's pinned
 * persistence mode must survive a client's create/destroy cycle unchanged
 * (a silent mode flip would change what the installed app persists).
 */
export function restoreGritosConfig(snapshot: ResolvedGritosConfig): void {
  current = snapshot
}
