# Gritos SDK — quickstart, recipes and API reference (issue #441)

Add real-time P2P chat to any site in five lines of code. **No backend to run, no API keys to manage, no per-monthly-active-user billing** — Gritos is a serverless chat engine: browsers discover each other through public Nostr relays and talk over direct WebRTC data channels. There is no Gritos service in the middle of any conversation, so there is no usage bill to scale with your audience.

For the people signing off on an embed — product and legal reviewers — the short version: **privacy by design, zero stored data, zero message custody.** The SDK's default persistence mode writes nothing to the visitor's browser, there is no Gritos-side database holding message copies (nothing exists to subpoena, breach or sell), and the whole storage story is auditable in-repo and pinned by automated tests. What this does *not* mean is stated with equal precision in [sdk-security.md](sdk-security.md) — read §6–§10 before promising anonymity or compliance to anyone. **Nothing in these docs is legal advice;** the duties (COPPA, GDPR, HIPAA) attach to the deployer.

| Document | What it covers |
| --- | --- |
| [sdk.md](sdk.md) (this file) | Quickstarts, integration recipes, full API reference, verification suite |
| [sdk-security.md](sdk-security.md) | CSP, SRI, iframe vs Shadow DOM, honest threat-model disclosures, the room-mode table, COPPA/GDPR posture |
| [zero-trace.md](zero-trace.md) | The ephemeral `'none'` persistence mode: what it guarantees, and the honest boundary |
| [security.md](security.md) | The app-level threat model and the public-relay notice |

## 1. The three packages

| Package | Entry | What it gives you |
| --- | --- | --- |
| `@gritos/core` | `createGritosClient(config)` | The headless engine: rooms, messages, identity, moderation, 27 typed events, `panic()`/`destroy()`. Optional capability subpaths: `@gritos/core/{dm,files,board,calls,data}` |
| `@gritos/widget` | `<gritos-chat>` | The zero-build embed: one `<script>` tag mounts a complete chat room (Shadow DOM, themed, localized en/es/pt, launcher or inline) |
| `@gritos/react` | `<GritosProvider>` + hooks | React 19 bindings: StrictMode-safe provider, four core hooks, `<GritosChat />` prototype, `@gritos/react/{data,dm}` companion hooks |

All three are ESM-first with TypeScript declarations generated from source (the `.d.ts` files under `packages/*/dist` are the API's source of truth — this document's tables are a reading guide, and a drift-guard test suite pins them against the source, see §8).

**Where the packages live today.** The SDK is not yet on npm. On this branch everything works from the repo:

```bash
npm run build:sdk     # builds packages/{core,widget,react} → packages/*/dist, checks bundles + SRI
python3 -m http.server 8080   # any static server from the repo root
# widget demos:  http://localhost:8080/examples/gritos-chat.html          (inline, default theme)
#                http://localhost:8080/examples/gritos-chat-branded.html  (inline, themed)
#                http://localhost:8080/examples/gritos-chat-launcher.html (floating launcher)
# recipes:      http://localhost:8080/examples/sdk/<recipe>/
```

From the 1.4.0 release on, the widget embed URL is the version-pinned GitHub Pages copy — `https://juliangt.github.io/gritos/sdk/<version>/widget.iife.js` — recorded by the release pipeline on the append-only `sdk-pages` store, so every released version keeps serving forever (the exact embed contract, hashes and CSP are in [sdk-security.md §3–§4](sdk-security.md)). The headless packages are not yet on npm (publishing is deliberately deferred — issue #468): build the repo once (`npm run build:sdk`) and import the local `packages/*/dist` paths. Until that release ships, every recipe below uses the local build and says plainly which form works today.

## 2. Quickstart

### 2.1 The 5-line embed (`@gritos/widget`)

```html
<script src="https://juliangt.github.io/gritos/sdk/1.4.0/widget.iife.js"
        integrity="sha384-<hash from widget.sri>" crossorigin="anonymous"></script>
<gritos-chat
  app-id="my-site"
  room="class-101"
  features="typing,reactions,replies,ttl,panic">
</gritos-chat>
```

That is the whole integration: the script auto-registers the element, the element connects, joins `#class-101` and renders a full chat UI inside an open Shadow Root. Nothing is persisted (the `persistence` attribute defaults to `none` — zero `localStorage`/`sessionStorage`/IndexedDB writes for the whole lifecycle), and the nickname is a fresh ephemeral identity per session. Run it today against the local build:

```html
<script src="../../../packages/widget/dist/widget.iife.js" defer></script>
```

(the working copy of this exact embed is [`examples/sdk/class-discussion/`](../examples/sdk/class-discussion/), and the themed demos are [`examples/gritos-chat.html`](../examples/gritos-chat.html), [`-branded`](../examples/gritos-chat-branded.html) and [`-launcher`](../examples/gritos-chat-launcher.html) — one widget per page, since the engine allows one live client per page).

### 2.2 The 5-line headless client (`@gritos/core`)

```js
import { createGritosClient } from '@gritos/core'

const client = createGritosClient({ appId: 'my-app' })
const room = await client.joinRoom('support-lobby')   // public room by default
const off = client.on('message:received', ({ message }) => console.log(message.authorNick, message.text))
client.sendMessage(room.roomId, 'hello from the SDK')
```

Teardown matters as much as setup: `off()` detaches that one handler, and `client.destroy()` (or the stronger `client.panic()`) closes every connection and, in the default `'none'` persistence, leaves nothing recoverable anywhere. Rooms come from `joinRoom` — the factory takes no `room` field (§4.1). From the repo today, import from the built dist (plain ESM, no bundler needed): `import { createGritosClient } from '../../packages/core/dist/index.js'` (that is exactly what [`examples/sdk/game-lobby/`](../examples/sdk/game-lobby/) does).

### 2.3 The React hook example (`@gritos/react`)

```tsx
import { GritosProvider, useGritosClient, useGritosRoom, useGritosMessages } from '@gritos/react'

function Chat() {
  const room = useGritosRoom('support-lobby')
  const feed = useGritosMessages(room.roomId ?? '')
  return (
    <>
      <button onClick={() => void room.join().catch(() => {})}>Join</button>
      <ul>{feed.messages.map((m) => <li key={m.id}>{m.authorNick}: {m.text}</li>)}</ul>
      <button onClick={() => feed.send('hello!')}>Send</button>
    </>
  )
}

export default function App() {
  return (
    <GritosProvider config={{ appId: 'my-app' }}>
      <Chat />
    </GritosProvider>
  )
}
```

`useGritosClient()` returns the live client (or `null` before the provider's mount effect — effects never run during SSR). For the quickest prototype there is also `<GritosChat roomName="support-lobby" />` — auto-join on mount, auto-leave on unmount, feed and composer included. The optional companions ride subpaths: `import { useGritosData } from '@gritos/react/data'`, `import { useGritosDm } from '@gritos/react/dm'`.

## 3. Architecture, honestly

One page, no overclaims. The vocabulary discipline (what "zero-backend" vs "zero-knowledge" means here) is [sdk-security.md §9](sdk-security.md); the storage boundary is [zero-trace.md](zero-trace.md).

- **No backend.** There is no Gritos server anywhere in a conversation. Discovery and signaling ride third-party Nostr relays (`wss://`, configurable); message payloads ride direct browser-to-browser WebRTC data channels, never the relay. A relay operator can see connection metadata and the room's opaque discovery topic — never message content (details and limits: [sdk-security.md §7](sdk-security.md)).
- **Three room modes, honestly labeled.** `public` rooms are plaintext by design (every peer reads every message; transport DTLS only). `private` (password) and `sealed` (passphrase) rooms carry AES-256-GCM payload encryption between peers. The full comparison table for product/legal review is [sdk-security.md §8](sdk-security.md).
- **Ephemeral by default.** The engine's default persistence is `'none'`: every engine-owned record lives in JS memory, zero browser-storage writes for the whole lifecycle, the identity keypair is a fresh ephemeral ECDH P-256 key per session, and `panic()`/`destroy()` leave nothing on disk to delete. Opt into the SPA's records explicitly with `persistence: 'localStorage'`. What zero-trace does NOT claim (RAM, the host's own state, a compromised context) is [zero-trace.md](zero-trace.md).
- **"Zero-knowledge" is not a blanket claim.** True of password/sealed rooms and DM paths against the relay; false for `public` rooms and true of nobody-to-nobody anonymity anywhere — WebRTC exposes IP addresses to room peers by design ([sdk-security.md §6](sdk-security.md)).
- **One client per page.** The engine's swarms and watchers are process-wide singletons; a second live `createGritosClient()` throws the structured `already_initialized`. `<gritos-chat>` and a headless client cannot share a page — pick one host per page.
- **Safety invariants are the engine's.** Envelope caps, clock-skew gates, dedup, rate caps, nickname sanitization and the room-name gate (`[a-z0-9_-]{1,32}` after normalization) are enforced identically for the SPA and every SDK consumer; the client facade adds none and removes none.

## 4. API reference — `@gritos/core`

Declarations: `packages/core/dist/lib/client/index.d.ts` (entry) and `packages/core/dist/lib/client/modules/*.d.ts` (subpaths). Import specifiers:

| Specifier | Exports |
| --- | --- |
| `@gritos/core` | `createGritosClient`, `resetClientGuardForTests`, `CoreError`, the `Client*` event/config vocabulary, and the domain types (`Room`, `Message`, `Peer`, `Identity`, `DmChannel`, ...) |
| `@gritos/core/dm` | `withDirectMessages` — E2EE direct messages (room-backed, signal-swarm, trackerless) |
| `@gritos/core/files` | `withFileTransfer` — consent-first file transfer |
| `@gritos/core/board` | `withBoard` — shared drawing board |
| `@gritos/core/calls` | `withCalls` — 1:1 audio/video calls |
| `@gritos/core/data` | `withData` — ephemeral custom data channel |

The capability modules are deliberately NOT re-exported from the entry: an embedder that never imports them never carries their code (tree-shaking boundary, pinned by `tests/clientModuleBoundaries.test.ts`).

### 4.1 `createGritosClient(config)`

`config: ClientConfig` — every field optional, validated fail-fast (a bad value throws a structured `CoreError`, never a silent fallback):

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `appId` | `string` | — | The Trystero peer-discovery namespace. Different appIds can never discover each other. A blank explicit value throws `missing_app_id`; joins fail with the same code until one is set |
| `relays` | `string[]` | engine defaults | `wss://` Nostr relay URLs, validated entry-by-entry, cap 5 (`invalid_relay` on a bad entry) |
| `iceServers` | `RTCIceServer[]` | host defaults | STUN/TURN entries (see the STUN/TURN posture in [sdk-security.md §6](sdk-security.md)) |
| `nickname` | `string \| () => string` | ephemeral generator | For a freshly created identity; a resolver runs lazily at creation |
| `maxActiveRooms` | `number` | `4` | Clamped to 1..6 |
| `autoReconnect` | `boolean` | `true` | The net watcher's micro-outage recovery decisions |
| `persistence` | `'none' \| 'localStorage' \| StorageAdapter` | `'none'` | `'none'` is the zero-trace mode (zero browser-storage writes); a host adapter needs `getItem`/`setItem`/`removeItem` (+ optional `clear`) |
| `shareHistory` | `boolean \| (request) => boolean` | `false` | Opt-in history-gossip consent. `false` = requests surface as `history:request` events and nothing is shared; a callback decides per request. Gossip shares at most the last 50 chat messages of the in-memory feed — never DMs, never system lines |

### 4.2 The `GritosClient` interface

| Method | Signature | Notes |
| --- | --- | --- |
| `joinRoom` | `(name: string, options?: JoinRoomOptions) => Promise<ClientRoomHandle>` | First join of a room emits `room:joined` then `room:status`; re-joining a live room id resolves with the same handle. Rejects with structured errors (`room_limit_reached`, `room_name_invalid`, `missing_app_id`, ...) |
| `leaveRoom` | `(roomId: string) => Promise<void>` | Closes the mesh, drops the record (`room:left`). Idempotent |
| `getRooms` | `() => readonly Room[]` | Live room records (peers, 500-row message FIFO, typing, counters, topic). Memory only |
| `getRoom` | `(roomId: string) => Room \| null` | One room record or `null` |
| `getDms` | `() => readonly DmChannel[]` | Live DM channel records (room-backed + signal-swarm global) |
| `sendMessage` | `(roomId, text, options?: SendMessageOptions) => ClientSentMessage \| null` | Appends the local echo synchronously; `null` when the room is unknown or no identity exists yet. `ClientSentMessage` = `{ id, roomId, ts }` |
| `sendTyping` | `(roomId, active: boolean) => void` | RF-03 typing signal; `false` clears |
| `toggleReaction` | `(roomId, messageId, emoji: string) => boolean` | Whitelisted emoji only; `false` when not |
| `setTopic` | `(roomId, topic: string \| null) => void` | Session-only topic, last write wins; `null` clears |
| `requestHistory` | `(roomId, n?: number) => boolean` | Broadcasts a history request (1/min politeness budget; `n` defaults to 50). Recovered rows arrive as `history:recovered` |
| `answerHistoryRequest` | `(roomId, n?: number) => void` | Answers the room's last pending request (the "Share once" path) |
| `setShareHistory` | `(consent: boolean) => void` | Arms/restores the standing consent layer. Memory-only setting |
| `getIdentity` | `() => ClientIdentity \| null` | `{ nickname, fingerprint, createdAt }` or `null` before the first identity-establishing call |
| `setNickname` | `(name: string) => void` | Validates (throws `invalid_nickname`), broadcasts presence, re-announces on the signal swarm |
| `regenerateIdentity` | `() => Promise<ClientIdentity \| null>` | Fresh ECDH keypair, same nickname; key material re-announced |
| `mute` | `(fingerprint, nickname?) => boolean` | Local-only content gate. Cap 100 — refuses, never evicts |
| `unmute` | `(fingerprint) => boolean` | `false` when malformed or not muted |
| `on` | `<K>(event: K, handler: (payload: ClientEventMap[K]) => void) => () => void` | Typed subscription; the returned function unsubscribes exactly that handler. Handlers run after the state write; a throwing handler is contained |
| `destroy` | `() => void` | Closes every swarm, stops timers, detaches subscriptions. Every method throws afterwards |
| `panic` | `(options?: { wipeDeadlineMs?: number }) => Promise<void>` | Everything `destroy()` does, plus the engine-level wipe (object URLs revoked, engine-owned records wiped through the adapter). In `'none'` mode it performs zero IndexedDB operations. Never rejects |

`JoinRoomOptions` — exactly one shape per call:

| Shape | Fields |
| --- | --- |
| public (default) | `{ mode?: 'public' }` |
| private | `{ mode: 'private', password: string }` — password-derived discovery AND payload encryption |
| sealed | `{ mode: 'sealed', passphrase: string }` — public discovery (public-by-link), passphrase-sealed payloads |

`SendMessageOptions` — all optional: `ttl` (whole seconds, **30–3600**; out-of-bounds is rejected with `invalid_config`/`field: 'ttl'` BEFORE anything is sent; absent = session-lived), `replyTo`, `replyExcerpt`, `replyAuthor`.

### 4.3 Events — `ClientEventMap`

`client.on(name, handler)`; payloads reuse the engine's domain vocabulary. Room slice:

| Event | Payload | Fires when |
| --- | --- | --- |
| `room:joined` | `{ roomId, name, mode }` | A new room record was created by a join |
| `room:left` | `{ roomId }` | The room's mesh was closed and its record dropped |
| `room:status` | `{ roomId, status }` | `'searching' \| 'connected' \| 'error'` changed |
| `peer:joined` | `{ roomId, peer: Peer }` | A peer's DataChannel joined |
| `peer:left` | `{ roomId, peerId }` | A peer left |
| `peer:updated` | `{ roomId, peerId, patch }` | Presence patch (nickname, fingerprint, degraded) |
| `peer:latency` | `{ roomId, peerId, latencyMs, degraded }` | Ping/pong RTT read-out (`latencyMs: null` marks degraded) |
| `message:received` | `{ roomId, message: Message }` | A peer's message landed (own echoes do NOT fire it) |
| `message:expired` | `{ ids }` | TTL-due messages swept (1 s tick) |
| `message:receipt` | `{ roomId, ids }` | Own messages confirmed delivered |
| `message:reaction` | `{ roomId, ids, emoji, reactorId, on }` | Aggregated reaction applied |
| `typing` | `{ roomId, peerId, at }` | Typing started (`at`) or cleared (`at: null`) |
| `topic` | `{ roomId, topic }` | The session topic changed (`null` = cleared) |
| `history:recovered` | `{ roomId, message }` | A row landed through opt-in history gossip |
| `history:request` | `{ roomId, peerId, n }` | A peer asked for recent history (consent decision point) |
| `error` | `{ code, roomId?, params? }` | A structured, locale-free engine error (`CoreErrorCode`) |
| `network:state` | `{ roomId, state }` | `'ok' \| 'recovering' \| 'ice_blocked' \| 'peer_lost'` |

DM slice (the `dms` records these surface exist on every client; the events do too):

| Event | Payload | Fires when |
| --- | --- | --- |
| `dm:channel` | `{ channelKey, scope }` | A DM channel record was created/refreshed (`scope: 'room' \| 'global'`) |
| `dm:message` | `{ channelKey, message }` | A peer's DM landed (own echoes do NOT fire it) |
| `dm:receipt` | `{ channelKey, ids }` | Own DM messages confirmed delivered |
| `dm:typing` | `{ channelKey, at }` | DM typing started/cleared |
| `dm:availability` | `{ channelKey, available }` | The channel's RF-04 availability flipped |
| `dm:compat` | `{ channelKey, compat }` | The peer's build-compatibility verdict changed |
| `dm:key_changed` | `{ channelKey, keyChanged }` | **The pinned fingerprint stopped matching the live one — the TOFU warning** |
| `dm:verified` | `{ channelKey, verified }` | The out-of-band verification mark flipped |
| `dm:gate` | `{ channelKey, dmGate }` | The peer's contacts-only DM gate bit changed |
| `dm:reaction` | `{ channelKey, ids, emoji, reactorId, on }` | Reaction applied to DM messages |

### 4.4 Structured errors — `CoreErrorCode`

Every thrown/reported error carries a stable, locale-free `code` (`CoreError`, `src/lib/core/contract.ts` — the host renders the copy):

`missing_app_id` · `room_limit_reached` · `direct_mode_join_blocked` · `room_name_invalid` · `invalid_nickname` · `relay_unreachable` · `invalid_relay` · `invalid_config` · `already_initialized` · `module_already_attached` · `client_destroyed` · `app_data_rejected` (dropped, surfaced via the data capability's `error` stream).

### 4.5 Capability subpaths

Each `withX(client, options?)` returns the client extended with a namespaced handle; one attachment per module per client (`module_already_attached` otherwise); every call re-probes liveness (`client_destroyed` after teardown).

| Attach | Handle | Main surface |
| --- | --- | --- |
| `withDirectMessages(client, { dmPolicy? })` | `client.dm` | `open(peerId)`, `send(peerId, text, { ttl?, replyTo?, replyExcerpt?, replyAuthor? })` (sealed v4; resolves the envelope or `null` — refused or queued), `sendTyping`, `channels()`, `channel(key)`, `peerFingerprint(peerId)`, `policy()` / `setPolicy('everyone' \| 'contacts')`, `pinStatus(key)` → `{ pinned, fingerprint, verified }`, `setVerified(key, verified)`, `verifyContact(peerId, scannedPayload)` → `'verified' \| 'mismatch' \| 'unknown-peer' \| 'invalid-payload'`, `global` (the opt-in knock swarm: `setEnabled`, `presence`, `knock`, `pendingKnocks`, `acceptKnock`, `rejectKnock`, `send`, `sendTyping`), `onKnock`, `onKnockResolved` |
| `withFileTransfer(client, { consent? })` | `client.files` | `sendRoomFile(roomId, peerId, file)`, `sendDmFile(peerId, file)` (always sealed — no cleartext fallback), `records()`, `record(key)`, `accept(key)`, `decline(key)`, `cancel(key)`, `dismiss(key)`, `on(event, handler)` (`offer`/`done`/`abort`/`failed`); `consent` is the receiver's callback: `(offer) => boolean \| Promise<boolean>` |
| `withBoard(client)` | `client.board` | `room(roomId)`, `dm(peerId)`, `global(fp)`, `manual(key)` → a `BoardHandle`: `snapshot()`, `selfAuthorId()`, `createStroke({ tool, color, size, pts, done })`, `draw(stroke)`, `undo(ids)`, `clearOwn()`, `requestSync()`, `onChange(listener)`, `exportPng()`. Points are int pairs in the fixed 10000×7000 space; undo/clear are author-scoped (they touch only your own strokes, on every peer) |
| `withCalls(client, { qualityPref?, preferredCameraId?, preferredMicId? })` | `client.calls` | 1:1 calls: `place(peerId, media)`, `accept(peerId)`, `decline(peerId, reason)`, `hangup(peerId)`, `toggleCamera` / `toggleMicrophone`, `startScreenShare` / `stopScreenShare`, `switchDevice(peerId, kind)`, `devices()`, `setQualityPreference`, `setPreferredDevices`, `snapshot()`, `onChange(handler)` |
| `withData(client, { maxMessagesPerMinute? })` | `client.data` | `sendData(roomId, topic, payload, { to? })` → `boolean` (dropped safely, reason on `data.on('error')`), `onData(roomId, topic, handler)` → unsubscribe. Topics: 1..64 chars, `[A-Za-z0-9][A-Za-z0-9._:~-]*`, never a reserved protocol name. Payloads: JSON or `Uint8Array`, ≤ 48 KiB, rejected whole. Rate cap 120/min/peer default, clamp 1..600. No echo, no receipts, no history, no pending queue — best-effort and ephemeral by contract; sealed with the room key in `private`/`sealed` rooms |

## 5. API reference — `@gritos/widget`

Declarations: `packages/widget/dist/widget/index.d.ts`. The element is `<gritos-chat>` (auto-registered by the `<script>` embed; `defineGritosElement()` registers it manually), rendering inside an open Shadow Root. Theming: set CSS custom properties on the element — `--gritos-bg`, `--gritos-surface`, `--gritos-surface-2`, `--gritos-text`, `--gritos-muted`, `--gritos-accent`, `--gritos-accent-contrast`, `--gritos-own-bubble`, `--gritos-border`, `--gritos-danger`, `--gritos-danger-contrast`, `--gritos-radius`, `--gritos-font`, `--gritos-height`, `--gritos-launcher-size`.

### 5.1 Attributes

All optional; invalid values are reported (warn + structured error), never silently guessed:

| Attribute | Values (default) | Notes |
| --- | --- | --- |
| `app-id` | string (`'gritos-widget'`) | The swarm namespace — **always set your own**; the default is isolated from the SPA's swarm by design. Change rebuilds the client |
| `room` | string | Room name to join (RF-02 gate applies). Absent + `room-from` → resolved from the URL. Change: leave + rejoin |
| `mode` | `inline` (default) \| `launcher` | Launcher renders a floating button + drawer; the client is created lazily on the first drawer open |
| `room-mode` | `public` (default) \| `private` \| `sealed` | private/sealed render the passphrase gate unless a programmatic `secret` is set |
| `relays` | comma-separated `wss://` URLs, or a JSON array (max 5) | Replaces the default relay pool. Change rebuilds the client |
| `theme` | `light` \| `dark` \| `auto` (default) | Pure CSS, live |
| `lang` | `en` \| `es` \| `pt` \| `auto` (default) | Live re-label |
| `persistence` | `none` (default) \| `localStorage` | `none` is the zero-trace embed default — zero browser-storage writes (pinned by `tests/widgetPersistence.test.ts`) |
| `nickname` | string | Preset nickname; otherwise the engine's ephemeral generator |
| `launcher-label` | string | The launcher button text (default: localized "Chat with us") |
| `features` | comma-separated: `typing,reactions,replies,ttl,files,panic` | Opt-in affordances; unknown tokens warn once. `panic` adds the quick-exit button |
| `room-from` | `hash` \| `path` | Resolve the room from the URL (hash re-resolves on `hashchange`) |

### 5.2 Properties, methods and events

| Member | Kind | Notes |
| --- | --- | --- |
| `secret` | property `{ password? } \| { passphrase? } \| null` | Programmatic join secret — never an attribute (secrets must not land in the DOM) |
| `joined` / `roomId` | read-only | Whether a room is joined / its derived id |
| `join()` | `() => Promise<void>` | Public joins immediately; private/sealed without a secret REJECTS with `widget:passphrase-required` and shows the gate |
| `leave()` | `() => Promise<void>` | Closes the mesh, clears the feed, resets the join state |
| `send(text)` | `(text: string) => void` | The sanctioned programmatic send (identical validation/rendering to the composer); blank text or unjoined is a silent no-op |
| `panic()` | `() => Promise<void>` | Quick-exit: tears everything down, wipes all state, closes the chat, emits `gritos:closed` with reason `'panic'` |
| `destroy()` | `() => void` | Tears the client down and removes the element. Idempotent |
| `gritos:ready` | CustomEvent | `{ appId, room, mode }` — connected and first frame rendered |
| `gritos:message` | CustomEvent | `{ roomId, message: GritosChatMessage, direction: 'incoming' \| 'outgoing' }` |
| `gritos:peer-change` | CustomEvent | `{ roomId, kind: 'joined' \| 'left' \| 'updated', peerId, nickname, peerCount }` |
| `gritos:error` | CustomEvent | `{ code, params?, roomId?, message? }` — engine codes or widget-local ones (`widget:no-room`, `widget:passphrase-required`, `widget:join-failed`, `widget:config-error`) |
| `gritos:closed` | CustomEvent | `{ reason: 'user' \| 'panic' }` |

`mountGritosWidget(target, options)` is the imperative twin (same options as the attributes, plus `password`/`passphrase` programmatic secrets); it returns `{ element, destroy() }`. The IIFE build exposes everything as `window.GritosWidget`.

## 6. API reference — `@gritos/react`

Declarations: `packages/react/dist/react/index.d.ts` (+ `data.d.ts` / `dm.d.ts`). React/ReactDOM are peer dependencies (19); the package never inlines them and always rides `@gritos/core` as its runtime dependency (one client per page — the provider's `config` mode destroys its client on unmount, which is what makes StrictMode's double mount safe).

| Export | Signature | Notes |
| --- | --- | --- |
| `<GritosProvider>` | `props: { config?: ClientConfig } \| { client?: GritosClient \| null }` | Provider-owned vs host-owned lifecycle — mutually exclusive, throws when both are passed. `config` is read once per mount |
| `useGritosClient` | `() => GritosClient \| null` | Throws outside a provider; `null` before the mount effect / under SSR |
| `useGritosRoom` | `(roomName: string, options?: JoinRoomOptions) => { status, roomId, peers, error, join, leave }` | `status: 'idle' \| 'searching' \| 'connected' \| 'error'`; the room is client state — the hook never leaves on unmount |
| `useGritosMessages` | `(roomId: string) => { messages, send, react, setTopic, requestHistory }` | The live feed; `send` wakes the store after the client's local echo |
| `useGritosPresence` | `(roomId: string) => { peers, typingPeers, setTyping }` | `typingPeers` sorted; mirrors the engine's 4 s typing TTL |
| `useGritosIdentity` | `() => { nickname, fingerprint, setNickname, regenerate }` | Store snapshot over `client.getIdentity()` |
| `<GritosChat />` | `props: { roomName, options?, title?, placeholder?, autoJoin?, className?, style?, renderMessage? }` | The minimal prototype: auto-join/auto-leave, feed, composer, typing presence |
| `useGritosData` (`@gritos/react/data`) | `(roomId: string, topic: string) => { send, lastEvent, error, data }` | Shares one `withData` attachment across mounted consumers; `data` is the escape hatch for high-frequency `onData` subscriptions |
| `useGritosDm` (`@gritos/react/dm`) | `(peerId: string) => { channel, messages, open, send, sendTyping, dm }` | Shares one `withDirectMessages` attachment; `dm` exposes policy/verification/knock flows |

The entry also re-exports the client vocabulary as types (`ClientConfig`, `ClientEventMap`, `Message`, `Room`, ...) so an embedder can name every payload from `@gritos/react` alone.

## 7. Integration recipes

Six runnable, zero-build-tooling recipes under [`examples/sdk/`](../examples/sdk/) — one per target persona, each a directory with a README and runnable code against the real API (the recipe snippets are compile-checked against the built declarations by `tests/sdkConsumerTypes.test.ts`, and their attribute/event vocabulary is pinned by `tests/sdkRecipes.test.ts`):

| Recipe | Persona | Path |
| --- | --- | --- |
| Class discussion | Static site / Education | [`examples/sdk/class-discussion/`](../examples/sdk/class-discussion/) |
| Document annotations | DevTools / Collaboration | [`examples/sdk/doc-annotations/`](../examples/sdk/doc-annotations/) |
| Anonymous drop channel | Journalism / Whistleblowing | [`examples/sdk/anonymous-dropbox/`](../examples/sdk/anonymous-dropbox/) |
| Talk-to-someone-now line | Mental Health / Support | [`examples/sdk/support-line/`](../examples/sdk/support-line/) |
| Match lobby + data channel | Indie Multiplayer Web Game | [`examples/sdk/game-lobby/`](../examples/sdk/game-lobby/) |
| P2P trade chat | Web3 / DeFi | [`examples/sdk/p2p-trade-chat/`](../examples/sdk/p2p-trade-chat/) |

Widget recipes work by opening the file (classic scripts) or with any static server; the headless recipes import ESM from the built dist and need a static server (`python3 -m http.server` from the repo root). Every README explains what works TODAY in-repo (local `packages/*/dist` paths) and what changes at the 1.4.0 release (the version-pinned GitHub Pages widget copy + SRI; the headless packages stay repo-local until npm publishing lands).

## 8. Verification — the SDK test suite

The SDK's guarantees are pinned by standing suites that run with plain `npm test` (they skip gracefully on a fresh checkout with no dist, and point at `npm run build:sdk`):

| Suite | What it proves |
| --- | --- |
| `tests/sdkConsumerTypes.test.ts` | **Consumer TypeScript compilation** against the built `.d.ts` (real `tsc` over package-specifier imports, NodeNext resolution), plus per-recipe compile checks (the recipe modules' imports rewritten to the package specifiers, `--checkJs`) |
| `tests/sdkPackageResolution.test.ts` | The exports maps declare every entry (types first), files exist, and a real esbuild consumer build resolves ALL specifiers |
| `tests/sdkRecipes.test.ts` | The six recipes exist, import real paths, and use only the real attribute/feature/event/theme vocabulary (`src/widget/attributes.ts`, `GRITOS_CHAT_EVENTS`, the widget stylesheet) |
| `tests/sdkDocs.test.ts` | This document's API tables and cited claims cannot drift from the source (method names, event names, widget attributes, cited test files) |
| `tests/widgetIifeBundle.test.ts` | **Shadow DOM smoke over the BUILT IIFE**: the real bundle executes as a script tag would, auto-registers `<gritos-chat>`, and mounts a launcher widget in the page realm |
| `tests/widgetPersistence.test.ts` | **Ephemeral zero-storage**: a full mounted lifecycle (connect → join → receive → send → panic → destroy) performs zero `localStorage`/`sessionStorage`/IndexedDB writes; the `localStorage` mode writes the documented engine records |
| `tests/widgetSecurityAudit.test.ts`, `tests/widgetMarkdownSafety.test.ts` | The embed's safe-rendering sweep (no innerHTML/eval, http(s)-only links, sanitized nicks) |
| `tests/sdkSecurityDocs.test.ts` | The embedder security guide's enforceable claims ([sdk-security.md](sdk-security.md)) |

Full validation of a change, matching the repo's PR convention:

```bash
npm test            # the full suite (SDK suites included; they self-skip without dist)
npm run lint
npm run build       # the SPA build
npm run build:sdk   # the three packages + d.ts postprocess + bundle budgets + SRI + exports resolution
```

`build:sdk` also enforces the gzip bundle budgets (core base / widget IIFE / react entry) and re-verifies the widget SRI manifest line-by-line, so a doc or recipe change cannot silently grow what an embedder downloads.

## 9. Where to go next

- Pick the isolation model and write the CSP: [sdk-security.md §1–§4](sdk-security.md).
- Read the honest threat-model disclosures before launch: [sdk-security.md §6–§10](sdk-security.md).
- Understand exactly what the ephemeral default does and does not promise: [zero-trace.md](zero-trace.md).
- Report vulnerabilities through [SECURITY.md](../SECURITY.md) — never public issues.
