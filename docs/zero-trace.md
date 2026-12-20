# Zero-trace ephemeral mode (issue #433)

The engine capability behind Gritos' core differentiator — **zero stored data** — and the honest boundary of that promise. This note is the seed content for the embedder-facing security guide (issue #440); it documents what `persistence: 'none'` covers, what it deliberately does not, and the verified behavior of the upstream transport. The SPA's own storage story (the five `gritos:*` keys, the key vault, the panic wipe) lives in [security.md](security.md) and [spec §8.2](spec.md).

## The capability

The SDK engine's DEFAULT persistence is `'none'` (the zero-trace ephemeral mode; `DEFAULT_PERSISTENCE` in `src/lib/core/config.ts`). Every engine-owned persistence record routes through one seam — `engineStorage()` in `src/lib/core/storage.ts`, which resolves the standing `GritosConfig.persistence` per operation:

| Mode | Where the engine's records live | Browser API writes |
| --- | --- | --- |
| `'none'` (default) | A JS `Map` (`memoryStorageAdapter`, the engine's module-private singleton) | **Zero** — no `localStorage`, no `sessionStorage`, no IndexedDB, ever |
| `'localStorage'` | The DOM `localStorage` behind the adapter seam (`localStorageAdapter()`; the SPA pins this mode in its bootstrap) | Today's documented §8.2 behavior, byte-identical |
| a host `StorageAdapter` | Whatever the embedder supplies (its own memory adapter, IndexedDB, a framework store) | Whatever the host's adapter does |

The engine-owned records are exactly three: the session identity record (`gritos:identity`), the TOFU pins (`gritos:tofu`), and the recent-room names (`gritos:rooms`). The SPA's settings/UI persistence (`gritos:settings`, `gritos:ui`) is the host's, not the engine's — an SDK host in `'none'` mode has no SPA stores at all.

### What `'none'` guarantees, stated precisely

- **No browser storage API is touched.** Automated tests spy on `Storage.prototype` (`setItem`/`getItem`/`removeItem` — both `localStorage` and `sessionStorage`) and on `indexedDB.open` and assert ZERO calls across a full lifecycle (init → join room → send/receive → DM → leave → destroy) — `tests/ephemeralPersistence.test.ts`.
- **The identity keypair never leaves JS memory.** In `'none'` mode `persistIdentity` no-ops BEFORE its serialization pass, so the IndexedDB key vault (`src/lib/crypto/keyVault.ts` — the AES-wrapping key database) is never opened; `loadIdentity` reads nothing. Every session identity is a fresh ECDH P-256 keypair held in the engine's module state, discarded on destroy/panic/reload. Nothing is recoverable from storage because nothing was ever written.
- **Per-session features still work.** TOFU pinning and recent rooms keep functioning WITHIN the session through the memory adapter — a reload, destroy or panic forgets them, which is the mode's point.
- **The transport identity is not persisted either.** Gritos passes `identity: 'none'` to every Trystero join (issue #154, `buildSwarmConfig` in `src/lib/p2p/roomManager.ts`); the verified upstream behavior is below.
- **Teardown is total, on the engine's side of the line.** `destroy()` drops every connection, cache, key and registry and (in `'none'` mode) empties the engine's memory adapter. The engine-level `panicGritosCore()` (`src/lib/p2p/panicCore.ts`) additionally aborts every swarm, revokes every active object URL (file transfers, §12.4), wipes the engine-owned records through the resolved adapter and — in ephemeral mode — performs zero IndexedDB operations while doing it (see the caveat below). The public `client.panic()`/`client.destroy()` wrappers are issue #434.

### What stays OUTSIDE JS control — the honest boundary

Zero-trace is a claim about **browser storage APIs**, not about the machine or the network:

- **RAM is not a wipe surface.** The in-memory keys, message feeds and peer metadata live in the JS heap; JavaScript cannot zero them deterministically. Garbage-collected objects can linger in the heap until a GC runs, and released memory can persist in OS swap, hibernation files or crash dumps. Strings are immutable, so "zeroing" a key means dropping the reference, not scrubbing bytes. Closing the tab frees the heap to the OS, but "freed" is not "overwritten".
- **Peers and relays see metadata, by design.** WebRTC exposes your IP address to every room peer (inherent to direct P2P; disclosed in the onboarding and the Privacy tab). The Nostr relays see your connection and the signed transport handshake; room members see presence, nicknames, join/leave, typing and call negotiation. The identity **public** key travels to every peer — "the keypair never leaves the browser" is true of the private material only (see [security.md](security.md), transport identity section).
- **A compromised context defeats everything.** Malicious extensions with host permissions, malware on the device, or an attacker reading the process memory can reach live keys regardless of the persistence mode. The mode defends against *storage inspection* — a shared, seized or forensically examined device — not against a compromised runtime.
- **The host's own state is the host's.** Message feeds, DM channels and UI view state live in the host application (the engine writes them through CoreEvents). `panicGritosCore()` deliberately does not touch them; the SPA's panic clears its stores, and an SDK host's panic wrapper (issue #434) clears its own. An embedder that persists host state somewhere has reintroduced traces the engine cannot see.
- **The SPA keeps its storage.** When the installed app is the host, its bootstrap pins `persistence: 'localStorage'` explicitly: the five `gritos:*` keys and the IndexedDB key vault behave exactly as documented. The zero-trace default changes what an SDK EMBED writes, not what the installed app writes.

## The upstream transport caveat — verified (issue #433 acceptance)

Verified against `@trystero-p2p/nostr@0.27.0` in `node_modules` (the transport's persistence lives in its shared core package, `@trystero-p2p/core@0.27.x`):

- **The only IndexedDB touch in the entire package tree** is `@trystero-p2p/core/dist/identity-idb.mjs` (`indexedDB.open`, line 16): database `` `${libId}_identity_v1` `` (`trystero_identity_v1`), store `identities`, one record keyed by the app id — a device ECDSA signing keypair whose derived `userId` is stable across reloads. `localStorage`/`sessionStorage` occur NOWHERE in either package (grep over the shipped `dist/`).
- **That code path is dead under Gritos' configuration.** `core/dist/identity.mjs` resolves the identity per join (`resolveUserIdentity`): with `identity: 'none'` it takes the ephemeral branch — `getOrCreateEphemeralIdentity`, a non-extractable in-memory P-256 keypair marked `persistence: 'none'` — and never reaches the IndexedDB loader. The persisted loader runs only for `identity: 'local'`/undefined (with IndexedDB present) or a host-supplied identity, none of which Gritos configures. This is the issue #154 decision (`buildSwarmConfig`, spec §12.6), and it holds for EVERY persistence mode of the engine: the transport identity is ephemeral even when the engine's own records persist.
- **The honest residual: wipes can open IndexedDB; ephemeral mode skips them.** `clearUserIdentity(appId)` — the transport-identity wipe the panic paths use — itself calls `indexedDB.open` (to delete a record; opening a missing database CREATES its file). A zero-trace wipe that ran it would leave a new, empty `trystero_identity_v1` database — a storage trace created while erasing a record that was never written. `panicGritosCore()` therefore performs the vault and transport-identity IndexedDB clears ONLY in persisted modes and skips the whole IndexedDB half in `'none'` mode (`src/lib/p2p/panicCore.ts`). In persisted modes both clears run under the documented 1.5 s hard deadline (issue #154).

## Embedder quick reference

```ts
import { configureGritosCore } from 'gritos/core/config'
import { memoryStorageAdapter } from 'gritos/core/storage'

// Zero-trace by default — nothing to do:
configureGritosCore({ appId: 'my-app' })

// Explicit ephemeral (same behavior, self-documenting):
configureGritosCore({ appId: 'my-app', persistence: 'none' })

// Session-scoped storage of your own (still zero browser persistence):
configureGritosCore({ appId: 'my-app', persistence: memoryStorageAdapter() })

// Persistent identity across reloads (you own the storage semantics):
configureGritosCore({ appId: 'my-app', persistence: 'localStorage' })
```

Mode switches take effect per operation with no migration: records written under one mode are simply not visible to the next (an ephemeral session's records are unrecoverable by design — there is nothing to migrate). The embedder-facing security guide built on this note — CSP, SRI, the iframe bridge and the full threat-model disclosures — is [sdk-security.md](sdk-security.md) (issue #440).
